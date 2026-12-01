/**
 * Secret Redaction Utility for AI Context & Audit Logs
 *
 * Ensures API keys, database URLs, JWTs, private keys, and customer env secrets
 * are NEVER sent to external AI providers or persisted in AI logs.
 */

const SENSITIVE_KEY_PATTERN =
	/(secret|password|passwd|token|api[_-]?key|private[_-]?key|auth|credential|jwt|signing|webhook|dsn|database_url|redis_url|connection_string|encryption)/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
	/(postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^:\s]+:[^@\s]+@/gi,
	/(sk-[a-zA-Z0-9_-]{16,})/g,
	/(ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,})/g,
	/(AIza[0-9A-Za-z_-]{25,})/g,
	/(Bearer\s+[A-Za-z0-9\-._~+/]+=*)/gi,
	/(-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----)/g,
];

export function redactSecretsFromText(input: string): string {
	if (!input) return "";
	let out = input;

	for (const pattern of SECRET_VALUE_PATTERNS) {
		out = out.replace(pattern, (match) => {
			if (match.includes("://")) {
				return match.replace(/:[^:@\s]+@/, ":[REDACTED]@");
			}
			return "[REDACTED_SECRET]";
		});
	}

	// Redact KEY=VALUE lines when KEY looks sensitive
	out = out.replace(
		/^([A-Z0-9_]*?(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|PRIVATE_KEY|JWT|CREDENTIAL|DATABASE_URL|REDIS_URL)[A-Z0-9_]*)\s*=\s*(.+)$/gim,
		"$1=[REDACTED]",
	);

	return out;
}

export function redactEnvVariables(
	envString?: string | null,
): Array<{ key: string; isSensitive: boolean; preview: string }> {
	if (!envString) return [];
	const lines = envString.split(/\r?\n/);
	const result: Array<{ key: string; isSensitive: boolean; preview: string }> = [];

	for (const raw of lines) {
		const trimmed = raw.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx <= 0) continue;
		const key = trimmed.slice(0, eqIdx).trim();
		const val = trimmed.slice(eqIdx + 1).trim();
		const isSensitive = SENSITIVE_KEY_PATTERN.test(key);
		result.push({
			key,
			isSensitive,
			preview: isSensitive ? "[REDACTED]" : val.slice(0, 48),
		});
	}
	return result;
}

