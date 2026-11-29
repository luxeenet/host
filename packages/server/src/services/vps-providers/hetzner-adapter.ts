import { getHetznerCredentials } from "./settings";
import type {
	CreateVpsInput,
	ProviderInstance,
	ProviderMetrics,
	ProviderOperation,
	RebuildVpsInput,
	VpsProvider,
	VpsProviderCapabilities,
} from "./types";

const HETZNER_API_BASE = "https://api.hetzner.cloud/v1";

export class HetznerVpsProvider implements VpsProvider {
	readonly id = "hetzner" as const;
	readonly displayName = "Hetzner Cloud";
	readonly capabilities: VpsProviderCapabilities = {
		autoProvision: true,
		startInstance: true,
		stopInstance: true,
		rebootInstance: true,
		rebuildInstance: true,
		deleteInstance: true,
		getMetrics: true,
		resetPassword: true,
		sshKeyInjection: true,
		snapshots: true,
	};

	private async request<T>(
		method: "GET" | "POST" | "DELETE",
		path: string,
		body?: unknown,
	): Promise<T> {
		const creds = await getHetznerCredentials();
		if (!creds.enabled || !creds.apiToken) {
			throw new Error("Hetzner Cloud provider is not configured or disabled.");
		}

		const res = await fetch(`${HETZNER_API_BASE}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${creds.apiToken}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});

		const text = await res.text();
		const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		if (!res.ok) {
			const errObj = parsed.error as { message?: string } | undefined;
			throw new Error(
				`Hetzner API error (${res.status}): ${errObj?.message || text || res.statusText}`,
			);
		}
		return parsed as T;
	}

	async testConnection() {
		const start = Date.now();
		try {
			const creds = await getHetznerCredentials();
			if (!creds.apiToken) {
				return {
					success: false,
					message: "Hetzner API token is not configured.",
					latencyMs: Date.now() - start,
				};
			}
			const res = await fetch(`${HETZNER_API_BASE}/server_types?per_page=1`, {
				headers: { Authorization: `Bearer ${creds.apiToken}` },
			});
			if (!res.ok) {
				return {
					success: false,
					message: `Hetzner API returned HTTP ${res.status}`,
					latencyMs: Date.now() - start,
				};
			}
			return {
				success: true,
				message: "Connected to Hetzner Cloud API v1.",
				latencyMs: Date.now() - start,
			};
		} catch (err) {
			return {
				success: false,
				message: err instanceof Error ? err.message : "Hetzner connection failed",
				latencyMs: Date.now() - start,
			};
		}
	}

	async createInstance(input: CreateVpsInput): Promise<ProviderOperation> {
		const payload: Record<string, unknown> = {
			name: input.name,
			server_type: input.planCode,
			image: input.osImage,
			location: input.region || "nbg1",
			start_after_create: true,
			labels: {
				hatdot_idempotency: input.idempotencyKey.slice(0, 63),
			},
		};
		if (input.sshPublicKeys && input.sshPublicKeys.length > 0) {
			payload.ssh_keys = input.sshPublicKeys;
		}
		if (input.userDataCloudInit) {
			payload.user_data = input.userDataCloudInit;
		}

		const data = await this.request<{
			server: { id: number };
			action: { id: number; status: string };
			root_password?: string | null;
		}>("POST", "/servers", payload);

		return {
			supported: true,
			status: data.action.status === "success" ? "completed" : "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: String(data.server.id),
			rootPassword: data.root_password ?? undefined,
		};
	}

	async getInstance(providerId: string): Promise<ProviderInstance> {
		const data = await this.request<{
			server: {
				id: number;
				name: string;
				status: string;
				public_net?: {
					ipv4?: { ip?: string };
					ipv6?: { ip?: string };
				};
				datacenter?: { location?: { name?: string } };
				image?: { description?: string; name?: string };
				server_type?: { cores?: number; memory?: number; disk?: number };
			};
		}>("GET", `/servers/${encodeURIComponent(providerId)}`);

		const s = data.server;
		const mappedStatus: ProviderInstance["status"] =
			s.status === "running"
				? "running"
				: s.status === "off"
					? "stopped"
					: s.status === "initializing" || s.status === "starting"
						? "provisioning"
						: s.status === "rebuilding"
							? "rebuilding"
							: "unknown";

		return {
			providerId: String(s.id),
			name: s.name,
			status: mappedStatus,
			publicIpv4: s.public_net?.ipv4?.ip ?? null,
			publicIpv6: s.public_net?.ipv6?.ip ?? null,
			location: s.datacenter?.location?.name ?? null,
			osLabel: s.image?.description ?? s.image?.name ?? null,
			cpuCores: s.server_type?.cores,
			ramMb: s.server_type?.memory ? s.server_type.memory * 1024 : undefined,
			storageGb: s.server_type?.disk,
		};
	}

	async listInstances(): Promise<ProviderInstance[]> {
		const data = await this.request<{
			servers: Array<{
				id: number;
				name: string;
				status: string;
				public_net?: { ipv4?: { ip?: string }; ipv6?: { ip?: string } };
				datacenter?: { location?: { name?: string } };
			}>;
		}>("GET", "/servers?per_page=50");

		return (data.servers ?? []).map((s) => ({
			providerId: String(s.id),
			name: s.name,
			status:
				s.status === "running"
					? "running"
					: s.status === "off"
						? "stopped"
						: "unknown",
			publicIpv4: s.public_net?.ipv4?.ip ?? null,
			publicIpv6: s.public_net?.ipv6?.ip ?? null,
			location: s.datacenter?.location?.name ?? null,
		}));
	}

	async waitForOperation(
		operation: ProviderOperation,
		timeoutMs = 120000,
	): Promise<ProviderOperation> {
		if (!operation.providerActionId || operation.status === "completed") {
			return operation;
		}
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const res = await this.request<{
				action: { id: number; status: "running" | "success" | "error"; error?: { message?: string } };
			}>("GET", `/actions/${encodeURIComponent(operation.providerActionId)}`);

			if (res.action.status === "success") {
				return { ...operation, status: "completed" };
			}
			if (res.action.status === "error") {
				return {
					...operation,
					status: "failed",
					message: res.action.error?.message || "Hetzner action failed.",
				};
			}
			await new Promise((r) => setTimeout(r, 2500));
		}
		return {
			...operation,
			status: "failed",
			message: "Timed out waiting for Hetzner async action.",
		};
	}

	async rebootInstance(providerId: string): Promise<ProviderOperation> {
		const data = await this.request<{ action: { id: number } }>(
			"POST",
			`/servers/${encodeURIComponent(providerId)}/actions/reboot`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: providerId,
		};
	}

	async startInstance(providerId: string): Promise<ProviderOperation> {
		const data = await this.request<{ action: { id: number } }>(
			"POST",
			`/servers/${encodeURIComponent(providerId)}/actions/poweron`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: providerId,
		};
	}

	async stopInstance(providerId: string): Promise<ProviderOperation> {
		const data = await this.request<{ action: { id: number } }>(
			"POST",
			`/servers/${encodeURIComponent(providerId)}/actions/shutdown`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: providerId,
		};
	}

	async rebuildInstance(input: RebuildVpsInput): Promise<ProviderOperation> {
		const data = await this.request<{
			action: { id: number };
			root_password?: string | null;
		}>("POST", `/servers/${encodeURIComponent(input.providerId)}/actions/rebuild`, {
			image: input.osImage,
		});
		return {
			supported: true,
			status: "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: input.providerId,
			rootPassword: data.root_password ?? undefined,
		};
	}

	async deleteInstance(providerId: string): Promise<ProviderOperation> {
		const data = await this.request<{ action?: { id: number } }>(
			"DELETE",
			`/servers/${encodeURIComponent(providerId)}`,
		);
		return {
			supported: true,
			status: "completed",
			providerActionId: data.action ? String(data.action.id) : undefined,
			providerInstanceId: providerId,
		};
	}

	async resetPassword(providerId: string): Promise<ProviderOperation> {
		const data = await this.request<{
			action: { id: number };
			root_password?: string;
		}>(
			"POST",
			`/servers/${encodeURIComponent(providerId)}/actions/reset_password`,
		);
		return {
			supported: true,
			status: "in_progress",
			providerActionId: String(data.action.id),
			providerInstanceId: providerId,
			rootPassword: data.root_password,
		};
	}

	async getMetrics(providerId: string): Promise<ProviderMetrics> {
		const end = new Date().toISOString();
		const start = new Date(Date.now() - 5 * 60 * 1000).toISOString();
		const data = await this.request<{
			metrics?: {
				time_series?: Record<
					string,
					{ values?: Array<[number, string]> }
				>;
			};
		}>(
			"GET",
			`/servers/${encodeURIComponent(providerId)}/metrics?type=cpu,network&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
		);

		const cpuSeries = data.metrics?.time_series?.cpu?.values ?? [];
		const lastCpu = cpuSeries[cpuSeries.length - 1]?.[1];
		return {
			supported: true,
			cpuPercent: lastCpu ? Number(lastCpu) : undefined,
			collectedAt: end,
		};
	}
}

