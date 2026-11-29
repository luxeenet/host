/**
 * HatDot VPS Hosting Schema
 *
 * Completely isolated from managed PaaS (application/compose) tables.
 * Supports multi-tenant VPS packages, orders, manual Spaceship provisioning,
 * security verification checklists, instances (HD-VPS-XXXX), encrypted credentials,
 * SSH keys, operations, backups, monitoring metrics, subscriptions, and audit logs.
 */
import { relations } from "drizzle-orm";
import {
	bigint,
	boolean,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

// ─────────────────────────────────────────────────────────────
// Enums
// ─────────────────────────────────────────────────────────────

export const vpsPlanStatus = pgEnum("vpsPlanStatus", [
	"draft",
	"published",
	"unpublished",
	"archived",
]);

export const vpsBillingCycle = pgEnum("vpsBillingCycle", [
	"monthly",
	"quarterly",
	"semiannual",
	"annual",
]);

export const vpsOrderStatus = pgEnum("vpsOrderStatus", [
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
]);

export const vpsInfraStatus = pgEnum("vpsInfraStatus", [
	"unassigned",
	"reserved",
	"assigned",
	"maintenance",
	"archived",
]);

export const vpsInstanceStatus = pgEnum("vpsInstanceStatus", [
	"provisioning",
	"running",
	"stopped",
	"restarting",
	"suspended",
	"expired",
	"reinstall_pending",
	"terminated",
]);

export const vpsMonitoringStatus = pgEnum("vpsMonitoringStatus", [
	"online",
	"offline",
	"unreachable",
	"unavailable",
	"provisioning",
	"maintenance",
]);

export const vpsSubscriptionStatus = pgEnum("vpsSubscriptionStatus", [
	"active",
	"past_due",
	"grace_period",
	"suspended",
	"termination_review",
	"cancelled",
	"terminated",
]);

export const vpsOperationType = pgEnum("vpsOperationType", [
	"restart",
	"shutdown",
	"power_on",
	"reinstall",
	"backup",
	"restore",
	"credential_rotate",
	"provisioning_check",
	"suspend",
	"reactivate",
]);

export const vpsOperationStatus = pgEnum("vpsOperationStatus", [
	"pending",
	"queued",
	"in_progress",
	"completed",
	"failed",
	"cancelled",
]);

export const vpsBackupStatus = pgEnum("vpsBackupStatus", [
	"pending",
	"in_progress",
	"completed",
	"failed",
	"deleting",
	"deleted",
]);

// ─────────────────────────────────────────────────────────────
// 1. VPS Plans & Operating Systems
// ─────────────────────────────────────────────────────────────

export const vpsPlans = pgTable("vps_plan", {
	id: text("id")
		.notNull()
		.primaryKey()
		.$defaultFn(() => nanoid()),
	name: text("name").notNull(),
	slug: text("slug").notNull().unique(),
	description: text("description"),
	cpuCores: integer("cpu_cores").notNull(),
	ramMb: integer("ram_mb").notNull(),
	storageGb: integer("storage_gb").notNull(),
	storageType: text("storage_type").notNull().default("NVMe SSD"),
	bandwidthGb: integer("bandwidth_gb").notNull().default(1000),
	networkSpeedMbps: integer("network_speed_mbps"),
	ipv4Count: integer("ipv4_count").notNull().default(1),
	ipv6Supported: boolean("ipv6_supported").notNull().default(true),
	backupsIncluded: boolean("backups_included").notNull().default(false),
	backupAddonPriceMonthly: numeric("backup_addon_price_monthly", {
		precision: 12,
		scale: 2,
	})
		.notNull()
		.default("0"),
	monthlyPrice: numeric("monthly_price", { precision: 12, scale: 2 }).notNull(),
	quarterlyPrice: numeric("quarterly_price", { precision: 12, scale: 2 }),
	semiannualPrice: numeric("semiannual_price", { precision: 12, scale: 2 }),
	annualPrice: numeric("annual_price", { precision: 12, scale: 2 }),
	setupFee: numeric("setup_fee", { precision: 12, scale: 2 })
		.notNull()
		.default("0"),
	renewalPrice: numeric("renewal_price", { precision: 12, scale: 2 }),
	currency: text("currency").notNull().default("TZS"),
	availableLocations: jsonb("available_locations")
		.$type<string[]>()
		.notNull()
		.default([]),
	includedFeatures: jsonb("included_features")
		.$type<string[]>()
		.notNull()
		.default([]),
	restrictions: text("restrictions"),
	status: vpsPlanStatus("status").notNull().default("draft"),
	isPublic: boolean("is_public").notNull().default(true),
	isFeatured: boolean("is_featured").notNull().default(false),
	isAvailable: boolean("is_available").notNull().default(true),
	sortOrder: integer("sort_order").notNull().default(0),
	/** Supplier adapter type: "manual" (Spaceship/custom), "hetzner", or "contabo" */
	providerType: text("provider_type").notNull().default("manual"),
	/** Supplier-specific server type / product ID (e.g. "cx22" on Hetzner or "V92" on Contabo) */
	providerPlanCode: text("provider_plan_code"),
	/** Default supplier region/datacenter (e.g. "nbg1" on Hetzner or "EU" on Contabo) */
	providerRegion: text("provider_region"),
	/** If true and providerType != "manual", auto-provision via API upon verified payment */
	autoProvision: boolean("auto_provision").notNull().default(false),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const vpsPlanOperatingSystems = pgTable("vps_plan_os", {
	id: text("id")
		.notNull()
		.primaryKey()
		.$defaultFn(() => nanoid()),
	planId: text("plan_id")
		.notNull()
		.references(() => vpsPlans.id, { onDelete: "cascade" }),
	osKey: text("os_key").notNull(), // e.g. "ubuntu-24.04", "debian-12", "rocky-9"
	name: text("name").notNull(), // e.g. "Ubuntu"
	version: text("version").notNull(), // e.g. "24.04 LTS"
	architecture: text("architecture").notNull().default("x86_64"),
	isDefault: boolean("is_default").notNull().default(false),
	isEnabled: boolean("is_enabled").notNull().default(true),
	createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────
// 2. VPS Orders
// ─────────────────────────────────────────────────────────────

export const vpsOrders = pgTable(
	"vps_order",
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
		planId: text("plan_id")
			.notNull()
			.references(() => vpsPlans.id, { onDelete: "restrict" }),
		osKey: text("os_key").notNull(),
		osLabel: text("os_label").notNull(),
		location: text("location"),
		hostname: text("hostname"),
		billingCycle: vpsBillingCycle("billing_cycle").notNull().default("monthly"),
		includeBackups: boolean("include_backups").notNull().default(false),
		status: vpsOrderStatus("status").notNull().default("pending_payment"),
		subtotalAmount: numeric("subtotal_amount", {
			precision: 12,
			scale: 2,
		}).notNull(),
		setupFeeAmount: numeric("setup_fee_amount", { precision: 12, scale: 2 })
			.notNull()
			.default("0"),
		backupAddonAmount: numeric("backup_addon_amount", {
			precision: 12,
			scale: 2,
		})
			.notNull()
			.default("0"),
		totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
		currency: text("currency").notNull().default("TZS"),
		paymentProvider: text("payment_provider"),
		paymentReference: text("payment_reference"),
		providerTransactionId: text("provider_transaction_id"),
		payerPhone: text("payer_phone"),
		paidAt: timestamp("paid_at"),
		termsAcceptedAt: timestamp("terms_accepted_at").notNull(),
		idempotencyKey: text("idempotency_key").notNull().unique(),
		internalNotes: text("internal_notes"),
		failureReason: text("failure_reason"),
		assignedVpsId: text("assigned_vps_id"),
		metadata: jsonb("metadata").$type<Record<string, unknown>>(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_order_org").on(t.organizationId),
		index("idx_vps_order_status").on(t.status),
		index("idx_vps_order_payment_ref").on(t.paymentReference),
	],
);

// ─────────────────────────────────────────────────────────────
// 3. VPS Infrastructure Inventory (Admin-Registered Spaceship Servers)
// ─────────────────────────────────────────────────────────────

export interface ProvisioningChecklistData {
	vpsAccessible: boolean;
	correctOsInstalled: boolean;
	securityUpdatesApplied: boolean;
	rootAuthConfigured: boolean;
	firewallConfigured: boolean;
	sshAccessWorks: boolean;
	specsVerified: boolean;
	backupPolicyConfigured: boolean;
	initialCredentialsReady: boolean;
	readyForHandover: boolean;
}

export const vpsInfrastructure = pgTable(
	"vps_infrastructure",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		vpsName: text("vps_name").notNull(),
		provider: text("provider").notNull().default("spaceship"),
		providerServerId: text("provider_server_id"),
		publicIpv4: text("public_ipv4").notNull().unique(),
		publicIpv6: text("public_ipv6"),
		sshPort: integer("ssh_port").notNull().default(22),
		rootUsername: text("root_username").notNull().default("root"),
		osName: text("os_name").notNull(),
		osVersion: text("os_version").notNull(),
		cpuCores: integer("cpu_cores").notNull(),
		ramMb: integer("ram_mb").notNull(),
		storageGb: integer("storage_gb").notNull(),
		bandwidthGb: integer("bandwidth_gb").notNull(),
		location: text("location").notNull(),
		purchaseCost: numeric("purchase_cost", { precision: 12, scale: 2 }),
		purchaseCurrency: text("purchase_currency").notNull().default("USD"),
		providerBillingPeriod: vpsBillingCycle("provider_billing_period")
			.notNull()
			.default("monthly"),
		providerRenewalDate: timestamp("provider_renewal_date"),
		notes: text("notes"),
		status: vpsInfraStatus("status").notNull().default("unassigned"),
		reservedForOrderId: text("reserved_for_order_id"),
		checklistCompleted: boolean("checklist_completed").notNull().default(false),
		checklistData: jsonb("checklist_data").$type<ProvisioningChecklistData>(),
		verifiedBy: text("verified_by").references(() => user.id, {
			onDelete: "set null",
		}),
		verifiedAt: timestamp("verified_at"),
		createdBy: text("created_by").references(() => user.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_infra_status").on(t.status),
		index("idx_vps_infra_provider").on(t.provider),
	],
);

// ─────────────────────────────────────────────────────────────
// 4. Assigned VPS Instances (Customer-Facing)
// ─────────────────────────────────────────────────────────────

export const vpsInstances = pgTable(
	"vps_instance",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		/** Unique human-readable ID, e.g. HD-VPS-0001 */
		internalId: text("internal_id").notNull().unique(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		orderId: text("order_id")
			.notNull()
			.references(() => vpsOrders.id, { onDelete: "restrict" })
			.unique(),
		infrastructureId: text("infrastructure_id")
			.notNull()
			.references(() => vpsInfrastructure.id, { onDelete: "restrict" })
			.unique(),
		planId: text("plan_id")
			.notNull()
			.references(() => vpsPlans.id, { onDelete: "restrict" }),
		displayName: text("display_name").notNull(),
		status: vpsInstanceStatus("status").notNull().default("running"),
		monitoringStatus: vpsMonitoringStatus("monitoring_status")
			.notNull()
			.default("unavailable"),
		agentTokenHash: text("agent_token_hash"),
		lastHealthCheckAt: timestamp("last_health_check_at"),
		backupsEnabled: boolean("backups_enabled").notNull().default(false),
		specExceptionApproved: boolean("spec_exception_approved")
			.notNull()
			.default(false),
		specExceptionReason: text("spec_exception_reason"),
		activatedAt: timestamp("activated_at").notNull().defaultNow(),
		expiresAt: timestamp("expires_at").notNull(),
		nextRenewalAt: timestamp("next_renewal_at").notNull(),
		assignedBy: text("assigned_by").references(() => user.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_instance_org").on(t.organizationId),
		index("idx_vps_instance_user").on(t.userId),
		index("idx_vps_instance_status").on(t.status),
	],
);

// ─────────────────────────────────────────────────────────────
// 5. VPS Subscriptions & Billing Lifecycle
// ─────────────────────────────────────────────────────────────

export const vpsSubscriptions = pgTable(
	"vps_subscription",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		vpsInstanceId: text("vps_instance_id")
			.notNull()
			.references(() => vpsInstances.id, { onDelete: "cascade" })
			.unique(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		planId: text("plan_id")
			.notNull()
			.references(() => vpsPlans.id, { onDelete: "restrict" }),
		billingCycle: vpsBillingCycle("billing_cycle").notNull().default("monthly"),
		price: numeric("price", { precision: 12, scale: 2 }).notNull(),
		currency: text("currency").notNull().default("TZS"),
		status: vpsSubscriptionStatus("status").notNull().default("active"),
		currentPeriodStart: timestamp("current_period_start").notNull().defaultNow(),
		currentPeriodEnd: timestamp("current_period_end").notNull(),
		nextBillingDate: timestamp("next_billing_date").notNull(),
		gracePeriodEndsAt: timestamp("grace_period_ends_at"),
		suspendedAt: timestamp("suspended_at"),
		cancelledAt: timestamp("cancelled_at"),
		terminatedAt: timestamp("terminated_at"),
		failedPaymentCount: integer("failed_payment_count").notNull().default(0),
		autoRenew: boolean("auto_renew").notNull().default(true),
		lastReminderSentAt: timestamp("last_reminder_sent_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_sub_org").on(t.organizationId),
		index("idx_vps_sub_status").on(t.status),
		index("idx_vps_sub_next_billing").on(t.nextBillingDate),
	],
);

// ─────────────────────────────────────────────────────────────
// 6. Encrypted VPS Credentials (Never Plaintext)
// ─────────────────────────────────────────────────────────────

export const vpsCredentials = pgTable(
	"vps_credential",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		infrastructureId: text("infrastructure_id")
			.notNull()
			.references(() => vpsInfrastructure.id, { onDelete: "cascade" })
			.unique(),
		/** AES-256-GCM ciphertext, e.g. enc:vps:v1:... */
		encryptedRootPassword: text("encrypted_root_password").notNull(),
		keyVersion: text("key_version").notNull().default("v1"),
		authMethod: text("auth_method").notNull().default("password"), // password | ssh_key | both
		/** SHA-256 hash of short-lived one-time reveal token */
		oneTimeRevealTokenHash: text("one_time_reveal_token_hash"),
		revealTokenExpiresAt: timestamp("reveal_token_expires_at"),
		revealConsumedAt: timestamp("reveal_consumed_at"),
		revealedCount: integer("revealed_count").notNull().default(0),
		lastRevealedBy: text("last_revealed_by").references(() => user.id, {
			onDelete: "set null",
		}),
		lastRevealedAt: timestamp("last_revealed_at"),
		rotationRequired: boolean("rotation_required").notNull().default(true),
		rotatedAt: timestamp("rotated_at"),
		createdBy: text("created_by").references(() => user.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
);

// ─────────────────────────────────────────────────────────────
// 7. Customer SSH Public Keys (Never Private Keys)
// ─────────────────────────────────────────────────────────────

export const vpsSshKeys = pgTable(
	"vps_ssh_key",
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
		vpsInstanceId: text("vps_instance_id").references(() => vpsInstances.id, {
			onDelete: "cascade",
		}),
		name: text("name").notNull(),
		publicKey: text("public_key").notNull(),
		fingerprint: text("fingerprint").notNull(),
		keyType: text("key_type").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_ssh_org").on(t.organizationId),
		uniqueIndex("idx_vps_ssh_org_fp").on(t.organizationId, t.fingerprint),
	],
);

// ─────────────────────────────────────────────────────────────
// 8. VPS Operations Queue
// ─────────────────────────────────────────────────────────────

export const vpsOperations = pgTable(
	"vps_operation",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		vpsInstanceId: text("vps_instance_id")
			.notNull()
			.references(() => vpsInstances.id, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		requestedBy: text("requested_by")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		operationType: vpsOperationType("operation_type").notNull(),
		executionMode: text("execution_mode").notNull().default("admin_assisted"), // admin_assisted | automated
		status: vpsOperationStatus("status").notNull().default("pending"),
		payload: jsonb("payload").$type<Record<string, unknown>>(),
		resultMessage: text("result_message"),
		failureReason: text("failure_reason"),
		retryCount: integer("retry_count").notNull().default(0),
		idempotencyKey: text("idempotency_key").notNull().unique(),
		handledBy: text("handled_by").references(() => user.id, {
			onDelete: "set null",
		}),
		startedAt: timestamp("started_at"),
		completedAt: timestamp("completed_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_op_instance").on(t.vpsInstanceId),
		index("idx_vps_op_status").on(t.status),
	],
);

// ─────────────────────────────────────────────────────────────
// 9. VPS Backups & Restores
// ─────────────────────────────────────────────────────────────

export const vpsBackups = pgTable(
	"vps_backup",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		vpsInstanceId: text("vps_instance_id")
			.notNull()
			.references(() => vpsInstances.id, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		backupType: text("backup_type").notNull().default("manual"), // manual | scheduled
		status: vpsBackupStatus("status").notNull().default("pending"),
		sizeMb: integer("size_mb"),
		storageLocation: text("storage_location"),
		encrypted: boolean("encrypted").notNull().default(true),
		retentionDays: integer("retention_days").notNull().default(14),
		expiresAt: timestamp("expires_at"),
		notes: text("notes"),
		createdBy: text("created_by").references(() => user.id, {
			onDelete: "set null",
		}),
		completedAt: timestamp("completed_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_backup_instance").on(t.vpsInstanceId),
		index("idx_vps_backup_status").on(t.status),
	],
);

// ─────────────────────────────────────────────────────────────
// 10. VPS Monitoring Metrics
// ─────────────────────────────────────────────────────────────

export const vpsMonitoringMetrics = pgTable(
	"vps_monitoring_metric",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		vpsInstanceId: text("vps_instance_id")
			.notNull()
			.references(() => vpsInstances.id, { onDelete: "cascade" }),
		cpuPercent: numeric("cpu_percent", { precision: 5, scale: 2 }),
		ramUsedMb: integer("ram_used_mb"),
		ramTotalMb: integer("ram_total_mb"),
		diskUsedGb: numeric("disk_used_gb", { precision: 10, scale: 2 }),
		diskTotalGb: numeric("disk_total_gb", { precision: 10, scale: 2 }),
		networkInBytes: bigint("network_in_bytes", { mode: "number" }),
		networkOutBytes: bigint("network_out_bytes", { mode: "number" }),
		uptimeSeconds: bigint("uptime_seconds", { mode: "number" }),
		powerState: text("power_state").notNull().default("unknown"),
		source: text("source").notNull().default("agent"), // agent | admin_check
		recordedAt: timestamp("recorded_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_metric_instance_time").on(t.vpsInstanceId, t.recordedAt),
	],
);

// ─────────────────────────────────────────────────────────────
// 11. Immutable VPS Audit Logs
// ─────────────────────────────────────────────────────────────

export const vpsAuditLogs = pgTable(
	"vps_audit_log",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		actorId: text("actor_id"),
		actorEmail: text("actor_email"),
		actorRole: text("actor_role"),
		organizationId: text("organization_id"),
		vpsInstanceId: text("vps_instance_id"),
		orderId: text("order_id"),
		action: text("action").notNull(),
		targetType: text("target_type").notNull(),
		targetId: text("target_id"),
		outcome: text("outcome").notNull().default("success"), // success | denied | failed
		summary: text("summary").notNull(),
		metadata: jsonb("metadata").$type<Record<string, unknown>>(),
		ipAddress: text("ip_address"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_vps_audit_org").on(t.organizationId),
		index("idx_vps_audit_instance").on(t.vpsInstanceId),
		index("idx_vps_audit_action").on(t.action),
		index("idx_vps_audit_created").on(t.createdAt),
	],
);

// ─────────────────────────────────────────────────────────────
// 12. VPS Settings
// ─────────────────────────────────────────────────────────────

export const vpsSettings = pgTable("vps_setting", {
	key: text("key").notNull().primaryKey(),
	value: text("value").notNull(),
	description: text("description"),
	updatedBy: text("updated_by"),
	updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────
// Relations
// ─────────────────────────────────────────────────────────────

export const vpsPlansRelations = relations(vpsPlans, ({ many }) => ({
	operatingSystems: many(vpsPlanOperatingSystems),
	orders: many(vpsOrders),
	instances: many(vpsInstances),
}));

export const vpsPlanOsRelations = relations(
	vpsPlanOperatingSystems,
	({ one }) => ({
		plan: one(vpsPlans, {
			fields: [vpsPlanOperatingSystems.planId],
			references: [vpsPlans.id],
		}),
	}),
);

export const vpsOrdersRelations = relations(vpsOrders, ({ one }) => ({
	plan: one(vpsPlans, {
		fields: [vpsOrders.planId],
		references: [vpsPlans.id],
	}),
	organization: one(organization, {
		fields: [vpsOrders.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [vpsOrders.userId],
		references: [user.id],
	}),
}));

export const vpsInfrastructureRelations = relations(
	vpsInfrastructure,
	({ one }) => ({
		credential: one(vpsCredentials, {
			fields: [vpsInfrastructure.id],
			references: [vpsCredentials.infrastructureId],
		}),
		instance: one(vpsInstances, {
			fields: [vpsInfrastructure.id],
			references: [vpsInstances.infrastructureId],
		}),
	}),
);

export const vpsInstancesRelations = relations(
	vpsInstances,
	({ one, many }) => ({
		organization: one(organization, {
			fields: [vpsInstances.organizationId],
			references: [organization.id],
		}),
		user: one(user, {
			fields: [vpsInstances.userId],
			references: [user.id],
		}),
		order: one(vpsOrders, {
			fields: [vpsInstances.orderId],
			references: [vpsOrders.id],
		}),
		infrastructure: one(vpsInfrastructure, {
			fields: [vpsInstances.infrastructureId],
			references: [vpsInfrastructure.id],
		}),
		plan: one(vpsPlans, {
			fields: [vpsInstances.planId],
			references: [vpsPlans.id],
		}),
		subscription: one(vpsSubscriptions, {
			fields: [vpsInstances.id],
			references: [vpsSubscriptions.vpsInstanceId],
		}),
		operations: many(vpsOperations),
		backups: many(vpsBackups),
		metrics: many(vpsMonitoringMetrics),
		sshKeys: many(vpsSshKeys),
	}),
);

export const vpsSubscriptionsRelations = relations(
	vpsSubscriptions,
	({ one }) => ({
		instance: one(vpsInstances, {
			fields: [vpsSubscriptions.vpsInstanceId],
			references: [vpsInstances.id],
		}),
		plan: one(vpsPlans, {
			fields: [vpsSubscriptions.planId],
			references: [vpsPlans.id],
		}),
		organization: one(organization, {
			fields: [vpsSubscriptions.organizationId],
			references: [organization.id],
		}),
	}),
);

export const vpsCredentialsRelations = relations(vpsCredentials, ({ one }) => ({
	infrastructure: one(vpsInfrastructure, {
		fields: [vpsCredentials.infrastructureId],
		references: [vpsInfrastructure.id],
	}),
}));

export const vpsOperationsRelations = relations(vpsOperations, ({ one }) => ({
	instance: one(vpsInstances, {
		fields: [vpsOperations.vpsInstanceId],
		references: [vpsInstances.id],
	}),
	requester: one(user, {
		fields: [vpsOperations.requestedBy],
		references: [user.id],
	}),
}));

export const vpsBackupsRelations = relations(vpsBackups, ({ one }) => ({
	instance: one(vpsInstances, {
		fields: [vpsBackups.vpsInstanceId],
		references: [vpsInstances.id],
	}),
}));

export const vpsMonitoringMetricsRelations = relations(
	vpsMonitoringMetrics,
	({ one }) => ({
		instance: one(vpsInstances, {
			fields: [vpsMonitoringMetrics.vpsInstanceId],
			references: [vpsInstances.id],
		}),
	}),
);

export const vpsSshKeysRelations = relations(vpsSshKeys, ({ one }) => ({
	instance: one(vpsInstances, {
		fields: [vpsSshKeys.vpsInstanceId],
		references: [vpsInstances.id],
	}),
}));

