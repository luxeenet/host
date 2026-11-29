-- HatDot Multi-Registrar Domain Reseller Migration (Reseller.co.tz + Spaceship)
-- Non-destructive additive columns; existing Spaceship domains and orders remain assigned to 'spaceship'.

ALTER TABLE "domain_order"
	ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'spaceship' NOT NULL,
	ADD COLUMN IF NOT EXISTS "provider_order_id" text,
	ADD COLUMN IF NOT EXISTS "wholesale_amount" numeric(12, 2),
	ADD COLUMN IF NOT EXISTS "wholesale_currency" text DEFAULT 'USD' NOT NULL;

ALTER TABLE "customer_domain"
	ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'spaceship' NOT NULL,
	ADD COLUMN IF NOT EXISTS "provider_domain_id" text,
	ADD COLUMN IF NOT EXISTS "dns_provisioned" boolean DEFAULT false NOT NULL;

ALTER TABLE "domain_pricing_rule"
	ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'spaceship' NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_domain_order_provider" ON "domain_order" ("provider");
CREATE INDEX IF NOT EXISTS "idx_customer_domain_provider" ON "customer_domain" ("provider");

