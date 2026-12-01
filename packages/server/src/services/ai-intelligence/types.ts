/**
 * HatDot Multi-Provider AI Intelligence Types
 */

export type AiProviderType =
	| "deepseek"
	| "openai"
	| "gemini"
	| "anthropic"
	| "openai_compatible";

export type AiTaskKey =
	| "project_discovery"
	| "framework_detection"
	| "deployment_planning"
	| "dependency_analysis"
	| "monorepo_analysis"
	| "build_failure_diagnosis"
	| "runtime_diagnosis"
	| "port_analysis"
	| "config_generation"
	| "recovery"
	| "documentation";

export const ALL_AI_TASK_KEYS: AiTaskKey[] = [
	"project_discovery",
	"framework_detection",
	"deployment_planning",
	"dependency_analysis",
	"monorepo_analysis",
	"build_failure_diagnosis",
	"runtime_diagnosis",
	"port_analysis",
	"config_generation",
	"recovery",
	"documentation",
];

export type AiIntelligenceLevel =
	| "off"
	| "assist"
	| "plan"
	| "recover"
	| "full";

export interface AiCompletionRequest {
	model: string;
	systemPrompt: string;
	userPrompt: string;
	maxTokens: number;
	temperature: number;
	timeoutMs: number;
	jsonMode?: boolean;
}

export interface AiCompletionResponse {
	content: string;
	model: string;
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	estimatedCostUsd: number;
	latencyMs: number;
}

export interface AiProviderTestResult {
	success: boolean;
	message: string;
	latencyMs: number;
	availableModels?: string[];
	status?: number;
}

export interface AiProviderAdapter {
	readonly providerType: AiProviderType;
	complete(
		config: {
			apiKey: string;
			baseUrl: string;
			extraConfig?: Record<string, string>;
		},
		req: AiCompletionRequest,
	): Promise<AiCompletionResponse>;
	testConnectivity(config: {
		apiKey: string;
		baseUrl: string;
		model: string;
		extraConfig?: Record<string, string>;
	}): Promise<AiProviderTestResult>;
}

