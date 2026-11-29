import type {
	CreateVpsInput,
	ProviderInstance,
	ProviderMetrics,
	ProviderOperation,
	RebuildVpsInput,
	VpsProvider,
	VpsProviderCapabilities,
} from "./types";

/**
 * Manual / Spaceship VPS Adapter
 *
 * Used for manually provisioned servers (e.g. Spaceship VPS).
 * All automated hypervisor operations report `supported: false` and `admin_assisted`
 * so HatDot cleanly queues requests for an operator without pretending automation exists.
 */
export class ManualVpsProvider implements VpsProvider {
	readonly id = "manual" as const;
	readonly displayName = "Manual / Spaceship Provisioning";
	readonly capabilities: VpsProviderCapabilities = {
		autoProvision: false,
		startInstance: false,
		stopInstance: false,
		rebootInstance: false,
		rebuildInstance: false,
		deleteInstance: false,
		getMetrics: false,
		resetPassword: false,
		sshKeyInjection: false,
		snapshots: false,
	};

	async testConnection() {
		return {
			success: true,
			message: "Manual provisioning adapter is always ready.",
			latencyMs: 0,
		};
	}

	async createInstance(_input: CreateVpsInput): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message:
				"Manual provider selected; order queued for administrator provisioning.",
		};
	}

	async getInstance(providerId: string): Promise<ProviderInstance> {
		return {
			providerId,
			name: providerId,
			status: "unknown",
		};
	}

	async listInstances(): Promise<ProviderInstance[]> {
		return [];
	}

	async waitForOperation(operation: ProviderOperation): Promise<ProviderOperation> {
		return operation;
	}

	async rebootInstance(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "Reboot queued for HatDot administrator.",
		};
	}

	async startInstance(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "Power-on queued for HatDot administrator.",
		};
	}

	async stopInstance(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "Shutdown queued for HatDot administrator.",
		};
	}

	async rebuildInstance(_input: RebuildVpsInput): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "OS reinstall queued for HatDot administrator.",
		};
	}

	async deleteInstance(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "Decommissioning queued for HatDot administrator.",
		};
	}

	async resetPassword(): Promise<ProviderOperation> {
		return {
			supported: false,
			status: "admin_assisted",
			message: "Credential rotation queued for HatDot administrator.",
		};
	}

	async getMetrics(): Promise<ProviderMetrics> {
		return {
			supported: false,
			collectedAt: new Date().toISOString(),
			message: "Live hypervisor metrics are unavailable for manual servers.",
		};
	}
}

