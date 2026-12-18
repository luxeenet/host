/**
 * HatDot AI-Powered Build Failure Diagnosis & Bounded Recovery Engine
 *
 * Captures build/startup failure logs, redacts secrets, diagnoses root cause
 * deterministically + via configured AI model, and proposes ONLY policy-bounded
 * configuration overrides (never arbitrary host shell execution).
 */
import fs from "node:fs";
import path from "node:path";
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
		"jdk_version_override",
		"relax_package_version",
		"npm_legacy_peer_deps",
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
	// 1. npm ETARGET: No matching version found for <pkg>@<ver>
	const etargetMatch =
		/notarget\s+No matching version found for\s+(@?[^@\s]+(?:\/[^@\s]+)?)@([^\s.]+(?:\.[^\s]+)*)/i.exec(
			redactedLog,
		);
	if (etargetMatch?.[1]) {
		const pkgName = etargetMatch[1];
		const isTypesPkg = pkgName.startsWith("@types/");
		return {
			failureStage: "install",
			rootCause: `npm package version "${pkgName}@${etargetMatch[2]}" does not exist in the npm registry (ETARGET).`,
			summaryForCustomer: `Dependency "${pkgName}" requested a non-existent version (${etargetMatch[2]}).`,
			recommendedActions: [
				{
					actionType: isTypesPkg ? "relax_package_version" : "manual_action_required",
					targetField: pkgName,
					proposedValue: "latest",
					reason: isTypesPkg
						? `Relax non-existent @types package version for ${pkgName} to "latest" in isolated build workspace.`
						: `Update ${pkgName} in package.json to a published npm version.`,
					safeToAutoApply: isTypesPkg,
				},
			],
		};
	}

	// 2. npm ERESOLVE: Peer dependency tree conflict
	if (/ERESOLVE|unable to resolve dependency tree/i.test(redactedLog)) {
		return {
			failureStage: "install",
			rootCause: "npm peer dependency resolution conflict (ERESOLVE).",
			summaryForCustomer: "npm encountered conflicting peer dependency versions.",
			recommendedActions: [
				{
					actionType: "npm_legacy_peer_deps",
					targetField: "NPM_CONFIG_LEGACY_PEER_DEPS",
					proposedValue: "true",
					reason: "Enable legacy-peer-deps in isolated build environment.",
					safeToAutoApply: true,
				},
			],
		};
	}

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

	if (/railpack.*vnull|railpack.*releases\/download\/vnull|Installing railpack.*exit code 22|secret __.*not found|Railpack build failed/i.test(redactedLog)) {
		return {
			failureStage: "install",
			rootCause: "Railpack builder encountered an environment/secret or installation failure.",
			summaryForCustomer: "Railpack builder failed during setup. Automatically switching to Nixpacks.",
			recommendedActions: [
				{
					actionType: "builder_switch",
					targetField: "buildType",
					proposedValue: "nixpacks",
					reason: "Switch from railpack to nixpacks when railpack fails during setup or build.",
					safeToAutoApply: true,
				},
			],
		};
	}

	if (/COPY\s+\S+\s+\.\s*:\s*not found|failed to calculate checksum of ref.*not found/i.test(redactedLog)) {
		return {
			failureStage: "build",
			rootCause: "Static publish directory did not exist in build context during Docker COPY.",
			summaryForCustomer: "The configured static publish directory was not found. Falling back to project root.",
			recommendedActions: [
				{
					actionType: "publish_directory_override",
					targetField: "publishDirectory",
					proposedValue: ".",
					reason: "Serve static files from project root when publish directory does not exist.",
					safeToAutoApply: true,
				},
			],
		};
	}

	const javaClassVerMatch = redactedLog.match(
		/UnsupportedClassVersionError:.*class file version (\d+)\.\d+/i,
	);
	if (javaClassVerMatch) {
		const classMajor = Number.parseInt(javaClassVerMatch[1] || "65", 10);
		// Java class file major 61=Java 17, 65=Java 21, 66=Java 22, 67=Java 23
		const requiredJdk = Math.max(17, classMajor - 44);
		return {
			failureStage: "startup",
			rootCause: `Application JAR was compiled for Java ${requiredJdk} (class file ${classMajor}.0) but the runtime used an older JRE.`,
			summaryForCustomer: `Switching Java runtime to JDK ${requiredJdk} and redeploying automatically.`,
			recommendedActions: [
				{
					actionType: "jdk_version_override",
					targetField: "NIXPACKS_JDK_VERSION",
					proposedValue: String(requiredJdk),
					reason: `Align Nixpacks JDK/JRE runtime with compiled bytecode version (Java ${requiredJdk}).`,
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

/**
 * Applies ONLY bounded, policy-approved recovery actions inside the isolated
 * build workspace (never touches customer Git repositories or host system).
 */
export function applySafeWorkspaceRecoveryAction(
	buildAppDir: string,
	action: RecoveryAction,
): { applied: boolean; envOverrides?: Record<string, string>; summary: string } {
	if (!isRecoveryActionPolicyAllowed(action)) {
		return { applied: false, summary: "Action rejected by recovery policy." };
	}

	if (action.actionType === "npm_legacy_peer_deps") {
		return {
			applied: true,
			envOverrides: { NPM_CONFIG_LEGACY_PEER_DEPS: "true" },
			summary: "Set NPM_CONFIG_LEGACY_PEER_DEPS=true for build retry.",
		};
	}

	if (
		action.actionType === "relax_package_version" &&
		action.targetField.startsWith("@types/")
	) {
		const pkgPath = path.join(buildAppDir, "package.json");
		if (!fs.existsSync(pkgPath)) {
			return { applied: false, summary: "package.json not found in build workspace." };
		}
		try {
			const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
				dependencies?: Record<string, string>;
				devDependencies?: Record<string, string>;
			};
			let modified = false;
			if (pkg.devDependencies?.[action.targetField]) {
				pkg.devDependencies[action.targetField] = "latest";
				modified = true;
			}
			if (pkg.dependencies?.[action.targetField]) {
				pkg.dependencies[action.targetField] = "latest";
				modified = true;
			}
			if (modified) {
				fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
				return {
					applied: true,
					summary: `Relaxed ${action.targetField} to "latest" in isolated build workspace package.json.`,
				};
			}
		} catch {
			return { applied: false, summary: "Failed to parse package.json." };
		}
	}

	return { applied: false, summary: "No workspace mutation needed." };
}

