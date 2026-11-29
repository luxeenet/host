/**
 * Reseller.co.tz REST API v1 Client (https://reseller.co.tz/api/v1)
 *
 * Uses `X-API-KEY` header authentication and requires outbound server IP whitelisting.
 * Never logs API keys, Auth/EPP codes, or sensitive WHOIS data.
 */
import {
	getResellerCoTzResolvedCredentials,
	type ResellerCoTzResolvedCredentials,
} from "./reseller-co-tz-settings";

export interface ResellerCoTzContactPayload {
	name: string;
	organization: string;
	address1: string;
	city: string;
	state: string;
	postcode: string;
	country: string;
	phone: string;
	email: string;
}

export interface ResellerCoTzDomainRecord {
	id: number;
	domain_name: string;
	status: "active" | "expired" | "pending" | "pending_transfer" | "cancelled" | string;
	registry_status?: string;
	redemption_state?: string;
	in_redemption?: boolean;
	renewal_price?: number | null;
	redemption_price?: number | null;
	registration_date?: string | null;
	expiry_date?: string | null;
	lock_status?: boolean;
	privacy_status?: boolean;
	last_synced_at?: string | null;
}

export interface ResellerCoTzCheckResponse {
	domain_name: string;
	available: boolean;
	bookable: boolean;
	reserved: boolean;
	premium: boolean;
	price: {
		registration: number;
		renewal: number;
		transfer: number;
		premium_registration: number | null;
		premium_sellable: boolean;
	};
}

export interface ResellerCoTzDnsRecord {
	line?: number;
	id?: string | number;
	type: string;
	name: string;
	value: string;
	ttl?: number;
	priority?: number;
	weight?: number;
	port?: number;
	flag?: number;
	tag?: string;
	replace_existing?: boolean;
}

export class ResellerCoTzApiError extends Error {
	status: number;
	isTimeout: boolean;
	isIpWhitelistError: boolean;
	isUnsupportedAction: boolean;

	constructor(
		message: string,
		status: number,
		opts?: { isTimeout?: boolean },
	) {
		super(message);
		this.name = "ResellerCoTzApiError";
		this.status = status;
		this.isTimeout = Boolean(opts?.isTimeout);
		this.isIpWhitelistError = status === 403;
		this.isUnsupportedAction =
			status === 422 && /unsupported|not support|privacy/i.test(message);
	}
}

async function resolveCredsOrThrow(
	override?: ResellerCoTzResolvedCredentials,
): Promise<ResellerCoTzResolvedCredentials> {
	const creds = override ?? (await getResellerCoTzResolvedCredentials());
	if (!creds.enabled) {
		throw new ResellerCoTzApiError(
			"Reseller.co.tz integration is currently disabled.",
			503,
		);
	}
	if (!creds.apiKey) {
		throw new ResellerCoTzApiError(
			"Reseller.co.tz API key is not configured.",
			503,
		);
	}
	return creds;
}

async function resellerRequest<T>(
	method: "GET" | "POST" | "PUT" | "DELETE",
	path: string,
	options?: {
		body?: unknown;
		creds?: ResellerCoTzResolvedCredentials;
		timeoutMs?: number;
	},
): Promise<{ data: T; message: string; status: number }> {
	const creds = await resolveCredsOrThrow(options?.creds);
	const url = `${creds.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(),
		options?.timeoutMs ?? 25000,
	);

	try {
		const res = await fetch(url, {
			method,
			headers: {
				"X-API-KEY": creds.apiKey,
				Accept: "application/json",
				"Content-Type": "application/json",
			},
			body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
			signal: controller.signal,
		});

		const text = await res.text();
		let parsed: {
			success?: boolean;
			message?: string;
			data?: T;
			errors?: Record<string, string[]>;
		} = {};
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = { message: text };
			}
		}

		if (!res.ok || parsed.success === false) {
			const errorDetails = parsed.errors
				? Object.values(parsed.errors).flat().join(" ")
				: "";
			const msg =
				errorDetails ||
				parsed.message ||
				(res.status === 403
					? "Reseller.co.tz rejected the request (403): verify server IP whitelisting."
					: `Reseller.co.tz API error (${res.status})`);
			throw new ResellerCoTzApiError(msg, res.status);
		}

		return {
			data: parsed.data as T,
			message: parsed.message || "OK",
			status: res.status,
		};
	} catch (err) {
		if (err instanceof ResellerCoTzApiError) throw err;
		if (err instanceof Error && err.name === "AbortError") {
			throw new ResellerCoTzApiError(
				"Reseller.co.tz API request timed out.",
				504,
				{ isTimeout: true },
			);
		}
		throw new ResellerCoTzApiError(
			err instanceof Error ? err.message : "Reseller.co.tz network error",
			502,
		);
	} finally {
		clearTimeout(timer);
	}
}

export async function testResellerCoTzConnection(): Promise<{
	success: boolean;
	message: string;
	latencyMs: number;
	status?: number;
}> {
	const start = Date.now();
	try {
		const creds = await getResellerCoTzResolvedCredentials();
		if (!creds.apiKey) {
			return {
				success: false,
				message: "Reseller.co.tz API key is not configured.",
				latencyMs: Date.now() - start,
			};
		}
		const { status } = await resellerRequest<{
			domains: ResellerCoTzDomainRecord[];
		}>("GET", "/domains?per_page=1", {
			creds: { ...creds, enabled: true },
			timeoutMs: 12000,
		});
		return {
			success: true,
			status,
			message: "Connected to Reseller.co.tz API v1 (API key & IP whitelist verified).",
			latencyMs: Date.now() - start,
		};
	} catch (err) {
		return {
			success: false,
			status: err instanceof ResellerCoTzApiError ? err.status : undefined,
			message:
				err instanceof Error ? err.message : "Failed to connect to Reseller.co.tz",
			latencyMs: Date.now() - start,
		};
	}
}

export async function rctCheckAvailability(
	domainName: string,
): Promise<ResellerCoTzCheckResponse> {
	const { data } = await resellerRequest<ResellerCoTzCheckResponse>(
		"POST",
		"/domains/check",
		{ body: { domain_name: domainName } },
	);
	return data;
}

export async function rctListDomains(params?: {
	q?: string;
	status?: string;
	perPage?: number;
	page?: number;
}) {
	const qs = new URLSearchParams();
	if (params?.q) qs.set("q", params.q);
	if (params?.status) qs.set("status", params.status);
	qs.set("per_page", String(params?.perPage ?? 50));
	if (params?.page) qs.set("page", String(params.page));

	const { data } = await resellerRequest<{
		domains: ResellerCoTzDomainRecord[];
		pagination: { current_page: number; per_page: number; total: number; last_page: number };
	}>("GET", `/domains?${qs.toString()}`);
	return data;
}

export async function rctGetDomain(
	domain: string,
): Promise<ResellerCoTzDomainRecord> {
	const { data } = await resellerRequest<{ domain: ResellerCoTzDomainRecord }>(
		"GET",
		`/domains/${encodeURIComponent(domain)}`,
	);
	return data.domain;
}

export async function rctRegisterDomain(payload: {
	domain_name: string;
	period: number;
	nameservers: string[];
	registrant: ResellerCoTzContactPayload;
	admin?: ResellerCoTzContactPayload;
	same_contact?: boolean;
	provision_dns?: boolean;
}) {
	const { data } = await resellerRequest<{
		domain: ResellerCoTzDomainRecord;
		amount_charged?: number;
	}>("POST", "/domains/register", {
		body: payload,
		timeoutMs: 45000,
	});
	return data;
}

export async function rctRenewDomain(domain: string, period: number) {
	const { data } = await resellerRequest<{ domain: ResellerCoTzDomainRecord }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/renew`,
		{ body: { period }, timeoutMs: 45000 },
	);
	return data.domain;
}

export async function rctSyncDomain(
	domain: string,
): Promise<ResellerCoTzDomainRecord> {
	const { data } = await resellerRequest<{ domain: ResellerCoTzDomainRecord }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/sync`,
	);
	return data.domain;
}

export async function rctTransferDomain(
	domain: string,
	payload: {
		auth_code: string;
		registrant?: ResellerCoTzContactPayload;
		admin?: ResellerCoTzContactPayload;
	},
): Promise<ResellerCoTzDomainRecord> {
	const { data } = await resellerRequest<{ domain: ResellerCoTzDomainRecord }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/transfer`,
		{ body: payload, timeoutMs: 45000 },
	);
	return data.domain;
}

export async function rctGetWhois(domain: string) {
	const { data } = await resellerRequest<{
		registrant: ResellerCoTzContactPayload;
		admin: ResellerCoTzContactPayload;
	}>("GET", `/domains/${encodeURIComponent(domain)}/whois`);
	return data;
}

export async function rctUpdateWhois(
	domain: string,
	payload: {
		registrant: ResellerCoTzContactPayload;
		admin?: ResellerCoTzContactPayload;
		same_contact?: boolean;
	},
) {
	const { data } = await resellerRequest<{
		registrant: ResellerCoTzContactPayload;
		admin: ResellerCoTzContactPayload;
	}>("POST", `/domains/${encodeURIComponent(domain)}/whois`, { body: payload });
	return data;
}

export async function rctGetNameservers(domain: string): Promise<string[]> {
	const { data } = await resellerRequest<{ nameservers: string[] }>(
		"GET",
		`/domains/${encodeURIComponent(domain)}/nameservers`,
	);
	return data.nameservers ?? [];
}

export async function rctUpdateNameservers(
	domain: string,
	nameservers: string[],
	provisionDns = false,
): Promise<string[]> {
	const { data } = await resellerRequest<{ nameservers: string[] }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/nameservers`,
		{
			body: {
				nameservers,
				...(provisionDns ? { provision_dns: true } : {}),
			},
		},
	);
	return data.nameservers ?? [];
}

export async function rctProvisionDns(domain: string) {
	const { data } = await resellerRequest<{
		dns_service: { id: number; status: string; zone: string };
	}>("POST", `/domains/${encodeURIComponent(domain)}/dns/provision`);
	return data;
}

export async function rctGetDnsRecords(domain: string) {
	const { data } = await resellerRequest<{
		dns_service?: { id: number; status: string; zone: string };
		records?: ResellerCoTzDnsRecord[];
	}>("GET", `/domains/${encodeURIComponent(domain)}/dns`);
	return data;
}

export async function rctCreateDnsRecord(
	domain: string,
	record: ResellerCoTzDnsRecord,
) {
	const { data } = await resellerRequest<{ records: ResellerCoTzDnsRecord[] }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/dns/records`,
		{ body: { ...record, replace_existing: record.replace_existing ?? true } },
	);
	return data.records ?? [];
}

export async function rctUpdateDnsRecord(
	domain: string,
	recordKey: string | number,
	record: ResellerCoTzDnsRecord,
) {
	const { data } = await resellerRequest<{ records: ResellerCoTzDnsRecord[] }>(
		"PUT",
		`/domains/${encodeURIComponent(domain)}/dns/records/${encodeURIComponent(String(recordKey))}`,
		{ body: record },
	);
	return data.records ?? [];
}

export async function rctDeleteDnsRecord(
	domain: string,
	recordKey: string | number,
) {
	await resellerRequest<unknown>(
		"DELETE",
		`/domains/${encodeURIComponent(domain)}/dns/records/${encodeURIComponent(String(recordKey))}`,
	);
}

export async function rctGetLock(domain: string): Promise<boolean> {
	const { data } = await resellerRequest<{ locked: boolean }>(
		"GET",
		`/domains/${encodeURIComponent(domain)}/lock`,
	);
	return Boolean(data.locked);
}

export async function rctSetLock(domain: string, locked: boolean): Promise<boolean> {
	const { data } = await resellerRequest<{ locked: boolean }>(
		"PUT",
		`/domains/${encodeURIComponent(domain)}/lock`,
		{ body: { locked } },
	);
	return Boolean(data.locked);
}

export async function rctGetPrivacy(domain: string): Promise<boolean> {
	const { data } = await resellerRequest<{ enabled: boolean }>(
		"GET",
		`/domains/${encodeURIComponent(domain)}/privacy`,
	);
	return Boolean(data.enabled);
}

export async function rctSetPrivacy(domain: string, enabled: boolean): Promise<boolean> {
	const { data } = await resellerRequest<{ enabled: boolean }>(
		"PUT",
		`/domains/${encodeURIComponent(domain)}/privacy`,
		{ body: { enabled } },
	);
	return Boolean(data.enabled);
}

export async function rctRequestEppCode(domain: string): Promise<string> {
	const { data } = await resellerRequest<{ epp_code: string }>(
		"POST",
		`/domains/${encodeURIComponent(domain)}/epp-code`,
	);
	return data.epp_code;
}

export async function rctSetEppCode(domain: string, eppCode: string): Promise<void> {
	await resellerRequest<unknown>(
		"PUT",
		`/domains/${encodeURIComponent(domain)}/epp-code`,
		{ body: { epp_code: eppCode } },
	);
}

