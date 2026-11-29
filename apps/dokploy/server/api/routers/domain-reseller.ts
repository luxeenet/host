import {
	createAndSyncDomainContact,
	createDomainOrder,
	DomainProviderResolver,
	initiateDomainOrderPayment,
	normalizeDomainName,
	sanitizeOrderForCustomer,
	searchDomainAvailabilityAndPrice,
	syncCustomerDomainStatus,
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
		const rows = await db.query.customerDomains.findMany({
			where: eq(
				customerDomains.organizationId,
				ctx.session.activeOrganizationId,
			),
			orderBy: [desc(customerDomains.createdAt)],
		});
		return rows.map(({ provider: _p, providerDomainId: _pid, ...safe }) => safe);
	}),

	getDomainDetails: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.query(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			const provider = DomainProviderResolver.getProviderById(record.provider);
			const capabilities = provider.getCapabilitiesForDomain(record.domainName);
			let liveInfo = null;
			try {
				liveInfo = await provider.getDomainInfo(record.domainName);
			} catch {
				// Fallback to cached DB state if registrar API is temporarily unavailable
			}
			const { provider: _p, providerDomainId: _pid, ...safeRecord } = record;
			return {
				domain: safeRecord,
				capabilities,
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			await registrar.updateNameservers(record.domainName, {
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			if (!registrar.capabilities.supportsAutoRenewToggle || !registrar.updateAutorenew) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Auto-renew toggle is not supported for this domain extension.",
				});
			}
			await registrar.updateAutorenew(record.domainName, input.isEnabled);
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			const caps = registrar.getCapabilitiesForDomain(record.domainName);
			if (!caps.supportsPrivacy || !registrar.updatePrivacy) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "WHOIS privacy is not supported for this domain extension.",
				});
			}
			await registrar.updatePrivacy(record.domainName, input.privacyLevel === "high");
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			if (!registrar.capabilities.supportsTransferLock || !registrar.updateTransferLock) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Transfer lock is not supported for this domain.",
				});
			}
			await registrar.updateTransferLock(record.domainName, input.isLocked);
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			if (!registrar.capabilities.supportsEppCodeRead || !registrar.getEppCode) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "EPP code retrieval is not supported for this domain.",
				});
			}
			const result = await registrar.getEppCode(record.domainName);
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

	provisionDns: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.mutation(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			if (registrar.provisionDns) {
				await registrar.provisionDns(record.domainName);
			}
			await db
				.update(customerDomains)
				.set({ dnsProvisioned: true, updatedAt: new Date() })
				.where(eq(customerDomains.id, record.id));
			return { success: true };
		}),

	listDnsRecords: protectedProcedure
		.input(z.object({ domainName: z.string().min(3) }))
		.query(async ({ ctx, input }) => {
			const record = await assertDomainOwnership(
				input.domainName,
				ctx.session.activeOrganizationId,
			);
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			return registrar.listDnsRecords(record.domainName);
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			for (const item of input.items) {
				const value =
					item.value ||
					item.address ||
					item.cname ||
					item.exchange ||
					item.nameserver ||
					item.aliasName ||
					item.pointer ||
					"";
				await registrar.saveDnsRecord(record.domainName, {
					type: item.type,
					name: item.name,
					value,
					ttl: item.ttl ?? 3600,
					priority: item.preference,
				});
			}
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
			const registrar = DomainProviderResolver.getProviderById(record.provider);
			for (const item of input.items) {
				await registrar.deleteDnsRecord(record.domainName, {
					id: item.id !== undefined ? String(item.id) : undefined,
					line: typeof item.line === "number" ? item.line : undefined,
					type: String(item.type || "A"),
					name: String(item.name || "@"),
					value: String(
						item.value ||
							item.address ||
							item.cname ||
							item.exchange ||
							item.nameserver ||
							"",
					),
					ttl: typeof item.ttl === "number" ? item.ttl : 3600,
					priority:
						typeof item.priority === "number"
							? item.priority
							: typeof item.preference === "number"
								? item.preference
								: undefined,
				});
			}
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
