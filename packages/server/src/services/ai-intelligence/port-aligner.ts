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

const RESERVED_INFRA_PORTS = new Set([3306, 5432, 6379, 27017, 9042, 5672, 11211]);

/**
 * Parses `/proc/net/tcp` and `/proc/net/tcp6` content and returns unique
 * non-loopback TCP listening ports (st === "0A") in [80, 32767].
 * Filters out 127.x.x.x (e.g. Docker embedded DNS 127.0.0.11), ephemeral ports >= 32768,
 * and well-known database/broker ports.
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
		const ipHex = localAddr.slice(0, colonIdx).toUpperCase();
		// Skip IPv4 loopback 127.x.x.x (little-endian hex ends with 7F, e.g. 0B00007F for 127.0.0.11)
		if (ipHex.length === 8 && ipHex.endsWith("7F")) continue;
		// Skip IPv6 ::1 and ::ffff:127.x.x.x
		if (
			ipHex.length === 32 &&
			(ipHex === "00000000000000000000000001000000" ||
				(ipHex.startsWith("0000000000000000FFFF0000") && ipHex.endsWith("7F")))
		) {
			continue;
		}
		const hexPort = localAddr.slice(colonIdx + 1);
		const port = Number.parseInt(hexPort, 16);
		if (
			Number.isFinite(port) &&
			port >= 80 &&
			port < 32768 &&
			!RESERVED_INFRA_PORTS.has(port)
		) {
			ports.add(port);
		}
	}
	return Array.from(ports).sort((a, b) => a - b);
}

/**
 * Parses `/proc/net/tcp` and `/proc/net/tcp6` for ports bound specifically to
 * `127.0.0.1` (`0100007F`) or `::1` (excluding Docker DNS `127.0.0.11` = `0B00007F`).
 */
export function parseLoopbackOnlyPortsFromProcNetTcp(content: string): number[] {
	const publicPorts = new Set(parseListeningPortsFromProcNetTcp(content));
	const loopbackPorts = new Set<number>();
	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("sl")) continue;
		const cols = trimmed.split(/\s+/);
		const localAddr = cols[1];
		const state = cols[3];
		if (!localAddr || state !== "0A") continue;
		const colonIdx = localAddr.lastIndexOf(":");
		if (colonIdx === -1) continue;
		const ipHex = localAddr.slice(0, colonIdx).toUpperCase();
		const isLocalhost =
			ipHex === "0100007F" ||
			ipHex === "00000000000000000000000001000000" ||
			ipHex === "0000000000000000FFFF00000100007F";
		if (!isLocalhost) continue;
		const hexPort = localAddr.slice(colonIdx + 1);
		const port = Number.parseInt(hexPort, 16);
		if (
			Number.isFinite(port) &&
			port >= 80 &&
			port < 32768 &&
			!RESERVED_INFRA_PORTS.has(port) &&
			!publicPorts.has(port)
		) {
			loopbackPorts.add(port);
		}
	}
	return Array.from(loopbackPorts).sort((a, b) => a - b);
}

async function execContainerCommand(
	remoteDocker: Docker,
	containerId: string,
	cmd: string[],
): Promise<string> {
	const container = remoteDocker.getContainer(containerId);
	const exec = await container.exec({
		Cmd: cmd,
		AttachStdout: true,
		AttachStderr: false,
	});
	const stream = await exec.start({ hijack: true, stdin: false });
	return await new Promise<string>((resolve) => {
		const chunks: Buffer[] = [];
		const timer = setTimeout(
			() => resolve(Buffer.concat(chunks).toString("utf8")),
			4000,
		);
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
}

async function bridgeLoopbackPortInContainer(
	remoteDocker: Docker,
	containerId: string,
	port: number,
): Promise<boolean> {
	try {
		const bridgeScript = `
if command -v socat >/dev/null 2>&1; then
  nohup socat TCP-LISTEN:${port},bind=0.0.0.0,reuseaddr,fork TCP:127.0.0.1:${port} >/dev/null 2>&1 &
  exit 0
elif command -v python3 >/dev/null 2>&1; then
  nohup python3 -c "import socket,threading; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(('0.0.0.0',${port})); s.listen(128);
def p(a,b):
 try:
  while True:
   d=a.recv(8192)
   if not d: break
   b.sendall(d)
 except: pass
 finally: a.close(); b.close()
while True:
 c,_=s.accept(); u=socket.create_connection(('127.0.0.1',${port}))
 threading.Thread(target=p,args=(c,u),daemon=True).start()
 threading.Thread(target=p,args=(u,c),daemon=True).start()" >/dev/null 2>&1 &
  exit 0
elif command -v node >/dev/null 2>&1; then
  nohup node -e "const n=require('net');n.createServer(c=>{const u=n.connect(${port},'127.0.0.1');c.pipe(u);u.pipe(c);c.on('error',()=>u.destroy());u.on('error',()=>c.destroy());}).listen(${port},'0.0.0.0');" >/dev/null 2>&1 &
  exit 0
fi
exit 1
`;
		const container = remoteDocker.getContainer(containerId);
		const exec = await container.exec({
			Cmd: ["sh", "-c", bridgeScript],
			AttachStdout: false,
			AttachStderr: false,
		});
		await exec.start({ Detach: true });
		return true;
	} catch {
		return false;
	}
}

export async function detectContainerListeningPorts(
	remoteDocker: Docker,
	containerId: string,
): Promise<{ ports: number[]; loopbackOnlyPorts: number[] }> {
	try {
		const output = await execContainerCommand(remoteDocker, containerId, [
			"sh",
			"-c",
			"cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || true",
		]);
		return {
			ports: parseListeningPortsFromProcNetTcp(output),
			loopbackOnlyPorts: parseLoopbackOnlyPortsFromProcNetTcp(output),
		};
	} catch {
		return { ports: [], loopbackOnlyPorts: [] };
	}
}

export async function autoAlignApplicationPortOn502(params: {
	applicationId: string;
	remoteDocker: Docker;
	containerId: string;
}): Promise<{
	aligned: boolean;
	bridgedLoopback?: boolean;
	detectedPort?: number;
	previousPort?: number;
	listeningPorts: number[];
}> {
	const { ports, loopbackOnlyPorts } = await detectContainerListeningPorts(
		params.remoteDocker,
		params.containerId,
	);

	let listeningPorts = ports;
	let bridgedLoopback = false;

	// If app bound only to 127.0.0.1:<port>, bridge 0.0.0.0:<port> -> 127.0.0.1:<port>
	if (listeningPorts.length === 0 && loopbackOnlyPorts.length > 0) {
		const preferredOrder = [3000, 8080, 8000, 8501, 5000, 4173, 5173, 4321, 7860, 8888, 9000, 4000, 80];
		const loopbackTarget =
			preferredOrder.find((p) => loopbackOnlyPorts.includes(p)) ?? loopbackOnlyPorts[0]!;
		const ok = await bridgeLoopbackPortInContainer(
			params.remoteDocker,
			params.containerId,
			loopbackTarget,
		);
		if (ok) {
			bridgedLoopback = true;
			listeningPorts = [loopbackTarget];
		}
	}

	if (listeningPorts.length === 0) {
		return { aligned: false, listeningPorts: [] };
	}

	const appDomains = await findDomainsByApplicationId(params.applicationId);
	if (!appDomains || appDomains.length === 0) {
		return { aligned: false, bridgedLoopback, listeningPorts };
	}

	const currentPort = appDomains[0]?.port ?? 3000;
	if (listeningPorts.includes(currentPort)) {
		return {
			aligned: bridgedLoopback,
			bridgedLoopback,
			detectedPort: currentPort,
			previousPort: currentPort,
			listeningPorts,
		};
	}

	// Prefer common web ports if multiple ports are listening
	const preferredOrder = [3000, 8080, 8000, 8501, 5000, 4173, 5173, 4321, 7860, 8888, 9000, 4000, 80];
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
		bridgedLoopback,
		detectedPort: bestPort,
		previousPort: currentPort,
		listeningPorts,
	};
}

