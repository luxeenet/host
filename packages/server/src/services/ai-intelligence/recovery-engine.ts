/**
 * HatDot AI-Powered Build Failure Diagnosis & Bounded Recovery Engine
 *
 * Captures build/startup failure logs, redacts secrets, diagnoses root cause
 * deterministically + via configured AI model, and proposes ONLY policy-bounded
 * configuration overrides (never arbitrary host shell execution).
 */
import { z } from "zod";
import { getAiGlobalSettings, runAiTask } from "./manager";
import { redactSecretsFromText } from "./secret-redactor";

export const RecoveryActionSchema = z.object({
	actionType: z.enum([
		"builder_switch",
		"package_manager_override",
		"build_command_override",
		"start_command_override",
		"publish_directory_override",
		"port_override",
		"node_version_override",
		"manual_action_required",
	]),
	targetField: z.string().min(1),
	proposedValue: z.string().max(250),
	reason: z.string().min(1).max(500),
	safeToAutoApply: z.boolean(),
});

export const FailureDiagnosisSchema = z.object({
	failureStage: z.enum(["install", "build", "docker", "startup", "healthcheck", "unknown"]),
	rootCause: z.string().min(1),
	summaryForCustomer: z.string().min(1),
	recommendedActions: z.array(RecoveryActionSchema).default([]),
});

export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;
export type FailureDiagnosis = z.infer<typeof FailureDiagnosisSchema>;

const FORBIDDEN_RECOVERY_CHARS = /[;&|`$<>]/;

export function isRecoveryActionPolicyAllowed(action: RecoveryAction): boolean {
	if (action.actionType === "manual_action_required") return false;
	if (!action.safeToAutoApply) return false;
	if (FORBIDDEN_RECOVERY_CHARS.test(action.proposedValue)) return false;
	return true;
}

function deterministicFailureDiagnosis(redactedLog: string): FailureDiagnosis {
	if (/ERR_PNPM_NO_LOCKFILE|pnpm-lock\.yaml/i.test(redactedLog)) {
		return {
			failureStage: "install",
			rootCause: "pnpm install failed due to missing or mismatched lockfile.",
			summaryForCustomer: "Dependency installation failed because the lockfile did not match pnpm expectations.",
			recommendedActions: [
				{
					actionType: "package_manager_override",
					targetField: "installCommand",
					proposedValue: "pnpm install --no-frozen-lockfile",
					reason: "Allow lockfile reconciliation during container build.",
					safeToAutoApply: true,
				},
			],
		};
	}

	if (/Missing script:\s*["']?start["']?/i.test(redactedLog)) {
		return {
			failureStage: "startup",
			rootCause: "No start script defined in package.json.",
			summaryForCustomer: "The container built, but package.json has no `start` script.",
			recommendedActions: [
				{
					actionType: "manual_action_required",
					targetField: "startCommand",
					proposedValue: "node index.js",
					reason: "Define a `start` script in package.json or set a Start Command in HatDot settings.",
					safeToAutoApply: false,
				},
			],
		};
	}

	if (/EADDRINUSE|connection refused|listening on port/i.test(redactedLog)) {
		return {
			failureStage: "startup",
			rootCause: "Application port mismatch or bind address issue (must bind to 0.0.0.0:$PORT).",
			summaryForCustomer: "The application did not listen on the expected container port.",
			recommendedActions: [
				{
					actionType: "port_override",
					targetField: "port",
					proposedValue: "3000",
					reason: "Align container port with application listening port.",
					safeToAutoApply: false,
				},
			],
		};
	}

	return {
		failureStage: "build",
		rootCause: "Build exited with a non-zero status code.",
		summaryForCustomer: "The build failed. Review the last error lines in the build log.",
		recommendedActions: [],
	};
}

export async function diagnoseAndPlanRecovery(params: {
	rawLogs: string;
	framework?: string;
	buildType?: string;
	attemptNumber: number;
	organizationId?: string;
	applicationId?: string;
	deploymentId?: string;
}): Promise<{
	diagnosis: FailureDiagnosis;
	autoApplicableActions: RecoveryAction[];
	canAutoRetry: boolean;
	usedAi: boolean;
	aiProviderType?: string;
	aiModelId?: string;
}> {
	const settings = await getAiGlobalSettings();
	const redacted = redactSecretsFromText(params.rawLogs).slice(-8000);
	const deterministic = deterministicFailureDiagnosis(redacted);

	let diagnosis = deterministic;
	let usedAi = false;
	let aiProviderType: string | undefined;
	let aiModelId: string | undefined;

	if (settings.level === "recover" || settings.level === "full") {
		const aiRes = await runAiTask({
			taskKey: "build_failure_diagnosis",
			systemPrompt:
				"You are a senior DevOps engineer. Diagnose the redacted build/runtime log and return JSON matching: { failureStage: 'install'|'build'|'docker'|'startup'|'healthcheck'|'unknown', rootCause: string, summaryForCustomer: string, recommendedActions: [{ actionType, targetField, proposedValue, reason, safeToAutoApply }] }. Never suggest shell chaining (;, &&, |).",
			userPrompt: JSON.stringify({
				framework: params.framework,
				buildType: params.buildType,
				logTail: redacted,
			}),
			jsonMode: true,
			organizationId: params.organizationId,
			applicationId: params.applicationId,
			deploymentId: params.deploymentId,
		});

		if (aiRes.usedAi && aiRes.content) {
			try {
				const parsed = FailureDiagnosisSchema.safeParse(JSON.parse(aiRes.content));
				if (parsed.success) {
					diagnosis = parsed.data;
					usedAi = true;
					aiProviderType = aiRes.providerType;
					aiModelId = aiRes.modelId;
				}
			} catch {
				// Keep deterministic diagnosis
			}
		}
	}

	const autoApplicableActions = diagnosis.recommendedActions.filter(
		isRecoveryActionPolicyAllowed,
	);
	const canAutoRetry =
		params.attemptNumber < settings.maxRecoveryAttempts &&
		autoApplicableActions.length > 0;

	return {
		diagnosis,
		autoApplicableActions,
		canAutoRetry,
		usedAi,
		aiProviderType,
		aiModelId,
	};
}

