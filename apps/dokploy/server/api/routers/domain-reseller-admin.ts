import {
	fulfillDomainOrderOnPayment,
	getDefaultDomainProviderSetting,
	getResellerCoTzSanitizedStatus,
	getServerOutboundIpHint,
	getSpaceshipSanitizedStatus,
	listDomainPricingRulesAdmin,
	runDomainSyncAndReconciliation,
	setDefaultDomainProviderSetting,
	testResellerCoTzConnection,
	testSpaceshipApiConnection,
	updateResellerCoTzCredentials,
	updateSpaceshipCredentials,
	writeDomainAuditLog,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import {
	customerDomains,
	domainAuditLogs,
	domainOrders,
	domainPricingRules,
} from "@dokploy/server/db/schema";
import { desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { createTRPCRouter, platformAdminProcedure } from "../trpc";

export const domainResellerAdminRouter = createTRPCRouter({
	getSpaceshipConfigStatus: platformAdminProcedure.query(async () => {
		return getSpaceshipSanitizedStatus();
	}),

	saveSpaceshipCredentials: platformAdminProcedure
		.input(
			z.object({
				enabled: z.boolean().optional(),
				apiKey: z.string().nullable().optional(),
				apiSecret: z.string().nullable().optional(),
				baseUrl: z.string().url().nullable().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const status = await updateSpaceshipCredentials(input);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				action: "admin.spaceship_credentials_updated",
				summary: `Updated Spaceship API configuration (enabled=${status.enabled}, source=${status.source})`,
			});
			return status;
		}),

	testSpaceshipConnection: platformAdminProcedure.mutation(async () => {
		return testSpaceshipApiConnection();
	}),

	// ─── Reseller.co.tz Provider Settings ──────────────────────

	getResellerCoTzConfigStatus: platformAdminProcedure.query(async () => {
		const [status, outboundIp, defaultProvider] = await Promise.all([
			getResellerCoTzSanitizedStatus(),
			getServerOutboundIpHint(),
			getDefaultDomainProviderSetting(),
		]);
		return {
			...status,
			outboundIpHint: outboundIp,
			defaultDomainProvider: defaultProvider,
		};
	}),

	saveResellerCoTzCredentials: platformAdminProcedure
		.input(
			z.object({
				enabled: z.boolean().optional(),
				apiKey: z.string().nullable().optional(),
				baseUrl: z.string().url().nullable().optional(),
				defaultNs1: z.string().min(3).max(253).nullable().optional(),
				defaultNs2: z.string().min(3).max(253).nullable().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const status = await updateResellerCoTzCredentials(input);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				action: "admin.reseller_co_tz_credentials_updated",
				summary: `Updated Reseller.co.tz API configuration (enabled=${status.enabled}, source=${status.source})`,
			});
			return status;
		}),

	testResellerCoTzConnection: platformAdminProcedure.mutation(async () => {
		return testResellerCoTzConnection();
	}),

	setDefaultDomainProvider: platformAdminProcedure
		.input(z.object({ provider: z.enum(["spaceship", "reseller_co_tz"]) }))
		.mutation(async ({ ctx, input }) => {
			const saved = await setDefaultDomainProviderSetting(input.provider);
			await writeDomainAuditLog({
				actorId: ctx.user.id,
				actorEmail: ctx.user.email,
				action: "admin.domain_default_provider_updated",
				summary: `Set default domain registrar provider to ${saved}`,
			});
			return { provider: saved };
		}),

	// ─── Pricing & Provider Routing Rules ──────────────────────

	getPricingRules: platformAdminProcedure.query(async () => {
		return listDomainPricingRulesAdmin();
	}),

	savePricingRule: platformAdminProcedure
		.input(
			z.object({
				tld: z.string().min(1).max(32),
				provider: z.enum(["spaceship", "reseller_co_tz"]).default("spaceship"),
				markupPercent: z.number().min(0).max(500),
				fixedMarkupUsd: z.number().min(0).max(1000),
				usdToTzsRate: z.number().min(1).max(100000),
				currency: z.enum(["TZS", "USD"]).default("TZS"),
				isEnabled: z.boolean().default(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const cleanTld =
				input.tld.trim() === "*"
					? "*"
					: input.tld.trim().toLowerCase().replace(/^\.+/, "");

			const existing = await db.query.domainPricingRules.findFirst({
				where: eq(domainPricingRules.tld, cleanTld),
			});

			if (existing) {
				const [updated] = await db
					.update(domainPricingRules)
					.set({
						provider: input.provider,
						markupPercent: input.markupPercent.toFixed(2),
						fixedMarkupUsd: input.fixedMarkupUsd.toFixed(2),
						usdToTzsRate: input.usdToTzsRate.toFixed(2),
						currency: input.currency,
						isEnabled: input.isEnabled,
						updatedBy: ctx.user.email,
						updatedAt: new Date(),
					})
					.where(eq(domainPricingRules.id, existing.id))
					.returning();
				return updated;
			}

			const [created] = await db
				.insert(domainPricingRules)
				.values({
					id: nanoid(),
					tld: cleanTld,
					provider: input.provider,
					markupPercent: input.markupPercent.toFixed(2),
					fixedMarkupUsd: input.fixedMarkupUsd.toFixed(2),
					usdToTzsRate: input.usdToTzsRate.toFixed(2),
					currency: input.currency,
					isEnabled: input.isEnabled,
					updatedBy: ctx.user.email,
				})
				.returning();
			return created;
		}),

	listAllOrders: platformAdminProcedure.query(async () => {
		return db.query.domainOrders.findMany({
			orderBy: [desc(domainOrders.createdAt)],
			limit: 100,
		});
	}),

	listAllDomains: platformAdminProcedure.query(async () => {
		return db.query.customerDomains.findMany({
			orderBy: [desc(customerDomains.createdAt)],
			limit: 100,
		});
	}),

	retryFulfillment: platformAdminProcedure
		.input(z.object({ orderId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			return fulfillDomainOrderOnPayment({
				orderId: input.orderId,
				actorEmail: ctx.user.email,
			});
		}),

	runSyncAndReconciliation: platformAdminProcedure.mutation(async ({ ctx }) => {
		const report = await runDomainSyncAndReconciliation();
		await writeDomainAuditLog({
			actorId: ctx.user.id,
			actorEmail: ctx.user.email,
			action: "admin.domain_reconciliation_run",
			summary: `Synced ${report.syncedCount} domain(s), ${report.expiringSoon.length} expiring within 30d`,
		});
		return report;
	}),

	listAuditLogs: platformAdminProcedure.query(async () => {
		return db.query.domainAuditLogs.findMany({
			orderBy: [desc(domainAuditLogs.createdAt)],
			limit: 100,
		});
	}),
});
