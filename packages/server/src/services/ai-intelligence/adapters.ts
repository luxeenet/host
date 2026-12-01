import type {
	AiCompletionRequest,
	AiCompletionResponse,
	AiProviderAdapter,
	AiProviderTestResult,
	AiProviderType,
} from "./types";

export class AiProviderError extends Error {
	status: number;
	retryable: boolean;

	constructor(message: string, status: number, retryable: boolean) {
		super(message);
		this.name = "AiProviderError";
		this.status = status;
		this.retryable = retryable;
	}
}

export const DEFAULT_AI_PROVIDER_CONFIGS: Record<
	AiProviderType,
	{ name: string; baseUrl: string; defaultModel: string; models: string[] }
> = {
	deepseek: {
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com",
		defaultModel: "deepseek-chat",
		models: ["deepseek-chat", "deepseek-reasoner"],
	},
	openai: {
		name: "OpenAI / ChatGPT",
		baseUrl: "https://api.openai.com/v1",
		defaultModel: "gpt-4o-mini",
		models: ["gpt-4o-mini", "gpt-4o", "o3-mini"],
	},
	gemini: {
		name: "Google Gemini",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		defaultModel: "gemini-2.5-flash",
		models: ["gemini-2.5-flash", "gemini-2.5-pro"],
	},
	anthropic: {
		name: "Anthropic Claude",
		baseUrl: "https://api.anthropic.com/v1",
		defaultModel: "claude-3-5-sonnet-latest",
		models: ["claude-3-5-sonnet-latest", "claude-3-5-haiku-latest"],
	},
	openai_compatible: {
		name: "OpenAI-Compatible",
		baseUrl: "https://api.openai.com/v1",
		defaultModel: "gpt-4o-mini",
		models: ["gpt-4o-mini"],
	},
};

function estimateCostUsd(
	providerType: AiProviderType,
	promptTokens: number,
	completionTokens: number,
): number {
	// Conservative per-1M token estimates for admin budgeting visibility
	const rates: Record<AiProviderType, { inPerM: number; outPerM: number }> = {
		deepseek: { inPerM: 0.27, outPerM: 1.1 },
		openai: { inPerM: 0.15, outPerM: 0.6 },
		gemini: { inPerM: 0.15, outPerM: 0.6 },
		anthropic: { inPerM: 3.0, outPerM: 15.0 },
		openai_compatible: { inPerM: 0.5, outPerM: 1.5 },
	};
	const r = rates[providerType] ?? rates.openai_compatible;
	return Number(
		(
			(promptTokens / 1_000_000) * r.inPerM +
			(completionTokens / 1_000_000) * r.outPerM
		).toFixed(6),
	);
}

async function fetchWithTimeout(
	url: string,
	init: RequestInit,
	timeoutMs: number,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await fetch(url, { ...init, signal: controller.signal });
	} catch (err) {
		if (err instanceof Error && err.name === "AbortError") {
			throw new AiProviderError("AI provider request timed out.", 504, true);
		}
		throw new AiProviderError(
			err instanceof Error ? err.message : "AI provider network error",
			502,
			true,
		);
	} finally {
		clearTimeout(timer);
	}
}

function isRetryableStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

class OpenAIChatCompletionsAdapter implements AiProviderAdapter {
	constructor(readonly providerType: AiProviderType) {}

	async complete(
		config: {
			apiKey: string;
			baseUrl: string;
			extraConfig?: Record<string, string>;
		},
		req: AiCompletionRequest,
	): Promise<AiCompletionResponse> {
		const start = Date.now();
		const base = config.baseUrl.replace(/\/+$/, "");
		const headers: Record<string, string> = {
			Authorization: `Bearer ${config.apiKey}`,
			"Content-Type": "application/json",
		};
		if (config.extraConfig?.organization) {
			headers["OpenAI-Organization"] = config.extraConfig.organization;
		}

		const body: Record<string, unknown> = {
			model: req.model,
			messages: [
				{ role: "system", content: req.systemPrompt },
				{ role: "user", content: req.userPrompt },
			],
			max_tokens: req.maxTokens,
			temperature: req.temperature,
		};
		if (req.jsonMode) {
			body.response_format = { type: "json_object" };
		}

		const res = await fetchWithTimeout(
			`${base}/chat/completions`,
			{ method: "POST", headers, body: JSON.stringify(body) },
			req.timeoutMs,
		);

		const text = await res.text();
		let parsed: Record<string, unknown> = {};
		try {
			parsed = text ? JSON.parse(text) : {};
		} catch {
			parsed = {};
		}

		if (!res.ok) {
			const errMsg =
				(parsed.error as { message?: string } | undefined)?.message ||
				`HTTP ${res.status}`;
			throw new AiProviderError(errMsg, res.status, isRetryableStatus(res.status));
		}

		const choices = parsed.choices as
			| Array<{ message?: { content?: string } }>
			| undefined;
		const content = choices?.[0]?.message?.content || "";
		const usage = (parsed.usage || {}) as {
			prompt_tokens?: number;
			completion_tokens?: number;
			total_tokens?: number;
		};
		const promptTokens = usage.prompt_tokens ?? 0;
		const completionTokens = usage.completion_tokens ?? 0;
		const totalTokens = usage.total_tokens ?? promptTokens + completionTokens;

		return {
			content,
			model: String(parsed.model || req.model),
			promptTokens,
			completionTokens,
			totalTokens,
			estimatedCostUsd: estimateCostUsd(
				this.providerType,
				promptTokens,
				completionTokens,
			),
			latencyMs: Date.now() - start,
		};
	}

	async testConnectivity(config: {
		apiKey: string;
		baseUrl: string;
		model: string;
		extraConfig?: Record<string, string>;
	}): Promise<AiProviderTestResult> {
		const start = Date.now();
		try {
			const base = config.baseUrl.replace(/\/+$/, "");
			const res = await fetchWithTimeout(
				`${base}/models`,
				{
					method: "GET",
					headers: { Authorization: `Bearer ${config.apiKey}` },
				},
				12000,
			);
			const data = (await res.json().catch(() => ({}))) as {
				data?: Array<{ id: string }>;
				error?: { message?: string };
			};
			if (!res.ok) {
				return {
					success: false,
					status: res.status,
					message: data.error?.message || `HTTP ${res.status}`,
					latencyMs: Date.now() - start,
				};
			}
			const models = (data.data ?? []).map((m) => m.id).slice(0, 20);
			// Also verify chat completion works (catches 402 Insufficient Balance / invalid model)
			await this.complete(config, {
				model: config.model,
				systemPrompt: "Reply OK.",
				userPrompt: "Ping",
				maxTokens: 4,
				temperature: 0,
				timeoutMs: 12000,
			});
			return {
				success: true,
				status: res.status,
				message: `Connected to ${this.providerType} (${config.model} verified, ${models.length} models available).`,
				availableModels: models,
				latencyMs: Date.now() - start,
			};
		} catch (err) {
			return {
				success: false,
				message: err instanceof Error ? err.message : "Connectivity check failed",
				latencyMs: Date.now() - start,
			};
		}
	}
}

class GeminiAdapter implements AiProviderAdapter {
	readonly providerType = "gemini" as const;

	async complete(
		config: { apiKey: string; baseUrl: string },
		req: AiCompletionRequest,
	): Promise<AiCompletionResponse> {
		const start = Date.now();
		const base = config.baseUrl.replace(/\/+$/, "");
		const url = `${base}/models/${encodeURIComponent(req.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

		const res = await fetchWithTimeout(
			url,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					systemInstruction: { parts: [{ text: req.systemPrompt }] },
					contents: [{ role: "user", parts: [{ text: req.userPrompt }] }],
					generationConfig: {
						temperature: req.temperature,
						maxOutputTokens: req.maxTokens,
						...(req.jsonMode ? { responseMimeType: "application/json" } : {}),
					},
				}),
			},
			req.timeoutMs,
		);

		const parsed = (await res.json().catch(() => ({}))) as Record<
			string,
			unknown
		>;
		if (!res.ok) {
			const msg =
				(parsed.error as { message?: string } | undefined)?.message ||
				`Gemini HTTP ${res.status}`;
			throw new AiProviderError(msg, res.status, isRetryableStatus(res.status));
		}

		const candidates = parsed.candidates as
			| Array<{ content?: { parts?: Array<{ text?: string }> } }>
			| undefined;
		const content = candidates?.[0]?.content?.parts?.[0]?.text || "";
		const usage = (parsed.usageMetadata || {}) as {
			promptTokenCount?: number;
			candidatesTokenCount?: number;
			totalTokenCount?: number;
		};
		const promptTokens = usage.promptTokenCount ?? 0;
		const completionTokens = usage.candidatesTokenCount ?? 0;

		return {
			content,
			model: req.model,
			promptTokens,
			completionTokens,
			totalTokens: usage.totalTokenCount ?? promptTokens + completionTokens,
			estimatedCostUsd: estimateCostUsd("gemini", promptTokens, completionTokens),
			latencyMs: Date.now() - start,
		};
	}

	async testConnectivity(config: {
		apiKey: string;
		baseUrl: string;
		model: string;
	}): Promise<AiProviderTestResult> {
		const start = Date.now();
		try {
			const base = config.baseUrl.replace(/\/+$/, "");
			const res = await fetchWithTimeout(
				`${base}/models?key=${encodeURIComponent(config.apiKey)}`,
				{ method: "GET" },
				12000,
			);
			const data = (await res.json().catch(() => ({}))) as {
				models?: Array<{ name: string }>;
				error?: { message?: string };
			};
			if (!res.ok) {
				return {
					success: false,
					status: res.status,
					message: data.error?.message || `HTTP ${res.status}`,
					latencyMs: Date.now() - start,
				};
			}
			const models = (data.models ?? [])
				.map((m) => m.name.replace(/^models\//, ""))
				.slice(0, 20);
			return {
				success: true,
				status: res.status,
				message: `Connected to Google Gemini (${models.length} models listed).`,
				availableModels: models,
				latencyMs: Date.now() - start,
			};
		} catch (err) {
			return {
				success: false,
				message: err instanceof Error ? err.message : "Gemini test failed",
				latencyMs: Date.now() - start,
			};
		}
	}
}

class AnthropicAdapter implements AiProviderAdapter {
	readonly providerType = "anthropic" as const;

	async complete(
		config: { apiKey: string; baseUrl: string },
		req: AiCompletionRequest,
	): Promise<AiCompletionResponse> {
		const start = Date.now();
		const base = config.baseUrl.replace(/\/+$/, "");
		const res = await fetchWithTimeout(
			`${base}/messages`,
			{
				method: "POST",
				headers: {
					"x-api-key": config.apiKey,
					"anthropic-version": "2023-06-01",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model: req.model,
					max_tokens: req.maxTokens,
					temperature: req.temperature,
					system: req.systemPrompt,
					messages: [{ role: "user", content: req.userPrompt }],
				}),
			},
			req.timeoutMs,
		);

		const parsed = (await res.json().catch(() => ({}))) as Record<
			string,
			unknown
		>;
		if (!res.ok) {
			const msg =
				(parsed.error as { message?: string } | undefined)?.message ||
				`Anthropic HTTP ${res.status}`;
			throw new AiProviderError(msg, res.status, isRetryableStatus(res.status));
		}

		const blocks = parsed.content as Array<{ text?: string }> | undefined;
		const content = blocks?.[0]?.text || "";
		const usage = (parsed.usage || {}) as {
			input_tokens?: number;
			output_tokens?: number;
		};
		const promptTokens = usage.input_tokens ?? 0;
		const completionTokens = usage.output_tokens ?? 0;

		return {
			content,
			model: String(parsed.model || req.model),
			promptTokens,
			completionTokens,
			totalTokens: promptTokens + completionTokens,
			estimatedCostUsd: estimateCostUsd(
				"anthropic",
				promptTokens,
				completionTokens,
			),
			latencyMs: Date.now() - start,
		};
	}

	async testConnectivity(config: {
		apiKey: string;
		baseUrl: string;
		model: string;
	}): Promise<AiProviderTestResult> {
		const start = Date.now();
		try {
			await this.complete(config, {
				model: config.model,
				systemPrompt: "Reply with OK.",
				userPrompt: "Ping",
				maxTokens: 16,
				temperature: 0,
				timeoutMs: 12000,
			});
			return {
				success: true,
				status: 200,
				message: `Connected to Anthropic Claude (${config.model}).`,
				latencyMs: Date.now() - start,
			};
		} catch (err) {
			return {
				success: false,
				status: err instanceof AiProviderError ? err.status : undefined,
				message: err instanceof Error ? err.message : "Anthropic test failed",
				latencyMs: Date.now() - start,
			};
		}
	}
}

const adapters: Record<AiProviderType, AiProviderAdapter> = {
	deepseek: new OpenAIChatCompletionsAdapter("deepseek"),
	openai: new OpenAIChatCompletionsAdapter("openai"),
	openai_compatible: new OpenAIChatCompletionsAdapter("openai_compatible"),
	gemini: new GeminiAdapter(),
	anthropic: new AnthropicAdapter(),
};

export function getAiProviderAdapter(type: AiProviderType): AiProviderAdapter {
	return adapters[type] ?? adapters.openai_compatible;
}

