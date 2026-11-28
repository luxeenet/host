/**
 * HatDot VPS Audit Service
 *
 * Writes immutable audit entries to vps_audit_log.
 * Strictly strips sensitive credential/secret fields from metadata before persistence.
 */
import { nanoid } from "nanoid";
import { db } from "../db";
import { vpsAuditLogs } from "../db/schema/vps";

const SENSITIVE_KEYS = new Set([
	"password",
	"rootpassword",
	"encryptedrootpassword",
	"privatekey",
	"secret",
	"token",
	"revealtoken",
	"onetimerevealtoken",
	"ciphertext",
	"apikey",
	"apisecret",
]);

export function sanitizeAuditMetadata(
	metadata?: Record<string, unknown> | null,
): Record<string, unknown> | null {
	if (!metadata) return null;
	const clean: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(metadata)) {
		if (SENSITIVE_KEYS.has(k.toLowerCase())) {
			clean[k] = "[REDACTED]";
		} else if (v && typeof v === "object" && !Array.isArray(v)) {
			clean[k] = sanitizeAuditMetadata(v as Record<string, unknown>);
		} else {
			clean[k] = v;
		}
	}
	return clean;
}

export interface VpsAuditInput {
	actorId?: string | null;
	actorEmail?: string | null;
	actorRole?: string | null;
	organizationId?: string | null;
	vpsInstanceId?: string | null;
	orderId?: string | null;
	action: string;
	targetType: string;
	targetId?: string | null;
	outcome?: "success" | "denied" | "failed";
	summary: string;
	metadata?: Record<string, unknown> | null;
	ipAddress?: string | null;
}

export async function writeVpsAuditLog(input: VpsAuditInput): Promise<void> {
	try {
		await db.insert(vpsAuditLogs).values({
			id: nanoid(),
			actorId: input.actorId ?? null,
			actorEmail: input.actorEmail ?? null,
			actorRole: input.actorRole ?? null,
			organizationId: input.organizationId ?? null,
			vpsInstanceId: input.vpsInstanceId ?? null,
			orderId: input.orderId ?? null,
			action: input.action,
			targetType: input.targetType,
			targetId: input.targetId ?? null,
			outcome: input.outcome ?? "success",
			summary: input.summary,
			metadata: sanitizeAuditMetadata(input.metadata),
			ipAddress: input.ipAddress ?? null,
		});
	} catch (err) {
		console.error("[vps-audit] Failed to persist audit log:", err);
	}
}

