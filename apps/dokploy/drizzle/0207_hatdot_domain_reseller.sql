DO $$ BEGIN
    CREATE TYPE "public"."domainOrderType" AS ENUM('register', 'renew', 'transfer');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."domainOrderStatus" AS ENUM('pending_payment', 'payment_processing', 'paid', 'registering', 'active', 'failed', 'cancelled', 'refunded');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
    CREATE TYPE "public"."customerDomainStatus" AS ENUM('registering', 'active', 'expired', 'transferring', 'suspended');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "domain_contact" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"spaceship_contact_id" text,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"organization_name" text,
	"email" text NOT NULL,
	"address1" text NOT NULL,
	"address2" text,
	"city" text NOT NULL,
	"country" text NOT NULL,
	"state_province" text,
	"postal_code" text,
	"phone" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_contact_org" ON "domain_contact" ("organization_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "domain_order" (
	"id" text PRIMARY KEY NOT NULL,
	"order_number" text NOT NULL UNIQUE,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"contact_id" text REFERENCES "domain_contact"("id") ON DELETE set null,
	"domain_name" text NOT NULL,
	"order_type" "domainOrderType" DEFAULT 'register' NOT NULL,
	"years" integer DEFAULT 1 NOT NULL,
	"auto_renew" boolean DEFAULT false NOT NULL,
	"privacy_high" boolean DEFAULT true NOT NULL,
	"encrypted_auth_code" text,
	"status" "domainOrderStatus" DEFAULT 'pending_payment' NOT NULL,
	"wholesale_amount_usd" numeric(12, 2) NOT NULL,
	"retail_amount" numeric(12, 2) NOT NULL,
	"currency" text DEFAULT 'TZS' NOT NULL,
	"payment_provider" text,
	"payment_reference" text,
	"provider_transaction_id" text,
	"payer_phone" text,
	"spaceship_async_operation_id" text,
	"idempotency_key" text NOT NULL UNIQUE,
	"failure_reason" text,
	"paid_at" timestamp,
	"completed_at" timestamp,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_order_org" ON "domain_order" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_order_status" ON "domain_order" ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_order_pay_ref" ON "domain_order" ("payment_reference");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_domain" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"order_id" text REFERENCES "domain_order"("id") ON DELETE set null,
	"domain_name" text NOT NULL UNIQUE,
	"unicode_name" text,
	"status" "customerDomainStatus" DEFAULT 'registering' NOT NULL,
	"auto_renew" boolean DEFAULT false NOT NULL,
	"privacy_level" text DEFAULT 'high' NOT NULL,
	"transfer_locked" boolean DEFAULT true NOT NULL,
	"nameserver_provider" text DEFAULT 'basic' NOT NULL,
	"nameservers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"registration_date" timestamp,
	"expiration_date" timestamp,
	"last_synced_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_customer_domain_org" ON "customer_domain" ("organization_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "domain_pricing_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"tld" text NOT NULL UNIQUE,
	"markup_percent" numeric(6, 2) DEFAULT '20' NOT NULL,
	"fixed_markup_usd" numeric(10, 2) DEFAULT '2.00' NOT NULL,
	"usd_to_tzs_rate" numeric(12, 2) DEFAULT '2700' NOT NULL,
	"currency" text DEFAULT 'TZS' NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "domain_audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_id" text,
	"actor_email" text,
	"organization_id" text,
	"domain_name" text,
	"order_id" text,
	"action" text NOT NULL,
	"outcome" text DEFAULT 'success' NOT NULL,
	"summary" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_audit_org" ON "domain_audit_log" ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_domain_audit_domain" ON "domain_audit_log" ("domain_name");

