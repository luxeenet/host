/**
 * HatDot Automatic Container Listening-Port Alignment
 *
 * When a container is running in Docker Swarm but Traefik returns 502/504 due to
 * a port mismatch between the app's actual listening port and the domain config,
 * this service inspects `/proc/net/tcp` & `/proc/net/tcp6` inside the container
 * and automatically aligns the domain's upstream port.
 */
import type Docker from "dockerode";
import { findApplicationById } from "../application";
import { findDomainsByApplicationId, updateDomainById } from "../domain";
import { manageDomain } from "../../utils/traefik/domain";

/**
 * Parses `/proc/net/tcp` and `/proc/net/tcp6` content and returns unique
 * TCP listening ports (st === "0A") >= 80.
 */
export function parseListeningPortsFromProcNetTcp(content: string): number[] {
	const ports = new Set<number>();
	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("sl")) continue;
		const cols = trimmed.split(/\s+/);
		// Format: sl local_address rem_address st ...
		const localAddr = cols[1];
		const state = cols[3];
		if (!localAddr || state !== "0A") continue;
		const colonIdx = localAddr.lastIndexOf(":");
		if (colonIdx === -1) continue;
		const hexPort = localAddr.slice(colonIdx + 1);
		const port = Number.parseInt(hexPort, 16);
		if (Number.isFinite(port) && port >= 80 && port <= 65535) {
			ports.add(port);
		}
	}
	return Array.from(ports).sort((a, b) => a - b);
}

export async function detectContainerListeningPorts(
	remoteDocker: Docker,
	containerId: string,
): Promise<number[]> {
	try {
		const container = remoteDocker.getContainer(containerId);
		const exec = await container.exec({
			Cmd: ["sh", "-c", "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || true"],
			AttachStdout: true,
			AttachStderr: false,
		});
		const stream = await exec.start({ hijack: true, stdin: false });
		const output = await new Promise<string>((resolve) => {
			const chunks: Buffer[] = [];
			const timer = setTimeout(() => resolve(Buffer.concat(chunks).toString("utf8")), 4000);
			stream.on("data", (c: Buffer) => chunks.push(c));
			stream.on("end", () => {
				clearTimeout(timer);
				resolve(Buffer.concat(chunks).toString("utf8"));
			});
			stream.on("error", () => {
				clearTimeout(timer);
				resolve("");
			});
		});
		return parseListeningPortsFromProcNetTcp(output);
	} catch {
		return [];
	}
}

export async function autoAlignApplicationPortOn502(params: {
	applicationId: string;
	remoteDocker: Docker;
	containerId: string;
}): Promise<{
	aligned: boolean;
	detectedPort?: number;
	previousPort?: number;
	listeningPorts: number[];
}> {
	const listeningPorts = await detectContainerListeningPorts(
		params.remoteDocker,
		params.containerId,
	);
	if (listeningPorts.length === 0) {
		return { aligned: false, listeningPorts: [] };
	}

	const appDomains = await findDomainsByApplicationId(params.applicationId);
	if (!appDomains || appDomains.length === 0) {
		return { aligned: false, listeningPorts };
	}

	const currentPort = appDomains[0]?.port ?? 3000;
	if (listeningPorts.includes(currentPort)) {
		return { aligned: false, listeningPorts };
	}

	// Prefer common web ports if multiple ports are listening
	const preferredOrder = [3000, 8080, 8000, 8501, 5000, 4173, 5173, 4000, 80];
	const bestPort =
		preferredOrder.find((p) => listeningPorts.includes(p)) ?? listeningPorts[0]!;

	let app: Awaited<ReturnType<typeof findApplicationById>> | null = null;
	try {
		app = await findApplicationById(params.applicationId);
	} catch {}

	for (const domain of appDomains) {
		const updated = await updateDomainById(domain.domainId, {
			port: bestPort,
		});
		if (app) {
			try {
				await manageDomain(app as any, updated ?? { ...domain, port: bestPort });
			} catch {}
		}
	}

	return {
		aligned: true,
		detectedPort: bestPort,
		previousPort: currentPort,
		listeningPorts,
	};
}

