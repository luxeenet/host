import {
	createAndSyncDomainContact,
	createDomainOrder,
	deleteSpaceshipDnsRecords,
	getSpaceshipDomainInfo,
	getSpaceshipTransferAuthCode,
	initiateDomainOrderPayment,
	listSpaceshipDnsRecords,
	normalizeDomainName,
	sanitizeOrderForCustomer,
	saveSpaceshipDnsRecords,
	searchDomainAvailabilityAndPrice,
	syncCustomerDomainStatus,
	updateSpaceshipAutorenew,
	updateSpaceshipNameservers,
	updateSpaceshipPrivacy,
	updateSpaceshipTransferLock,
	verifyAndFulfillDomainOrderPayment,
	writeDomainAuditLog,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import {
	customerDomains,
	domainContacts,
	domainOrders,
} from "@dokploy/server/db/schema";
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
	createTRPCRouter,
	protectedProcedure,
	publicProcedure,
} from "../trpc";

async function assertDomainOwnership(
	domainName: string,
	organizationId: string,
) {
	const normalized = normalizeDomainName(domainName);
	const domain = await db.query.customerDomains.findFirst({
		where: and(
			eq(customerDomains.domainName, normalized),
			eq(customerDomains.organizationId, organizationId),
		),
	});
	if (!domain) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Domain not found or does not belong to your organization.",
		});
	}
	return domain;
}

export const domainResellerRouter = createTRPCRouter({
	searchDomain: publicProcedure
		.input(
			z.object({
				query: z.string().min(2).max(120),
				years: z.number().int().min(1).max(10).default(1),
			}),
		)
		.query(async ({ input }) => {
			return searchDomainAvailabilityAndPrice(input.query, input.years);
		}),

	listContacts: protectedProcedure.query(async ({ ctx }) => {
		return db.query.domainContacts.findMany({
			where: eq(
				domainContacts.organizationId,
				ctx.session.activeOrganizationId,
			),
			orderBy: [desc(domainContacts.createdAt)],
		});
	}),

	createContact: protectedProcedure
		.input(
			z.object({
				firstName: z.string().min(1).max(80),
				lastName: z.string().min(1).max(80),
				organizationName: z.string().max(120).optional(),
				email: z.string().email(),
				address1: z.string().min(2).max(200),
				address2: z.string().max(200).optional(),
				city: z.string().min(1).max(100),
				country: z.string().length(2),
				stateProvince: z.string().max(100).optional(),
				postalCode: z.string().max(30).optional(),
				phone: z.string().min(7).max(30),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return createAndSyncDomainContact({
				organizationId: ctx.session.activeOrganizationId,
				userId: ctx.user.id,
				...input,
			});
		}),

	createOrder: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3).max(253),
				orderType: z.enum(["register", "renew", "transfer"]).default("register"),
				years: z.number().int().min(1).max(10).default(1),
				contactId: z.string().optional(),
				autoRenew: z.boolean().default(false),
				privacyHigh: z.boolean().default(true),
				authCode: z.string().max(128).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return createDomainOrder({
				organizationId: ctx.session.activeOrganizationId,
				userId: ctx.user.id,
				actorEmail: ctx.user.email,
				...input,
			});
		}),

	initiateOrderPayment: protectedProcedure
		.input(
			z.object({
				orderId: z.string().min(1),
				payerPhone: z.string().min(9).max(20),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return initiateDomainOrderPayment({
				orderId: input.orderId,
				organizationId: ctx.session.activeOrganizationId,
				userId: ctx.user.id,
				payerPhone: input.payerPhone,
				buyerName: ctx.user.name || ctx.user.email,
				buyerEmail: ctx.user.email,
			});
		}),

	verifyOrderPayment: protectedProcedure
		.input(z.object({ orderId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			return verifyAndFulfillDomainOrderPayment({
				orderId: input.orderId,
				organizationId: ctx.session.activeOrganizationId,
				actorEmail: ctx.user.email,
			});
		}),

	listOrders: protectedProcedure.query(async ({ ctx }) => {
		const orders = await db.query.domainOrders.findMany({
			where: eq(
				domainOrders.organizationId,
				ctx.session.activeOrganizationId,
			),
			orderBy: [desc(domainOrders.createdAt)],
		});
		return orders.map(sanitizeOrderForCustomer);
	}),

	listMyDomains: protectedProcedure.query(async ({ ctx }) => {
		return db.query.customerDomains.findMany({
			where: eq(
				customerDomains.organizationId,
				ctx.session.activeOrganizationId,
			),
			orderBy: [desc(customerDomains.createdAt)],
		});
	}),

	getDomainDetails: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.query(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			let liveInfo = null;
			try {
				liveInfo = await getSpaceshipDomainInfo(record.domainName);
			} catch {
				// Fallback to cached DB state if Spaceship info is temporarily unavailable
			}
			return {
				domain: record,
				liveInfo,
			};
		}),

	syncDomainStatus: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.mutation(async ({ ctx, input }) => {
			return syncCustomerDomainStatus(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
		}),

	updateNameservers: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				provider: z.enum(["basic", "custom"]),
				hosts: z.array(z.string().min(3)).max(12).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			if (input.provider === "custom" && (!input.hosts || input.hosts.length < 2)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Custom nameservers require at least 2 nameserver hostnames.",
				});
			}
			await updateSpaceshipNameservers(record.domainName, {
				provider: input.provider,
				hosts: input.provider === "custom" ? input.hosts : undefined,
			});
			const [updated] = await db
				.update(customerDomains)
				.set({
					nameserverProvider: input.provider,
					nameservers: input.provider === "custom" ? input.hosts ?? [] : [],
					lastSyncedAt: new Date(),
					updatedAt: new Date(),
				})
				.where(eq(customerDomains.id, record.id))
				.returning();

			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				organizationId: ctx.session.activeOrganizationId,
				domainName: record.domainName,
				action: "domain.nameservers_updated",
				summary: `Updated nameservers to ${input.provider}${input.hosts?.length ? ` (${input.hosts.join(", ")})` : ""}`,
			});
			return updated;
		}),

	updateAutorenew: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				isEnabled: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			await updateSpaceshipAutorenew(record.domainName, input.isEnabled);
			const [updated] = await db
				.update(customerDomains)
				.set({
					autoRenew: input.isEnabled,
					updatedAt: new Date(),
				})
				.where(eq(customerDomains.id, record.id))
				.returning();
			return updated;
		}),

	updatePrivacy: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				privacyLevel: z.enum(["high", "public"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			await updateSpaceshipPrivacy(record.domainName, input.privacyLevel);
			const [updated] = await db
				.update(customerDomains)
				.set({
					privacyLevel: input.privacyLevel,
					updatedAt: new Date(),
				})
				.where(eq(customerDomains.id, record.id))
				.returning();
			return updated;
		}),

	updateTransferLock: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				isLocked: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			await updateSpaceshipTransferLock(record.domainName, input.isLocked);
			const [updated] = await db
				.update(customerDomains)
				.set({
					transferLocked: input.isLocked,
					updatedAt: new Date(),
				})
				.where(eq(customerDomains.id, record.id))
				.returning();
			return updated;
		}),

	getAuthCode: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			const result = await getSpaceshipTransferAuthCode(record.domainName);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				organizationId: ctx.session.activeOrganizationId,
				domainName: record.domainName,
				action: "domain.auth_code_requested",
				summary: `Requested EPP transfer auth code for ${record.domainName}`,
			});
			return result;
		}),

	listDnsRecords: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				take: z.number().int().min(1).max(200).default(100),
				skip: z.number().int().min(0).default(0),
			}),
		)
		.query(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			return listSpaceshipDnsRecords(record.domainName, input.take, input.skip);
		}),

	saveDnsRecords: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				force: z.boolean().default(true),
				items: z
					.array(
						z.object({
							type: z.enum([
								"A",
								"AAAA",
								"ALIAS",
								"CAA",
								"CNAME",
								"HTTPS",
								"MX",
								"NS",
								"PTR",
								"SRV",
								"SVCB",
								"TLSA",
								"TXT",
							]),
							name: z.string().min(1),
							ttl: z.number().int().min(60).max(86400).optional(),
							address: z.string().optional(),
							cname: z.string().optional(),
							aliasName: z.string().optional(),
							exchange: z.string().optional(),
							preference: z.number().int().min(0).max(65535).optional(),
							nameserver: z.string().optional(),
							pointer: z.string().optional(),
							value: z.string().optional(),
						}),
					)
					.min(1)
					.max(50),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			await saveSpaceshipDnsRecords(record.domainName, input.items, input.force);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				organizationId: ctx.session.activeOrganizationId,
				domainName: record.domainName,
				action: "domain.dns_records_saved",
				summary: `Saved ${input.items.length} DNS record(s) on ${record.domainName}`,
			});
			return { success: true };
		}),

	deleteDnsRecords: protectedProcedure
		.input(
			z.object({
				domainName: z.string().min(3),
				items: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			await deleteSpaceshipDnsRecords(record.domainName, input.items);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				organizationId: ctx.session.activeOrganizationId,
				domainName: record.domainName,
				action: "domain.dns_records_deleted",
				summary: `Deleted ${input.items.length} DNS record(s) on ${record.domainName}`,
			});
			return { success: true };
		}),
});

