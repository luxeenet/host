/**
 * Spaceship API Credentials & Settings Service — HatDot Domain Reseller
 *
 * Stores Spaceship API Key & Secret AES-256-GCM encrypted in `paas_platform_setting`
 * with environment variable fallback (`SPACESHIP_API_KEY`, `SPACESHIP_API_SECRET`).
 * Plaintext secrets are NEVER returned to any client or logged.
 */
import { decryptValue, encryptValue } from "../lib/encryption";
import { getPlatformSettingValue, setPlatformSettingValue } from "./cname-routing";

export const SPACESHIP_SETTING_KEYS = {
	ENABLED: "spaceship_reseller_enabled",
	API_KEY: "spaceship_api_key",
	API_SECRET: "spaceship_api_secret",
	BASE_URL: "spaceship_base_url",
} as const;

export const DEFAULT_SPACESHIP_BASE_URL = "https://spaceship.dev/api";

export interface SpaceshipResolvedCredentials {
	enabled: boolean;
	apiKey: string;
	apiSecret: string;
	baseUrl: string;
	source: "database" | "environment" | "none";
}

export interface SpaceshipSanitizedStatus {
	enabled: boolean;
	hasApiKey: boolean;
	hasApiSecret: boolean;
	maskedApiKey: string;
	maskedApiSecret: string;
	baseUrl: string;
	source: "database" | "environment" | "none";
}

export interface UpdateSpaceshipCredentialsInput {
	enabled?: boolean;
	apiKey?: string | null;
	apiSecret?: string | null;
	baseUrl?: string | null;
}

const maskCredential = (val?: string | null): string => {
	if (!val) return "";
	const trimmed = val.trim();
	if (trimmed.length <= 6) return "••••••••";
	return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
};

function safeDecrypt(stored: string | null): string {
	if (!stored) return "";
	try {
		return decryptValue(stored).trim();
	} catch {
		return "";
	}
}

export async function getSpaceshipResolvedCredentials(): Promise<SpaceshipResolvedCredentials> {
	const [dbEnabled, dbKeyEnc, dbSecretEnc, dbBaseUrl] = await Promise.all([
		getPlatformSettingValue(SPACESHIP_SETTING_KEYS.ENABLED, null),
		getPlatformSettingValue(SPACESHIP_SETTING_KEYS.API_KEY, null),
		getPlatformSettingValue(SPACESHIP_SETTING_KEYS.API_SECRET, null),
		getPlatformSettingValue(SPACESHIP_SETTING_KEYS.BASE_URL, null),
	]);

	const dbApiKey = safeDecrypt(dbKeyEnc);
	const dbApiSecret = safeDecrypt(dbSecretEnc);
	const envApiKey = process.env.SPACESHIP_API_KEY?.trim() || "";
	const envApiSecret = process.env.SPACESHIP_API_SECRET?.trim() || "";

	const apiKey = dbApiKey || envApiKey;
	const apiSecret = dbApiSecret || envApiSecret;
	const source: "database" | "environment" | "none" =
		dbApiKey && dbApiSecret
			? "database"
			: envApiKey && envApiSecret
				? "environment"
				: "none";

	const baseUrl = (
		dbBaseUrl?.trim() ||
		process.env.SPACESHIP_BASE_URL?.trim() ||
		DEFAULT_SPACESHIP_BASE_URL
	).replace(/\/+$/, "");

	const enabled =
		dbEnabled !== null
			? dbEnabled === "true"
			: Boolean(apiKey && apiSecret && process.env.SPACESHIP_ENABLED !== "false");

	return {
		enabled,
		apiKey,
		apiSecret,
		baseUrl,
		source,
	};
}

export async function getSpaceshipSanitizedStatus(): Promise<SpaceshipSanitizedStatus> {
	const creds = await getSpaceshipResolvedCredentials();
	return {
		enabled: creds.enabled,
		hasApiKey: Boolean(creds.apiKey),
		hasApiSecret: Boolean(creds.apiSecret),
		maskedApiKey: maskCredential(creds.apiKey),
		maskedApiSecret: maskCredential(creds.apiSecret),
		baseUrl: creds.baseUrl,
		source: creds.source,
	};
}

export async function updateSpaceshipCredentials(
	input: UpdateSpaceshipCredentialsInput,
): Promise<SpaceshipSanitizedStatus> {
	if (typeof input.enabled === "boolean") {
		await setPlatformSettingValue(
			SPACESHIP_SETTING_KEYS.ENABLED,
			input.enabled ? "true" : "false",
		);
	}
	if (input.apiKey !== undefined) {
		const trimmed = input.apiKey?.trim() || "";
		await setPlatformSettingValue(
			SPACESHIP_SETTING_KEYS.API_KEY,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	if (input.apiSecret !== undefined) {
		const trimmed = input.apiSecret?.trim() || "";
		await setPlatformSettingValue(
			SPACESHIP_SETTING_KEYS.API_SECRET,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	if (input.baseUrl !== undefined) {
		const trimmed = input.baseUrl?.trim() || "";
		await setPlatformSettingValue(
			SPACESHIP_SETTING_KEYS.BASE_URL,
			trimmed ? trimmed.replace(/\/+$/, "") : null,
		);
	}

	return getSpaceshipSanitizedStatus();
}

