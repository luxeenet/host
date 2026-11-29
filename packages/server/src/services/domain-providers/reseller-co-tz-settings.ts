/**
 * Reseller.co.tz Credentials, Settings & Default Provider Routing Service
 *
 * Stores Reseller.co.tz API Key (`X-API-KEY`) AES-256-GCM encrypted in
 * `paas_platform_setting` with environment variable fallbacks.
 * Plaintext API keys are NEVER returned to clients or logged.
 */
import { decryptValue, encryptValue } from "../../lib/encryption";
import { getPlatformSettingValue, setPlatformSettingValue } from "../cname-routing";
import type { DomainRegistrarId } from "./types";

export const RESELLER_CO_TZ_SETTING_KEYS = {
	ENABLED: "reseller_co_tz_enabled",
	API_KEY: "reseller_co_tz_api_key",
	BASE_URL: "reseller_co_tz_base_url",
	DEFAULT_NS1: "reseller_co_tz_default_ns1",
	DEFAULT_NS2: "reseller_co_tz_default_ns2",
	DEFAULT_DOMAIN_PROVIDER: "domain_default_provider",
} as const;

export const DEFAULT_RESELLER_CO_TZ_BASE_URL = "https://reseller.co.tz/api/v1";
export const DEFAULT_RESELLER_CO_TZ_NS1 = "ns1.reseller.co.tz";
export const DEFAULT_RESELLER_CO_TZ_NS2 = "ns2.reseller.co.tz";

export interface ResellerCoTzResolvedCredentials {
	enabled: boolean;
	apiKey: string;
	baseUrl: string;
	defaultNameservers: [string, string];
	source: "database" | "environment" | "none";
}

export interface ResellerCoTzSanitizedStatus {
	enabled: boolean;
	hasApiKey: boolean;
	maskedApiKey: string;
	baseUrl: string;
	defaultNs1: string;
	defaultNs2: string;
	source: "database" | "environment" | "none";
}

function safeDecrypt(stored: string | null): string {
	if (!stored) return "";
	try {
		return decryptValue(stored).trim();
	} catch {
		return "";
	}
}

function maskKey(val?: string | null): string {
	if (!val) return "";
	const trimmed = val.trim();
	if (trimmed.length <= 6) return "••••••••";
	return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
}

export async function getResellerCoTzResolvedCredentials(): Promise<ResellerCoTzResolvedCredentials> {
	const [dbEnabled, dbKeyEnc, dbBaseUrl, dbNs1, dbNs2] = await Promise.all([
		getPlatformSettingValue(RESELLER_CO_TZ_SETTING_KEYS.ENABLED, null),
		getPlatformSettingValue(RESELLER_CO_TZ_SETTING_KEYS.API_KEY, null),
		getPlatformSettingValue(RESELLER_CO_TZ_SETTING_KEYS.BASE_URL, null),
		getPlatformSettingValue(RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_NS1, null),
		getPlatformSettingValue(RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_NS2, null),
	]);

	const dbApiKey = safeDecrypt(dbKeyEnc);
	const envApiKey = process.env.RESELLER_CO_TZ_API_KEY?.trim() || "";
	const apiKey = dbApiKey || envApiKey;

	const source: "database" | "environment" | "none" = dbApiKey
		? "database"
		: envApiKey
			? "environment"
			: "none";

	const baseUrl = (
		dbBaseUrl?.trim() ||
		process.env.RESELLER_CO_TZ_BASE_URL?.trim() ||
		DEFAULT_RESELLER_CO_TZ_BASE_URL
	).replace(/\/+$/, "");

	const enabled =
		dbEnabled !== null
			? dbEnabled === "true"
			: Boolean(apiKey && process.env.RESELLER_CO_TZ_ENABLED !== "false");

	const ns1 =
		dbNs1?.trim() ||
		process.env.RESELLER_CO_TZ_DEFAULT_NS1?.trim() ||
		DEFAULT_RESELLER_CO_TZ_NS1;
	const ns2 =
		dbNs2?.trim() ||
		process.env.RESELLER_CO_TZ_DEFAULT_NS2?.trim() ||
		DEFAULT_RESELLER_CO_TZ_NS2;

	return {
		enabled,
		apiKey,
		baseUrl,
		defaultNameservers: [ns1, ns2],
		source,
	};
}

export async function getResellerCoTzSanitizedStatus(): Promise<ResellerCoTzSanitizedStatus> {
	const creds = await getResellerCoTzResolvedCredentials();
	return {
		enabled: creds.enabled,
		hasApiKey: Boolean(creds.apiKey),
		maskedApiKey: maskKey(creds.apiKey),
		baseUrl: creds.baseUrl,
		defaultNs1: creds.defaultNameservers[0],
		defaultNs2: creds.defaultNameservers[1],
		source: creds.source,
	};
}

export async function updateResellerCoTzCredentials(input: {
	enabled?: boolean;
	apiKey?: string | null;
	baseUrl?: string | null;
	defaultNs1?: string | null;
	defaultNs2?: string | null;
}): Promise<ResellerCoTzSanitizedStatus> {
	if (typeof input.enabled === "boolean") {
		await setPlatformSettingValue(
			RESELLER_CO_TZ_SETTING_KEYS.ENABLED,
			input.enabled ? "true" : "false",
		);
	}
	if (input.apiKey !== undefined) {
		const trimmed = input.apiKey?.trim() || "";
		await setPlatformSettingValue(
			RESELLER_CO_TZ_SETTING_KEYS.API_KEY,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	if (input.baseUrl !== undefined) {
		const trimmed = input.baseUrl?.trim() || "";
		await setPlatformSettingValue(
			RESELLER_CO_TZ_SETTING_KEYS.BASE_URL,
			trimmed ? trimmed.replace(/\/+$/, "") : null,
		);
	}
	if (input.defaultNs1 !== undefined) {
		await setPlatformSettingValue(
			RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_NS1,
			input.defaultNs1?.trim() || null,
		);
	}
	if (input.defaultNs2 !== undefined) {
		await setPlatformSettingValue(
			RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_NS2,
			input.defaultNs2?.trim() || null,
		);
	}
	return getResellerCoTzSanitizedStatus();
}

export async function getDefaultDomainProviderSetting(): Promise<DomainRegistrarId> {
	const raw = await getPlatformSettingValue(
		RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_DOMAIN_PROVIDER,
		null,
	);
	return raw === "reseller_co_tz" ? "reseller_co_tz" : "spaceship";
}

export async function setDefaultDomainProviderSetting(
	provider: DomainRegistrarId,
): Promise<DomainRegistrarId> {
	await setPlatformSettingValue(
		RESELLER_CO_TZ_SETTING_KEYS.DEFAULT_DOMAIN_PROVIDER,
		provider,
	);
	return provider;
}

/**
 * Resolves the server's outbound public IPv4 (best-effort) so admins know which
 * IP address to whitelist in the Reseller.co.tz portal.
 */
export async function getServerOutboundIpHint(): Promise<string | null> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 3500);
		const res = await fetch("https://api.ipify.org?format=json", {
			signal: controller.signal,
		});
		clearTimeout(timer);
		if (!res.ok) return null;
		const data = (await res.json()) as { ip?: string };
		return data.ip ?? null;
	} catch {
		return null;
	}
}

