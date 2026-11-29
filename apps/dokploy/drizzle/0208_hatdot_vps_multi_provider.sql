-- HatDot Multi-Provider VPS Architecture Migration
-- Backward-compatible additive columns on vps_plan (existing rows default to manual)

ALTER TABLE "vps_plan"
	ADD COLUMN IF NOT EXISTS "provider_type" text DEFAULT 'manual' NOT NULL,
	ADD COLUMN IF NOT EXISTS "provider_plan_code" text,
	ADD COLUMN IF NOT EXISTS "provider_region" text,
	ADD COLUMN IF NOT EXISTS "auto_provision" boolean DEFAULT false NOT NULL;

