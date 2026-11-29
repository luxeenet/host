/**
 * Encrypted VPS Provider Credentials Service
 *
 * Stores Hetzner Cloud & Contabo API credentials AES-256-GCM encrypted in
 * `paas_platform_setting` with environment variable fallbacks.
 * Plaintext tokens/secrets are NEVER returned to clients or logged.
 */
import { decryptValue, encryptValue } from "../../lib/encryption";
import { getPlatformSettingValue, setPlatformSettingValue } from "../cname-routing";

export const VPS_PROVIDER_SETTING_KEYS = {
	HETZNER_ENABLED: "vps_provider_hetzner_enabled",
	HETZNER_API_TOKEN: "vps_provider_hetzner_api_token",
	CONTABO_ENABLED: "vps_provider_contabo_enabled",
	CONTABO_CLIENT_ID: "vps_provider_contabo_client_id",
	CONTABO_CLIENT_SECRET: "vps_provider_contabo_client_secret",
	CONTABO_API_USER: "vps_provider_contabo_api_user",
	CONTABO_API_PASSWORD: "vps_provider_contabo_api_password",
} as const;

function safeDecrypt(val: string | null): string {
	if (!val) return "";
	try {
		return decryptValue(val).trim();
	} catch {
		return "";
	}
}

function maskSecret(val: string): string {
	if (!val) return "";
	if (val.length <= 6) return "••••••••";
	return `${val.slice(0, 4)}••••••••${val.slice(-4)}`;
}

export async function getHetznerCredentials() {
	const [dbEnabled, dbTokenEnc] = await Promise.all([
		getPlatformSettingValue(VPS_PROVIDER_SETTING_KEYS.HETZNER_ENABLED, null),
		getPlatformSettingValue(VPS_PROVIDER_SETTING_KEYS.HETZNER_API_TOKEN, null),
	]);
	const apiToken = safeDecrypt(dbTokenEnc) || process.env.HETZNER_API_TOKEN?.trim() || "";
	const enabled =
		dbEnabled !== null ? dbEnabled === "true" : Boolean(apiToken);
	return { enabled, apiToken };
}

export async function getContaboCredentials() {
	const [dbEnabled, dbClientId, dbSecretEnc, dbUser, dbPassEnc] =
		await Promise.all([
			getPlatformSettingValue(VPS_PROVIDER_SETTING_KEYS.CONTABO_ENABLED, null),
			getPlatformSettingValue(VPS_PROVIDER_SETTING_KEYS.CONTABO_CLIENT_ID, null),
			getPlatformSettingValue(
				VPS_PROVIDER_SETTING_KEYS.CONTABO_CLIENT_SECRET,
				null,
			),
			getPlatformSettingValue(VPS_PROVIDER_SETTING_KEYS.CONTABO_API_USER, null),
			getPlatformSettingValue(
				VPS_PROVIDER_SETTING_KEYS.CONTABO_API_PASSWORD,
				null,
			),
		]);

	const clientId = dbClientId?.trim() || process.env.CONTABO_CLIENT_ID?.trim() || "";
	const clientSecret =
		safeDecrypt(dbSecretEnc) || process.env.CONTABO_CLIENT_SECRET?.trim() || "";
	const apiUser = dbUser?.trim() || process.env.CONTABO_API_USER?.trim() || "";
	const apiPassword =
		safeDecrypt(dbPassEnc) || process.env.CONTABO_API_PASSWORD?.trim() || "";

	const enabled =
		dbEnabled !== null
			? dbEnabled === "true"
			: Boolean(clientId && clientSecret && apiUser && apiPassword);

	return { enabled, clientId, clientSecret, apiUser, apiPassword };
}

export async function getVpsProvidersSanitizedStatus() {
	const [hetzner, contabo] = await Promise.all([
		getHetznerCredentials(),
		getContaboCredentials(),
	]);

	return {
		manual: {
			id: "manual" as const,
			name: "Manual / Spaceship",
			enabled: true,
			configured: true,
		},
		hetzner: {
			id: "hetzner" as const,
			name: "Hetzner Cloud",
			enabled: hetzner.enabled,
			configured: Boolean(hetzner.apiToken),
			maskedToken: maskSecret(hetzner.apiToken),
		},
		contabo: {
			id: "contabo" as const,
			name: "Contabo",
			enabled: contabo.enabled,
			configured: Boolean(
				contabo.clientId &&
					contabo.clientSecret &&
					contabo.apiUser &&
					contabo.apiPassword,
			),
			maskedClientId: maskSecret(contabo.clientId),
			maskedApiUser: maskSecret(contabo.apiUser),
		},
	};
}

export async function updateHetznerCredentials(input: {
	enabled?: boolean;
	apiToken?: string | null;
}) {
	if (typeof input.enabled === "boolean") {
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.HETZNER_ENABLED,
			input.enabled ? "true" : "false",
		);
	}
	if (input.apiToken !== undefined) {
		const trimmed = input.apiToken?.trim() || "";
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.HETZNER_API_TOKEN,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	return getVpsProvidersSanitizedStatus();
}

export async function updateContaboCredentials(input: {
	enabled?: boolean;
	clientId?: string | null;
	clientSecret?: string | null;
	apiUser?: string | null;
	apiPassword?: string | null;
}) {
	if (typeof input.enabled === "boolean") {
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.CONTABO_ENABLED,
			input.enabled ? "true" : "false",
		);
	}
	if (input.clientId !== undefined) {
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.CONTABO_CLIENT_ID,
			input.clientId?.trim() || null,
		);
	}
	if (input.clientSecret !== undefined) {
		const trimmed = input.clientSecret?.trim() || "";
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.CONTABO_CLIENT_SECRET,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	if (input.apiUser !== undefined) {
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.CONTABO_API_USER,
			input.apiUser?.trim() || null,
		);
	}
	if (input.apiPassword !== undefined) {
		const trimmed = input.apiPassword?.trim() || "";
		await setPlatformSettingValue(
			VPS_PROVIDER_SETTING_KEYS.CONTABO_API_PASSWORD,
			trimmed ? encryptValue(trimmed) : null,
		);
	}
	return getVpsProvidersSanitizedStatus();
}

