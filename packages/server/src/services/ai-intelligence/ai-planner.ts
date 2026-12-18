/**
 * HatDot AI Deployment Planning Engine
 *
 * Generates and strictly validates structured deployment plans using Zod.
 * Rejects unsafe shell patterns and preserves explicit customer configuration.
 */
import { z } from "zod";
import { runAiTask } from "./manager";
import type { ProjectDiscoveryReport } from "./project-discovery";

const UNSAFE_COMMAND_PATTERNS: RegExp[] = [
	/\brm\s+-rf\s+\//i,
	/curl\s+[^|]+\|\s*(?:bash|sh)/i,
	/wget\s+[^|]+\|\s*(?:bash|sh)/i,
	/\/var\/run\/docker\.sock/i,
	/\bmkfs\b/i,
	/\bdd\s+if=/i,
];

export function isSafeCommandString(cmd?: string | null): boolean {
	if (!cmd) return true;
	return !UNSAFE_COMMAND_PATTERNS.some((p) => p.test(cmd));
}

export const AiComponentPlanSchema = z.object({
	name: z.string().min(1).max(100),
	role: z.enum([
		"frontend",
		"backend",
		"static",
		"fullstack",
		"worker",
		"bot",
		"cron",
		"shared",
		"docker_compose",
		"unknown",
	]),
	directory: z.string().min(1).default("."),
	framework: z.string().min(1),
	runtime: z.string().optional(),
	packageManager: z.string().optional(),
	buildStrategy: z.enum([
		"dockerfile",
		"compose",
		"railpack",
		"nixpacks",
		"static",
		"paketo_buildpacks",
		"heroku_buildpacks",
	]),
	installCommand: z.string().optional(),
	buildCommand: z.string().optional(),
	startCommand: z.string().optional(),
	outputDirectory: z.string().optional(),
	port: z.number().int().min(1).max(65535).optional(),
	requiresPublicPort: z.boolean(),
	healthcheckPath: z.string().optional(),
	dependsOn: z.array(z.string()).default([]),
});

export const AiDeploymentPlanSchema = z.object({
	projectType: z.enum(["single", "fullstack", "monorepo", "compose", "unknown"]),
	components: z.array(AiComponentPlanSchema).min(1),
	deploymentOrder: z.array(z.string()).min(1),
	requiredEnvVars: z.array(z.string()).default([]),
	requiredServices: z.array(z.string()).default([]),
	securityConsiderations: z.array(z.string()).default([]),
	rollbackStrategy: z.string().min(1),
	confidenceScore: z.number().int().min(0).max(100),
});

export type AiDeploymentPlan = z.infer<typeof AiDeploymentPlanSchema>;

export function validateDeploymentPlanSafety(plan: AiDeploymentPlan): {
	valid: boolean;
	errors: string[];
} {
	const errors: string[] = [];
	for (const comp of plan.components) {
		if (!isSafeCommandString(comp.installCommand)) {
			errors.push(`Unsafe installCommand rejected on component ${comp.name}`);
		}
		if (!isSafeCommandString(comp.buildCommand)) {
			errors.push(`Unsafe buildCommand rejected on component ${comp.name}`);
		}
		if (!isSafeCommandString(comp.startCommand)) {
			errors.push(`Unsafe startCommand rejected on component ${comp.name}`);
		}
		if (comp.directory.includes("..")) {
			errors.push(`Path traversal rejected in component directory: ${comp.directory}`);
		}
	}
	return { valid: errors.length === 0, errors };
}

export async function generateValidatedAiDeploymentPlan(params: {
	discovery: ProjectDiscoveryReport;
	organizationId?: string;
	applicationId?: string;
	enableAi?: boolean;
}): Promise<{
	plan: AiDeploymentPlan;
	usedAi: boolean;
	aiProviderType?: string;
	aiModelId?: string;
}> {
	const { discovery } = params;

	// Deterministic baseline plan (always valid, never depends on AI availability)
	const baselineComponents = discovery.components.map((c) => {
		const rawStrategy =
			c.buildStrategy === "railpack" ? "nixpacks" : c.buildStrategy;
		const strategy = (
			["dockerfile", "compose", "nixpacks", "static", "paketo_buildpacks", "heroku_buildpacks"].includes(
				rawStrategy,
			)
				? rawStrategy
				: "nixpacks"
		) as z.infer<typeof AiComponentPlanSchema>["buildStrategy"];

		return {
			name: c.name,
			role: c.role,
			directory: c.directory,
			framework: c.framework,
			runtime: c.language,
			packageManager: c.packageManager,
			buildStrategy: strategy,
			installCommand: c.installCommand,
			buildCommand: c.buildCommand,
			startCommand: c.startCommand,
			outputDirectory: c.outputDirectory,
			port: c.suggestedPort,
			requiresPublicPort: c.requiresPublicPort,
			healthcheckPath: c.requiresPublicPort ? "/" : undefined,
			dependsOn: c.dependsOn,
		};
	});

	// Order shared libraries first, then backends/workers, then frontends
	const orderScore = (role: string) =>
		role === "shared" ? 0 : role === "backend" ? 1 : role === "worker" || role === "bot" || role === "cron" ? 2 : 3;

	const deploymentOrder = [...baselineComponents]
		.sort((a, b) => orderScore(a.role) - orderScore(b.role))
		.map((c) => c.name);

	const baselinePlan: AiDeploymentPlan = {
		projectType: discovery.projectType,
		components: baselineComponents,
		deploymentOrder,
		requiredEnvVars: discovery.detectedEnvVars
			.filter((e) => e.required)
			.map((e) => e.name),
		requiredServices: discovery.requiredServices.map((s) => s.type),
		securityConsiderations: [
			"Run customer build in isolated non-privileged workspace without Docker socket access.",
			"Never expose polling bots, workers, or internal services on public HTTP ports.",
			"Preserve customer-configured environment variables and secrets.",
		],
		rollbackStrategy:
			"Retain previous healthy container/image until readiness & health checks succeed; auto-rollback on startup failure.",
		confidenceScore: discovery.overallConfidence,
	};

	if (params.enableAi === false) {
		return { plan: baselinePlan, usedAi: false };
	}

	const aiRes = await runAiTask({
		taskKey: "deployment_planning",
		systemPrompt:
			'You are a DevOps deployment planner for HatDot Universal Builder. Refine the deployment plan JSON strictly matching the input structure. Always prefer "nixpacks" (HatDot Universal Builder) for dynamic/compiled apps, "static" for pure static HTML/CSS/JS, "dockerfile" for Dockerfile projects, and "compose" for Docker Compose; never use "railpack". Do not invent secrets or unsafe commands.',
		userPrompt: JSON.stringify(baselinePlan),
		jsonMode: true,
		organizationId: params.organizationId,
		applicationId: params.applicationId,
	});

	if (aiRes.usedAi && aiRes.content) {
		try {
			const parsed = AiDeploymentPlanSchema.safeParse(JSON.parse(aiRes.content));
			if (parsed.success) {
				parsed.data.components = parsed.data.components.map((comp) => ({
					...comp,
					buildStrategy:
						comp.buildStrategy === "railpack"
							? "nixpacks"
							: comp.buildStrategy,
				}));
				const safety = validateDeploymentPlanSafety(parsed.data);
				if (safety.valid) {
					return {
						plan: parsed.data,
						usedAi: true,
						aiProviderType: aiRes.providerType,
						aiModelId: aiRes.modelId,
					};
				}
			}
		} catch {
			// Fall back to deterministic validated baselinePlan
		}
	}

	return { plan: baselinePlan, usedAi: false };
}

