/**
 * HatDot Multi-Provider AI Intelligence Manager
 *
 * Manages encrypted AI provider credentials, task-to-model routing,
 * global AI mode & budget controls, bounded retries, automatic fallback,
 * request deduplication caching, and audit logging.
 */
import crypto from "node:crypto";
import { asc, desc, eq, gte } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "../../db";
import { aiProviders, aiRequestLogs, aiTaskRoutes } from "../../db/schema/ai-builder";
import { decryptValue, encryptValue } from "../../lib/encryption";
import { getPlatformSettingValue, setPlatformSettingValue } from "../cname-routing";
import {
	AiProviderError,
	DEFAULT_AI_PROVIDER_CONFIGS,
	getAiProviderAdapter,
} from "./adapters";
import { redactSecretsFromText } from "./secret-redactor";
import type {
	AiIntelligenceLevel,
	AiProviderTestResult,
	AiProviderType,
	AiTaskKey,
} from "./types";

export const AI_SETTING_KEYS = {
	GLOBAL_LEVEL: "ai_builder_intelligence_level",
	MONTHLY_BUDGET_USD: "ai_builder_monthly_budget_usd",
	MAX_RECOVERY_ATTEMPTS: "ai_builder_max_recovery_attempts",
	MAX_TOKENS_PER_REQUEST: "ai_builder_max_tokens_per_request",
} as const;

const responseCache = new Map<
	string,
	{ content: string; model: string; providerType: string; expiresAt: number }
>();

const failureCooldownCache = new Map<
	string,
	{ error: string; expiresAt: number }
>();

function safeDecrypt(stored: string | null): string {
	if (!stored) return "";
	try {
		return decryptValue(stored).trim();
	} catch {
		return "";
	}
}

function maskKey(val: string): string {
	if (!val) return "";
	if (val.length <= 6) return "••••••••";
	return `${val.slice(0, 4)}••••••••${val.slice(-4)}`;
}

export async function getAiGlobalSettings(): Promise<{
	level: AiIntelligenceLevel;
	monthlyBudgetUsd: number;
	maxRecoveryAttempts: number;
	maxTokensPerRequest: number;
}> {
	const [levelRaw, budgetRaw, maxRecRaw, maxTokRaw] = await Promise.all([
		getPlatformSettingValue(AI_SETTING_KEYS.GLOBAL_LEVEL, "full"),
		getPlatformSettingValue(AI_SETTING_KEYS.MONTHLY_BUDGET_USD, "50"),
		getPlatformSettingValue(AI_SETTING_KEYS.MAX_RECOVERY_ATTEMPTS, "2"),
		getPlatformSettingValue(AI_SETTING_KEYS.MAX_TOKENS_PER_REQUEST, "4096"),
	]);

	const validLevels: AiIntelligenceLevel[] = [
		"off",
		"assist",
		"plan",
		"recover",
		"full",
	];
	const level = validLevels.includes(levelRaw as AiIntelligenceLevel)
		? (levelRaw as AiIntelligenceLevel)
		: "full";

	return {
		level,
		monthlyBudgetUsd: Math.max(0, Number(budgetRaw) || 50),
		maxRecoveryAttempts: Math.min(5, Math.max(0, Number(maxRecRaw) || 2)),
		maxTokensPerRequest: Math.min(16384, Math.max(512, Number(maxTokRaw) || 4096)),
	};
}

export async function updateAiGlobalSettings(input: {
	level?: AiIntelligenceLevel;
	monthlyBudgetUsd?: number;
	maxRecoveryAttempts?: number;
	maxTokensPerRequest?: number;
}) {
	if (input.level) {
		await setPlatformSettingValue(AI_SETTING_KEYS.GLOBAL_LEVEL, input.level);
	}
	if (typeof input.monthlyBudgetUsd === "number") {
		await setPlatformSettingValue(
			AI_SETTING_KEYS.MONTHLY_BUDGET_USD,
			String(Math.max(0, input.monthlyBudgetUsd)),
		);
	}
	if (typeof input.maxRecoveryAttempts === "number") {
		await setPlatformSettingValue(
			AI_SETTING_KEYS.MAX_RECOVERY_ATTEMPTS,
			String(Math.min(5, Math.max(0, input.maxRecoveryAttempts))),
		);
	}
	if (typeof input.maxTokensPerRequest === "number") {
		await setPlatformSettingValue(
			AI_SETTING_KEYS.MAX_TOKENS_PER_REQUEST,
			String(Math.min(16384, Math.max(512, input.maxTokensPerRequest))),
		);
	}
	return getAiGlobalSettings();
}

export async function listAiProvidersSanitized() {
	const rows = await db.query.aiProviders.findMany({
		orderBy: [asc(aiProviders.priority), desc(aiProviders.createdAt)],
	});
	return rows.map((p) => {
		const decrypted = safeDecrypt(p.encryptedApiKey);
		const {
			encryptedApiKey: _k,
			encryptedExtraConfig: _e,
			...safe
		} = p;
		return {
			...safe,
			hasApiKey: Boolean(decrypted),
			maskedApiKey: maskKey(decrypted),
		};
	});
}

export async function upsertAiProvider(input: {
	id?: string;
	providerType: AiProviderType;
	name?: string;
	isEnabled?: boolean;
	isDefault?: boolean;
	priority?: number;
	baseUrl?: string;
	apiKey?: string | null;
	extraConfig?: Record<string, string> | null;
	defaultModel?: string;
	models?: string[];
	timeoutMs?: number;
	maxTokensPerRequest?: number;
	rateLimitPerMinute?: number;
}) {
	const defaults = DEFAULT_AI_PROVIDER_CONFIGS[input.providerType];
	const baseUrl = (input.baseUrl?.trim() || defaults.baseUrl).replace(/\/+$/, "");
	const defaultModel = input.defaultModel?.trim() || defaults.defaultModel;
	const models =
		input.models && input.models.length > 0
			? Array.from(new Set([defaultModel, ...input.models.map((m) => m.trim()).filter(Boolean)]))
			: defaults.models;

	if (input.isDefault) {
		await db.update(aiProviders).set({ isDefault: false, updatedAt: new Date() });
	}

	if (input.id) {
		const existing = await db.query.aiProviders.findFirst({
			where: eq(aiProviders.id, input.id),
		});
		if (!existing) throw new Error("AI provider not found.");

		const [updated] = await db
			.update(aiProviders)
			.set({
				providerType: input.providerType,
				name: input.name?.trim() || existing.name,
				isEnabled: input.isEnabled ?? existing.isEnabled,
				isDefault: input.isDefault ?? existing.isDefault,
				priority: input.priority ?? existing.priority,
				baseUrl,
				defaultModel,
				models,
				timeoutMs: input.timeoutMs ?? existing.timeoutMs,
				maxTokensPerRequest:
					input.maxTokensPerRequest ?? existing.maxTokensPerRequest,
				rateLimitPerMinute:
					input.rateLimitPerMinute ?? existing.rateLimitPerMinute,
				...(input.apiKey !== undefined
					? {
							encryptedApiKey: input.apiKey?.trim()
								? encryptValue(input.apiKey.trim())
								: null,
						}
					: {}),
				...(input.extraConfig !== undefined
					? {
							encryptedExtraConfig: input.extraConfig
								? encryptValue(JSON.stringify(input.extraConfig))
								: null,
						}
					: {}),
				updatedAt: new Date(),
			})
			.where(eq(aiProviders.id, input.id))
			.returning();
		return updated!;
	}

	const [created] = await db
		.insert(aiProviders)
		.values({
			id: nanoid(),
			providerType: input.providerType,
			name: input.name?.trim() || defaults.name,
			isEnabled: input.isEnabled ?? true,
			isDefault: input.isDefault ?? false,
			priority: input.priority ?? 10,
			baseUrl,
			encryptedApiKey: input.apiKey?.trim()
				? encryptValue(input.apiKey.trim())
				: null,
			encryptedExtraConfig: input.extraConfig
				? encryptValue(JSON.stringify(input.extraConfig))
				: null,
			defaultModel,
			models,
			timeoutMs: input.timeoutMs ?? 30000,
			maxTokensPerRequest: input.maxTokensPerRequest ?? 4096,
			rateLimitPerMinute: input.rateLimitPerMinute ?? 60,
		})
		.returning();

	return created!;
}

export async function deleteAiProvider(id: string) {
	await db.delete(aiProviders).where(eq(aiProviders.id, id));
	return { success: true };
}

export async function testAiProviderById(id: string): Promise<AiProviderTestResult> {
	const provider = await db.query.aiProviders.findFirst({
		where: eq(aiProviders.id, id),
	});
	if (!provider) {
		throw new Error("AI provider not found.");
	}
	const apiKey = safeDecrypt(provider.encryptedApiKey);
	if (!apiKey) {
		return {
			success: false,
			message: "API key is not configured for this provider.",
			latencyMs: 0,
		};
	}

	let extraConfig: Record<string, string> | undefined;
	const rawExtra = safeDecrypt(provider.encryptedExtraConfig);
	if (rawExtra) {
		try {
			extraConfig = JSON.parse(rawExtra) as Record<string, string>;
		} catch {
			extraConfig = undefined;
		}
	}

	const adapter = getAiProviderAdapter(provider.providerType as AiProviderType);
	const result = await adapter.testConnectivity({
		apiKey,
		baseUrl: provider.baseUrl,
		model: provider.defaultModel,
		extraConfig,
	});

	await db
		.update(aiProviders)
		.set({
			lastHealthStatus: result.success ? "healthy" : "error",
			lastHealthMessage: result.message,
			lastTestedAt: new Date(),
			updatedAt: new Date(),
		})
		.where(eq(aiProviders.id, provider.id));

	return result;
}

export async function listAiTaskRoutes() {
	return db.query.aiTaskRoutes.findMany();
}

export async function upsertAiTaskRoute(input: {
	taskKey: AiTaskKey;
	providerId: string | null;
	modelId: string | null;
	fallbackProviderId?: string | null;
	fallbackModelId?: string | null;
	isEnabled?: boolean;
	maxTokens?: number;
	temperature?: number;
}) {
	const existing = await db.query.aiTaskRoutes.findFirst({
		where: eq(aiTaskRoutes.taskKey, input.taskKey),
	});
	if (existing) {
		const [updated] = await db
			.update(aiTaskRoutes)
			.set({
				providerId: input.providerId,
				modelId: input.modelId,
				fallbackProviderId: input.fallbackProviderId ?? null,
				fallbackModelId: input.fallbackModelId ?? null,
				isEnabled: input.isEnabled ?? true,
				maxTokens: input.maxTokens ?? 4096,
				temperature: (input.temperature ?? 0.1).toFixed(2),
				updatedAt: new Date(),
			})
			.where(eq(aiTaskRoutes.id, existing.id))
			.returning();
		return updated!;
	}

	const [created] = await db
		.insert(aiTaskRoutes)
		.values({
			id: nanoid(),
			taskKey: input.taskKey,
			providerId: input.providerId,
			modelId: input.modelId,
			fallbackProviderId: input.fallbackProviderId ?? null,
			fallbackModelId: input.fallbackModelId ?? null,
			isEnabled: input.isEnabled ?? true,
			maxTokens: input.maxTokens ?? 4096,
			temperature: (input.temperature ?? 0.1).toFixed(2),
		})
		.returning();
	return created!;
}

async function getMonthlySpendUsd(): Promise<number> {
	const startOfMonth = new Date();
	startOfMonth.setUTCDate(1);
	startOfMonth.setUTCHours(0, 0, 0, 0);
	const logs = await db.query.aiRequestLogs.findMany({
		where: gte(aiRequestLogs.createdAt, startOfMonth),
	});
	return logs.reduce((acc, r) => acc + Number(r.estimatedCostUsd || 0), 0);
}

/**
 * Executes an AI intelligence task with:
 * - Secret redaction on prompts
 * - Global AI mode & monthly budget enforcement
 * - Task-specific model routing + priority-ordered fallback chain
 * - Bounded retry on retryable HTTP errors
 * - Request deduplication cache & audit logging
 */
export async function runAiTask(params: {
	taskKey: AiTaskKey;
	systemPrompt: string;
	userPrompt: string;
	jsonMode?: boolean;
	organizationId?: string;
	applicationId?: string;
	deploymentId?: string;
}): Promise<{
	usedAi: boolean;
	content: string;
	providerType?: string;
	modelId?: string;
	error?: string;
}> {
	const settings = await getAiGlobalSettings();
	if (settings.level === "off") {
		return { usedAi: false, content: "", error: "AI intelligence is disabled." };
	}

	const monthlySpend = await getMonthlySpendUsd();
	if (settings.monthlyBudgetUsd > 0 && monthlySpend >= settings.monthlyBudgetUsd) {
		return {
			usedAi: false,
			content: "",
			error: "Monthly AI budget limit reached.",
		};
	}

	const safeSystem = redactSecretsFromText(params.systemPrompt);
	const safeUser = redactSecretsFromText(params.userPrompt);
	const requestHash = crypto
		.createHash("sha256")
		.update(`${params.taskKey}:${safeSystem}:${safeUser}`)
		.digest("hex");

	const cached = responseCache.get(requestHash);
	if (cached && cached.expiresAt > Date.now()) {
		return {
			usedAi: true,
			content: cached.content,
			providerType: cached.providerType,
			modelId: cached.model,
		};
	}

	const recentFailure = failureCooldownCache.get(requestHash);
	if (recentFailure && recentFailure.expiresAt > Date.now()) {
		return {
			usedAi: false,
			content: "",
			error: recentFailure.error,
		};
	}

	const [route, enabledProviders] = await Promise.all([
		db.query.aiTaskRoutes.findFirst({
			where: eq(aiTaskRoutes.taskKey, params.taskKey),
		}),
		db.query.aiProviders.findMany({
			where: eq(aiProviders.isEnabled, true),
			orderBy: [asc(aiProviders.priority)],
		}),
	]);

	if (route && !route.isEnabled) {
		return {
			usedAi: false,
			content: "",
			error: `AI task "${params.taskKey}" is disabled.`,
		};
	}

	type Candidate = {
		providerId: string | null;
		providerType: AiProviderType;
		apiKey: string;
		baseUrl: string;
		modelId: string;
		timeoutMs: number;
		maxTokens: number;
		extraConfig?: Record<string, string>;
	};

	const candidates: Candidate[] = [];
	const seenIds = new Set<string>();

	const pushProvider = (
		p: (typeof enabledProviders)[number] | undefined,
		overrideModel?: string | null,
	) => {
		if (!p || !p.isEnabled || seenIds.has(p.id)) return;
		const key = safeDecrypt(p.encryptedApiKey);
		if (!key) return;
		seenIds.add(p.id);
		let extra: Record<string, string> | undefined;
		const rawExtra = safeDecrypt(p.encryptedExtraConfig);
		if (rawExtra) {
			try {
				extra = JSON.parse(rawExtra) as Record<string, string>;
			} catch {
				extra = undefined;
			}
		}
		candidates.push({
			providerId: p.id,
			providerType: p.providerType as AiProviderType,
			apiKey: key,
			baseUrl: p.baseUrl,
			modelId: overrideModel?.trim() || p.defaultModel,
			timeoutMs: p.timeoutMs,
			maxTokens: Math.min(
				settings.maxTokensPerRequest,
				route?.maxTokens ?? p.maxTokensPerRequest,
			),
			extraConfig: extra,
		});
	};

	if (route?.providerId) {
		pushProvider(
			enabledProviders.find((p) => p.id === route.providerId),
			route.modelId,
		);
	}
	if (route?.fallbackProviderId) {
		pushProvider(
			enabledProviders.find((p) => p.id === route.fallbackProviderId),
			route.fallbackModelId,
		);
	}
	// Default provider, then remaining enabled providers by priority
	pushProvider(enabledProviders.find((p) => p.isDefault));
	for (const p of enabledProviders) {
		pushProvider(p);
	}

	// Environment fallback for DeepSeek if no DB provider is configured yet
	if (candidates.length === 0 && process.env.DEEPSEEK_API_KEY?.trim()) {
		candidates.push({
			providerId: null,
			providerType: "deepseek",
			apiKey: process.env.DEEPSEEK_API_KEY.trim(),
			baseUrl:
				process.env.DEEPSEEK_BASE_URL?.trim() ||
				DEFAULT_AI_PROVIDER_CONFIGS.deepseek.baseUrl,
			modelId:
				process.env.DEEPSEEK_MODEL?.trim() ||
				DEFAULT_AI_PROVIDER_CONFIGS.deepseek.defaultModel,
			timeoutMs: 30000,
			maxTokens: settings.maxTokensPerRequest,
		});
	}

	if (candidates.length === 0) {
		return {
			usedAi: false,
			content: "",
			error: "No enabled AI providers with valid API keys.",
		};
	}

	let lastError = "AI execution failed.";
	for (let idx = 0; idx < candidates.length; idx++) {
		const cand = candidates[idx]!;
		const adapter = getAiProviderAdapter(cand.providerType);
		const maxAttempts = 2;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				const res = await adapter.complete(
					{
						apiKey: cand.apiKey,
						baseUrl: cand.baseUrl,
						extraConfig: cand.extraConfig,
					},
					{
						model: cand.modelId,
						systemPrompt: safeSystem,
						userPrompt: safeUser,
						maxTokens: cand.maxTokens,
						temperature: Number(route?.temperature ?? 0.1),
						timeoutMs: cand.timeoutMs,
						jsonMode: params.jsonMode,
					},
				);

				await db.insert(aiRequestLogs).values({
					id: nanoid(),
					providerId: cand.providerId,
					providerType: cand.providerType,
					modelId: res.model,
					taskKey: params.taskKey,
					organizationId: params.organizationId ?? null,
					applicationId: params.applicationId ?? null,
					deploymentId: params.deploymentId ?? null,
					status: idx > 0 ? "fallback_success" : "success",
					promptTokens: res.promptTokens,
					completionTokens: res.completionTokens,
					totalTokens: res.totalTokens,
					estimatedCostUsd: String(res.estimatedCostUsd),
					latencyMs: res.latencyMs,
					requestHash,
				});

				responseCache.set(requestHash, {
					content: res.content,
					model: res.model,
					providerType: cand.providerType,
					expiresAt: Date.now() + 10 * 60 * 1000,
				});

				return {
					usedAi: true,
					content: res.content,
					providerType: cand.providerType,
					modelId: res.model,
				};
			} catch (err) {
				lastError = err instanceof Error ? err.message : "AI call failed";
				const retryable = err instanceof AiProviderError ? err.retryable : false;

				await db.insert(aiRequestLogs).values({
					id: nanoid(),
					providerId: cand.providerId,
					providerType: cand.providerType,
					modelId: cand.modelId,
					taskKey: params.taskKey,
					organizationId: params.organizationId ?? null,
					applicationId: params.applicationId ?? null,
					deploymentId: params.deploymentId ?? null,
					status: "failed",
					latencyMs: 0,
					errorMessage: redactSecretsFromText(lastError).slice(0, 500),
					requestHash,
				});

				if (!retryable || attempt === maxAttempts) {
					break; // Move to next fallback provider
				}
				await new Promise((r) => setTimeout(r, 750 * attempt));
			}
		}
	}

	failureCooldownCache.set(requestHash, {
		error: lastError,
		expiresAt: Date.now() + 2 * 60 * 1000,
	});

	return {
		usedAi: false,
		content: "",
		error: lastError,
	};
}

export async function getAiUsageAndStats() {
	const [logs, runs] = await Promise.all([
		db.query.aiRequestLogs.findMany({
			orderBy: [desc(aiRequestLogs.createdAt)],
			limit: 100,
		}),
		db.query.builderAnalysisRuns.findMany({
			orderBy: [desc(aiRequestLogs.createdAt)],
			limit: 50,
		}).catch(() => []),
	]);

	const totalRequests = logs.length;
	const successCount = logs.filter((l) => l.status !== "failed").length;
	const totalTokens = logs.reduce((s, l) => s + l.totalTokens, 0);
	const totalCostUsd = logs.reduce(
		(s, l) => s + Number(l.estimatedCostUsd || 0),
		0,
	);
	const avgLatencyMs =
		successCount > 0
			? Math.round(
					logs
						.filter((l) => l.status !== "failed")
						.reduce((s, l) => s + l.latencyMs, 0) / successCount,
				)
			: 0;

	return {
		summary: {
			totalRequests,
			successRate:
				totalRequests > 0 ? Math.round((successCount / totalRequests) * 100) : 100,
			totalTokens,
			totalCostUsd: Number(totalCostUsd.toFixed(4)),
			avgLatencyMs,
			analysisRuns: runs.length,
		},
		recentLogs: logs,
	};
}

