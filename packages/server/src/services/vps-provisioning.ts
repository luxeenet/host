/**
 * HatDot VPS Provisioning & Assignment Service
 *
 * Handles manual Spaceship infrastructure registration, 10-point security verification
 * checklist validation, atomic HD-VPS-XXXX ID generation, and transactional assignment
 * to paid customer orders.
 */
import net from "node:net";
import { and, desc, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { brand } from "@paas/branding";
import { db } from "../db";
import {
	type ProvisioningChecklistData,
	vpsCredentials,
	vpsInfrastructure,
	vpsInstances,
	vpsOrders,
	vpsPlans,
	vpsSubscriptions,
} from "../db/schema/vps";
import { user as userTable } from "../db/schema/user";
import { sendEmail } from "../verification/send-verification-email";
import { getDokployUrl } from "./admin";
import { writeVpsAuditLog } from "./vps-audit";
import { calculateBillingPeriodEnd } from "./vps-billing";

export function isValidIpv4(ip: string): boolean {
	return net.isIPv4(ip.trim());
}

export function isValidIpv6(ip: string): boolean {
	return net.isIPv6(ip.trim());
}

export function isChecklistComplete(
	checklist?: ProvisioningChecklistData | null,
): boolean {
	if (!checklist) return false;
	return Boolean(
		checklist.vpsAccessible &&
			checklist.correctOsInstalled &&
			checklist.securityUpdatesApplied &&
			checklist.rootAuthConfigured &&
			checklist.firewallConfigured &&
			checklist.sshAccessWorks &&
			checklist.specsVerified &&
			checklist.backupPolicyConfigured &&
			checklist.initialCredentialsReady &&
			checklist.readyForHandover,
	);
}

/**
 * Generates the next unique HD-VPS-XXXX identifier inside a transaction.
 */
export async function generateNextVpsInternalId(
	tx: Pick<typeof db, "select">,
): Promise<string> {
	const rows = await tx
		.select({ internalId: vpsInstances.internalId })
		.from(vpsInstances)
		.orderBy(desc(vpsInstances.createdAt))
		.limit(50);

	let maxNum = 0;
	for (const r of rows) {
		const m = /^HD-VPS-(\d+)$/.exec(r.internalId);
		if (m?.[1]) {
			const n = Number.parseInt(m[1], 10);
			if (n > maxNum) maxNum = n;
		}
	}

	const nextNum = maxNum + 1;
	return `HD-VPS-${String(nextNum).padStart(4, "0")}`;
}

export interface AssignVpsParams {
	orderId: string;
	infrastructureId: string;
	adminUser: {
		id: string;
		email?: string | null;
		role?: string | null;
	};
	displayName?: string;
	specExceptionApproved?: boolean;
	specExceptionReason?: string;
}

/**
 * Atomically assigns a verified VPS infrastructure server to a paid customer order.
 * Prevents double assignment, unpaid order assignment, and spec mismatches.
 */
export async function assignVpsToOrder(params: AssignVpsParams) {
	const result = await db.transaction(async (tx) => {
		const order = await tx.query.vpsOrders.findFirst({
			where: eq(vpsOrders.id, params.orderId),
			with: { plan: true },
		});

		if (!order) {
			throw new Error("VPS order not found.");
		}

		// Idempotency: if order already has an assigned VPS matching this infra, return it
		if (order.assignedVpsId) {
			const existingInstance = await tx.query.vpsInstances.findFirst({
				where: eq(vpsInstances.id, order.assignedVpsId),
			});
			if (existingInstance?.infrastructureId === params.infrastructureId) {
				return { instance: existingInstance, alreadyAssigned: true };
			}
			throw new Error("This order already has an assigned VPS instance.");
		}

		const assignableStatuses = new Set([
			"paid",
			"pending_provisioning",
			"provisioning",
		]);
		if (!assignableStatuses.has(order.status)) {
			throw new Error(
				`Order cannot be provisioned in status "${order.status}". Payment must be verified first.`,
			);
		}

		const infra = await tx.query.vpsInfrastructure.findFirst({
			where: eq(vpsInfrastructure.id, params.infrastructureId),
			with: { credential: true },
		});

		if (!infra) {
			throw new Error("VPS infrastructure record not found.");
		}

		if (
			infra.status !== "unassigned" &&
			!(
				infra.status === "reserved" &&
				infra.reservedForOrderId === order.id
			)
		) {
			throw new Error(
				`VPS infrastructure "${infra.vpsName}" is not available (current status: ${infra.status}).`,
			);
		}

		if (!infra.checklistCompleted || !isChecklistComplete(infra.checklistData)) {
			throw new Error(
				"Security verification checklist must be 100% completed before assigning this VPS.",
			);
		}

		if (!infra.credential) {
			throw new Error(
				"Initial root credentials must be registered before assigning this VPS.",
			);
		}

		const plan = order.plan;
		const specsMatch =
			infra.cpuCores >= plan.cpuCores &&
			infra.ramMb >= plan.ramMb &&
			infra.storageGb >= plan.storageGb;

		if (!specsMatch && !params.specExceptionApproved) {
			throw new Error(
				`Infrastructure specs (${infra.cpuCores} vCPU, ${infra.ramMb}MB RAM, ${infra.storageGb}GB) are below package requirements (${plan.cpuCores} vCPU, ${plan.ramMb}MB RAM, ${plan.storageGb}GB). Approve a spec exception with a reason to proceed.`,
			);
		}

		if (params.specExceptionApproved && !params.specExceptionReason?.trim()) {
			throw new Error("Please provide a reason for the spec exception.");
		}

		// Claim infrastructure atomically
		const claimed = await tx
			.update(vpsInfrastructure)
			.set({
				status: "assigned",
				reservedForOrderId: order.id,
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(vpsInfrastructure.id, infra.id),
					sql`${vpsInfrastructure.status} IN ('unassigned', 'reserved')`,
				),
			)
			.returning();

		if (!claimed.length) {
			throw new Error(
				"Race condition detected: VPS infrastructure was just assigned to another order.",
			);
		}

		const internalId = await generateNextVpsInternalId(tx);
		const now = new Date();
		const periodEnd = calculateBillingPeriodEnd(now, order.billingCycle);

		const instanceId = nanoid();
		const [instance] = await tx
			.insert(vpsInstances)
			.values({
				id: instanceId,
				internalId,
				organizationId: order.organizationId,
				userId: order.userId,
				orderId: order.id,
				infrastructureId: infra.id,
				planId: plan.id,
				displayName:
					params.displayName?.trim() || `${plan.name} — ${order.osLabel}`,
				status: "running",
				monitoringStatus: "unavailable",
				backupsEnabled: plan.backupsIncluded || order.includeBackups,
				specExceptionApproved: Boolean(params.specExceptionApproved),
				specExceptionReason: params.specExceptionReason ?? null,
				activatedAt: now,
				expiresAt: periodEnd,
				nextRenewalAt: periodEnd,
				assignedBy: params.adminUser.id,
			})
			.returning();

		const renewalPrice =
			plan.renewalPrice ??
			(order.billingCycle === "annual"
				? plan.annualPrice
				: order.billingCycle === "semiannual"
					? plan.semiannualPrice
					: order.billingCycle === "quarterly"
						? plan.quarterlyPrice
						: plan.monthlyPrice) ??
			order.subtotalAmount;

		await tx.insert(vpsSubscriptions).values({
			id: nanoid(),
			vpsInstanceId: instanceId,
			organizationId: order.organizationId,
			planId: plan.id,
			billingCycle: order.billingCycle,
			price: String(renewalPrice),
			currency: order.currency,
			status: "active",
			currentPeriodStart: now,
			currentPeriodEnd: periodEnd,
			nextBillingDate: periodEnd,
			autoRenew: true,
		});

		await tx
			.update(vpsOrders)
			.set({
				status: "active",
				assignedVpsId: instanceId,
				updatedAt: now,
			})
			.where(eq(vpsOrders.id, order.id));

		return { instance: instance!, order, infra, alreadyAssigned: false };
	});

	if (!result.alreadyAssigned && result.infra && result.order) {
		await writeVpsAuditLog({
			actorId: params.adminUser.id,
			actorEmail: params.adminUser.email,
			actorRole: params.adminUser.role,
			organizationId: result.instance.organizationId,
			vpsInstanceId: result.instance.id,
			orderId: params.orderId,
			action: "vps.instance.assigned",
			targetType: "vps_instance",
			targetId: result.instance.id,
			summary: `Assigned ${result.instance.internalId} (${result.infra.publicIpv4}) to order ${result.order.orderNumber}`,
			metadata: {
				internalId: result.instance.internalId,
				publicIpv4: result.infra.publicIpv4,
				specExceptionApproved: Boolean(params.specExceptionApproved),
			},
		});

		// Notify customer via email (never includes plaintext root password!)
		try {
			const customer = await db.query.user.findFirst({
				where: eq(userTable.id, result.instance.userId),
			});
			if (customer?.email) {
				const baseUrl = await getDokployUrl();
				const vpsUrl = `${baseUrl}/dashboard/vps/instances/${result.instance.id}`;
				await sendEmail({
					email: customer.email,
					subject: `[${brand.APP_NAME}] Your VPS ${result.instance.internalId} is Ready`,
					text: `Your VPS (${result.instance.internalId}) is now active! Public IP: ${result.infra.publicIpv4}. Sign in to your dashboard to securely reveal your one-time root credentials: ${vpsUrl}`,
					html: `<div style="font-family:sans-serif;max-width:560px;margin:24px auto;padding:24px;border:1px solid #e4e4e7;border-radius:12px;">
						<h2 style="margin:0 0 12px;">Your VPS Is Live — ${result.instance.internalId}</h2>
						<p>Your server has passed security verification and is ready for use.</p>
						<ul>
							<li><strong>VPS ID:</strong> ${result.instance.internalId}</li>
							<li><strong>Public IPv4:</strong> ${result.infra.publicIpv4}</li>
							<li><strong>SSH Port:</strong> ${result.infra.sshPort}</li>
							<li><strong>OS:</strong> ${result.infra.osName} ${result.infra.osVersion}</li>
						</ul>
						<p>For your security, root credentials are never sent by email. Use the one-time credential reveal inside your dashboard and change your password immediately after logging in.</p>
						<p><a href="${vpsUrl}" style="display:inline-block;padding:12px 20px;background:#0284c7;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Open My VPS Dashboard</a></p>
					</div>`,
				});
			}
		} catch (err) {
			console.error("[vps-provisioning] Failed to send activation email:", err);
		}
	}

	return result.instance;
}

