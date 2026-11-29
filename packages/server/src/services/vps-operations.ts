/**
 * HatDot VPS Operations & State Machine Service
 *
 * Manages customer and administrator VPS operations (Restart, Shutdown, Power On,
 * Reinstall, Backup, Restore, Credential Rotation) with strict ownership checks,
 * idempotency keys, state validation, and audit logging.
 *
 * Note: For manually provisioned Spaceship infrastructure without a hypervisor API,
 * operations are queued as `admin_assisted` and processed by HatDot operators.
 */
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "../db";
import {
	vpsBackups,
	vpsInstances,
	vpsOperations,
} from "../db/schema/vps";
import { user as userTable } from "../db/schema/user";
import { brand } from "@paas/branding";
import { sendEmail } from "../verification/send-verification-email";
import { getDokployUrl } from "./admin";
import { writeVpsAuditLog } from "./vps-audit";
import { getVpsProvider } from "./vps-providers/manager";

export type VpsOrderStatusType =
	| "pending_payment"
	| "payment_processing"
	| "paid"
	| "pending_provisioning"
	| "provisioning"
	| "active"
	| "failed_provisioning"
	| "suspended"
	| "expired"
	| "cancellation_requested"
	| "cancelled"
	| "refunded";

const VALID_ORDER_TRANSITIONS: Record<VpsOrderStatusType, VpsOrderStatusType[]> = {
	pending_payment: ["payment_processing", "paid", "pending_provisioning", "cancelled"],
	payment_processing: ["paid", "pending_provisioning", "pending_payment", "cancelled"],
	paid: ["pending_provisioning", "provisioning", "active", "refunded", "cancelled"],
	pending_provisioning: ["provisioning", "active", "failed_provisioning", "refunded", "cancelled"],
	provisioning: ["active", "failed_provisioning", "pending_provisioning", "refunded"],
	active: ["suspended", "expired", "cancellation_requested", "cancelled", "refunded"],
	failed_provisioning: ["pending_provisioning", "provisioning", "refunded", "cancelled"],
	suspended: ["active", "expired", "cancellation_requested", "cancelled", "refunded"],
	expired: ["active", "cancelled", "refunded"],
	cancellation_requested: ["cancelled", "active", "refunded"],
	cancelled: ["refunded"],
	refunded: [],
};

export function validateOrderTransition(
	from: VpsOrderStatusType,
	to: VpsOrderStatusType,
): boolean {
	if (from === to) return true;
	return VALID_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function queueVpsOperation(params: {
	vpsInstanceId: string;
	organizationId: string;
	requestedBy: string;
	actorEmail?: string | null;
	actorRole?: string | null;
	operationType:
		| "restart"
		| "shutdown"
		| "power_on"
		| "reinstall"
		| "backup"
		| "restore"
		| "credential_rotate";
	payload?: Record<string, unknown>;
	idempotencyKey?: string;
}) {
	const instance = await db.query.vpsInstances.findFirst({
		where: eq(vpsInstances.id, params.vpsInstanceId),
		with: { infrastructure: true },
	});

	if (!instance || instance.organizationId !== params.organizationId) {
		throw new Error("VPS instance not found or access denied.");
	}

	if (instance.status === "suspended" || instance.status === "expired" || instance.status === "terminated") {
		throw new Error(
			`Cannot perform "${params.operationType}" while VPS is ${instance.status}.`,
		);
	}

	if (params.operationType === "power_on" && instance.status === "running") {
		throw new Error("VPS is already running.");
	}
	if (params.operationType === "shutdown" && instance.status === "stopped") {
		throw new Error("VPS is already stopped.");
	}

	const key = params.idempotencyKey || `${params.vpsInstanceId}:${params.operationType}:${nanoid(10)}`;
	const existing = await db.query.vpsOperations.findFirst({
		where: eq(vpsOperations.idempotencyKey, key),
	});
	if (existing) {
		return existing;
	}

	const provider = getVpsProvider(instance.infrastructure?.provider);
	const providerServerId = instance.infrastructure?.providerServerId;
	const canAutomate =
		Boolean(providerServerId) &&
		((params.operationType === "restart" && provider.capabilities.rebootInstance) ||
			(params.operationType === "shutdown" && provider.capabilities.stopInstance) ||
			(params.operationType === "power_on" && provider.capabilities.startInstance) ||
			(params.operationType === "reinstall" && provider.capabilities.rebuildInstance));

	let executionMode: "automated" | "admin_assisted" = "admin_assisted";
	let opStatus: "queued" | "in_progress" | "completed" | "failed" = "queued";
	let resultMessage: string | null = null;

	if (canAutomate && providerServerId) {
		executionMode = "automated";
		try {
			const opRes =
				params.operationType === "restart"
					? await provider.rebootInstance(providerServerId)
					: params.operationType === "shutdown"
						? await provider.stopInstance(providerServerId)
						: params.operationType === "power_on"
							? await provider.startInstance(providerServerId)
							: await provider.rebuildInstance({
									providerId: providerServerId,
									osImage: String(params.payload?.osKey || "ubuntu-24.04"),
								});

			opStatus =
				opRes.status === "completed"
					? "completed"
					: opRes.status === "failed"
						? "failed"
						: "in_progress";
			resultMessage = opRes.message ?? `Dispatched via automated provider (${opRes.status})`;
		} catch (err) {
			opStatus = "failed";
			resultMessage =
				err instanceof Error ? err.message : "Automated provider operation failed.";
		}
	}

	const [op] = await db
		.insert(vpsOperations)
		.values({
			id: nanoid(),
			vpsInstanceId: instance.id,
			organizationId: instance.organizationId,
			requestedBy: params.requestedBy,
			operationType: params.operationType,
			executionMode,
			status: opStatus,
			resultMessage,
			payload: params.payload ?? null,
			idempotencyKey: key,
		})
		.returning();

	if (params.operationType === "restart") {
		await db
			.update(vpsInstances)
			.set({ status: "restarting", updatedAt: new Date() })
			.where(eq(vpsInstances.id, instance.id));
	} else if (params.operationType === "reinstall") {
		await db
			.update(vpsInstances)
			.set({ status: "reinstall_pending", updatedAt: new Date() })
			.where(eq(vpsInstances.id, instance.id));
	}

	await writeVpsAuditLog({
		actorId: params.requestedBy,
		actorEmail: params.actorEmail,
		actorRole: params.actorRole,
		organizationId: instance.organizationId,
		vpsInstanceId: instance.id,
		action: `vps.operation.${params.operationType}.requested`,
		targetType: "vps_operation",
		targetId: op!.id,
		summary: `Queued ${params.operationType} operation for ${instance.internalId}`,
		metadata: params.payload ?? null,
	});

	return op!;
}

export async function completeVpsOperation(params: {
	operationId: string;
	adminUser: { id: string; email?: string | null; role?: string | null };
	resultMessage?: string;
	newInstanceStatus?: "running" | "stopped" | "restarting" | "suspended";
}) {
	const op = await db.query.vpsOperations.findFirst({
		where: eq(vpsOperations.id, params.operationId),
		with: { instance: true },
	});
	if (!op) {
		throw new Error("Operation not found.");
	}
	if (op.status === "completed") {
		return op;
	}

	const now = new Date();
	const [updated] = await db
		.update(vpsOperations)
		.set({
			status: "completed",
			handledBy: params.adminUser.id,
			resultMessage: params.resultMessage ?? "Operation completed by administrator.",
			startedAt: op.startedAt ?? now,
			completedAt: now,
			updatedAt: now,
		})
		.where(eq(vpsOperations.id, op.id))
		.returning();

	const nextStatus =
		params.newInstanceStatus ??
		(op.operationType === "shutdown"
			? "stopped"
			: op.operationType === "power_on" ||
				  op.operationType === "restart" ||
				  op.operationType === "reinstall"
				? "running"
				: undefined);

	if (nextStatus) {
		await db
			.update(vpsInstances)
			.set({ status: nextStatus, updatedAt: now })
			.where(eq(vpsInstances.id, op.vpsInstanceId));
	}

	if (op.operationType === "backup" && op.payload?.backupId) {
		await db
			.update(vpsBackups)
			.set({
				status: "completed",
				completedAt: now,
				updatedAt: now,
			})
			.where(eq(vpsBackups.id, String(op.payload.backupId)));
	}

	await writeVpsAuditLog({
		actorId: params.adminUser.id,
		actorEmail: params.adminUser.email,
		actorRole: params.adminUser.role,
		organizationId: op.organizationId,
		vpsInstanceId: op.vpsInstanceId,
		action: `vps.operation.${op.operationType}.completed`,
		targetType: "vps_operation",
		targetId: op.id,
		summary: `Completed ${op.operationType} for ${op.instance.internalId}`,
	});

	try {
		const customer = await db.query.user.findFirst({
			where: eq(userTable.id, op.instance.userId),
		});
		if (customer?.email) {
			const baseUrl = await getDokployUrl();
			await sendEmail({
				email: customer.email,
				subject: `[${brand.APP_NAME}] VPS ${op.instance.internalId}: ${op.operationType} completed`,
				text: `Your ${op.operationType} request for ${op.instance.internalId} has completed. View details: ${baseUrl}/dashboard/vps/instances/${op.vpsInstanceId}`,
			});
		}
	} catch (err) {
		console.error("[vps-operations] Notification email error:", err);
	}

	return updated!;
}

export async function failVpsOperation(params: {
	operationId: string;
	adminUser: { id: string; email?: string | null; role?: string | null };
	failureReason: string;
}) {
	const op = await db.query.vpsOperations.findFirst({
		where: eq(vpsOperations.id, params.operationId),
		with: { instance: true },
	});
	if (!op) {
		throw new Error("Operation not found.");
	}
	const now = new Date();
	const [updated] = await db
		.update(vpsOperations)
		.set({
			status: "failed",
			handledBy: params.adminUser.id,
			failureReason: params.failureReason,
			completedAt: now,
			updatedAt: now,
		})
		.where(eq(vpsOperations.id, op.id))
		.returning();

	if (op.operationType === "restart" || op.operationType === "reinstall") {
		await db
			.update(vpsInstances)
			.set({ status: "running", updatedAt: now })
			.where(eq(vpsInstances.id, op.vpsInstanceId));
	}

	await writeVpsAuditLog({
		actorId: params.adminUser.id,
		actorEmail: params.adminUser.email,
		actorRole: params.adminUser.role,
		organizationId: op.organizationId,
		vpsInstanceId: op.vpsInstanceId,
		action: `vps.operation.${op.operationType}.failed`,
		targetType: "vps_operation",
		targetId: op.id,
		outcome: "failed",
		summary: `Failed ${op.operationType} for ${op.instance.internalId}: ${params.failureReason}`,
	});

	return updated!;
}

