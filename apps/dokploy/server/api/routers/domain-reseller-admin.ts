import {
	fulfillDomainOrderOnPayment,
	getSpaceshipSanitizedStatus,
	listDomainPricingRulesAdmin,
	testSpaceshipApiConnection,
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

	getPricingRules: platformAdminProcedure.query(async () => {
		return listDomainPricingRulesAdmin();
	}),

	savePricingRule: platformAdminProcedure
		.input(
			z.object({
				tld: z.string().min(1).max(32),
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

	listAuditLogs: platformAdminProcedure.query(async () => {
		return db.query.domainAuditLogs.findMany({
			orderBy: [desc(domainAuditLogs.createdAt)],
			limit: 100,
		});
	}),
});

