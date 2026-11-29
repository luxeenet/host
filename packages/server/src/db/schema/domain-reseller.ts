/**
 * HatDot Domain Reseller Schema (Spaceship External API)
 *
 * Supports automated domain availability, pricing with configurable markup,
 * WHOIS contacts, orders, payment verification, async Spaceship fulfillment,
 * DNS record management, nameservers, privacy, transfer locks, and audit logs.
 */
import { relations } from "drizzle-orm";
import {
	boolean,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

export const domainOrderType = pgEnum("domainOrderType", [
	"register",
	"renew",
	"transfer",
]);

export const domainOrderStatus = pgEnum("domainOrderStatus", [
	"pending_payment",
	"payment_processing",
	"paid",
	"registering",
	"active",
	"failed",
	"cancelled",
	"refunded",
]);

export const customerDomainStatus = pgEnum("customerDomainStatus", [
	"registering",
	"active",
	"expired",
	"transferring",
	"suspended",
]);

export const domainContacts = pgTable(
	"domain_contact",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		spaceshipContactId: text("spaceship_contact_id"),
		firstName: text("first_name").notNull(),
		lastName: text("last_name").notNull(),
		organizationName: text("organization_name"),
		email: text("email").notNull(),
		address1: text("address1").notNull(),
		address2: text("address2"),
		city: text("city").notNull(),
		country: text("country").notNull(),
		stateProvince: text("state_province"),
		postalCode: text("postal_code"),
		phone: text("phone").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [index("idx_domain_contact_org").on(t.organizationId)],
);

export const domainOrders = pgTable(
	"domain_order",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		orderNumber: text("order_number").notNull().unique(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		contactId: text("contact_id").references(() => domainContacts.id, {
			onDelete: "set null",
		}),
		domainName: text("domain_name").notNull(),
		orderType: domainOrderType("order_type").notNull().default("register"),
		/** Registrar provider owning this order: "spaceship" | "reseller_co_tz" */
		provider: text("provider").notNull().default("spaceship"),
		providerOrderId: text("provider_order_id"),
		years: integer("years").notNull().default(1),
		autoRenew: boolean("auto_renew").notNull().default(false),
		privacyHigh: boolean("privacy_high").notNull().default(true),
		encryptedAuthCode: text("encrypted_auth_code"),
		status: domainOrderStatus("status").notNull().default("pending_payment"),
		wholesaleAmountUsd: numeric("wholesale_amount_usd", {
			precision: 12,
			scale: 2,
		}).notNull(),
		wholesaleAmount: numeric("wholesale_amount", {
			precision: 12,
			scale: 2,
		}),
		wholesaleCurrency: text("wholesale_currency").notNull().default("USD"),
		retailAmount: numeric("retail_amount", { precision: 12, scale: 2 }).notNull(),
		currency: text("currency").notNull().default("TZS"),
		paymentProvider: text("payment_provider"),
		paymentReference: text("payment_reference"),
		providerTransactionId: text("provider_transaction_id"),
		payerPhone: text("payer_phone"),
		spaceshipAsyncOperationId: text("spaceship_async_operation_id"),
		idempotencyKey: text("idempotency_key").notNull().unique(),
		failureReason: text("failure_reason"),
		paidAt: timestamp("paid_at"),
		completedAt: timestamp("completed_at"),
		metadata: jsonb("metadata").$type<Record<string, unknown>>(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_domain_order_org").on(t.organizationId),
		index("idx_domain_order_status").on(t.status),
		index("idx_domain_order_pay_ref").on(t.paymentReference),
	],
);

export const customerDomains = pgTable(
	"customer_domain",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		orderId: text("order_id").references(() => domainOrders.id, {
			onDelete: "set null",
		}),
		domainName: text("domain_name").notNull().unique(),
		unicodeName: text("unicode_name"),
		/** Registrar provider owning this domain: "spaceship" | "reseller_co_tz" */
		provider: text("provider").notNull().default("spaceship"),
		providerDomainId: text("provider_domain_id"),
		dnsProvisioned: boolean("dns_provisioned").notNull().default(false),
		status: customerDomainStatus("status").notNull().default("registering"),
		autoRenew: boolean("auto_renew").notNull().default(false),
		privacyLevel: text("privacy_level").notNull().default("high"),
		transferLocked: boolean("transfer_locked").notNull().default(true),
		nameserverProvider: text("nameserver_provider").notNull().default("basic"),
		nameservers: jsonb("nameservers").$type<string[]>().notNull().default([]),
		registrationDate: timestamp("registration_date"),
		expirationDate: timestamp("expiration_date"),
		lastSyncedAt: timestamp("last_synced_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [index("idx_customer_domain_org").on(t.organizationId)],
);

export const domainPricingRules = pgTable("domain_pricing_rule", {
	id: text("id")
		.notNull()
		.primaryKey()
		.$defaultFn(() => nanoid()),
	/** "*" for global default or specific TLD e.g. "com", "io", "co.tz" */
	tld: text("tld").notNull().unique(),
	/** Registrar provider routing for this TLD: "spaceship" | "reseller_co_tz" */
	provider: text("provider").notNull().default("spaceship"),
	markupPercent: numeric("markup_percent", { precision: 6, scale: 2 })
		.notNull()
		.default("20"),
	fixedMarkupUsd: numeric("fixed_markup_usd", { precision: 10, scale: 2 })
		.notNull()
		.default("2.00"),
	usdToTzsRate: numeric("usd_to_tzs_rate", { precision: 12, scale: 2 })
		.notNull()
		.default("2700"),
	currency: text("currency").notNull().default("TZS"),
	isEnabled: boolean("is_enabled").notNull().default(true),
	updatedBy: text("updated_by"),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const domainAuditLogs = pgTable(
	"domain_audit_log",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		actorId: text("actor_id"),
		actorEmail: text("actor_email"),
		organizationId: text("organization_id"),
		domainName: text("domain_name"),
		orderId: text("order_id"),
		action: text("action").notNull(),
		outcome: text("outcome").notNull().default("success"),
		summary: text("summary").notNull(),
		metadata: jsonb("metadata").$type<Record<string, unknown>>(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_domain_audit_org").on(t.organizationId),
		index("idx_domain_audit_domain").on(t.domainName),
	],
);

export const domainOrdersRelations = relations(domainOrders, ({ one }) => ({
	contact: one(domainContacts, {
		fields: [domainOrders.contactId],
		references: [domainContacts.id],
	}),
	organization: one(organization, {
		fields: [domainOrders.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [domainOrders.userId],
		references: [user.id],
	}),
}));

export const customerDomainsRelations = relations(
	customerDomains,
	({ one }) => ({
		order: one(domainOrders, {
			fields: [customerDomains.orderId],
			references: [domainOrders.id],
		}),
	}),
);

