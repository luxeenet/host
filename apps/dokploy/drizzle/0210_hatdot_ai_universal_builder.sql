-- HatDot AI-Powered Universal Builder Schema Migration
-- Additive tables only; zero impact on existing applications, deployments, or customer data.

CREATE TABLE IF NOT EXISTS "ai_provider" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_type" text NOT NULL,
	"name" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"priority" integer DEFAULT 10 NOT NULL,
	"base_url" text NOT NULL,
	"encrypted_api_key" text,
	"encrypted_extra_config" text,
	"default_model" text NOT NULL,
	"models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timeout_ms" integer DEFAULT 30000 NOT NULL,
	"max_tokens_per_request" integer DEFAULT 4096 NOT NULL,
	"rate_limit_per_minute" integer DEFAULT 60 NOT NULL,
	"last_health_status" text DEFAULT 'unknown' NOT NULL,
	"last_health_message" text,
	"last_tested_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_task_route" (
	"id" text PRIMARY KEY NOT NULL,
	"task_key" text NOT NULL UNIQUE,
	"provider_id" text REFERENCES "ai_provider"("id") ON DELETE SET NULL,
	"model_id" text,
	"fallback_provider_id" text REFERENCES "ai_provider"("id") ON DELETE SET NULL,
	"fallback_model_id" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"max_tokens" integer DEFAULT 4096 NOT NULL,
	"temperature" numeric(3, 2) DEFAULT '0.10' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_request_log" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text,
	"provider_type" text NOT NULL,
	"model_id" text NOT NULL,
	"task_key" text NOT NULL,
	"organization_id" text,
	"application_id" text,
	"deployment_id" text,
	"status" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"total_tokens" integer DEFAULT 0 NOT NULL,
	"estimated_cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"request_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_ai_req_task" ON "ai_request_log" ("task_key");
CREATE INDEX IF NOT EXISTS "idx_ai_req_app" ON "ai_request_log" ("application_id");
CREATE INDEX IF NOT EXISTS "idx_ai_req_created" ON "ai_request_log" ("created_at");

CREATE TABLE IF NOT EXISTS "builder_analysis_run" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"application_id" text,
	"deployment_id" text,
	"commit_sha" text,
	"mode" text DEFAULT 'discovery' NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"ai_provider_type" text,
	"ai_model_id" text,
	"detected_components" jsonb DEFAULT '[]'::jsonb,
	"deployment_plan" jsonb,
	"diagnosis" jsonb,
	"recovery_actions" jsonb DEFAULT '[]'::jsonb,
	"confidence_score" integer DEFAULT 0 NOT NULL,
	"used_ai" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_builder_run_org" ON "builder_analysis_run" ("organization_id");
CREATE INDEX IF NOT EXISTS "idx_builder_run_app" ON "builder_analysis_run" ("application_id");

