import fs from "node:fs";
import {
	ALL_AI_TASK_KEYS,
	analyzeAndRecordApplicationPlan,
	deleteAiProvider,
	diagnoseFailedDeployment,
	findApplicationById,
	getAiGlobalSettings,
	getAiUsageAndStats,
	getBuildAppDirectory,
	inspectZipBufferForDeployment,
	listAiProvidersSanitized,
	listAiTaskRoutes,
	listApplicationAnalysisRuns,
	testAiProviderById,
	updateAiGlobalSettings,
	upsertAiProvider,
	upsertAiTaskRoute,
} from "@dokploy/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
	createTRPCRouter,
	platformAdminProcedure,
	protectedProcedure,
} from "../trpc";

export const aiIntelligenceRouter = createTRPCRouter({
	// ─── Admin AI Provider & Routing Management ─────────────────

	getGlobalSettings: platformAdminProcedure.query(async () => {
		return getAiGlobalSettings();
	}),

	updateGlobalSettings: platformAdminProcedure
		.input(
			z.object({
				level: z.enum(["off", "assist", "plan", "recover", "full"]).optional(),
				monthlyBudgetUsd: z.number().min(0).max(100000).optional(),
				maxRecoveryAttempts: z.number().int().min(0).max(5).optional(),
				maxTokensPerRequest: z.number().int().min(512).max(16384).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			return updateAiGlobalSettings(input);
		}),

	listProviders: platformAdminProcedure.query(async () => {
		return listAiProvidersSanitized();
	}),

	upsertProvider: platformAdminProcedure
		.input(
			z.object({
				id: z.string().optional(),
				providerType: z.enum([
					"deepseek",
					"openai",
					"gemini",
					"anthropic",
					"openai_compatible",
				]),
				name: z.string().min(1).max(80).optional(),
				isEnabled: z.boolean().optional(),
				isDefault: z.boolean().optional(),
				priority: z.number().int().min(1).max(100).optional(),
				baseUrl: z.string().url().optional(),
				apiKey: z.string().nullable().optional(),
				defaultModel: z.string().min(1).max(120).optional(),
				models: z.array(z.string().min(1)).optional(),
				timeoutMs: z.number().int().min(2000).max(120000).optional(),
				maxTokensPerRequest: z.number().int().min(256).max(32768).optional(),
				rateLimitPerMinute: z.number().int().min(1).max(10000).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const saved = await upsertAiProvider(input);
			const { encryptedApiKey: _k, encryptedExtraConfig: _e, ...safe } = saved;
			return safe;
		}),

	deleteProvider: platformAdminProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ input }) => {
			return deleteAiProvider(input.id);
		}),

	testProvider: platformAdminProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ input }) => {
			return testAiProviderById(input.id);
		}),

	listTaskRoutes: platformAdminProcedure.query(async () => {
		const routes = await listAiTaskRoutes();
		return {
			taskKeys: ALL_AI_TASK_KEYS,
			routes,
		};
	}),

	upsertTaskRoute: platformAdminProcedure
		.input(
			z.object({
				taskKey: z.enum([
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
				]),
				providerId: z.string().nullable(),
				modelId: z.string().nullable(),
				fallbackProviderId: z.string().nullable().optional(),
				fallbackModelId: z.string().nullable().optional(),
				isEnabled: z.boolean().optional(),
				maxTokens: z.number().int().min(256).max(32768).optional(),
				temperature: z.number().min(0).max(1).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			return upsertAiTaskRoute(input);
		}),

	getUsageStats: platformAdminProcedure.query(async () => {
		return getAiUsageAndStats();
	}),

	// ─── Customer Application Discovery, Plan Preview & Diagnosis ─

	analyzeApplication: protectedProcedure
		.input(
			z.object({
				applicationId: z.string().min(1),
				enableAi: z.boolean().default(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const app = await findApplicationById(input.applicationId);
			if (
				!app ||
				app.environment.project.organizationId !==
					ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Application not found or access denied.",
				});
			}

			const buildDir = getBuildAppDirectory(app);
			if (!fs.existsSync(buildDir)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"Application source workspace has not been cloned yet. Trigger a build or sync repository first.",
				});
			}

			const result = await analyzeAndRecordApplicationPlan({
				organizationId: ctx.session.activeOrganizationId,
				applicationId: app.applicationId,
				rootDirectory: buildDir,
				enableAi: input.enableAi,
			});
			if (!(ctx.user as any)?.isPlatformAdmin) {
				return {
					...result,
					discovery: { ...result.discovery, aiProviderType: undefined, aiModelId: undefined },
					aiProviderType: undefined,
					aiModelId: undefined,
				};
			}
			return result;
		}),

	diagnoseApplicationFailure: protectedProcedure
		.input(
			z.object({
				applicationId: z.string().min(1),
				rawLogs: z.string().min(1).max(30000).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const app = await findApplicationById(input.applicationId);
			if (
				!app ||
				app.environment.project.organizationId !==
					ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Application not found or access denied.",
				});
			}

			const latestDeployment = app.deployments?.[0];
			const result = await diagnoseFailedDeployment({
				organizationId: ctx.session.activeOrganizationId,
				applicationId: app.applicationId,
				deploymentId: latestDeployment?.deploymentId,
				logPath: latestDeployment?.logPath,
				rawLogs: input.rawLogs,
				buildType: app.buildType,
			});
			if (!(ctx.user as any)?.isPlatformAdmin) {
				return {
					...result,
					aiProviderType: undefined,
					aiModelId: undefined,
				};
			}
			return result;
		}),

	listApplicationRuns: protectedProcedure
		.input(z.object({ applicationId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const app = await findApplicationById(input.applicationId);
			if (
				!app ||
				app.environment.project.organizationId !==
					ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Application not found or access denied.",
				});
			}
			const runs = await listApplicationAnalysisRuns(
				app.applicationId,
				ctx.session.activeOrganizationId,
			);
			if (!(ctx.user as any)?.isPlatformAdmin) {
				return runs.map((run) => ({
					...run,
					aiProviderType: null,
					aiModelId: null,
				}));
			}
			return runs;
		}),

	inspectZipUpload: protectedProcedure
		.input(
			zfd.formData({
				applicationId: z.string(),
				zip: zfd.file(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const app = await findApplicationById(input.applicationId);
			if (
				!app ||
				app.environment.project.organizationId !==
					ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Application not found or access denied.",
				});
			}
			const arrayBuffer = await input.zip.arrayBuffer();
			return inspectZipBufferForDeployment({
				buffer: Buffer.from(arrayBuffer),
				organizationId: ctx.session.activeOrganizationId,
				applicationId: app.applicationId,
				enableAi: true,
			});
		}),
});

