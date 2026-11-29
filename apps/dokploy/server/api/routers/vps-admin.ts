/**
 * Administrator VPS Hosting tRPC Router
 *
 * Strictly protected by `platformAdminProcedure` (`ctx.user.isPlatformAdmin === true`).
 * Manages VPS packages, orders, Spaceship infrastructure inventory, 10-point security
 * verification checklist, transactional assignment, encrypted credential management,
 * admin-assisted operations, backups, financial overview, and immutable audit logs.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db } from "../../db";
import * as schema from "@dokploy/server/db/schema";
import {
	activateVpsOrderOnPayment,
	assignVpsToOrder,
	autoProvisionPaidVpsOrder,
	completeVpsOperation,
	encryptVpsPassword,
	failVpsOperation,
	generateSecureRootPassword,
	getVpsProvider,
	getVpsProvidersSanitizedStatus,
	isChecklistComplete,
	isValidIpv4,
	isValidIpv6,
	issueOneTimeRevealToken,
	reconcileVpsProviders,
	updateContaboCredentials,
	updateHetznerCredentials,
	validateOrderTransition,
	writeVpsAuditLog,
} from "@dokploy/server";
import { createTRPCRouter, platformAdminProcedure } from "../trpc";

export const vpsAdminRouter = createTRPCRouter({
	// ─── Overview KPIs ─────────────────────────────────────────

	getOverview: platformAdminProcedure.query(async () => {
		const [instances, orders, infra, subs] = await Promise.all([
			db.query.vpsInstances.findMany(),
			db.query.vpsOrders.findMany(),
			db.query.vpsInfrastructure.findMany(),
			db.query.vpsSubscriptions.findMany(),
		]);

		const activeVps = instances.filter((i) => i.status === "running" || i.status === "stopped").length;
		const suspendedVps = instances.filter((i) => i.status === "suspended").length;
		const expiredVps = instances.filter((i) => i.status === "expired").length;
		const pendingProvisioning = orders.filter(
			(o) => o.status === "paid" || o.status === "pending_provisioning" || o.status === "provisioning",
		).length;
		const unassignedInventory = infra.filter((s) => s.status === "unassigned").length;

		let mrr = 0;
		for (const s of subs) {
			if (s.status === "active" || s.status === "grace_period") {
				const p = Number(s.price || 0);
				mrr +=
					s.billingCycle === "annual"
						? p / 12
						: s.billingCycle === "semiannual"
							? p / 6
							: s.billingCycle === "quarterly"
								? p / 3
								: p;
			}
		}

		const outstandingPayments = orders
			.filter((o) => o.status === "pending_payment" || o.status === "payment_processing")
			.reduce((sum, o) => sum + Number(o.totalAmount || 0), 0);

		const providerMonthlyCosts = infra
			.filter((s) => s.status !== "archived" && s.purchaseCost)
			.reduce((sum, s) => {
				const c = Number(s.purchaseCost || 0);
				return (
					sum +
					(s.providerBillingPeriod === "annual"
						? c / 12
						: s.providerBillingPeriod === "semiannual"
							? c / 6
							: s.providerBillingPeriod === "quarterly"
								? c / 3
								: c)
				);
			}, 0);

		return {
			totalVps: instances.length,
			activeVps,
			pendingProvisioning,
			suspendedVps,
			expiredVps,
			unassignedInventory,
			mrr: Math.round(mrr),
			outstandingPayments: Math.round(outstandingPayments),
			providerMonthlyCosts: Math.round(providerMonthlyCosts * 100) / 100,
		};
	}),

	// ─── Package Management ────────────────────────────────────

	listPlans: platformAdminProcedure.query(async () => {
		return db.query.vpsPlans.findMany({
			with: { operatingSystems: true },
			orderBy: (p, { asc }) => [asc(p.sortOrder), asc(p.createdAt)],
		});
	}),

	savePlan: platformAdminProcedure
		.input(
			z.object({
				id: z.string().optional(),
				name: z.string().min(2).max(100),
				slug: z.string().min(2).max(100),
				description: z.string().optional(),
				cpuCores: z.number().int().min(1),
				ramMb: z.number().int().min(256),
				storageGb: z.number().int().min(5),
				storageType: z.string().default("NVMe SSD"),
				bandwidthGb: z.number().int().min(10),
				networkSpeedMbps: z.number().int().nullable().optional(),
				ipv4Count: z.number().int().min(0).default(1),
				ipv6Supported: z.boolean().default(true),
				backupsIncluded: z.boolean().default(false),
				backupAddonPriceMonthly: z.string().default("0"),
				monthlyPrice: z.string(),
				quarterlyPrice: z.string().nullable().optional(),
				semiannualPrice: z.string().nullable().optional(),
				annualPrice: z.string().nullable().optional(),
				setupFee: z.string().default("0"),
				renewalPrice: z.string().nullable().optional(),
				currency: z.string().default("TZS"),
				availableLocations: z.array(z.string()).default(["US-East", "EU-Central"]),
				includedFeatures: z.array(z.string()).default([]),
				restrictions: z.string().nullable().optional(),
				status: z.enum(["draft", "published", "unpublished", "archived"]).default("published"),
				isPublic: z.boolean().default(true),
				isFeatured: z.boolean().default(false),
				isAvailable: z.boolean().default(true),
				sortOrder: z.number().int().default(10),
				providerType: z.enum(["manual", "hetzner", "contabo"]).default("manual"),
				providerPlanCode: z.string().nullable().optional(),
				providerRegion: z.string().nullable().optional(),
				autoProvision: z.boolean().default(false),
				operatingSystems: z
					.array(
						z.object({
							osKey: z.string().min(1),
							name: z.string().min(1),
							version: z.string().min(1),
							architecture: z.string().default("x86_64"),
							isDefault: z.boolean().default(false),
							isEnabled: z.boolean().default(true),
						}),
					)
					.default([
						{
							osKey: "ubuntu-24.04",
							name: "Ubuntu",
							version: "24.04 LTS",
							architecture: "x86_64",
							isDefault: true,
							isEnabled: true,
						},
						{
							osKey: "debian-12",
							name: "Debian",
							version: "12 Bookworm",
							architecture: "x86_64",
							isDefault: false,
							isEnabled: true,
						},
					]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const planId = input.id || nanoid();
			const values = {
				name: input.name.trim(),
				slug: input.slug.trim().toLowerCase(),
				description: input.description ?? null,
				cpuCores: input.cpuCores,
				ramMb: input.ramMb,
				storageGb: input.storageGb,
				storageType: input.storageType,
				bandwidthGb: input.bandwidthGb,
				networkSpeedMbps: input.networkSpeedMbps ?? null,
				ipv4Count: input.ipv4Count,
				ipv6Supported: input.ipv6Supported,
				backupsIncluded: input.backupsIncluded,
				backupAddonPriceMonthly: input.backupAddonPriceMonthly,
				monthlyPrice: input.monthlyPrice,
				quarterlyPrice: input.quarterlyPrice ?? null,
				semiannualPrice: input.semiannualPrice ?? null,
				annualPrice: input.annualPrice ?? null,
				setupFee: input.setupFee,
				renewalPrice: input.renewalPrice ?? null,
				currency: input.currency,
				availableLocations: input.availableLocations,
				includedFeatures: input.includedFeatures,
				restrictions: input.restrictions ?? null,
				status: input.status,
				isPublic: input.isPublic,
				isFeatured: input.isFeatured,
				isAvailable: input.isAvailable,
				sortOrder: input.sortOrder,
				providerType: input.providerType,
				providerPlanCode: input.providerPlanCode ?? null,
				providerRegion: input.providerRegion ?? null,
				autoProvision: input.autoProvision,
				updatedAt: new Date(),
			};

			await db.transaction(async (tx) => {
				if (input.id) {
					await tx
						.update(schema.vpsPlans)
						.set(values)
						.where(eq(schema.vpsPlans.id, input.id));
					await tx
						.delete(schema.vpsPlanOperatingSystems)
						.where(eq(schema.vpsPlanOperatingSystems.planId, input.id));
				} else {
					await tx.insert(schema.vpsPlans).values({ id: planId, ...values });
				}

				if (input.operatingSystems.length > 0) {
					await tx.insert(schema.vpsPlanOperatingSystems).values(
						input.operatingSystems.map((os) => ({
							id: nanoid(),
							planId,
							osKey: os.osKey,
							name: os.name,
							version: os.version,
							architecture: os.architecture,
							isDefault: os.isDefault,
							isEnabled: os.isEnabled,
						})),
					);
				}
			});

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: input.id ? "vps.plan.updated" : "vps.plan.created",
				targetType: "vps_plan",
				targetId: planId,
				summary: `${input.id ? "Updated" : "Created"} VPS package "${input.name}"`,
			});

			return { id: planId };
		}),

	togglePlanStatus: platformAdminProcedure
		.input(
			z.object({
				planId: z.string().min(1),
				status: z.enum(["draft", "published", "unpublished", "archived"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await db
				.update(schema.vpsPlans)
				.set({ status: input.status, updatedAt: new Date() })
				.where(eq(schema.vpsPlans.id, input.planId));

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.plan.status_changed",
				targetType: "vps_plan",
				targetId: input.planId,
				summary: `Changed VPS plan status to ${input.status}`,
			});
			return { success: true };
		}),

	// ─── Orders Management ─────────────────────────────────────

	listOrders: platformAdminProcedure
		.input(z.object({ status: z.string().optional() }).optional())
		.query(async ({ input }) => {
			const orders = await db.query.vpsOrders.findMany({
				where: input?.status
					? eq(schema.vpsOrders.status, input.status as any)
					: undefined,
				with: { plan: true, user: true, organization: true },
				orderBy: [desc(schema.vpsOrders.createdAt)],
			});
			return orders.map((o) => ({
				...o,
				customerEmail: o.user.email,
				customerName: `${o.user.firstName || ""} ${o.user.lastName || ""}`.trim() || o.user.email,
				organizationName: o.organization.name,
			}));
		}),

	verifyManualOrderPayment: platformAdminProcedure
		.input(
			z.object({
				orderId: z.string().min(1),
				paymentReference: z.string().min(3),
				notes: z.string().min(3),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const updated = await activateVpsOrderOnPayment({
				orderId: input.orderId,
				paymentProvider: "manual_admin_verified",
				paymentReference: input.paymentReference,
				metadata: {
					verifiedByAdminId: ctx.user.id,
					verificationNotes: input.notes,
				},
			});
			if (!updated) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Order not found." });
			}
			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				organizationId: updated.organizationId,
				orderId: updated.id,
				action: "vps.order.manual_payment_verified",
				targetType: "vps_order",
				targetId: updated.id,
				summary: `Admin verified manual payment (${input.paymentReference}) for ${updated.orderNumber}`,
			});
			return updated;
		}),

	updateOrderStatus: platformAdminProcedure
		.input(
			z.object({
				orderId: z.string().min(1),
				status: z.enum([
					"pending_payment",
					"payment_processing",
					"paid",
					"pending_provisioning",
					"provisioning",
					"active",
					"failed_provisioning",
					"suspended",
					"expired",
					"cancellation_requested",
					"cancelled",
					"refunded",
				]),
				internalNotes: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const order = await db.query.vpsOrders.findFirst({
				where: eq(schema.vpsOrders.id, input.orderId),
			});
			if (!order) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Order not found." });
			}
			if (!validateOrderTransition(order.status, input.status)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Invalid order status transition from "${order.status}" to "${input.status}".`,
				});
			}

			const [updated] = await db
				.update(schema.vpsOrders)
				.set({
					status: input.status,
					internalNotes:
						input.internalNotes !== undefined
							? input.internalNotes
							: order.internalNotes,
					updatedAt: new Date(),
				})
				.where(eq(schema.vpsOrders.id, order.id))
				.returning();

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				organizationId: order.organizationId,
				orderId: order.id,
				action: "vps.order.status_updated",
				targetType: "vps_order",
				targetId: order.id,
				summary: `Order ${order.orderNumber} transitioned ${order.status} -> ${input.status}`,
			});

			return updated!;
		}),

	// ─── Infrastructure Inventory & Provisioning ───────────────

	listInventory: platformAdminProcedure.query(async () => {
		const list = await db.query.vpsInfrastructure.findMany({
			with: {
				credential: {
					columns: {
						id: true,
						authMethod: true,
						rotationRequired: true,
						revealedCount: true,
						lastRevealedAt: true,
						keyVersion: true,
					},
				},
				instance: {
					columns: {
						id: true,
						internalId: true,
						organizationId: true,
						status: true,
					},
				},
			},
			orderBy: [desc(schema.vpsInfrastructure.createdAt)],
		});
		return list;
	}),

	registerInfrastructure: platformAdminProcedure
		.input(
			z.object({
				vpsName: z.string().min(2).max(120),
				provider: z.string().default("spaceship"),
				providerServerId: z.string().optional(),
				publicIpv4: z.string().min(7),
				publicIpv6: z.string().optional(),
				sshPort: z.number().int().min(1).max(65535).default(22),
				rootUsername: z.string().min(1).default("root"),
				osName: z.string().min(1),
				osVersion: z.string().min(1),
				cpuCores: z.number().int().min(1),
				ramMb: z.number().int().min(256),
				storageGb: z.number().int().min(5),
				bandwidthGb: z.number().int().min(10),
				location: z.string().min(1),
				purchaseCost: z.string().optional(),
				purchaseCurrency: z.string().default("USD"),
				providerBillingPeriod: z
					.enum(["monthly", "quarterly", "semiannual", "annual"])
					.default("monthly"),
				providerRenewalDate: z.string().optional(),
				notes: z.string().optional(),
				authMethod: z.enum(["password", "ssh_key", "both"]).default("password"),
				initialRootPassword: z.string().min(8).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (!isValidIpv4(input.publicIpv4)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Invalid public IPv4 address.",
				});
			}
			if (input.publicIpv6?.trim() && !isValidIpv6(input.publicIpv6)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Invalid public IPv6 address.",
				});
			}

			const infraId = nanoid();
			const rawPassword =
				input.initialRootPassword?.trim() || generateSecureRootPassword();
			const encryptedPassword = encryptVpsPassword(rawPassword);

			await db.transaction(async (tx) => {
				await tx.insert(schema.vpsInfrastructure).values({
					id: infraId,
					vpsName: input.vpsName.trim(),
					provider: input.provider.trim(),
					providerServerId: input.providerServerId?.trim() || null,
					publicIpv4: input.publicIpv4.trim(),
					publicIpv6: input.publicIpv6?.trim() || null,
					sshPort: input.sshPort,
					rootUsername: input.rootUsername.trim(),
					osName: input.osName.trim(),
					osVersion: input.osVersion.trim(),
					cpuCores: input.cpuCores,
					ramMb: input.ramMb,
					storageGb: input.storageGb,
					bandwidthGb: input.bandwidthGb,
					location: input.location.trim(),
					purchaseCost: input.purchaseCost || null,
					purchaseCurrency: input.purchaseCurrency,
					providerBillingPeriod: input.providerBillingPeriod,
					providerRenewalDate: input.providerRenewalDate
						? new Date(input.providerRenewalDate)
						: null,
					notes: input.notes || null,
					status: "unassigned",
					checklistCompleted: false,
					createdBy: ctx.user.id,
				});

				await tx.insert(schema.vpsCredentials).values({
					id: nanoid(),
					infrastructureId: infraId,
					encryptedRootPassword: encryptedPassword,
					keyVersion: "v1",
					authMethod: input.authMethod,
					rotationRequired: true,
					createdBy: ctx.user.id,
				});
			});

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.infrastructure.registered",
				targetType: "vps_infrastructure",
				targetId: infraId,
				summary: `Registered ${input.provider} VPS "${input.vpsName}" (${input.publicIpv4}) with encrypted credentials`,
			});

			return { id: infraId };
		}),

	verifyChecklist: platformAdminProcedure
		.input(
			z.object({
				infrastructureId: z.string().min(1),
				checklist: z.object({
					vpsAccessible: z.boolean(),
					correctOsInstalled: z.boolean(),
					securityUpdatesApplied: z.boolean(),
					rootAuthConfigured: z.boolean(),
					firewallConfigured: z.boolean(),
					sshAccessWorks: z.boolean(),
					specsVerified: z.boolean(),
					backupPolicyConfigured: z.boolean(),
					initialCredentialsReady: z.boolean(),
					readyForHandover: z.boolean(),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const complete = isChecklistComplete(input.checklist);
			const now = new Date();
			await db
				.update(schema.vpsInfrastructure)
				.set({
					checklistData: input.checklist,
					checklistCompleted: complete,
					verifiedBy: complete ? ctx.user.id : null,
					verifiedAt: complete ? now : null,
					updatedAt: now,
				})
				.where(eq(schema.vpsInfrastructure.id, input.infrastructureId));

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.infrastructure.checklist_updated",
				targetType: "vps_infrastructure",
				targetId: input.infrastructureId,
				summary: complete
					? "Completed 10-point security verification checklist"
					: "Updated partial security verification checklist",
			});

			return { checklistCompleted: complete };
		}),

	archiveInfrastructure: platformAdminProcedure
		.input(z.object({ infrastructureId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const infra = await db.query.vpsInfrastructure.findFirst({
				where: eq(schema.vpsInfrastructure.id, input.infrastructureId),
			});
			if (!infra) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS infrastructure not found." });
			}
			if (infra.status === "assigned") {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Cannot archive an assigned VPS. Unassign or terminate the instance first.",
				});
			}
			await db
				.update(schema.vpsInfrastructure)
				.set({ status: "archived", updatedAt: new Date() })
				.where(eq(schema.vpsInfrastructure.id, infra.id));

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.infrastructure.archived",
				targetType: "vps_infrastructure",
				targetId: infra.id,
				summary: `Archived VPS infrastructure ${infra.vpsName} (${infra.publicIpv4})`,
			});
			return { success: true };
		}),

	assignVpsToOrder: platformAdminProcedure
		.input(
			z.object({
				orderId: z.string().min(1),
				infrastructureId: z.string().min(1),
				displayName: z.string().optional(),
				specExceptionApproved: z.boolean().optional(),
				specExceptionReason: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				return await assignVpsToOrder({
					orderId: input.orderId,
					infrastructureId: input.infrastructureId,
					adminUser: {
						id: ctx.user.id,
						email: ctx.user.email,
						role: ctx.user.role,
					},
					displayName: input.displayName,
					specExceptionApproved: input.specExceptionApproved,
					specExceptionReason: input.specExceptionReason,
				});
			} catch (err: any) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: err?.message || "Failed to assign VPS to order.",
				});
			}
		}),

	// ─── Instances, Suspension, Credentials & Operations ───────

	listInstances: platformAdminProcedure.query(async () => {
		return db.query.vpsInstances.findMany({
			with: {
				plan: true,
				infrastructure: true,
				subscription: true,
				user: { columns: { id: true, email: true, firstName: true, lastName: true } },
				organization: { columns: { id: true, name: true } },
			},
			orderBy: [desc(schema.vpsInstances.createdAt)],
		});
	}),

	setInstanceStatus: platformAdminProcedure
		.input(
			z.object({
				vpsInstanceId: z.string().min(1),
				action: z.enum(["suspend", "reactivate", "terminate"]),
				reason: z.string().min(3),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const inst = await db.query.vpsInstances.findFirst({
				where: eq(schema.vpsInstances.id, input.vpsInstanceId),
			});
			if (!inst) {
				throw new TRPCError({ code: "NOT_FOUND", message: "VPS instance not found." });
			}

			const now = new Date();
			const newInstStatus =
				input.action === "suspend"
					? "suspended"
					: input.action === "reactivate"
						? "running"
						: "terminated";
			const newSubStatus =
				input.action === "suspend"
					? "suspended"
					: input.action === "reactivate"
						? "active"
						: "terminated";

			await db
				.update(schema.vpsInstances)
				.set({ status: newInstStatus, updatedAt: now })
				.where(eq(schema.vpsInstances.id, inst.id));

			await db
				.update(schema.vpsSubscriptions)
				.set({
					status: newSubStatus,
					suspendedAt: input.action === "suspend" ? now : null,
					terminatedAt: input.action === "terminate" ? now : null,
					updatedAt: now,
				})
				.where(eq(schema.vpsSubscriptions.vpsInstanceId, inst.id));

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				organizationId: inst.organizationId,
				vpsInstanceId: inst.id,
				action: `vps.instance.${input.action}`,
				targetType: "vps_instance",
				targetId: inst.id,
				summary: `${input.action.toUpperCase()} ${inst.internalId}: ${input.reason}`,
			});

			return { status: newInstStatus };
		}),

	rotateCredential: platformAdminProcedure
		.input(
			z.object({
				infrastructureId: z.string().min(1),
				newPassword: z.string().min(10).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const rawPassword = input.newPassword?.trim() || generateSecureRootPassword();
			const encrypted = encryptVpsPassword(rawPassword);
			const now = new Date();

			await db
				.update(schema.vpsCredentials)
				.set({
					encryptedRootPassword: encrypted,
					oneTimeRevealTokenHash: null,
					revealTokenExpiresAt: null,
					revealConsumedAt: null,
					rotationRequired: true,
					rotatedAt: now,
					updatedAt: now,
				})
				.where(eq(schema.vpsCredentials.infrastructureId, input.infrastructureId));

			const tokenInfo = await issueOneTimeRevealToken({
				infrastructureId: input.infrastructureId,
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
			});

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.credential.rotated",
				targetType: "vps_credential",
				targetId: input.infrastructureId,
				summary: "Administrator rotated root credentials and invalidated old reveal tokens",
			});

			return { success: true, expiresAt: tokenInfo.expiresAt };
		}),

	listOperations: platformAdminProcedure.query(async () => {
		return db.query.vpsOperations.findMany({
			with: {
				instance: {
					with: { infrastructure: true },
				},
				requester: { columns: { id: true, email: true, firstName: true } },
			},
			orderBy: [desc(schema.vpsOperations.createdAt)],
			limit: 100,
		});
	}),

	completeOperation: platformAdminProcedure
		.input(
			z.object({
				operationId: z.string().min(1),
				resultMessage: z.string().optional(),
				newInstanceStatus: z
					.enum(["running", "stopped", "restarting", "suspended"])
					.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return completeVpsOperation({
				operationId: input.operationId,
				adminUser: {
					id: ctx.user.id,
					email: ctx.user.email,
					role: ctx.user.role,
				},
				resultMessage: input.resultMessage,
				newInstanceStatus: input.newInstanceStatus,
			});
		}),

	failOperation: platformAdminProcedure
		.input(
			z.object({
				operationId: z.string().min(1),
				failureReason: z.string().min(3),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return failVpsOperation({
				operationId: input.operationId,
				adminUser: {
					id: ctx.user.id,
					email: ctx.user.email,
					role: ctx.user.role,
				},
				failureReason: input.failureReason,
			});
		}),

	// ─── Backups Administration ────────────────────────────────

	listBackups: platformAdminProcedure.query(async () => {
		return db.query.vpsBackups.findMany({
			with: {
				instance: { columns: { id: true, internalId: true, displayName: true } },
			},
			orderBy: [desc(schema.vpsBackups.createdAt)],
			limit: 100,
		});
	}),

	updateBackupStatus: platformAdminProcedure
		.input(
			z.object({
				backupId: z.string().min(1),
				status: z.enum(["in_progress", "completed", "failed", "deleted"]),
				sizeMb: z.number().int().optional(),
				storageLocation: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const now = new Date();
			const [updated] = await db
				.update(schema.vpsBackups)
				.set({
					status: input.status,
					sizeMb: input.sizeMb,
					storageLocation: input.storageLocation,
					completedAt: input.status === "completed" ? now : undefined,
					updatedAt: now,
				})
				.where(eq(schema.vpsBackups.id, input.backupId))
				.returning();

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				vpsInstanceId: updated?.vpsInstanceId,
				action: "vps.backup.status_updated",
				targetType: "vps_backup",
				targetId: input.backupId,
				summary: `Updated backup status to ${input.status}`,
			});
			return updated;
		}),

	// ─── Audit Logs & Settings ─────────────────────────────────

	listAuditLogs: platformAdminProcedure
		.input(z.object({ limit: z.number().int().min(1).max(200).default(100) }).optional())
		.query(async ({ input }) => {
			return db.query.vpsAuditLogs.findMany({
				orderBy: [desc(schema.vpsAuditLogs.createdAt)],
				limit: input?.limit ?? 100,
			});
		}),

	getSettings: platformAdminProcedure.query(async () => {
		return db.query.vpsSettings.findMany();
	}),

	updateSetting: platformAdminProcedure
		.input(
			z.object({
				key: z.string().min(1).max(100),
				value: z.string(),
				description: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await db
				.insert(schema.vpsSettings)
				.values({
					key: input.key,
					value: input.value,
					description: input.description ?? null,
					updatedBy: ctx.user.id,
					updatedAt: new Date(),
				})
				.onConflictDoUpdate({
					target: schema.vpsSettings.key,
					set: {
						value: input.value,
						description: input.description ?? undefined,
						updatedBy: ctx.user.id,
						updatedAt: new Date(),
					},
				});

			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.setting.updated",
				targetType: "vps_setting",
				targetId: input.key,
				summary: `Updated VPS setting "${input.key}"`,
			});
			return { success: true };
		}),

	// ─── Multi-Provider Adapter Configuration & Reconciliation ─

	getProviderStatuses: platformAdminProcedure.query(async () => {
		return getVpsProvidersSanitizedStatus();
	}),

	saveHetznerCredentials: platformAdminProcedure
		.input(
			z.object({
				enabled: z.boolean().optional(),
				apiToken: z.string().nullable().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const status = await updateHetznerCredentials(input);
			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.provider.hetzner_updated",
				targetType: "vps_provider",
				targetId: "hetzner",
				summary: `Updated Hetzner Cloud provider config (enabled=${status.hetzner.enabled})`,
			});
			return status;
		}),

	saveContaboCredentials: platformAdminProcedure
		.input(
			z.object({
				enabled: z.boolean().optional(),
				clientId: z.string().nullable().optional(),
				clientSecret: z.string().nullable().optional(),
				apiUser: z.string().nullable().optional(),
				apiPassword: z.string().nullable().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const status = await updateContaboCredentials(input);
			await writeVpsAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				actorRole: ctx.user.role,
				action: "vps.provider.contabo_updated",
				targetType: "vps_provider",
				targetId: "contabo",
				summary: `Updated Contabo provider config (enabled=${status.contabo.enabled})`,
			});
			return status;
		}),

	testVpsProviderConnection: platformAdminProcedure
		.input(z.object({ provider: z.enum(["manual", "hetzner", "contabo"]) }))
		.mutation(async ({ input }) => {
			return getVpsProvider(input.provider).testConnection();
		}),

	reconcileProviders: platformAdminProcedure.mutation(async ({ ctx }) => {
		const report = await reconcileVpsProviders();
		await writeVpsAuditLog({
			actorId: ctx.user.id,
			actorEmail: ctx.user.email,
			actorRole: ctx.user.role,
			action: "vps.provider.reconciled",
			targetType: "vps_provider",
			summary: `Ran VPS provider reconciliation across ${report.length} automated provider(s)`,
		});
		return report;
	}),

	retryAutoProvision: platformAdminProcedure
		.input(z.object({ orderId: z.string().min(1) }))
		.mutation(async ({ input }) => {
			return autoProvisionPaidVpsOrder(input.orderId);
		}),
});

