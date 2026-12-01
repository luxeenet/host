/**
 * HatDot AI-Powered Universal Builder Schema
 *
 * Additive tables for Multi-Provider AI Intelligence, Task Routing,
 * Usage/Cost Auditing, and Project Discovery / Deployment Plan / Recovery Runs.
 */
import {
	boolean,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";

export const aiProviders = pgTable("ai_provider", {
	id: text("id")
		.notNull()
		.primaryKey()
		.$defaultFn(() => nanoid()),
	/** "deepseek" | "openai" | "gemini" | "anthropic" | "openai_compatible" */
	providerType: text("provider_type").notNull(),
	name: text("name").notNull(),
	isEnabled: boolean("is_enabled").notNull().default(true),
	isDefault: boolean("is_default").notNull().default(false),
	priority: integer("priority").notNull().default(10),
	baseUrl: text("base_url").notNull(),
	/** AES-256-GCM encrypted API key (enc:v1:...) */
	encryptedApiKey: text("encrypted_api_key"),
	/** Optional extra JSON credentials (e.g. organization/project headers), AES-256-GCM encrypted */
	encryptedExtraConfig: text("encrypted_extra_config"),
	defaultModel: text("default_model").notNull(),
	models: jsonb("models").$type<string[]>().notNull().default([]),
	timeoutMs: integer("timeout_ms").notNull().default(30000),
	maxTokensPerRequest: integer("max_tokens_per_request").notNull().default(4096),
	rateLimitPerMinute: integer("rate_limit_per_minute").notNull().default(60),
	lastHealthStatus: text("last_health_status").notNull().default("unknown"), // healthy | degraded | error | unknown
	lastHealthMessage: text("last_health_message"),
	lastTestedAt: timestamp("last_tested_at"),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const aiTaskRoutes = pgTable("ai_task_route", {
	id: text("id")
		.notNull()
		.primaryKey()
		.$defaultFn(() => nanoid()),
	/** e.g. project_discovery, framework_detection, deployment_planning, build_failure_diagnosis, recovery, etc. */
	taskKey: text("task_key").notNull().unique(),
	providerId: text("provider_id").references(() => aiProviders.id, {
		onDelete: "set null",
	}),
	modelId: text("model_id"),
	fallbackProviderId: text("fallback_provider_id").references(
		() => aiProviders.id,
		{ onDelete: "set null" },
	),
	fallbackModelId: text("fallback_model_id"),
	isEnabled: boolean("is_enabled").notNull().default(true),
	maxTokens: integer("max_tokens").notNull().default(4096),
	temperature: numeric("temperature", { precision: 3, scale: 2 })
		.notNull()
		.default("0.10"),
	updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const aiRequestLogs = pgTable(
	"ai_request_log",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		providerId: text("provider_id"),
		providerType: text("provider_type").notNull(),
		modelId: text("model_id").notNull(),
		taskKey: text("task_key").notNull(),
		organizationId: text("organization_id"),
		applicationId: text("application_id"),
		deploymentId: text("deployment_id"),
		status: text("status").notNull(), // success | failed | fallback_success | cached
		promptTokens: integer("prompt_tokens").notNull().default(0),
		completionTokens: integer("completion_tokens").notNull().default(0),
		totalTokens: integer("total_tokens").notNull().default(0),
		estimatedCostUsd: numeric("estimated_cost_usd", {
			precision: 12,
			scale: 6,
		})
			.notNull()
			.default("0"),
		latencyMs: integer("latency_ms").notNull().default(0),
		errorMessage: text("error_message"),
		requestHash: text("request_hash"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_ai_req_task").on(t.taskKey),
		index("idx_ai_req_app").on(t.applicationId),
		index("idx_ai_req_created").on(t.createdAt),
	],
);

export const builderAnalysisRuns = pgTable(
	"builder_analysis_run",
	{
		id: text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id").notNull(),
		applicationId: text("application_id"),
		deploymentId: text("deployment_id"),
		commitSha: text("commit_sha"),
		mode: text("mode").notNull().default("discovery"), // discovery | planning | recovery
		status: text("status").notNull().default("completed"), // completed | failed | applied
		aiProviderType: text("ai_provider_type"),
		aiModelId: text("ai_model_id"),
		detectedComponents: jsonb("detected_components").$type<unknown[]>().default([]),
		deploymentPlan: jsonb("deployment_plan").$type<Record<string, unknown>>(),
		diagnosis: jsonb("diagnosis").$type<Record<string, unknown>>(),
		recoveryActions: jsonb("recovery_actions").$type<unknown[]>().default([]),
		confidenceScore: integer("confidence_score").notNull().default(0),
		usedAi: boolean("used_ai").notNull().default(false),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_builder_run_org").on(t.organizationId),
		index("idx_builder_run_app").on(t.applicationId),
	],
);

