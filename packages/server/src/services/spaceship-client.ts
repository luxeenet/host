/**
 * Spaceship External API Client (OpenAPI 3.0.0)
 *
 * Implements authenticated requests to https://spaceship.dev/api/v1 using
 * X-API-Key and X-API-Secret headers. Never logs credentials or EPP auth codes.
 */
import {
	getSpaceshipResolvedCredentials,
	type SpaceshipResolvedCredentials,
} from "./spaceship-settings";

export type DomainAvailabilityResult =
	| "available"
	| "taken"
	| "invalidDomainName"
	| "tldNotSupported"
	| "unexpectedError";

export interface DomainAvailabilityItem {
	domain: string;
	result: DomainAvailabilityResult;
	premiumPricing?: Array<{
		operation: string;
		price: string;
		currency: string;
	}>;
}

export interface SpaceshipPriceEntry {
	period: {
		value: number;
		unit: string;
	};
	priceInDefaultCurrency: {
		finalPrice: { amount: string; currency: string };
		regularPrice: { amount: string; currency: string };
	};
}

export interface SpaceshipDomainPricingResponse {
	domain: string;
	priceClass?: "standard" | "premium";
	prices: {
		register?: SpaceshipPriceEntry[];
		renew?: SpaceshipPriceEntry[];
		transfer?: SpaceshipPriceEntry[];
	};
}

export interface SpaceshipContactPayload {
	firstName: string;
	lastName: string;
	organization?: string;
	email: string;
	address1: string;
	address2?: string;
	city: string;
	country: string;
	stateProvince?: string;
	postalCode?: string;
	phone: string;
	phoneExt?: string;
	fax?: string;
	faxExt?: string;
	taxNumber?: string;
}

export interface SpaceshipDomainInfo {
	name: string;
	unicodeName?: string;
	isPremium?: boolean;
	autoRenew: boolean;
	registrationDate?: string;
	expirationDate?: string;
	lifecycleStatus?: string;
	verificationStatus?: string;
	eppStatuses?: string[];
	suspensions?: Array<{ reasonCode: string }>;
	privacyProtection?: {
		contactForm?: boolean;
		level: "public" | "high";
	};
	nameservers?: {
		provider: "basic" | "custom";
		hosts: string[];
	};
	contacts?: {
		registrant?: string;
		admin?: string;
		tech?: string;
		billing?: string;
		attributes?: string[];
	};
}

export interface SpaceshipAsyncOperationResponse {
	status: "pending" | "failed" | "success";
	type?: string;
	details?: Record<string, unknown>;
	createdAt?: string;
	modifiedAt?: string;
}

export interface SpaceshipDnsRecordItem {
	type: "A" | "AAAA" | "ALIAS" | "CAA" | "CNAME" | "HTTPS" | "MX" | "NS" | "PTR" | "SRV" | "SVCB" | "TLSA" | "TXT";
	name: string;
	ttl?: number;
	address?: string;
	cname?: string;
	aliasName?: string;
	exchange?: string;
	preference?: number;
	nameserver?: string;
	pointer?: string;
	value?: string;
	flag?: number;
	tag?: string;
	service?: string;
	protocol?: string;
	port?: number;
	priority?: number;
	weight?: number;
	target?: string;
	svcPriority?: number;
	targetName?: string;
	svcParams?: string;
}

export class SpaceshipApiError extends Error {
	status: number;
	detail?: string;

	constructor(message: string, status: number, detail?: string) {
		super(message);
		this.name = "SpaceshipApiError";
		this.status = status;
		this.detail = detail;
	}
}

async function resolveCredsOrThrow(
	override?: SpaceshipResolvedCredentials,
): Promise<SpaceshipResolvedCredentials> {
	const creds = override ?? (await getSpaceshipResolvedCredentials());
	if (!creds.enabled) {
		throw new SpaceshipApiError(
			"Spaceship domain reseller integration is disabled.",
			503,
		);
	}
	if (!creds.apiKey || !creds.apiSecret) {
		throw new SpaceshipApiError(
			"Spaceship API credentials are not configured.",
			503,
		);
	}
	return creds;
}

async function spaceshipRequest<T>(
	method: "GET" | "POST" | "PUT" | "DELETE",
	path: string,
	options?: {
		body?: unknown;
		creds?: SpaceshipResolvedCredentials;
		timeoutMs?: number;
	},
): Promise<{ data: T; headers: Headers; status: number }> {
	const creds = await resolveCredsOrThrow(options?.creds);
	const url = `${creds.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? 20000);

	try {
		const res = await fetch(url, {
			method,
			headers: {
				"X-API-Key": creds.apiKey,
				"X-API-Secret": creds.apiSecret,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
			signal: controller.signal,
		});

		const text = await res.text();
		let parsed: unknown = null;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}

		if (!res.ok) {
			const detail =
				typeof parsed === "object" && parsed !== null && "detail" in parsed
					? String((parsed as Record<string, unknown>).detail)
					: typeof parsed === "string"
						? parsed
						: `HTTP ${res.status}`;
			throw new SpaceshipApiError(
				`Spaceship API request failed (${res.status}): ${detail}`,
				res.status,
				detail,
			);
		}

		return {
			data: parsed as T,
			headers: res.headers,
			status: res.status,
		};
	} finally {
		clearTimeout(timeout);
	}
}

export async function testSpaceshipApiConnection(): Promise<{
	success: boolean;
	message: string;
	latencyMs: number;
	status?: number;
}> {
	const start = Date.now();
	try {
		const creds = await getSpaceshipResolvedCredentials();
		if (!creds.apiKey || !creds.apiSecret) {
			return {
				success: false,
				message: "Spaceship API Key and Secret are not configured.",
				latencyMs: Date.now() - start,
			};
		}
		const { data, status } = await spaceshipRequest<DomainAvailabilityItem>(
			"GET",
			"/v1/domains/example.com/available",
			{
				creds: { ...creds, enabled: true },
				timeoutMs: 12000,
			},
		);
		return {
			success: true,
			status,
			message: `Connected to Spaceship API (${data.domain}: ${data.result})`,
			latencyMs: Date.now() - start,
		};
	} catch (error) {
		return {
			success: false,
			status: error instanceof SpaceshipApiError ? error.status : undefined,
			message:
				error instanceof Error
					? error.message
					: "Failed to connect to Spaceship API",
			latencyMs: Date.now() - start,
		};
	}
}

export async function checkDomainAvailability(
	domain: string,
): Promise<DomainAvailabilityItem> {
	const { data } = await spaceshipRequest<DomainAvailabilityItem>(
		"GET",
		`/v1/domains/${encodeURIComponent(domain)}/available`,
	);
	return data;
}

export async function checkDomainsAvailability(
	domains: string[],
): Promise<{ domains: DomainAvailabilityItem[] }> {
	const { data } = await spaceshipRequest<{ domains: DomainAvailabilityItem[] }>(
		"POST",
		"/v1/domains/available",
		{ body: { domains } },
	);
	return data;
}

export async function getDomainPricing(
	domain: string,
): Promise<SpaceshipDomainPricingResponse> {
	const { data } = await spaceshipRequest<SpaceshipDomainPricingResponse>(
		"GET",
		`/v1/domains/${encodeURIComponent(domain)}/pricing`,
	);
	return data;
}

export async function createSpaceshipContact(
	contact: SpaceshipContactPayload,
): Promise<{ contactId: string }> {
	const { data } = await spaceshipRequest<{ contactId: string }>(
		"PUT",
		"/v1/contacts",
		{ body: contact },
	);
	return data;
}

export async function registerSpaceshipDomain(
	domain: string,
	payload: {
		autoRenew: boolean;
		years: number;
		privacyProtection: { level: "high" | "public"; userConsent: true };
		contacts: {
			registrant: string;
			admin?: string;
			tech?: string;
			billing?: string;
		};
	},
): Promise<{ asyncOperationId: string | null }> {
	const { headers } = await spaceshipRequest<unknown>(
		"POST",
		`/v1/domains/${encodeURIComponent(domain)}`,
		{ body: payload },
	);
	return {
		asyncOperationId: headers.get("spaceship-async-operationid"),
	};
}

export async function renewSpaceshipDomain(
	domain: string,
	payload: {
		years: number;
		currentExpirationDate: string;
	},
): Promise<{ asyncOperationId: string | null }> {
	const { headers } = await spaceshipRequest<unknown>(
		"POST",
		`/v1/domains/${encodeURIComponent(domain)}/renew`,
		{ body: payload },
	);
	return {
		asyncOperationId: headers.get("spaceship-async-operationid"),
	};
}

export async function transferSpaceshipDomain(
	domain: string,
	payload: {
		autoRenew: boolean;
		privacyProtection: { level: "high" | "public"; userConsent: true };
		contacts: {
			registrant: string;
			admin?: string;
			tech?: string;
			billing?: string;
		};
		authCode?: string;
	},
): Promise<{ asyncOperationId: string | null }> {
	const { headers } = await spaceshipRequest<unknown>(
		"POST",
		`/v1/domains/${encodeURIComponent(domain)}/transfer`,
		{ body: payload },
	);
	return {
		asyncOperationId: headers.get("spaceship-async-operationid"),
	};
}

export async function getSpaceshipAsyncOperation(
	operationId: string,
): Promise<SpaceshipAsyncOperationResponse> {
	const { data } = await spaceshipRequest<SpaceshipAsyncOperationResponse>(
		"GET",
		`/v1/async-operations/${encodeURIComponent(operationId)}`,
	);
	return data;
}

export async function getSpaceshipDomainInfo(
	domain: string,
): Promise<SpaceshipDomainInfo> {
	const { data } = await spaceshipRequest<SpaceshipDomainInfo>(
		"GET",
		`/v1/domains/${encodeURIComponent(domain)}`,
	);
	return data;
}

export async function updateSpaceshipNameservers(
	domain: string,
	payload: { provider: "basic" | "custom"; hosts?: string[] },
): Promise<void> {
	await spaceshipRequest<unknown>(
		"PUT",
		`/v1/domains/${encodeURIComponent(domain)}/nameservers`,
		{ body: payload },
	);
}

export async function updateSpaceshipAutorenew(
	domain: string,
	isEnabled: boolean,
): Promise<void> {
	await spaceshipRequest<unknown>(
		"PUT",
		`/v1/domains/${encodeURIComponent(domain)}/autorenew`,
		{ body: { isEnabled } },
	);
}

export async function updateSpaceshipPrivacy(
	domain: string,
	privacyLevel: "high" | "public",
): Promise<void> {
	await spaceshipRequest<unknown>(
		"PUT",
		`/v1/domains/${encodeURIComponent(domain)}/privacy/preference`,
		{ body: { privacyLevel, userConsent: true } },
	);
}

export async function updateSpaceshipTransferLock(
	domain: string,
	isLocked: boolean,
): Promise<void> {
	await spaceshipRequest<unknown>(
		"PUT",
		`/v1/domains/${encodeURIComponent(domain)}/transfer/lock`,
		{ body: { isLocked } },
	);
}

export async function getSpaceshipTransferAuthCode(
	domain: string,
): Promise<{ authCode: string; expires?: string }> {
	const { data } = await spaceshipRequest<{ authCode: string; expires?: string }>(
		"GET",
		`/v1/domains/${encodeURIComponent(domain)}/transfer/auth-code`,
	);
	return data;
}

export async function listSpaceshipDnsRecords(
	domain: string,
	take = 100,
	skip = 0,
): Promise<{ items: SpaceshipDnsRecordItem[]; total: number }> {
	const { data } = await spaceshipRequest<{
		items: SpaceshipDnsRecordItem[];
		total: number;
	}>(
		"GET",
		`/v1/dns/records/${encodeURIComponent(domain)}?take=${take}&skip=${skip}`,
	);
	return data;
}

export async function saveSpaceshipDnsRecords(
	domain: string,
	items: SpaceshipDnsRecordItem[],
	force = false,
): Promise<void> {
	await spaceshipRequest<unknown>(
		"PUT",
		`/v1/dns/records/${encodeURIComponent(domain)}`,
		{ body: { force, items } },
	);
}

export async function deleteSpaceshipDnsRecords(
	domain: string,
	items: Array<Record<string, unknown>>,
): Promise<void> {
	await spaceshipRequest<unknown>(
		"DELETE",
		`/v1/dns/records/${encodeURIComponent(domain)}`,
		{ body: items },
	);
}

