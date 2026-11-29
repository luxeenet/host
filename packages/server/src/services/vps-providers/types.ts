/**
 * HatDot Multi-Provider VPS Adapter Interface & Capability Types
 *
 * All infrastructure suppliers (Spaceship Manual, Hetzner Cloud, Contabo, etc.)
 * implement `VpsProvider` so customer-facing services, orders, billing, and UI
 * remain 100% provider-independent.
 */

export type VpsProviderId = "manual" | "spaceship" | "hetzner" | "contabo";

export interface VpsProviderCapabilities {
	autoProvision: boolean;
	startInstance: boolean;
	stopInstance: boolean;
	rebootInstance: boolean;
	rebuildInstance: boolean;
	deleteInstance: boolean;
	getMetrics: boolean;
	resetPassword: boolean;
	sshKeyInjection: boolean;
	snapshots: boolean;
}

export interface CreateVpsInput {
	/** Unique idempotency key (e.g. order ID) to prevent duplicate server creation */
	idempotencyKey: string;
	name: string;
	planCode: string;
	region?: string;
	osImage: string;
	sshPublicKeys?: string[];
	rootPassword?: string;
	userDataCloudInit?: string;
}

export interface RebuildVpsInput {
	providerId: string;
	osImage: string;
	sshPublicKeys?: string[];
}

export interface ProviderOperation {
	supported: boolean;
	/** "completed" | "in_progress" | "failed" | "admin_assisted" | "unavailable" */
	status: "completed" | "in_progress" | "failed" | "admin_assisted" | "unavailable";
	providerActionId?: string;
	providerInstanceId?: string;
	rootPassword?: string;
	message?: string;
}

export interface ProviderInstance {
	providerId: string;
	name: string;
	status: "running" | "stopped" | "provisioning" | "rebuilding" | "unknown";
	publicIpv4?: string | null;
	publicIpv6?: string | null;
	location?: string | null;
	osLabel?: string | null;
	cpuCores?: number;
	ramMb?: number;
	storageGb?: number;
	raw?: Record<string, unknown>;
}

export interface ProviderMetrics {
	supported: boolean;
	cpuPercent?: number;
	networkInBytesPerSec?: number;
	networkOutBytesPerSec?: number;
	diskReadBytesPerSec?: number;
	diskWriteBytesPerSec?: number;
	collectedAt: string;
	message?: string;
}

export interface VpsProvider {
	readonly id: VpsProviderId;
	readonly displayName: string;
	readonly capabilities: VpsProviderCapabilities;

	testConnection(): Promise<{ success: boolean; message: string; latencyMs: number }>;

	createInstance(input: CreateVpsInput): Promise<ProviderOperation>;
	getInstance(providerId: string): Promise<ProviderInstance>;
	listInstances(): Promise<ProviderInstance[]>;

	waitForOperation(
		operation: ProviderOperation,
		timeoutMs?: number,
	): Promise<ProviderOperation>;

	rebootInstance(providerId: string): Promise<ProviderOperation>;
	startInstance(providerId: string): Promise<ProviderOperation>;
	stopInstance(providerId: string): Promise<ProviderOperation>;
	rebuildInstance(input: RebuildVpsInput): Promise<ProviderOperation>;
	deleteInstance(providerId: string): Promise<ProviderOperation>;
	resetPassword(providerId: string): Promise<ProviderOperation>;
	getMetrics(providerId: string): Promise<ProviderMetrics>;
}

