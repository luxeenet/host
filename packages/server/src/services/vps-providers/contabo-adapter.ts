import crypto from "node:crypto";
import { getContaboCredentials } from "./settings";
import type {
	CreateVpsInput,
	ProviderInstance,
	ProviderMetrics,
	ProviderOperation,
	RebuildVpsInput,
	VpsProvider,
	VpsProviderCapabilities,
} from "./types";

const CONTABO_AUTH_URL =
	"https://auth.contabo.com/auth/realms/contabo/protocol/openid-connect/token";
const CONTABO_API_BASE = "https://api.contabo.com/v1";

export class ContaboVpsProvider implements VpsProvider {
	readonly id = "contabo" as const;
	readonly displayName = "Contabo";
	readonly capabilities: VpsProviderCapabilities = {
		autoProvision: true,
		startInstance: true,
		stopInstance: true,
		rebootInstance: true,
		rebuildInstance: true,
		deleteInstance: true,
		getMetrics: false,
		resetPassword: false,
		sshKeyInjection: true,
		snapshots: true,
	};

	private async getAccessToken(): Promise<string> {
		const creds = await getContaboCredentials();
		if (
			!creds.enabled ||
			!creds.clientId ||
			!creds.clientSecret ||
			!creds.apiUser ||
			!creds.apiPassword
		) {
			throw new Error("Contabo API credentials are not configured or disabled.");
		}

		const body = new URLSearchParams({
			client_id: creds.clientId,
			client_secret: creds.clientSecret,
			username: creds.apiUser,
			password: creds.apiPassword,
			grant_type: "password",
		});

		const res = await fetch(CONTABO_AUTH_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: body.toString(),
		});

		const data = (await res.json()) as {
			access_token?: string;
			error_description?: string;
		};
		if (!res.ok || !data.access_token) {
			throw new Error(
				`Contabo OAuth failed (${res.status}): ${data.error_description || "Invalid credentials"}`,
			);
		}
		return data.access_token;
	}

	private async request<T>(
		method: "GET" | "POST" | "PUT" | "DELETE",
		path: string,
		body?: unknown,
		requestId?: string,
	): Promise<T> {
		const token = await this.getAccessToken();
		const res = await fetch(`${CONTABO_API_BASE}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"x-request-id": requestId || crypto.randomUUID(),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});

		const text = await res.text();
		const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		if (!res.ok) {
			throw new Error(
				`Contabo API error (${res.status}): ${String(parsed.message || text || res.statusText)}`,
			);
		}
		return parsed as T;
	}

	async testConnection() {
		const start = Date.now();
		try {
			await this.request("GET", "/compute/instances?size=1");
			return {
				success: true,
				message: "Connected to Contabo API v1.",
				latencyMs: Date.now() - start,
			};
		} catch (err) {
			return {
				success: false,
				message: err instanceof Error ? err.message : "Contabo connection failed",
				latencyMs: Date.now() - start,
			};
		}
	}

	async createInstance(input: CreateVpsInput): Promise<ProviderOperation> {
		const payload: Record<string, unknown> = {
			imageId: input.osImage,
			productId: input.planCode,
			region: input.region || "EU",
			period: 1,
			displayName: input.name,
		};
		if (input.userDataCloudInit) {
			payload.userData = input.userDataCloudInit;
		}
		if (input.sshPublicKeys && input.sshPublicKeys.length > 0) {
			payload.sshKeys = input.sshPublicKeys;
		}

		// Deterministic UUID v5-like request ID from idempotencyKey
		const hash = crypto
			.createHash("sha256")
			.update(input.idempotencyKey)
			.digest("hex");
		const reqId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;

		const res = await this.request<{
			data: Array<{ instanceId: number; status: string }>;
		}>("POST", "/compute/instances", payload, reqId);

		const created = res.data?.[0];
		return {
			supported: true,
			status: created?.status === "running" ? "completed" : "in_progress",
			providerInstanceId: created ? String(created.instanceId) : undefined,
		};
	}

	async getInstance(providerId: string): Promise<ProviderInstance> {
		const res = await this.request<{
			data: Array<{
				instanceId: number;
				displayName?: string;
				name?: string;
				status: string;
				ipConfig?: { v4?: { ip?: string }; v6?: { ip?: string } };
				region?: string;
				osType?: string;
				cpuCores?: number;
				ramMb?: number;
				diskMb?: number;
			}>;
		}>("GET", `/compute/instances/${encodeURIComponent(providerId)}`);

		const s = res.data?.[0];
		if (!s) {
			throw new Error(`Contabo instance ${providerId} not found.`);
		}

		return {
			providerId: String(s.instanceId),
			name: s.displayName || s.name || String(s.instanceId),
			status:
				s.status === "running"
					? "running"
					: s.status === "stopped"
						? "stopped"
						: s.status === "provisioning" || s.status === "installing"
							? "provisioning"
							: "unknown",
			publicIpv4: s.ipConfig?.v4?.ip ?? null,
			publicIpv6: s.ipConfig?.v6?.ip ?? null,
			location: s.region ?? null,
			osLabel: s.osType ?? null,
			cpuCores: s.cpuCores,
			ramMb: s.ramMb,
			storageGb: s.diskMb ? Math.round(s.diskMb / 1024) : undefined,
		};
	}

	async listInstances(): Promise<ProviderInstance[]> {
		const res = await this.request<{
			data: Array<{
				instanceId: number;
				displayName?: string;
				name?: string;
				status: string;
				ipConfig?: { v4?: { ip?: string }; v6?: { ip?: string } };
				region?: string;
			}>;
		}>("GET", "/compute/instances?size=100");

		return (res.data ?? []).map((s) => ({
			providerId: String(s.instanceId),
			name: s.displayName || s.name || String(s.instanceId),
			status:
				s.status === "running"
					? "running"
					: s.status === "stopped"
						? "stopped"
						: "unknown",
			publicIpv4: s.ipConfig?.v4?.ip ?? null,
			publicIpv6: s.ipConfig?.v6?.ip ?? null,
			location: s.region ?? null,
		}));
	}

	async waitForOperation(
		operation: ProviderOperation,
		timeoutMs = 180000,
	): Promise<ProviderOperation> {
		if (!operation.providerInstanceId || operation.status === "completed") {
			return operation;
		}
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const inst = await this.getInstance(operation.providerInstanceId);
			if (inst.status === "running" && inst.publicIpv4) {
				return { ...operation, status: "completed" };
			}
			await new Promise((r) => setTimeout(r, 4000));
		}
		return {
			...operation,
			status: "failed",
			message: "Timed out waiting for Contabo instance provisioning.",
		};
	}

	async rebootInstance(providerId: string): Promise<ProviderOperation> {
		await this.request(
			"POST",
			`/compute/instances/${encodeURIComponent(providerId)}/actions/restart`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerInstanceId: providerId,
		};
	}

	async startInstance(providerId: string): Promise<ProviderOperation> {
		await this.request(
			"POST",
			`/compute/instances/${encodeURIComponent(providerId)}/actions/start`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerInstanceId: providerId,
		};
	}

	async stopInstance(providerId: string): Promise<ProviderOperation> {
		await this.request(
			"POST",
			`/compute/instances/${encodeURIComponent(providerId)}/actions/stop`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerInstanceId: providerId,
		};
	}

	async rebuildInstance(input: RebuildVpsInput): Promise<ProviderOperation> {
		await this.request(
			"PUT",
			`/compute/instances/${encodeURIComponent(input.providerId)}`,
			{ imageId: input.osImage },
		);
		return {
			supported: true,
			status: "in_progress",
			providerInstanceId: input.providerId,
		};
	}

	async deleteInstance(providerId: string): Promise<ProviderOperation> {
		await this.request(
			"DELETE",
			`/compute/instances/${encodeURIComponent(providerId)}`,
		);
		return {
			supported: true,
			status: "completed",
			providerInstanceId: providerId,
		};
	}

	async resetPassword(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "unavailable",
			message: "Password reset is not supported via Contabo API; use SSH keys.",
		};
	}

	async getMetrics(): Promise<ProviderMetrics> {
		return {
			supported: false,
			collectedAt: new Date().toISOString(),
			message: "Live metrics are not exposed by Contabo API v1.",
		};
	}
}

