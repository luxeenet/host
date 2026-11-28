/**
 * HatDot VPS Credential Security Service
 *
 * Implements envelope encryption (AES-256-GCM) for VPS root credentials,
 * cryptographically secure password generation, SHA-256 hashed single-use
 * reveal tokens with atomic consumption, credential rotation, and SSH public key validation.
 *
 * NEVER stores or logs plaintext root passwords.
 */
import crypto from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { vpsCredentials } from "../db/schema/vps";
import { decryptValue, encryptValue } from "../lib/encryption";
import { writeVpsAuditLog } from "./vps-audit";

const VPS_CRED_PREFIX = "enc:vps:v1:";
const REVEAL_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Generates a high-entropy random root password using CSPRNG.
 */
export function generateSecureRootPassword(length = 22): string {
	const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
	const lower = "abcdefghijkmnopqrstuvwxyz";
	const digits = "23456789";
	const symbols = "!@#$%^&*-_=+";
	const all = upper + lower + digits + symbols;

	const chars: string[] = [
		upper[crypto.randomInt(upper.length)]!,
		lower[crypto.randomInt(lower.length)]!,
		digits[crypto.randomInt(digits.length)]!,
		symbols[crypto.randomInt(symbols.length)]!,
	];

	for (let i = chars.length; i < length; i++) {
		chars.push(all[crypto.randomInt(all.length)]!);
	}

	// Fisher-Yates shuffle with crypto.randomInt
	for (let i = chars.length - 1; i > 0; i--) {
		const j = crypto.randomInt(i + 1);
		const tmp = chars[i]!;
		chars[i] = chars[j]!;
		chars[j] = tmp;
	}

	return chars.join("");
}

export function encryptVpsPassword(plaintext: string): string {
	if (!plaintext) {
		throw new Error("Cannot encrypt empty password");
	}
	if (plaintext.startsWith(VPS_CRED_PREFIX)) {
		return plaintext;
	}
	return `${VPS_CRED_PREFIX}${encryptValue(plaintext)}`;
}

export function decryptVpsPassword(ciphertext: string): string {
	if (!ciphertext) {
		throw new Error("Missing encrypted credential");
	}
	const inner = ciphertext.startsWith(VPS_CRED_PREFIX)
		? ciphertext.slice(VPS_CRED_PREFIX.length)
		: ciphertext;
	return decryptValue(inner);
}

export function hashRevealToken(rawToken: string): string {
	return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Issues a short-lived, single-use reveal token for a VPS infrastructure credential.
 * Invalidates any previous unused reveal token.
 */
export async function issueOneTimeRevealToken(params: {
	infrastructureId: string;
	vpsInstanceId?: string | null;
	organizationId?: string | null;
	actorId: string;
	actorEmail?: string | null;
	actorRole?: string | null;
}): Promise<{ revealToken: string; expiresAt: Date }> {
	const rawToken = crypto.randomBytes(32).toString("hex");
	const tokenHash = hashRevealToken(rawToken);
	const expiresAt = new Date(Date.now() + REVEAL_TOKEN_TTL_MS);

	const updated = await db
		.update(vpsCredentials)
		.set({
			oneTimeRevealTokenHash: tokenHash,
			revealTokenExpiresAt: expiresAt,
			revealConsumedAt: null,
			updatedAt: new Date(),
		})
		.where(eq(vpsCredentials.infrastructureId, params.infrastructureId))
		.returning({ id: vpsCredentials.id });

	if (!updated.length) {
		throw new Error("No credentials registered for this VPS.");
	}

	await writeVpsAuditLog({
		actorId: params.actorId,
		actorEmail: params.actorEmail,
		actorRole: params.actorRole,
		organizationId: params.organizationId,
		vpsInstanceId: params.vpsInstanceId,
		action: "vps.credential.reveal_token_issued",
		targetType: "vps_credential",
		targetId: updated[0]!.id,
		summary: "Issued one-time credential reveal token",
		metadata: { expiresAt: expiresAt.toISOString() },
	});

	return { revealToken: rawToken, expiresAt };
}

/**
 * Atomically consumes a one-time reveal token and decrypts the root password.
 * Prevents replay attacks via conditional UPDATE (`reveal_consumed_at IS NULL`).
 */
export async function consumeOneTimeRevealToken(params: {
	infrastructureId: string;
	rawToken: string;
	vpsInstanceId?: string | null;
	organizationId?: string | null;
	actorId: string;
	actorEmail?: string | null;
	actorRole?: string | null;
}): Promise<{ rootPassword: string; rotationRequired: boolean }> {
	const tokenHash = hashRevealToken(params.rawToken);
	const now = new Date();

	const consumed = await db
		.update(vpsCredentials)
		.set({
			revealConsumedAt: now,
			oneTimeRevealTokenHash: null,
			revealedCount: sql`${vpsCredentials.revealedCount} + 1`,
			lastRevealedBy: params.actorId,
			lastRevealedAt: now,
			updatedAt: now,
		})
		.where(
			and(
				eq(vpsCredentials.infrastructureId, params.infrastructureId),
				eq(vpsCredentials.oneTimeRevealTokenHash, tokenHash),
				isNull(vpsCredentials.revealConsumedAt),
				gt(vpsCredentials.revealTokenExpiresAt, now),
			),
		)
		.returning();

	if (!consumed.length) {
		await writeVpsAuditLog({
			actorId: params.actorId,
			actorEmail: params.actorEmail,
			actorRole: params.actorRole,
			organizationId: params.organizationId,
			vpsInstanceId: params.vpsInstanceId,
			action: "vps.credential.reveal_denied",
			targetType: "vps_credential",
			targetId: params.infrastructureId,
			outcome: "denied",
			summary: "Credential reveal token invalid, expired, or already consumed",
		});
		throw new Error(
			"Reveal token is invalid, expired, or has already been used. Request a new reveal token or credential rotation.",
		);
	}

	const record = consumed[0]!;
	const rootPassword = decryptVpsPassword(record.encryptedRootPassword);

	await writeVpsAuditLog({
		actorId: params.actorId,
		actorEmail: params.actorEmail,
		actorRole: params.actorRole,
		organizationId: params.organizationId,
		vpsInstanceId: params.vpsInstanceId,
		action: "vps.credential.revealed",
		targetType: "vps_credential",
		targetId: record.id,
		outcome: "success",
		summary: "One-time VPS root credential revealed",
		metadata: {
			keyVersion: record.keyVersion,
			revealedCount: record.revealedCount,
		},
	});

	return {
		rootPassword,
		rotationRequired: record.rotationRequired,
	};
}

/**
 * Validates an SSH public key format and rejects private keys.
 */
export function validateSshPublicKey(rawKey: string): {
	keyType: string;
	fingerprint: string;
	normalizedKey: string;
} {
	const trimmed = rawKey.trim();
	if (!trimmed) {
		throw new Error("SSH public key cannot be empty.");
	}
	if (
		trimmed.includes("PRIVATE KEY") ||
		trimmed.includes("BEGIN RSA") ||
		trimmed.includes("BEGIN OPENSSH")
	) {
		throw new Error(
			"Private SSH keys are strictly prohibited. Only paste your public key (.pub).",
		);
	}

	const parts = trimmed.split(/\s+/);
	if (parts.length < 2) {
		throw new Error("Invalid SSH public key format.");
	}

	const keyType = parts[0]!;
	const keyBody = parts[1]!;
	const allowedTypes = new Set([
		"ssh-ed25519",
		"ssh-rsa",
		"ecdsa-sha2-nistp256",
		"ecdsa-sha2-nistp384",
		"ecdsa-sha2-nistp521",
		"sk-ssh-ed25519@openssh.com",
		"sk-ecdsa-sha2-nistp256@openssh.com",
	]);

	if (!allowedTypes.has(keyType)) {
		throw new Error(
			`Unsupported SSH key type "${keyType}". Supported: ssh-ed25519, ssh-rsa, ecdsa-sha2-nistp256/384/521.`,
		);
	}

	let decoded: Buffer;
	try {
		decoded = Buffer.from(keyBody, "base64");
		if (decoded.length < 32) {
			throw new Error("Key data too short");
		}
		if (keyType === "ssh-rsa" && decoded.length < 270) {
			throw new Error("RSA keys must be at least 2048 bits.");
		}
	} catch (err: any) {
		throw new Error(
			err?.message || "Invalid base64 encoding in SSH public key.",
		);
	}

	const fingerprint = `SHA256:${crypto
		.createHash("sha256")
		.update(decoded)
		.digest("base64")
		.replace(/=+$/, "")}`;

	const normalizedKey = parts.slice(0, 3).join(" ");
	return { keyType, fingerprint, normalizedKey };
}

