/**
 * HatDot VPS Billing, Payment Verification & Lifecycle Service
 *
 * Reuses HatDot's payment infrastructure (SonicPesa / Mobile Money / Manual),
 * enforces idempotent order payment fulfillment, and manages the VPS subscription
 * lifecycle: ACTIVE → PAST_DUE → GRACE_PERIOD → SUSPENDED → TERMINATION_REVIEW → TERMINATED.
 */
import { and, eq, lt } from "drizzle-orm";
import { brand } from "@paas/branding";
import { db } from "../db";
import {
	vpsInstances,
	vpsOrders,
	vpsPlans,
	vpsSettings,
	vpsSubscriptions,
} from "../db/schema/vps";
import { user as userTable } from "../db/schema/user";
import { sendEmail } from "../verification/send-verification-email";
import { getDokployUrl } from "./admin";
import { writeVpsAuditLog } from "./vps-audit";
import { autoProvisionPaidVpsOrder } from "./vps-providers/manager";

export type VpsBillingCycleType =
	| "monthly"
	| "quarterly"
	| "semiannual"
	| "annual";

export function calculateBillingPeriodEnd(
	start: Date,
	cycle: VpsBillingCycleType,
): Date {
	const d = new Date(start);
	const months =
		cycle === "annual"
			? 12
			: cycle === "semiannual"
				? 6
				: cycle === "quarterly"
					? 3
					: 1;
	d.setMonth(d.getMonth() + months);
	return d;
}

export function calculateVpsOrderAmounts(
	plan: typeof vpsPlans.$inferSelect,
	cycle: VpsBillingCycleType,
	includeBackups: boolean,
) {
	const basePriceStr =
		cycle === "annual"
			? plan.annualPrice
			: cycle === "semiannual"
				? plan.semiannualPrice
				: cycle === "quarterly"
					? plan.quarterlyPrice
					: plan.monthlyPrice;

	if (!basePriceStr) {
		throw new Error(`Billing cycle "${cycle}" is not configured for ${plan.name}.`);
	}

	const subtotalAmount = Number(basePriceStr);
	const setupFeeAmount = Number(plan.setupFee || 0);
	const months =
		cycle === "annual"
			? 12
			: cycle === "semiannual"
				? 6
				: cycle === "quarterly"
					? 3
					: 1;
	const backupAddonAmount =
		includeBackups && !plan.backupsIncluded
			? Number(plan.backupAddonPriceMonthly || 0) * months
			: 0;

	const totalAmount = subtotalAmount + setupFeeAmount + backupAddonAmount;
	return {
		subtotalAmount,
		setupFeeAmount,
		backupAddonAmount,
		totalAmount,
	};
}

/**
 * Idempotently marks a VPS order as paid and moves it to pending_provisioning.
 * Never provisions twice on duplicate webhooks or repeated verification calls.
 */
export async function activateVpsOrderOnPayment(params: {
	orderId: string;
	paymentProvider: string;
	paymentReference?: string;
	providerTransactionId?: string;
	metadata?: Record<string, unknown>;
}) {
	const order = await db.query.vpsOrders.findFirst({
		where: eq(vpsOrders.id, params.orderId),
	});
	if (!order) return null;

	// Idempotent guard: already paid / provisioning / active
	if (
		order.paidAt ||
		order.status === "paid" ||
		order.status === "pending_provisioning" ||
		order.status === "provisioning" ||
		order.status === "active"
	) {
		return order;
	}

	const now = new Date();
	const [updated] = await db
		.update(vpsOrders)
		.set({
			status: "pending_provisioning",
			paymentProvider: params.paymentProvider,
			paymentReference: params.paymentReference ?? order.paymentReference,
			providerTransactionId:
				params.providerTransactionId ?? order.providerTransactionId,
			paidAt: now,
			metadata: {
				...(order.metadata || {}),
				...(params.metadata || {}),
			},
			updatedAt: now,
		})
		.where(
			and(
				eq(vpsOrders.id, order.id),
				// Atomic guard against concurrent webhook + poll race
				eq(vpsOrders.status, order.status),
			),
		)
		.returning();

	if (updated) {
		await writeVpsAuditLog({
			organizationId: updated.organizationId,
			orderId: updated.id,
			action: "vps.order.payment_verified",
			targetType: "vps_order",
			targetId: updated.id,
			summary: `Payment verified for VPS order ${updated.orderNumber} (${updated.totalAmount} ${updated.currency})`,
			metadata: {
				paymentProvider: params.paymentProvider,
				paymentReference: params.paymentReference,
				providerTransactionId: params.providerTransactionId,
			},
		});

		try {
			const customer = await db.query.user.findFirst({
				where: eq(userTable.id, updated.userId),
			});
			if (customer?.email) {
				const baseUrl = await getDokployUrl();
				await sendEmail({
					email: customer.email,
					subject: `[${brand.APP_NAME}] Payment Confirmed for VPS Order ${updated.orderNumber}`,
					text: `Thank you! Your payment for order ${updated.orderNumber} is confirmed. Our infrastructure team is now provisioning your VPS. Track status: ${baseUrl}/dashboard/vps/orders`,
				});
			}
		} catch (err) {
			console.error("[vps-billing] Failed to send payment email:", err);
		}

		// Trigger automated provider provisioning if the plan is configured for it
		try {
			await autoProvisionPaidVpsOrder(updated.id);
		} catch (provErr) {
			console.error("[vps-billing] Auto-provisioning trigger error:", provErr);
		}
	}

	return updated ?? order;
}

async function getVpsIntSetting(key: string, fallback: number): Promise<number> {
	const row = await db.query.vpsSettings.findFirst({
		where: eq(vpsSettings.key, key),
	});
	const val = Number.parseInt(row?.value ?? "", 10);
	return Number.isNaN(val) ? fallback : val;
}

/**
 * Processes VPS subscription renewals, grace periods, and suspensions.
 * Never automatically deletes customer data on expiration.
 */
export async function processVpsBillingLifecycle(): Promise<{
	pastDue: number;
	suspended: number;
	terminationReview: number;
}> {
	const now = new Date();
	const graceDays = await getVpsIntSetting("vps_grace_period_days", 5);
	const terminationReviewDays = await getVpsIntSetting(
		"vps_termination_review_days",
		14,
	);

	// 1. ACTIVE -> GRACE_PERIOD when nextBillingDate has passed
	const overdue = await db.query.vpsSubscriptions.findMany({
		where: and(
			eq(vpsSubscriptions.status, "active"),
			lt(vpsSubscriptions.nextBillingDate, now),
		),
	});

	for (const sub of overdue) {
		const graceEnd = new Date(now);
		graceEnd.setDate(graceEnd.getDate() + graceDays);
		await db
			.update(vpsSubscriptions)
			.set({
				status: "grace_period",
				gracePeriodEndsAt: graceEnd,
				updatedAt: now,
			})
			.where(eq(vpsSubscriptions.id, sub.id));
	}

	// 2. GRACE_PERIOD -> SUSPENDED when gracePeriodEndsAt has passed
	const expiredGrace = await db.query.vpsSubscriptions.findMany({
		where: and(
			eq(vpsSubscriptions.status, "grace_period"),
			lt(vpsSubscriptions.gracePeriodEndsAt, now),
		),
	});

	for (const sub of expiredGrace) {
		await db
			.update(vpsSubscriptions)
			.set({
				status: "suspended",
				suspendedAt: now,
				updatedAt: now,
			})
			.where(eq(vpsSubscriptions.id, sub.id));

		await db
			.update(vpsInstances)
			.set({ status: "suspended", updatedAt: now })
			.where(eq(vpsInstances.id, sub.vpsInstanceId));

		await writeVpsAuditLog({
			organizationId: sub.organizationId,
			vpsInstanceId: sub.vpsInstanceId,
			action: "vps.subscription.suspended",
			targetType: "vps_subscription",
			targetId: sub.id,
			summary: "VPS subscription suspended after grace period expiry (data preserved)",
		});
	}

	// 3. SUSPENDED -> TERMINATION_REVIEW (never auto-deletes!)
	const reviewCutoff = new Date(now);
	reviewCutoff.setDate(reviewCutoff.getDate() - terminationReviewDays);
	const readyForReview = await db.query.vpsSubscriptions.findMany({
		where: and(
			eq(vpsSubscriptions.status, "suspended"),
			lt(vpsSubscriptions.suspendedAt, reviewCutoff),
		),
	});

	for (const sub of readyForReview) {
		await db
			.update(vpsSubscriptions)
			.set({ status: "termination_review", updatedAt: now })
			.where(eq(vpsSubscriptions.id, sub.id));
	}

	return {
		pastDue: overdue.length,
		suspended: expiredGrace.length,
		terminationReview: readyForReview.length,
	};
}

