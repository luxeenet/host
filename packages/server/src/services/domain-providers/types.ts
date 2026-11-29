/**
 * HatDot Provider-Independent Domain Registrar Interface
 *
 * Allows multiple registrars (Spaceship, Reseller.co.tz, etc.) to share one
 * unified domain ordering, billing, lifecycle, and customer management system
 * while respecting each provider's actual capabilities and constraints.
 */

export type DomainRegistrarId = "spaceship" | "reseller_co_tz";

export interface DomainRegistrarCapabilities {
	supportsAvailabilityCheck: boolean;
	supportsRegistration: boolean;
	supportsRenewal: boolean;
	supportsTransfer: boolean;
	supportsSync: boolean;
	supportsNameservers: boolean;
	supportsChildNameservers: boolean;
	supportsDns: boolean;
	/** True if DNS management must be explicitly provisioned/enabled before editing records */
	supportsDnsProvisioningToggle: boolean;
	supportsWhoisRead: boolean;
	supportsWhoisUpdate: boolean;
	supportsTransferLock: boolean;
	supportsPrivacy: boolean;
	supportsEppCodeRead: boolean;
	supportsEppCodeSet: boolean;
	supportsAutoRenewToggle: boolean;
}

export interface RegistrarAvailabilityQuote {
	domain: string;
	available: boolean;
	bookable: boolean;
	reserved: boolean;
	isPremium: boolean;
	resultCode: string;
	wholesaleCurrency: "USD" | "TZS";
	registerPrice: number | null;
	renewPrice: number | null;
	transferPrice: number | null;
}

export interface RegistrarContactInput {
	firstName: string;
	lastName: string;
	organizationName?: string | null;
	email: string;
	address1: string;
	address2?: string | null;
	city: string;
	country: string;
	stateProvince?: string | null;
	postalCode?: string | null;
	phone: string;
	spaceshipContactId?: string | null;
}

export interface RegistrarOrderResult {
	status: "active" | "pending" | "failed";
	providerDomainId?: string | null;
	providerOrderId?: string | null;
	asyncOperationId?: string | null;
	amountCharged?: number | null;
	failureReason?: string | null;
	rawSafeMetadata?: Record<string, unknown>;
}

export interface RegistrarDomainInfo {
	domainName: string;
	unicodeName?: string | null;
	providerDomainId?: string | null;
	status: "active" | "registering" | "expired" | "transferring" | "suspended";
	autoRenew: boolean;
	privacyEnabled: boolean;
	transferLocked: boolean;
	nameserverProvider: "basic" | "custom";
	nameservers: string[];
	registrationDate?: Date | null;
	expirationDate?: Date | null;
	renewalPrice?: number | null;
	inRedemption?: boolean;
	redemptionPrice?: number | null;
}

export interface RegistrarDnsRecord {
	id?: string;
	line?: number;
	type: string;
	name: string;
	value: string;
	ttl: number;
	priority?: number;
	weight?: number;
	port?: number;
	flag?: number;
	tag?: string;
}

export interface DomainRegistrarProvider {
	readonly id: DomainRegistrarId;
	readonly displayName: string;
	readonly supportedTldsHint: string[];
	readonly capabilities: DomainRegistrarCapabilities;

	getCapabilitiesForDomain(domainName: string): DomainRegistrarCapabilities;

	testConnection(): Promise<{
		success: boolean;
		message: string;
		latencyMs: number;
		status?: number;
	}>;

	checkAvailabilityAndQuote(
		domainName: string,
		years: number,
	): Promise<RegistrarAvailabilityQuote>;

	registerDomain(params: {
		domainName: string;
		years: number;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
		nameservers?: string[];
		idempotencyKey: string;
	}): Promise<RegistrarOrderResult>;

	renewDomain(params: {
		domainName: string;
		years: number;
		idempotencyKey: string;
	}): Promise<RegistrarOrderResult>;

	transferDomain(params: {
		domainName: string;
		authCode: string;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
		idempotencyKey: string;
	}): Promise<RegistrarOrderResult>;

	getDomainInfo(domainName: string): Promise<RegistrarDomainInfo>;
	syncDomain(domainName: string): Promise<RegistrarDomainInfo>;
	listOwnedDomains?(): Promise<RegistrarDomainInfo[]>;

	updateNameservers(
		domainName: string,
		payload: { provider: "basic" | "custom"; hosts?: string[] },
	): Promise<void>;

	updateAutorenew?(domainName: string, isEnabled: boolean): Promise<void>;
	updatePrivacy?(domainName: string, enabled: boolean): Promise<void>;
	updateTransferLock?(domainName: string, isLocked: boolean): Promise<void>;
	getEppCode?(domainName: string): Promise<{ authCode: string; expires?: string }>;
	setEppCode?(domainName: string, eppCode: string): Promise<void>;

	getWhois?(domainName: string): Promise<{
		registrant: Record<string, unknown>;
		admin: Record<string, unknown>;
	}>;
	updateWhois?(
		domainName: string,
		contact: RegistrarContactInput,
	): Promise<void>;

	provisionDns?(domainName: string): Promise<void>;
	listDnsRecords(domainName: string): Promise<{
		dnsActive: boolean;
		items: RegistrarDnsRecord[];
	}>;
	saveDnsRecord(
		domainName: string,
		record: RegistrarDnsRecord,
	): Promise<void>;
	deleteDnsRecord(
		domainName: string,
		record: RegistrarDnsRecord,
	): Promise<void>;
}

