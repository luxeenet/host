import fs from "node:fs";
import { eq, desc, and } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "../../db";
import { builderAnalysisRuns } from "../../db/schema/ai-builder";
import { generateValidatedAiDeploymentPlan } from "./ai-planner";
import { discoverRepositoryArchitecture } from "./project-discovery";
import { diagnoseAndPlanRecovery } from "./recovery-engine";

export async function analyzeAndRecordApplicationPlan(params: {
	organizationId: string;
	applicationId?: string;
	deploymentId?: string;
	commitSha?: string;
	rootDirectory: string;
	enableAi?: boolean;
}) {
	const discovery = await discoverRepositoryArchitecture({
		rootDirectory: params.rootDirectory,
		organizationId: params.organizationId,
		applicationId: params.applicationId,
		enableAi: params.enableAi,
	});

	const { plan, usedAi, aiProviderType, aiModelId } =
		await generateValidatedAiDeploymentPlan({
			discovery,
			organizationId: params.organizationId,
			applicationId: params.applicationId,
			enableAi: params.enableAi,
		});

	const [run] = await db
		.insert(builderAnalysisRuns)
		.values({
			id: nanoid(),
			organizationId: params.organizationId,
			applicationId: params.applicationId ?? null,
			deploymentId: params.deploymentId ?? null,
			commitSha: params.commitSha ?? null,
			mode: "planning",
			status: "completed",
			aiProviderType: aiProviderType ?? discovery.aiProviderType ?? null,
			aiModelId: aiModelId ?? discovery.aiModelId ?? null,
			detectedComponents: discovery.components,
			deploymentPlan: plan as unknown as Record<string, unknown>,
			confidenceScore: plan.confidenceScore,
			usedAi: usedAi || discovery.usedAi,
		})
		.returning();

	return {
		runId: run!.id,
		discovery,
		plan,
	};
}

export async function diagnoseFailedDeployment(params: {
	organizationId: string;
	applicationId: string;
	deploymentId?: string;
	logPath?: string;
	rawLogs?: string;
	framework?: string;
	buildType?: string;
	attemptNumber?: number;
}) {
	let logContent = params.rawLogs || "";
	if (!logContent && params.logPath && fs.existsSync(params.logPath)) {
		try {
			const raw = fs.readFileSync(params.logPath, "utf8");
			logContent = raw.slice(-12000);
		} catch {
			logContent = "";
		}
	}

	const recovery = await diagnoseAndPlanRecovery({
		rawLogs: logContent || "Deployment failed without captured log output.",
		framework: params.framework,
		buildType: params.buildType,
		attemptNumber: params.attemptNumber ?? 0,
		organizationId: params.organizationId,
		applicationId: params.applicationId,
		deploymentId: params.deploymentId,
	});

	const [run] = await db
		.insert(builderAnalysisRuns)
		.values({
			id: nanoid(),
			organizationId: params.organizationId,
			applicationId: params.applicationId,
			deploymentId: params.deploymentId ?? null,
			mode: "recovery",
			status: "completed",
			aiProviderType: recovery.aiProviderType ?? null,
			aiModelId: recovery.aiModelId ?? null,
			diagnosis: recovery.diagnosis as unknown as Record<string, unknown>,
			recoveryActions: recovery.autoApplicableActions,
			confidenceScore: 85,
			usedAi: recovery.usedAi,
		})
		.returning();

	return {
		runId: run!.id,
		...recovery,
	};
}

export async function listApplicationAnalysisRuns(
	applicationId: string,
	organizationId: string,
) {
	return db.query.builderAnalysisRuns.findMany({
		where: and(
			eq(builderAnalysisRuns.applicationId, applicationId),
			eq(builderAnalysisRuns.organizationId, organizationId),
		),
		orderBy: [desc(builderAnalysisRuns.createdAt)],
		limit: 20,
	});
}

