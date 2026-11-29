/**
 * Customer VPS Hosting tRPC Router
 *
 * Strictly enforces multi-tenant isolation (`organizationId = ctx.session.activeOrganizationId`).
 * Never exposes provider costs, internal admin notes, or plaintext credentials on GET routes.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db } from "../../db";
import * as schema from "@dokploy/server/db/schema";
import {
	activateVpsOrderOnPayment,
	calculateVpsOrderAmounts,
	consumeOneTimeRevealToken,
	getProviderCapabilities,
	issueOneTimeRevealToken,
	queueVpsOperation,
	SonicPesaService,
	validateSshPublicKey,
	writeVpsAuditLog,
} from "@dokploy/server";
import { createTRPCRouter, protectedProcedure, publicProcedure } from "../trpc";

export const vpsRouter = createTRPCRouter({
	// ─── Package Catalogue ─────────────────────────────────────

	listPlans: publicProcedure.query(async () => {
		const plans = await db.query.vpsPlans.findMany({
			where: and(
				eq(schema.vpsPlans.status, "published"),
				eq(schema.vpsPlans.isPublic, true),
			),
			with: {
				operatingSystems: true,
			},
			orderBy: (p, { asc }) => [asc(p.sortOrder), asc(p.monthlyPrice)],
		});

		return plans.map((p) => ({
			...p,
			operatingSystems: p.operatingSystems.filter((os) => os.isEnabled),
		}));
	}),

	getPlan: publicProcedure
		.input(z.object({ planId: z.string().min(1) }))
		.query(async ({ input }) => {
			const plan = await db.query.vpsPlans.findFirst({
				where: and(
					eq(schema.vpsPlans.id, input.planId),
					eq(schema.vpsPlans.status, "published"),
					eq(schema.vpsPlans.isPublic, true),
				),
				with: { operatingSystems: true },
			});
			if (!plan) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS package not found." });
			}
			return {
				...plan,
				operatingSystems: plan.operatingSystems.filter((os) => os.isEnabled),
			};
		}),

	getTerms: publicProcedure.query(async () => {
		const row = await db.query.vpsSettings.findFirst({
			where: eq(schema.vpsSettings.key, "vps_terms_of_service"),
		});
		return {
			terms:
				row?.value ||
				"HatDot VPS Hosting provides dedicated virtual private server instances with root access. Customers are responsible for securing their server, maintaining backups, and complying with acceptable use policies (no DDoS, spam, malware, or illegal activity). Offline/stopped servers continue to consume allocated resources and remain billable.",
		};
	}),

	// ─── Orders & Server-Side Payment ──────────────────────────

	listOrders: protectedProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const orders = await db.query.vpsOrders.findMany({
			where: eq(schema.vpsOrders.organizationId, orgId),
			with: { plan: true },
			orderBy: [desc(schema.vpsOrders.createdAt)],
		});

		return orders.map(({ internalNotes: _hidden, ...safe }) => safe);
	}),

	createOrder: protectedProcedure
		.input(
			z.object({
				planId: z.string().min(1),
				osKey: z.string().min(1),
				location: z.string().optional(),
				hostname: z.string().max(64).optional(),
				billingCycle: z.enum(["monthly", "quarterly", "semiannual", "annual"]),
				includeBackups: z.boolean().default(false),
				termsAccepted: z.literal(true, {
					message: "You must accept the VPS service terms to place an order.",
				}),
				idempotencyKey: z.string().min(8).max(128).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const idemKey = input.idempotencyKey || `${orgId}:${input.planId}:${nanoid(12)}`;

			// Idempotency check
			const existing = await db.query.vpsOrders.findFirst({
				where: and(
					eq(schema.vpsOrders.idempotencyKey, idemKey),
					eq(schema.vpsOrders.organizationId, orgId),
				),
			});
			if (existing) {
				const { internalNotes: _hidden, ...safe } = existing;
				return safe;
			}

			const plan = await db.query.vpsPlans.findFirst({
				where: and(
					eq(schema.vpsPlans.id, input.planId),
					eq(schema.vpsPlans.status, "published"),
					eq(schema.vpsPlans.isPublic, true),
				),
				with: { operatingSystems: true },
			});

			if (!plan) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Selected VPS package is not available.",
				});
			}

			if (!plan.isAvailable) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "This VPS package is currently out of stock.",
				});
			}

			const os = plan.operatingSystems.find(
				(o) => o.osKey === input.osKey && o.isEnabled,
			);
			if (!os) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Selected operating system is not supported for this package.",
				});
			}

			if (
				input.location &&
				plan.availableLocations.length > 0 &&
				!plan.availableLocations.includes(input.location)
			) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Selected location is not available for this package.",
				});
			}

			const amounts = calculateVpsOrderAmounts(
				plan,
				input.billingCycle,
				input.includeBackups,
			);

			const orderNumber = `HD-ORD-${Date.now().toString(36).toUpperCase()}-${nanoid(4).toUpperCase()}`;
			const [created] = await db
				.insert(schema.vpsOrders)
				.values({
					id: nanoid(),
					orderNumber,
					organizationId: orgId,
					userId: ctx.user.id,
					planId: plan.id,
					osKey: os.osKey,
					osLabel: `${os.name} ${os.version}`,
					location: input.location ?? plan.availableLocations[0] ?? "Default",
					hostname: input.hostname?.trim() || null,
					billingCycle: input.billingCycle,
					includeBackups: plan.backupsIncluded || input.includeBackups,
					status: "pending_payment",
					subtotalAmount: String(amounts.subtotalAmount),
					setupFeeAmount: String(amounts.setupFeeAmount),
					backupAddonAmount: String(amounts.backupAddonAmount),
					totalAmount: String(amounts.totalAmount),
					currency: plan.currency,
					termsAcceptedAt: new Date(),
					idempotencyKey: idemKey,
				})
				.returning();

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				organizationId: orgId,
				orderId: created!.id,
				action: "vps.order.created",
				targetType: "vps_order",
				targetId: created!.id,
				summary: `Created VPS order ${created!.orderNumber} for ${plan.name} (${input.billingCycle})`,
			});

			const { internalNotes: _hidden, ...safe } = created!;
			return safe;
		}),

	initiateOrderPayment: protectedProcedure
		.input(
			z.object({
				orderId: z.string().min(1),
				provider: z.enum(["sonicpesa", "mpesa", "tigopesa", "airtel", "halopesa"]),
				phone: z.string().min(9).max(20),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const order = await db.query.vpsOrders.findFirst({
				where: and(
					eq(schema.vpsOrders.id, input.orderId),
					eq(schema.vpsOrders.organizationId, orgId),
				),
				with: { plan: true },
			});

			if (!order) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Order not found." });
			}
			if (
				order.paidAt ||
				order.status === "paid" ||
				order.status === "pending_provisioning" ||
				order.status === "active"
			) {
				throw new TRPCError({
					code: "CONFLICT",
					message: "This order has already been paid.",
				});
			}
			if (order.status === "cancelled" || order.status === "refunded") {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Cancelled or refunded orders cannot be paid.",
				});
			}

			const spRes = await SonicPesaService.createOrder({
				buyerEmail: ctx.user.email,
				buyerName: ctx.user.name || "HatDot Customer",
				buyerPhone: input.phone,
				amount: Number(order.totalAmount),
				currency: order.currency,
				metadata: {
					type: "vps_order",
					vpsOrderId: order.id,
					orderNumber: order.orderNumber,
				},
			});

			if (spRes.status === "error" || !spRes.orderId) {
				await db
					.update(schema.vpsOrders)
					.set({
						failureReason: spRes.message || "Payment gateway initiation failed",
						updatedAt: new Date(),
					})
					.where(eq(schema.vpsOrders.id, order.id));
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						spRes.message ||
						"Unable to initiate payment prompt. Please verify your phone number and try again.",
				});
			}

			await db
				.update(schema.vpsOrders)
				.set({
					status: "payment_processing",
					paymentProvider: input.provider,
					paymentReference: spRes.orderId,
					payerPhone: input.phone,
					failureReason: null,
					updatedAt: new Date(),
				})
				.where(eq(schema.vpsOrders.id, order.id));

			return {
				orderId: order.id,
				gatewayOrderId: spRes.orderId,
				reference: spRes.reference || order.orderNumber,
				amount: Number(order.totalAmount),
				currency: order.currency,
			};
		}),

	verifyOrderPayment: protectedProcedure
		.input(z.object({ orderId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const order = await db.query.vpsOrders.findFirst({
				where: and(
					eq(schema.vpsOrders.id, input.orderId),
					eq(schema.vpsOrders.organizationId, orgId),
				),
			});
			if (!order) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Order not found." });
			}
			if (order.paidAt) {
				return { isPaid: true, status: order.status };
			}
			if (!order.paymentReference) {
				return { isPaid: false, status: order.status };
			}

			const spStatus = await SonicPesaService.checkOrderStatus(
				order.paymentReference,
			);
			if (spStatus.paymentStatus === "SUCCESS") {
				const updated = await activateVpsOrderOnPayment({
					orderId: order.id,
					paymentProvider: order.paymentProvider || "sonicpesa",
					paymentReference: order.paymentReference,
					providerTransactionId: spStatus.transid ?? spStatus.reference ?? undefined,
					metadata: { verifiedViaPoll: true, channel: spStatus.channel },
				});
				return { isPaid: true, status: updated?.status || "pending_provisioning" };
			}

			if (
				spStatus.paymentStatus === "FAILED" ||
				spStatus.paymentStatus === "CANCELLED" ||
				spStatus.paymentStatus === "USERCANCELLED" ||
				spStatus.paymentStatus === "REJECTED"
			) {
				await db
					.update(schema.vpsOrders)
					.set({
						status: "pending_payment",
						failureReason: `Payment ${spStatus.paymentStatus.toLowerCase()}. You can retry safely.`,
						updatedAt: new Date(),
					})
					.where(eq(schema.vpsOrders.id, order.id));
				return {
					isPaid: false,
					status: "FAILED",
					message: `Payment ${spStatus.paymentStatus.toLowerCase()}. Please try again.`,
				};
			}

			return { isPaid: false, status: spStatus.paymentStatus };
		}),

	// ─── My VPS Instances ──────────────────────────────────────

	listInstances: protectedProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const instances = await db.query.vpsInstances.findMany({
			where: eq(schema.vpsInstances.organizationId, orgId),
			with: {
				plan: true,
				infrastructure: true,
				subscription: true,
				order: true,
			},
			orderBy: [desc(schema.vpsInstances.createdAt)],
		});

		return instances.map((inst) => ({
			id: inst.id,
			internalId: inst.internalId,
			displayName: inst.displayName,
			status: inst.status,
			monitoringStatus: inst.monitoringStatus,
			backupsEnabled: inst.backupsEnabled,
			activatedAt: inst.activatedAt,
			expiresAt: inst.expiresAt,
			nextRenewalAt: inst.nextRenewalAt,
			publicIpv4: inst.infrastructure.publicIpv4,
			publicIpv6: inst.infrastructure.publicIpv6,
			sshPort: inst.infrastructure.sshPort,
			username: inst.infrastructure.rootUsername,
			osName: inst.infrastructure.osName,
			osVersion: inst.infrastructure.osVersion,
			cpuCores: inst.infrastructure.cpuCores,
			ramMb: inst.infrastructure.ramMb,
			storageGb: inst.infrastructure.storageGb,
			bandwidthGb: inst.infrastructure.bandwidthGb,
			location: inst.infrastructure.location,
			packageName: inst.plan.name,
			billingCycle: inst.subscription?.billingCycle ?? inst.order.billingCycle,
			subscriptionStatus: inst.subscription?.status ?? "active",
		}));
	}),

	getInstance: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
				with: {
					plan: { with: { operatingSystems: true } },
					infrastructure: true,
					subscription: true,
					order: true,
				},
			});

			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}

			return {
				id: inst.id,
				internalId: inst.internalId,
				displayName: inst.displayName,
				status: inst.status,
				monitoringStatus: inst.monitoringStatus,
				lastHealthCheckAt: inst.lastHealthCheckAt,
				backupsEnabled: inst.backupsEnabled,
				activatedAt: inst.activatedAt,
				expiresAt: inst.expiresAt,
				nextRenewalAt: inst.nextRenewalAt,
				publicIpv4: inst.infrastructure.publicIpv4,
				publicIpv6: inst.infrastructure.publicIpv6,
				sshPort: inst.infrastructure.sshPort,
				username: inst.infrastructure.rootUsername,
				osName: inst.infrastructure.osName,
				osVersion: inst.infrastructure.osVersion,
				cpuCores: inst.infrastructure.cpuCores,
				ramMb: inst.infrastructure.ramMb,
				storageGb: inst.infrastructure.storageGb,
				bandwidthGb: inst.infrastructure.bandwidthGb,
				location: inst.infrastructure.location,
				packageName: inst.plan.name,
				capabilities: getProviderCapabilities(inst.infrastructure.provider),
				supportedOperatingSystems: inst.plan.operatingSystems.filter((o) => o.isEnabled),
				subscription: inst.subscription
					? {
						id: inst.subscription.id,
						status: inst.subscription.status,
						billingCycle: inst.subscription.billingCycle,
						price: inst.subscription.price,
						currency: inst.subscription.currency,
						currentPeriodStart: inst.subscription.currentPeriodStart,
						currentPeriodEnd: inst.subscription.currentPeriodEnd,
						nextBillingDate: inst.subscription.nextBillingDate,
						gracePeriodEndsAt: inst.subscription.gracePeriodEndsAt,
						autoRenew: inst.subscription.autoRenew,
					}
					: null,
			};
		}),

	// ─── VPS Operations ────────────────────────────────────────

	listOperations: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}

			return db.query.vpsOperations.findMany({
				where: eq(schema.vpsOperations.vpsInstanceId, inst.id),
				orderBy: [desc(schema.vpsOperations.createdAt)],
				limit: 30,
			});
		}),

	requestOperation: protectedProcedure
		.input(
			z.object({
				vpsInstanceId: z.string().min(1),
				operationType: z.enum(["restart", "shutdown", "power_on", "reinstall"]),
				osKey: z.string().optional(),
				confirmDataLoss: z.boolean().optional(),
				confirmSecondaryAck: z.boolean().optional(),
				backupChecked: z.boolean().optional(),
				idempotencyKey: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			if (input.operationType === "reinstall") {
				if (!input.osKey || !input.confirmDataLoss || !input.confirmSecondaryAck) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message:
							"OS selection and both destructive confirmation acknowledgements are required to reinstall.",
					});
				}
				const inst = await db.query.vpsInstances.findFirst({
					where: and(
						eq(schema.vpsInstances.id, input.vpsInstanceId),
						eq(schema.vpsInstances.organizationId, orgId),
					),
					with: { plan: { with: { operatingSystems: true } } },
				});
				if (!inst) {
					throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
				}
				const validOs = inst.plan.operatingSystems.find(
					(o) => o.osKey === input.osKey && o.isEnabled,
				);
				if (!validOs) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Selected OS is not an administrator-approved image for this package.",
					});
				}
			}

			try {
				return await queueVpsOperation({
					vpsInstanceId: input.vpsInstanceId,
					organizationId: orgId,
					requestedBy: ctx.user.id,
					actorEmail: ctx.user.email,
					actorRole: ctx.user.role,
					operationType: input.operationType,
					payload:
						input.operationType === "reinstall"
							? {
								osKey: input.osKey,
								backupChecked: Boolean(input.backupChecked),
							}
							: undefined,
					idempotencyKey: input.idempotencyKey,
				});
			} catch (err: any) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: err?.message || "Unable to queue operation.",
				});
			}
		}),

	// ─── Credential Security (One-Time Reveal & Rotation) ──────

	getCredentialStatus: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
				with: {
					infrastructure: { with: { credential: true } },
				},
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			const cred = inst.infrastructure.credential;
			return {
				hasCredentials: Boolean(cred),
				authMethod: cred?.authMethod ?? "password",
				rotationRequired: cred?.rotationRequired ?? true,
				revealedCount: cred?.revealedCount ?? 0,
				lastRevealedAt: cred?.lastRevealedAt ?? null,
				rotatedAt: cred?.rotatedAt ?? null,
			};
		}),

	requestRevealToken: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			try {
				return await issueOneTimeRevealToken({
					infrastructureId: inst.infrastructureId,
					vpsInstanceId: inst.id,
					organizationId: orgId,
					actorId: ctx.user.id,
					actorEmail: ctx.user.email,
					actorRole: ctx.user.role,
				});
			} catch (err: any) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: err?.message || "Credentials are not available for reveal.",
				});
			}
		}),

	consumeRevealToken: protectedProcedure
		.input(
			z.object({
				vpsInstanceId: z.string().min(1),
				revealToken: z.string().min(16),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			if (ctx.res) {
				ctx.res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
				ctx.res.setHeader("Pragma", "no-cache");
			}
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			try {
				return await consumeOneTimeRevealToken({
					infrastructureId: inst.infrastructureId,
					rawToken: input.revealToken,
					vpsInstanceId: inst.id,
					organizationId: orgId,
					actorId: ctx.user.id,
					actorEmail: ctx.user.email,
					actorRole: ctx.user.role,
				});
			} catch (err: any) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: err?.message || "Invalid or expired reveal token.",
				});
			}
		}),

	requestCredentialRotation: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			return queueVpsOperation({
				vpsInstanceId: input.vpsInstanceId,
				organizationId: orgId,
				requestedBy: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				operationType: "credential_rotate",
				payload: { reason: "Customer requested root password rotation" },
			});
		}),

	// ─── SSH Public Keys ───────────────────────────────────────

	listSshKeys: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().optional() }).optional())
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			return db.query.vpsSshKeys.findMany({
				where: input?.vpsInstanceId
					? and(
						eq(schema.vpsSshKeys.organizationId, orgId),
						eq(schema.vpsSshKeys.vpsInstanceId, input.vpsInstanceId),
					)
					: eq(schema.vpsSshKeys.organizationId, orgId),
				orderBy: [desc(schema.vpsSshKeys.createdAt)],
			});
		}),

	addSshKey: protectedProcedure
		.input(
			z.object({
				name: z.string().min(1).max(80),
				publicKey: z.string().min(20).max(8192),
				vpsInstanceId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			if (input.vpsInstanceId) {
				const inst = await db.query.vpsInstances.findFirst({
					where: and(
						eq(schema.vpsInstances.id, input.vpsInstanceId),
						eq(schema.vpsInstances.organizationId, orgId),
					),
				});
				if (!inst) {
					throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
				}
			}

			let parsed: ReturnType<typeof validateSshPublicKey>;
			try {
				parsed = validateSshPublicKey(input.publicKey);
			} catch (err: any) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: err?.message || "Invalid SSH public key.",
				});
			}

			const [created] = await db
				.insert(schema.vpsSshKeys)
				.values({
					id: nanoid(),
					organizationId: orgId,
					userId: ctx.user.id,
					vpsInstanceId: input.vpsInstanceId ?? null,
					name: input.name.trim(),
					publicKey: parsed.normalizedKey,
					fingerprint: parsed.fingerprint,
					keyType: parsed.keyType,
				})
				.returning();

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				organizationId: orgId,
				vpsInstanceId: input.vpsInstanceId ?? null,
				action: "vps.ssh_key.added",
				targetType: "vps_ssh_key",
				targetId: created!.id,
				summary: `Added SSH public key "${created!.name}" (${created!.fingerprint})`,
			});

			return created!;
		}),

	deleteSshKey: protectedProcedure
		.input(z.object({ sshKeyId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const deleted = await db
				.delete(schema.vpsSshKeys)
				.where(
					and(
						eq(schema.vpsSshKeys.id, input.sshKeyId),
						eq(schema.vpsSshKeys.organizationId, orgId),
					),
				)
				.returning();
			if (!deleted.length) {
				throw new TRPCError({ code: "NOT_FOUND", message: "SSH key not found." });
			}
			return { success: true };
		}),

	// ─── Backups & Restore ─────────────────────────────────────

	listBackups: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			return db.query.vpsBackups.findMany({
				where: eq(schema.vpsBackups.vpsInstanceId, inst.id),
				orderBy: [desc(schema.vpsBackups.createdAt)],
			});
		}),

	requestBackup: protectedProcedure
		.input(
			z.object({
				vpsInstanceId: z.string().min(1),
				name: z.string().min(1).max(100).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			if (!inst.backupsEnabled) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Backups are not enabled for this VPS package.",
				});
			}

			const backupId = nanoid();
			const [backup] = await db
				.insert(schema.vpsBackups)
				.values({
					id: backupId,
					vpsInstanceId: inst.id,
					organizationId: orgId,
					name:
						input.name?.trim() ||
						`Manual Backup ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
					backupType: "manual",
					status: "pending",
					encrypted: true,
					retentionDays: 14,
					createdBy: ctx.user.id,
				})
				.returning();

			await queueVpsOperation({
				vpsInstanceId: inst.id,
				organizationId: orgId,
				requestedBy: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				operationType: "backup",
				payload: { backupId: backup!.id, name: backup!.name },
			});

			return backup!;
		}),

	requestRestore: protectedProcedure
		.input(
			z.object({
				vpsInstanceId: z.string().min(1),
				backupId: z.string().min(1),
				confirmOverwrite: z.literal(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const backup = await db.query.vpsBackups.findFirst({
				where: and(
					eq(schema.vpsBackups.id, input.backupId),
					eq(schema.vpsBackups.vpsInstanceId, input.vpsInstanceId),
					eq(schema.vpsBackups.organizationId, orgId),
				),
			});
			if (!backup || backup.status !== "completed") {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Only completed backups can be restored.",
				});
			}

			return queueVpsOperation({
				vpsInstanceId: input.vpsInstanceId,
				organizationId: orgId,
				requestedBy: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				operationType: "restore",
				payload: { backupId: backup.id, backupName: backup.name },
			});
		}),

	// ─── Monitoring & Billing ──────────────────────────────────

	getMetrics: protectedProcedure
		.input(z.object({ vpsInstanceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const inst = await db.query.vpsInstances.findFirst({
				where: and(
					eq(schema.vpsInstances.id, input.vpsInstanceId),
					eq(schema.vpsInstances.organizationId, orgId),
				),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS not found." });
			}
			const metrics = await db.query.vpsMonitoringMetrics.findMany({
				where: eq(schema.vpsMonitoringMetrics.vpsInstanceId, inst.id),
				orderBy: [desc(schema.vpsMonitoringMetrics.recordedAt)],
				limit: 24,
			});
			return {
				monitoringStatus: inst.monitoringStatus,
				lastHealthCheckAt: inst.lastHealthCheckAt,
				available: metrics.length > 0,
				metrics,
			};
		}),

	listBillingHistory: protectedProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const [subscriptions, orders] = await Promise.all([
			db.query.vpsSubscriptions.findMany({
				where: eq(schema.vpsSubscriptions.organizationId, orgId),
				with: { plan: true, instance: true },
				orderBy: [desc(schema.vpsSubscriptions.createdAt)],
			}),
			db.query.vpsOrders.findMany({
				where: eq(schema.vpsOrders.organizationId, orgId),
				with: { plan: true },
				orderBy: [desc(schema.vpsOrders.createdAt)],
			}),
		]);

		return {
			subscriptions,
			orders: orders.map(({ internalNotes: _hidden, ...safe }) => safe),
		};
	}),
});
