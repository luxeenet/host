DO $$ BEGIN
    CREATE TYPE "public"."vpsPlanStatus" AS ENUM('draft', 'published', 'unpublished', 'archived');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsBillingCycle" AS ENUM('monthly', 'quarterly', 'semiannual', 'annual');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsOrderStatus" AS ENUM('pending_payment', 'payment_processing', 'paid', 'pending_provisioning', 'provisioning', 'active', 'failed_provisioning', 'suspended', 'expired', 'cancellation_requested', 'cancelled', 'refunded');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsInfraStatus" AS ENUM('unassigned', 'reserved', 'assigned', 'maintenance', 'archived');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsInstanceStatus" AS ENUM('provisioning', 'running', 'stopped', 'restarting', 'suspended', 'expired', 'reinstall_pending', 'terminated');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsMonitoringStatus" AS ENUM('online', 'offline', 'unreachable', 'unavailable', 'provisioning', 'maintenance');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsSubscriptionStatus" AS ENUM('active', 'past_due', 'grace_period', 'suspended', 'termination_review', 'cancelled', 'terminated');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsOperationType" AS ENUM('restart', 'shutdown', 'power_on', 'reinstall', 'backup', 'restore', 'credential_rotate', 'provisioning_check', 'suspend', 'reactivate');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsOperationStatus" AS ENUM('pending', 'queued', 'in_progress', 'completed', 'failed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."vpsBackupStatus" AS ENUM('pending', 'in_progress', 'completed', 'failed', 'deleting', 'deleted');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_plan" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"description" text,
	"cpu_cores" integer NOT NULL,
	"ram_mb" integer NOT NULL,
	"storage_gb" integer NOT NULL,
	"storage_type" text DEFAULT 'NVMe SSD' NOT NULL,
	"bandwidth_gb" integer DEFAULT 1000 NOT NULL,
	"network_speed_mbps" integer,
	"ipv4_count" integer DEFAULT 1 NOT NULL,
	"ipv6_supported" boolean DEFAULT true NOT NULL,
	"backups_included" boolean DEFAULT false NOT NULL,
	"backup_addon_price_monthly" numeric(12, 2) DEFAULT '0' NOT NULL,
	"monthly_price" numeric(12, 2) NOT NULL,
	"quarterly_price" numeric(12, 2),
	"semiannual_price" numeric(12, 2),
	"annual_price" numeric(12, 2),
	"setup_fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"renewal_price" numeric(12, 2),
	"currency" text DEFAULT 'TZS' NOT NULL,
	"available_locations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"included_features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"restrictions" text,
	"status" "vpsPlanStatus" DEFAULT 'draft' NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_plan_os" (
	"id" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL REFERENCES "vps_plan"("id") ON DELETE cascade,
	"os_key" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"architecture" text DEFAULT 'x86_64' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_order" (
	"id" text PRIMARY KEY NOT NULL,
	"order_number" text NOT NULL UNIQUE,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"plan_id" text NOT NULL REFERENCES "vps_plan"("id") ON DELETE restrict,
	"os_key" text NOT NULL,
	"os_label" text NOT NULL,
	"location" text,
	"hostname" text,
	"billing_cycle" "vpsBillingCycle" DEFAULT 'monthly' NOT NULL,
	"include_backups" boolean DEFAULT false NOT NULL,
	"status" "vpsOrderStatus" DEFAULT 'pending_payment' NOT NULL,
	"subtotal_amount" numeric(12, 2) NOT NULL,
	"setup_fee_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"backup_addon_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_amount" numeric(12, 2) NOT NULL,
	"currency" text DEFAULT 'TZS' NOT NULL,
	"payment_provider" text,
	"payment_reference" text,
	"provider_transaction_id" text,
	"payer_phone" text,
	"paid_at" timestamp,
	"terms_accepted_at" timestamp NOT NULL,
	"idempotency_key" text NOT NULL UNIQUE,
	"internal_notes" text,
	"failure_reason" text,
	"assigned_vps_id" text,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_order_org" ON "vps_order" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_order_status" ON "vps_order" ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_order_payment_ref" ON "vps_order" ("payment_reference");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_infrastructure" (
	"id" text PRIMARY KEY NOT NULL,
	"vps_name" text NOT NULL,
	"provider" text DEFAULT 'spaceship' NOT NULL,
	"provider_server_id" text,
	"public_ipv4" text NOT NULL UNIQUE,
	"public_ipv6" text,
	"ssh_port" integer DEFAULT 22 NOT NULL,
	"root_username" text DEFAULT 'root' NOT NULL,
	"os_name" text NOT NULL,
	"os_version" text NOT NULL,
	"cpu_cores" integer NOT NULL,
	"ram_mb" integer NOT NULL,
	"storage_gb" integer NOT NULL,
	"bandwidth_gb" integer NOT NULL,
	"location" text NOT NULL,
	"purchase_cost" numeric(12, 2),
	"purchase_currency" text DEFAULT 'USD' NOT NULL,
	"provider_billing_period" "vpsBillingCycle" DEFAULT 'monthly' NOT NULL,
	"provider_renewal_date" timestamp,
	"notes" text,
	"status" "vpsInfraStatus" DEFAULT 'unassigned' NOT NULL,
	"reserved_for_order_id" text,
	"checklist_completed" boolean DEFAULT false NOT NULL,
	"checklist_data" jsonb,
	"verified_by" text REFERENCES "user"("id") ON DELETE set null,
	"verified_at" timestamp,
	"created_by" text REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_infra_status" ON "vps_infrastructure" ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_infra_provider" ON "vps_infrastructure" ("provider");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_instance" (
	"id" text PRIMARY KEY NOT NULL,
	"internal_id" text NOT NULL UNIQUE,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"order_id" text NOT NULL UNIQUE REFERENCES "vps_order"("id") ON DELETE restrict,
	"infrastructure_id" text NOT NULL UNIQUE REFERENCES "vps_infrastructure"("id") ON DELETE restrict,
	"plan_id" text NOT NULL REFERENCES "vps_plan"("id") ON DELETE restrict,
	"display_name" text NOT NULL,
	"status" "vpsInstanceStatus" DEFAULT 'running' NOT NULL,
	"monitoring_status" "vpsMonitoringStatus" DEFAULT 'unavailable' NOT NULL,
	"agent_token_hash" text,
	"last_health_check_at" timestamp,
	"backups_enabled" boolean DEFAULT false NOT NULL,
	"spec_exception_approved" boolean DEFAULT false NOT NULL,
	"spec_exception_reason" text,
	"activated_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"next_renewal_at" timestamp NOT NULL,
	"assigned_by" text REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_instance_org" ON "vps_instance" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_instance_user" ON "vps_instance" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_instance_status" ON "vps_instance" ("status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"vps_instance_id" text NOT NULL UNIQUE REFERENCES "vps_instance"("id") ON DELETE cascade,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"plan_id" text NOT NULL REFERENCES "vps_plan"("id") ON DELETE restrict,
	"billing_cycle" "vpsBillingCycle" DEFAULT 'monthly' NOT NULL,
	"price" numeric(12, 2) NOT NULL,
	"currency" text DEFAULT 'TZS' NOT NULL,
	"status" "vpsSubscriptionStatus" DEFAULT 'active' NOT NULL,
	"current_period_start" timestamp DEFAULT now() NOT NULL,
	"current_period_end" timestamp NOT NULL,
	"next_billing_date" timestamp NOT NULL,
	"grace_period_ends_at" timestamp,
	"suspended_at" timestamp,
	"cancelled_at" timestamp,
	"terminated_at" timestamp,
	"failed_payment_count" integer DEFAULT 0 NOT NULL,
	"auto_renew" boolean DEFAULT true NOT NULL,
	"last_reminder_sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_sub_org" ON "vps_subscription" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_sub_status" ON "vps_subscription" ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_sub_next_billing" ON "vps_subscription" ("next_billing_date");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_credential" (
	"id" text PRIMARY KEY NOT NULL,
	"infrastructure_id" text NOT NULL UNIQUE REFERENCES "vps_infrastructure"("id") ON DELETE cascade,
	"encrypted_root_password" text NOT NULL,
	"key_version" text DEFAULT 'v1' NOT NULL,
	"auth_method" text DEFAULT 'password' NOT NULL,
	"one_time_reveal_token_hash" text,
	"reveal_token_expires_at" timestamp,
	"reveal_consumed_at" timestamp,
	"revealed_count" integer DEFAULT 0 NOT NULL,
	"last_revealed_by" text REFERENCES "user"("id") ON DELETE set null,
	"last_revealed_at" timestamp,
	"rotation_required" boolean DEFAULT true NOT NULL,
	"rotated_at" timestamp,
	"created_by" text REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_ssh_key" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"vps_instance_id" text REFERENCES "vps_instance"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"key_type" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_ssh_org" ON "vps_ssh_key" ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_vps_ssh_org_fp" ON "vps_ssh_key" ("organization_id", "fingerprint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_operation" (
	"id" text PRIMARY KEY NOT NULL,
	"vps_instance_id" text NOT NULL REFERENCES "vps_instance"("id") ON DELETE cascade,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"requested_by" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"operation_type" "vpsOperationType" NOT NULL,
	"execution_mode" text DEFAULT 'admin_assisted' NOT NULL,
	"status" "vpsOperationStatus" DEFAULT 'pending' NOT NULL,
	"payload" jsonb,
	"result_message" text,
	"failure_reason" text,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL UNIQUE,
	"handled_by" text REFERENCES "user"("id") ON DELETE set null,
	"started_at" timestamp,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_op_instance" ON "vps_operation" ("vps_instance_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_op_status" ON "vps_operation" ("status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_backup" (
	"id" text PRIMARY KEY NOT NULL,
	"vps_instance_id" text NOT NULL REFERENCES "vps_instance"("id") ON DELETE cascade,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"backup_type" text DEFAULT 'manual' NOT NULL,
	"status" "vpsBackupStatus" DEFAULT 'pending' NOT NULL,
	"size_mb" integer,
	"storage_location" text,
	"encrypted" boolean DEFAULT true NOT NULL,
	"retention_days" integer DEFAULT 14 NOT NULL,
	"expires_at" timestamp,
	"notes" text,
	"created_by" text REFERENCES "user"("id") ON DELETE set null,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_backup_instance" ON "vps_backup" ("vps_instance_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_backup_status" ON "vps_backup" ("status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_monitoring_metric" (
	"id" text PRIMARY KEY NOT NULL,
	"vps_instance_id" text NOT NULL REFERENCES "vps_instance"("id") ON DELETE cascade,
	"cpu_percent" numeric(5, 2),
	"ram_used_mb" integer,
	"ram_total_mb" integer,
	"disk_used_gb" numeric(10, 2),
	"disk_total_gb" numeric(10, 2),
	"network_in_bytes" bigint,
	"network_out_bytes" bigint,
	"uptime_seconds" bigint,
	"power_state" text DEFAULT 'unknown' NOT NULL,
	"source" text DEFAULT 'agent' NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_metric_instance_time" ON "vps_monitoring_metric" ("vps_instance_id", "recorded_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_id" text,
	"actor_email" text,
	"actor_role" text,
	"organization_id" text,
	"vps_instance_id" text,
	"order_id" text,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"outcome" text DEFAULT 'success' NOT NULL,
	"summary" text NOT NULL,
	"metadata" jsonb,
	"ip_address" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_audit_org" ON "vps_audit_log" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_audit_instance" ON "vps_audit_log" ("vps_instance_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_audit_action" ON "vps_audit_log" ("action");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vps_audit_created" ON "vps_audit_log" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vps_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"description" text,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

