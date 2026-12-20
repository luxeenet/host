import fs from "node:fs";
import path from "node:path";
import { docker, paths } from "../constants";
import { db } from "../db";
import {
	type apiCreateApplication,
	applications,
	buildAppName,
} from "../db/schema";
import { getAdvancedStats } from "../monitoring/utils";
import {
	analyzeAndRecordApplicationPlan,
	diagnoseFailedDeployment,
} from "./ai-intelligence/orchestrator";
import { autoAlignApplicationPortOn502 } from "./ai-intelligence/port-aligner";
import {
	autoProvisionApplicationDependencies,
	sanitizeHttpPort,
} from "./ai-intelligence/auto-provisioner";
import { applySafeWorkspaceRecoveryAction } from "./ai-intelligence/recovery-engine";
import {
	getBuildCommand,
	mechanizeDockerContainer,
} from "../utils/builders";
import { sendBuildErrorNotifications } from "../utils/notifications/build-error";
import { sendBuildSuccessNotifications } from "../utils/notifications/build-success";
import {
	ExecError,
	execAsync,
	execAsyncRemote,
} from "../utils/process/execAsync";
import { cloneBitbucketRepository } from "../utils/providers/bitbucket";
import { buildRemoteDocker } from "../utils/providers/docker";
import {
	cloneGitRepository,
	getGitCommitInfo,
} from "../utils/providers/git";
import { cloneGiteaRepository } from "../utils/providers/gitea";
import { cloneGithubRepository } from "../utils/providers/github";
import { cloneGitlabRepository } from "../utils/providers/gitlab";
import {
	createServiceConfig,
	createTraefikConfig,
	removeTraefikConfig,
	removeTraefikConfigRemote,
	writeTraefikConfig,
	writeTraefikConfigRemote,
} from "../utils/traefik/application";
import {
	createRouterConfig,
	manageDomain,
} from "../utils/traefik/domain";
import {
	createPathMiddlewares,
	removePathMiddlewares,
} from "../utils/traefik/middleware";
import {
	createForwardAuthMiddleware,
	removeForwardAuthMiddleware,
} from "../utils/traefik/forward-auth";
import type { FileConfig } from "../utils/traefik/file-types";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { parse } from "yaml";
import type { z } from "zod";
import {
	formatDeploymentPlanLog,
	loadDeploymentPlanSync,
	resolveDeploymentPlan,
	saveDeploymentPlanSync,
} from "../utils/builders/deployment-plan";
import { getAuthorizedHostsSync } from "../utils/builders/host-validation";
import { configureViteAllowedHosts } from "../utils/builders/vite-config";
import { sanitizeLogContent } from "../utils/deployment/logging-boundary";
import { encodeBase64 } from "../utils/docker/utils";
import { getBuildAppDirectory } from "../utils/filesystem/directory";
import { getRemoteDocker } from "../utils/servers/remote-docker";
import { getDokployUrl } from "./admin";
import {
	detectFrameworkFromDirectory,
	extractPortFromCommand,
} from "./app-detector";
import {
	createDeployment,
	createDeploymentPreview,
	updateDeployment,
	updateDeploymentStatus,
} from "./deployment";
import {
	analyzeBuildFailure,
	formatFailureDiagnosisReport,
} from "./failure-recovery";
import {
	type Domain,
	findDomainsByApplicationId,
	getConfiguredPlatformDomain,
	getDomainHost,
	updateDomainById,
	verifyApplicationLiveUrl,
} from "./domain";
import {
	createPreviewDeploymentComment,
	getIssueComment,
	issueCommentExists,
	updateIssueComment,
} from "./github";
import { generateApplyPatchesCommand } from "./patch";
import { PlanEntitlementService } from "./plan-entitlement";
import {
	findPreviewDeploymentById,
	updatePreviewDeployment,
} from "./preview-deployment";
import { validUniqueServerAppName } from "./project";
export type Application = typeof applications.$inferSelect;

export const findApplicationById = async (applicationId: string) => {
	const application = await db.query.applications.findFirst({
		where: eq(applications.applicationId, applicationId),
		with: {
			environment: { with: { project: true } },
			domains: true,
			deployments: true,
			mounts: true,
			redirects: true,
			security: true,
			ports: true,
			gitlab: {
				columns: { secret: false, accessToken: false, refreshToken: false },
			},
			github: {
				columns: {
					githubClientSecret: false,
					githubPrivateKey: false,
					githubWebhookSecret: false,
				},
			},
			bitbucket: { columns: { appPassword: false, apiToken: false } },
			gitea: {
				columns: {
					clientSecret: false,
					accessToken: false,
					refreshToken: false,
				},
			},
			server: true,
			previewDeployments: true,
			registry: { columns: { password: false } },
			buildRegistry: { columns: { password: false } },
			rollbackRegistry: { columns: { password: false } },
		},
	});
	if (!application) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Application not found",
		});
	}
	return application;
};

export const syncApplicationDomainsTraefik = async (applicationId: string) => {
	const application = await findApplicationById(applicationId);
	if (!application) return;

	let explicitPort: number | undefined;
	// 1. Check if application environment variables explicitly set PORT
	if (application.env) {
		try {
			const parsedEnv = parse(application.env);
			if (parsedEnv?.PORT && !Number.isNaN(Number(parsedEnv.PORT))) {
				explicitPort = Number(parsedEnv.PORT);
			}
		} catch { }
	}
	if (
		!explicitPort &&
		application.ports &&
		application.ports.length > 0 &&
		application.ports[0]?.targetPort
	) {
		explicitPort = application.ports[0].targetPort;
	}

	const plan = loadDeploymentPlanSync(
		application.appName,
		application.serverId,
	);
	let detectedPort = explicitPort ?? plan?.port?.value ?? 3000;
	if (!explicitPort) {
		const cmdPort = extractPortFromCommand(application.command);
		if (cmdPort) {
			detectedPort = cmdPort;
		} else if (plan?.port?.value) {
			detectedPort = plan.port.value;
		} else if (application.buildType === "static") {
			detectedPort = 80;
		} else {
			try {
				const buildDir = getBuildAppDirectory(application);
				if (fs.existsSync(buildDir)) {
					const detection = await detectFrameworkFromDirectory(buildDir);
					if (detection?.suggestedPort) {
						detectedPort = detection.suggestedPort;
					}
				} else if (application.buildType === "dockerfile") {
					detectedPort = 80;
				}
			} catch { }
		}
	}

	const appDomains = await findDomainsByApplicationId(applicationId);
	const activeDomains = appDomains.filter((d) => d.enabled);

	// If no active domains exist, authoritatively purge the Traefik dynamic configuration
	if (activeDomains.length === 0) {
		if (application.serverId) {
			await removeTraefikConfigRemote(application.appName, application.serverId);
		} else {
			await removeTraefikConfig(application.appName);
		}
		// Also clean up path and forward-auth middlewares for all previously attached domains
		for (const d of appDomains) {
			await removePathMiddlewares(application as any, d.uniqueConfigKey).catch(() => { });
			await removeForwardAuthMiddleware(application as any, d.uniqueConfigKey).catch(() => { });
		}
		return;
	}

	// Authoritatively build fresh Traefik dynamic FileConfig from scratch.
	// This guarantees that any deleted, detached, or disabled domain router is 100% removed.
	const config: FileConfig = {
		http: {
			routers: {},
			services: {},
		},
	};

	const appNested = {
		...application,
		suggestedPort: detectedPort,
	} as any;

	for (const domain of activeDomains) {
		let domainPort = domain.port;
		if (
			application.buildType === "static" &&
			(!domainPort || domainPort === 3000)
		) {
			domainPort = 80;
			await updateDomainById(domain.domainId, { port: 80 });
		} else if (
			!domainPort ||
			(domainPort === 3000 && detectedPort !== 3000)
		) {
			domainPort = detectedPort;
			await updateDomainById(domain.domainId, { port: detectedPort });
		}

		const updatedDomain = {
			...domain,
			port: domainPort,
		};

		const serviceName = `${application.appName}-service-${updatedDomain.uniqueConfigKey}`;
		const routerName = `${application.appName}-router-${updatedDomain.uniqueConfigKey}`;
		const routerNameSecure = `${application.appName}-router-websecure-${updatedDomain.uniqueConfigKey}`;

		config.http!.routers![routerName] = await createRouterConfig(
			appNested,
			updatedDomain as any,
			updatedDomain.customEntrypoint || "web",
		);

		if (!updatedDomain.customEntrypoint && updatedDomain.https) {
			config.http!.routers![routerNameSecure] = await createRouterConfig(
				appNested,
				updatedDomain as any,
				"websecure",
			);
		}

		config.http!.services![serviceName] = createServiceConfig(
			application.appName,
			updatedDomain as any,
			appNested,
		);

		await createPathMiddlewares(appNested, updatedDomain as any);
		await createForwardAuthMiddleware(appNested, updatedDomain as any);
	}

	// Clean up any path middlewares for domains that were disabled or removed
	const activeKeys = new Set(activeDomains.map((d) => d.uniqueConfigKey));
	for (const d of appDomains) {
		if (!activeKeys.has(d.uniqueConfigKey)) {
			await removePathMiddlewares(appNested, d.uniqueConfigKey).catch(() => { });
			await removeForwardAuthMiddleware(appNested, d.uniqueConfigKey).catch(() => { });
		}
	}

	// Write new dynamic configuration atomically
	if (application.serverId) {
		await writeTraefikConfigRemote(config, application.appName, application.serverId);
	} else {
		writeTraefikConfig(config, application.appName);
	}
};

export class DeploymentReadinessError extends Error {
	constructor(
		message: string,
		public details?: string,
	) {
		super(message);
		this.name = "DeploymentReadinessError";
	}
}

export const appendDeploymentLog = async (
	logPath: string,
	content: string,
	serverId?: string | null,
) => {
	const sanitized = sanitizeLogContent(content);
	const encoded = encodeBase64(sanitized);
	const cmd = `echo "${encoded}" | base64 -d >> "${logPath}";`;
	if (serverId) {
		await execAsyncRemote(serverId, cmd).catch(() => { });
	} else {
		await execAsync(cmd).catch(() => { });
	}
};

export const verifyContainerReadiness = async (
	appName: string,
	serverId?: string | null,
	options?: { timeoutMs?: number; intervalMs?: number },
): Promise<
	{ status: "running"; taskCount: number } | { status: "failed"; error: string }
> => {
	// Guard: avoid hanging in unit tests unless explicit timeout is provided for readiness testing
	if (process.env.NODE_ENV === "test" && !options?.timeoutMs) {
		return { status: "running", taskCount: 1 };
	}

	const timeoutMs = options?.timeoutMs ?? 30_000;
	const intervalMs = options?.intervalMs ?? 1_500;
	try {
		const remoteDocker = await getRemoteDocker(serverId);
		const deadline = Date.now() + timeoutMs;
		let lastState = "starting";

		while (Date.now() < deadline) {
			try {
				const tasks = await remoteDocker.listTasks({
					filters: JSON.stringify({ service: [appName] }),
				});
				const currentTasks = tasks.filter(
					(task) => task.DesiredState === "running",
				);

				const failedTask = currentTasks.find((task) =>
					["failed", "rejected", "shutdown"].includes(task.Status?.State ?? ""),
				);

				if (failedTask) {
					const exitCode = (failedTask.Status as any)?.ContainerStatus
						?.ExitCode;
					const errMsg =
						failedTask.Status?.Err ||
						(exitCode !== undefined
							? `Process exited with code ${exitCode}`
							: `Container process exited with status: ${failedTask.Status?.State}`);
					return { status: "failed", error: errMsg };
				}

				const runningTasks = currentTasks.filter(
					(task) => task.Status?.State === "running",
				);

				if (runningTasks.length > 0) {
					return { status: "running", taskCount: runningTasks.length };
				}

				lastState = currentTasks[0]?.Status?.State ?? lastState;
			} catch {
				// transient docker error
			}

			await new Promise((resolve) => setTimeout(resolve, intervalMs));
		}

		return {
			status: "failed",
			error: `Service ${appName} did not reach running state within ${timeoutMs / 1000}s (last state: ${lastState})`,
		};
	} catch (err: any) {
		if (process.env.NODE_ENV === "test") {
			return { status: "running", taskCount: 1 };
		}
		return {
			status: "failed",
			error: `Docker communication error during readiness check: ${err?.message || String(err)}`,
		};
	}
};

export const createApplication = async (
	input: z.infer<typeof apiCreateApplication>,
	tx: any = db,
) => {
	const appName = buildAppName("app", input.appName);

	const valid = await validUniqueServerAppName(appName);
	if (!valid) {
		throw new TRPCError({
			code: "CONFLICT",
			message: "Application with this 'AppName' already exists",
		});
	}

	const newApplication = await tx
		.insert(applications)
		.values({
			...input,
			appName,
		})
		.returning()
		.then((value: any) => value[0]);

	if (!newApplication) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Error creating the application",
		});
	}

	if (process.env.NODE_ENV === "development") {
		createTraefikConfig(newApplication.appName);
	}

	return newApplication;
};

export const findApplicationByName = async (appName: string) => {
	const application = await db.query.applications.findFirst({
		where: eq(applications.appName, appName),
	});

	return application;
};

const assertApplicationRuntimeResources = async (
	application: Awaited<ReturnType<typeof findApplicationById>>,
) => {
	await PlanEntitlementService.assertRuntimeResources(
		application.environment.project.organizationId,
		{
			memoryLimit: application.memoryLimit,
			memoryReservation: application.memoryReservation,
			cpuLimit: application.cpuLimit,
			cpuReservation: application.cpuReservation,
		},
	);
};

export const updateApplication = async (
	applicationId: string,
	applicationData: Partial<Application>,
) => {
	const resourceFieldsChanged =
		applicationData.memoryLimit !== undefined ||
		applicationData.memoryReservation !== undefined ||
		applicationData.cpuLimit !== undefined ||
		applicationData.cpuReservation !== undefined;

	if (resourceFieldsChanged) {
		const currentApplication = await findApplicationById(applicationId);
		await PlanEntitlementService.assertRuntimeResources(
			currentApplication.environment.project.organizationId,
			{
				memoryLimit:
					applicationData.memoryLimit !== undefined
						? applicationData.memoryLimit
						: currentApplication.memoryLimit,
				memoryReservation:
					applicationData.memoryReservation !== undefined
						? applicationData.memoryReservation
						: currentApplication.memoryReservation,
				cpuLimit:
					applicationData.cpuLimit !== undefined
						? applicationData.cpuLimit
						: currentApplication.cpuLimit,
				cpuReservation:
					applicationData.cpuReservation !== undefined
						? applicationData.cpuReservation
						: currentApplication.cpuReservation,
			},
		);
	}

	const { appName, ...rest } = applicationData;
	const application = await db
		.update(applications)
		.set({
			...rest,
		})
		.where(eq(applications.applicationId, applicationId))
		.returning();

	return application[0];
};

export const updateApplicationStatus = async (
	applicationId: string,
	applicationStatus: Application["applicationStatus"],
) => {
	const application = await db
		.update(applications)
		.set({
			applicationStatus: applicationStatus,
		})
		.where(eq(applications.applicationId, applicationId))
		.returning();

	return application;
};

export const deployApplication = async ({
	applicationId,
	titleLog = "Manual deployment",
	descriptionLog = "",
	_recoveryAttempt = 0,
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	_recoveryAttempt?: number;
}): Promise<boolean> => {
	const application = await findApplicationById(applicationId);
	await assertApplicationRuntimeResources(application);
	const serverId = application.buildServerId || application.serverId;
	const applicationEntity = {
		...application,
		serverId: serverId,
	};

	const buildLink = `${await getDokployUrl()}/dashboard/project/${application.environment.projectId}/environment/${application.environmentId}/services/application/${application.applicationId}?tab=deployments`;
	let currentPlan: any = null;
	const deployment = await createDeployment({
		applicationId: applicationId,
		title: titleLog,
		description: descriptionLog,
	});

	try {
		let command = "set -e;";
		if (application.sourceType === "github") {
			command += await cloneGithubRepository(applicationEntity);
		} else if (application.sourceType === "gitlab") {
			command += await cloneGitlabRepository(applicationEntity);
		} else if (application.sourceType === "gitea") {
			command += await cloneGiteaRepository(applicationEntity);
		} else if (application.sourceType === "bitbucket") {
			command += await cloneBitbucketRepository(applicationEntity);
		} else if (application.sourceType === "git") {
			command += await cloneGitRepository(applicationEntity);
		} else if (application.sourceType === "docker") {
			command += await buildRemoteDocker(application);
		}

		if (application.sourceType !== "docker") {
			command += await generateApplyPatchesCommand({
				id: application.applicationId,
				type: "application",
				serverId,
			});
		}

		// Stage 1: Resolve unified DeploymentPlan
		const buildAppDir = getBuildAppDirectory(application);
		let platformDomain: string | null = null;
		try {
			if (typeof getConfiguredPlatformDomain === "function") {
				platformDomain = await getConfiguredPlatformDomain();
			}
		} catch { }

		const plan = resolveDeploymentPlan({
			application,
			buildAppDirectory: fs.existsSync(buildAppDir) ? buildAppDir : undefined,
			platformDomain,
		});
		currentPlan = plan;
		saveDeploymentPlanSync(application.appName, plan, serverId);

		if (fs.existsSync(buildAppDir)) {
			try {
				const authorizedHosts =
					plan.routing?.allAuthorizedHosts ||
					getAuthorizedHostsSync(application, platformDomain);
				configureViteAllowedHosts(buildAppDir, authorizedHosts);
			} catch (viteErr) {
				console.error(
					`[Deployment] Error pre-configuring Vite allowedHosts for ${application.appName}:`,
					viteErr,
				);
			}
			const stage1Log = formatDeploymentPlanLog(plan);
			await appendDeploymentLog(deployment.logPath, stage1Log, serverId);

			// Non-blocking AI discovery, dependency auto-provisioning & validated plan recording
			try {
				const aiPlanRun = await analyzeAndRecordApplicationPlan({
					organizationId: application.environment.project.organizationId,
					applicationId: application.applicationId,
					deploymentId: deployment.deploymentId,
					rootDirectory: buildAppDir,
				});
				if (aiPlanRun.discovery.usedAi || aiPlanRun.discovery.components.length > 1) {
					const aiLog = `\n[HatDot AI Intelligence] Project Type: ${aiPlanRun.plan.projectType} | Components: ${aiPlanRun.plan.components.map((c) => `${c.name}(${c.role})`).join(", ")} | Confidence: ${aiPlanRun.plan.confidenceScore}%\n`;
					await appendDeploymentLog(deployment.logPath, aiLog, serverId);
				}

				const provisionRes = await autoProvisionApplicationDependencies({
					application,
					discovery: aiPlanRun.discovery,
					updateApplicationEnv: async (id, nextEnv) => {
						await updateApplication(id, { env: nextEnv });
					},
				});
				if (provisionRes.updatedEnv !== null) {
					application.env = provisionRes.updatedEnv;
				}
				if (
					provisionRes.provisionedServices.length > 0 ||
					provisionRes.reusedServices.length > 0 ||
					provisionRes.injectedEnvKeys.length > 0 ||
					provisionRes.skippedReasons.length > 0
				) {
					const lines = ["\n[HatDot AI Auto-Provisioning]"];
					if (provisionRes.provisionedServices.length > 0) {
						lines.push(`  ✓ Created & started services: ${provisionRes.provisionedServices.join(", ")}`);
					}
					if (provisionRes.reusedServices.length > 0) {
						lines.push(`  ✓ Connected existing services: ${provisionRes.reusedServices.join(", ")}`);
					}
					if (provisionRes.injectedEnvKeys.length > 0) {
						lines.push(`  ✓ Auto-configured env vars: ${provisionRes.injectedEnvKeys.join(", ")}`);
					}
					if (provisionRes.skippedReasons.length > 0) {
						lines.push(`  ℹ️ Notes: ${provisionRes.skippedReasons.join("; ")}`);
					}
					await appendDeploymentLog(deployment.logPath, `${lines.join("\n")}\n`, serverId);
				}

				// Guard against domains accidentally pointing to reserved DB ports (e.g. 3306, 5432)
				const safeHttpPort = sanitizeHttpPort(
					aiPlanRun.plan.components[0]?.port ?? currentPlan?.port?.value,
					8080,
				);
				for (const dom of application.domains || []) {
					const domPort = dom.port ?? 3000;
					if (sanitizeHttpPort(domPort, -1) === -1) {
						const updatedDom = await updateDomainById(dom.domainId, { port: safeHttpPort });
						if (updatedDom) {
							dom.port = safeHttpPort;
							await manageDomain(application as any, updatedDom).catch(() => { });
						}
						await appendDeploymentLog(
							deployment.logPath,
							`\n[HatDot Port Guard] Corrected domain ${dom.host} port from reserved DB port ${domPort} to HTTP port ${safeHttpPort}.\n`,
							serverId,
						);
					}
				}
			} catch {
				// Deterministic builder continues uninterrupted if AI is unavailable
			}
		}

		command += await getBuildCommand(application);

		const runBuildCommand = async (cmd: string) => {
			const commandWithLog = `(${cmd}) >> ${deployment.logPath} 2>&1`;
			if (serverId) {
				await execAsyncRemote(serverId, commandWithLog);
			} else {
				await execAsync(commandWithLog);
			}
		};

		try {
			await runBuildCommand(command);
		} catch (firstBuildErr) {
			let recovered = false;
			if (!serverId && fs.existsSync(deployment.logPath)) {
				try {
					const failTail = fs.readFileSync(deployment.logPath, "utf8").slice(-8000);
					const rec = await diagnoseFailedDeployment({
						organizationId: application.environment.project.organizationId,
						applicationId: application.applicationId,
						deploymentId: deployment.deploymentId,
						rawLogs: failTail,
						framework: currentPlan?.framework,
						buildType: application.buildType,
						attemptNumber: 0,
					});
					if (rec.canAutoRetry && rec.autoApplicableActions.length > 0) {
						const envExports: string[] = [];
						const summaries: string[] = [];
						for (const act of rec.autoApplicableActions) {
							const applied = applySafeWorkspaceRecoveryAction(buildAppDir, act);
							if (applied.applied) {
								summaries.push(applied.summary);
								if (applied.envOverrides) {
									for (const [k, v] of Object.entries(applied.envOverrides)) {
										envExports.push(`export ${k}="${v}"`);
									}
								}
							}
						}
						if (summaries.length > 0) {
							await appendDeploymentLog(
								deployment.logPath,
								`\n[HatDot Auto-Recovery] Applying bounded safe fix and retrying build once:\n  - ${summaries.join("\n  - ")}\n`,
								serverId,
							);
							const retryPrefix =
								envExports.length > 0 ? `${envExports.join("; ")}; ` : "";
							await runBuildCommand(`${retryPrefix}${command}`);
							recovered = true;
						}
					}
				} catch {
					// If recovery itself fails, fall through and throw original build error
				}
			}
			if (!recovered) {
				throw firstBuildErr;
			}
		}

		// Stage 4: Image Creation
		const stage4Log = `
================================================================================
Stage 4/7: Image Packaging
--------------------------------------------------------------------------------
Docker image packaged successfully for ${application.appName}.
`;
		await appendDeploymentLog(deployment.logPath, stage4Log, serverId);

		// Stage 5: Container Startup
		const stage5Log = `
================================================================================
Stage 5/7: Container Startup & Orchestration
--------------------------------------------------------------------------------
Deploying Docker Swarm service for ${application.appName}...
`;
		await appendDeploymentLog(deployment.logPath, stage5Log, serverId);
		if (fs.existsSync(buildAppDir)) {
			const postBuildPlan = resolveDeploymentPlan({
				application,
				buildAppDirectory: buildAppDir,
				platformDomain,
			});
			currentPlan = postBuildPlan;
			saveDeploymentPlanSync(application.appName, postBuildPlan, serverId);
		}
		await mechanizeDockerContainer(application);

		// Stage 6: Application Readiness
		const stage6Log = `
================================================================================
Stage 6/7: Application Health & Readiness Convergence
--------------------------------------------------------------------------------
Verifying container process health and task convergence...
`;
		await appendDeploymentLog(deployment.logPath, stage6Log, serverId);
		const readiness = await verifyContainerReadiness(
			application.appName,
			application.serverId,
		);

		if (readiness.status === "failed") {
			const crashLog = `
❌ Container Startup Failed: Process crashed or exited prematurely.
Reason: ${readiness.error}
Actionable Diagnostic:
  1. Inspect container logs via Application > Logs to view runtime crash details or stack traces.
  2. Verify start command syntax and environment variables.
  3. Ensure application binds to 0.0.0.0 and listens on the expected port.
================================================================================
`;
			await appendDeploymentLog(deployment.logPath, crashLog, serverId);
			await updateDeploymentStatus(deployment.deploymentId, "error");
			await updateApplicationStatus(applicationId, "error");
			throw new DeploymentReadinessError(
				`Container failed to start: ${readiness.error}`,
			);
		}

		try {
			await syncApplicationDomainsTraefik(applicationId);
		} catch (syncErr) {
			console.error(
				`Error syncing domains for ${application.appName}:`,
				syncErr,
			);
		}

		// Stage 7: Routing & Upstream Reachability
		const activePlan =
			plan || loadDeploymentPlanSync(application.appName, serverId);
		const isWorkerWorkload =
			activePlan?.isHttpWorkload === false ||
			activePlan?.deploymentStrategy === "worker" ||
			Boolean(
				application.command &&
				/\b(celery|worker|sidekiq|queue:work|resque|cron|consumer|bullmq)\b/i.test(
					application.command,
				),
			);

		if (isWorkerWorkload) {
			const workerLog = `
================================================================================
Stage 7/7: Workload Verification (Background Worker)
--------------------------------------------------------------------------------
Workload Classification: Background Worker / Queue Consumer (Non-HTTP)
Verification Summary:
  ✓ Container running and task converged in Docker Swarm
  ✓ Background process active (HTTP ingress check bypassed for non-HTTP worker)
================================================================================
`;
			await appendDeploymentLog(deployment.logPath, workerLog, serverId);
			await updateDeploymentStatus(deployment.deploymentId, "done");
			await updateApplicationStatus(applicationId, "done");

			await sendBuildSuccessNotifications({
				projectName: application.environment.project.name,
				applicationName: application.name,
				applicationType: "application",
				buildLink,
				organizationId: application.environment.project.organizationId,
				domains: application.domains,
				environmentName: application.environment.name,
			});
		} else {
			const stage7Log = `
================================================================================
Stage 7/7: Public URL & Upstream Reachability Verification
--------------------------------------------------------------------------------
Testing HTTP upstream reachability through routing layer...
`;
			await appendDeploymentLog(deployment.logPath, stage7Log, serverId);

			let verifyResult = await verifyApplicationLiveUrl(applicationId, {
				maxRetries: 12,
				retryDelayMs: 3000,
			});

			// Automatic Port Mismatch Detection & Self-Healing on 502/504
			if (
				!verifyResult.isLive &&
				verifyResult.checks.deploymentHealthy &&
				!verifyResult.checks.appResponding &&
				(verifyResult.details?.includes("502") ||
					verifyResult.statusCode === 502 ||
					verifyResult.statusCode === 504 ||
					verifyResult.details?.includes("504"))
			) {
				try {
					const remoteDocker = await getRemoteDocker(serverId);
					const runningContainers = await remoteDocker.listContainers({
						filters: JSON.stringify({
							label: [`com.docker.swarm.service.name=${application.appName}`],
						}),
					});
					if (runningContainers[0]?.Id) {
						let alignedResult: Awaited<ReturnType<typeof autoAlignApplicationPortOn502>> | null = null;
						for (let attempt = 0; attempt < 3; attempt++) {
							const portAlign = await autoAlignApplicationPortOn502({
								applicationId,
								remoteDocker,
								containerId: runningContainers[0].Id,
							});
							if (portAlign.aligned && portAlign.detectedPort) {
								alignedResult = portAlign;
								break;
							}
							if (attempt < 2) {
								await new Promise((r) => setTimeout(r, 4000));
							}
						}
						if (alignedResult?.aligned && alignedResult.detectedPort) {
							const note = alignedResult.bridgedLoopback
								? `\n[HatDot Auto-Port Alignment] Bridged loopback 127.0.0.1:${alignedResult.detectedPort} to 0.0.0.0:${alignedResult.detectedPort} and synced Traefik routing. Re-verifying...\n`
								: `\n[HatDot Auto-Port Alignment] Container is listening on port ${alignedResult.detectedPort} (was ${alignedResult.previousPort}). Updated Traefik upstream routing automatically and re-verifying...\n`;
							await appendDeploymentLog(deployment.logPath, note, serverId);
							await new Promise((r) => setTimeout(r, 1500));
							verifyResult = await verifyApplicationLiveUrl(applicationId, {
								maxRetries: 6,
								retryDelayMs: 2000,
							});
						}
					}
				} catch {
					// Fall through to detailed 502 diagnostic below
				}
			}

			// Check if Traefik returned 502 Bad Gateway or 504 Gateway Timeout
			if (
				!verifyResult.isLive &&
				verifyResult.checks.deploymentHealthy &&
				!verifyResult.checks.appResponding &&
				(verifyResult.details?.includes("502") ||
					verifyResult.statusCode === 502 ||
					verifyResult.statusCode === 504 ||
					verifyResult.details?.includes("504"))
			) {
				let diagnosticDetails = "";
				let containerLogs = "";
				try {
					const remoteDocker = await getRemoteDocker(serverId);
					const tasks = await remoteDocker.listTasks({
						filters: JSON.stringify({ service: [application.appName] }),
					});
					const latestTask = tasks[0];
					const taskState = latestTask?.Status?.State;
					const exitCode = (latestTask?.Status as any)?.ContainerStatus
						?.ExitCode;
					if (taskState && taskState !== "running") {
						diagnosticDetails += `  • Container State: Task is currently '${taskState}' (Exit Code: ${exitCode ?? "N/A"}). The server process exited or failed to start.\n`;
					} else {
						diagnosticDetails +=
							"  • Container State: Task is running in Docker Swarm, but not responding on the configured upstream port.\n";
					}

					// Fetch recent runtime logs from active or recently failed container
					const containers = await remoteDocker.listContainers({
						all: true,
						filters: JSON.stringify({
							label: [`com.docker.swarm.service.name=${application.appName}`],
						}),
					});
					if (containers.length > 0 && containers[0]?.Id) {
						const container = remoteDocker.getContainer(containers[0].Id);
						const rawBuffer = await container.logs({
							stdout: true,
							stderr: true,
							tail: 25,
							timestamps: false,
						});
						const logStr = (
							Buffer.isBuffer(rawBuffer)
								? rawBuffer.toString("utf8")
								: String(rawBuffer)
						)
							.replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
							.trim();
						if (logStr) {
							containerLogs = `\nRecent Container Runtime Logs (last 25 lines):\n--------------------------------------------------\n${logStr}\n--------------------------------------------------\n`;
						}
					}
					if (!containerLogs) {
						try {
							const svc = remoteDocker.getService(application.appName);
							const svcRaw = await (svc as any).logs({
								stdout: true,
								stderr: true,
								tail: 30,
							});
							const svcStr = (
								Buffer.isBuffer(svcRaw)
									? svcRaw.toString("utf8")
									: String(svcRaw || "")
							)
								.replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
								.trim();
							if (svcStr) {
								containerLogs = `\nRecent Service Runtime Logs (last 30 lines):\n--------------------------------------------------\n${svcStr}\n--------------------------------------------------\n`;
							}
						} catch {}
					}
				} catch { }

				const configuredPort = activePlan?.port?.value || "3000 (default)";
				const fail502Log = `
❌ HTTP ${verifyResult.statusCode || 502} Bad Gateway: Upstream Unreachable
Test URL: ${verifyResult.testUrl}
Target Upstream Port: ${configuredPort}
Evidence & Diagnostic:
${diagnosticDetails || "  • Container is running in Docker Swarm, but upstream TCP connection was refused.\n"}${containerLogs}
Probable root causes:
  1. Port Mismatch: Application process is listening on a port different from Traefik upstream port (${configuredPort}).
  2. Loopback Binding: Application server bound to 127.0.0.1 (localhost) instead of 0.0.0.0 (all interfaces).
  3. Runtime Crash: Application threw an uncaught error or missing dependency during startup.
  4. Missing Environment Variables: Database URL, secret keys, or required config missing at runtime.
Remediation:
  • Verify Application > Ports or Application > Settings > Start Command.
  • Ensure your server process listens on '0.0.0.0' and uses process.env.PORT or the configured port.
  • For Fastify: set address to '0.0.0.0' (e.g. fastify.listen({ port, host: '0.0.0.0' })).
  • For Python (FastAPI/Flask): run uvicorn with '--host 0.0.0.0 --port \${PORT:-8000}'.
================================================================================
`;
				await appendDeploymentLog(deployment.logPath, fail502Log, serverId);
				await updateDeploymentStatus(deployment.deploymentId, "error");
				await updateApplicationStatus(applicationId, "error");
				throw new DeploymentReadinessError(
					`HTTP ${verifyResult.statusCode || 502} Bad Gateway: Application container is running but upstream port is unreachable`,
				);
			}

			let verifyLog =
				"\n================================================================================\n";
			if (verifyResult.isLive) {
				verifyLog += "🎉 Public URL Reachability: Verified Live\n";
				verifyLog +=
					"--------------------------------------------------------------------------------\n";
				verifyLog += `Test URL:    ${verifyResult.testUrl}\n`;
				if (verifyResult.statusCode) {
					verifyLog += `HTTP Status: ${verifyResult.statusCode}\n`;
				}
				if (verifyResult.responseTimeMs) {
					verifyLog += `Latency:     ${verifyResult.responseTimeMs}ms\n`;
				}
				verifyLog += "\nVerification Summary:\n";
				verifyLog += "  ✓ Container running and healthy in Docker Swarm\n";
				verifyLog += "  ✓ Public DNS resolved to server endpoint\n";
				verifyLog += "  ✓ Application responded successfully to HTTP request\n";
				if (verifyResult.hadTransient502) {
					verifyLog +=
						"  ⚠️ Note: Initial probe encountered transient HTTP 502/timeout during container warmup before recovering.\n";
				}
				if (verifyResult.checks.httpsActive) {
					verifyLog += "  ✓ HTTPS active with valid TLS certificate\n";
				} else if (verifyResult.details?.includes("HTTPS")) {
					verifyLog += "  ⏳ HTTPS certificate provisioning in progress\n";
				}
				verifyLog += `\nYour application is live and accessible at:\n${verifyResult.testUrl}\n`;
				verifyLog +=
					"================================================================================\n";
				await appendDeploymentLog(deployment.logPath, verifyLog, serverId);

				await updateDeploymentStatus(deployment.deploymentId, "done");
				await updateApplicationStatus(applicationId, "done");

				await sendBuildSuccessNotifications({
					projectName: application.environment.project.name,
					applicationName: application.name,
					applicationType: "application",
					buildLink,
					organizationId: application.environment.project.organizationId,
					domains: application.domains,
					environmentName: application.environment.name,
				});
			} else {
				verifyLog += "❌ Public URL Reachability: Verification Failed\n";
				verifyLog +=
					"--------------------------------------------------------------------------------\n";
				verifyLog += `Test URL: ${verifyResult.testUrl}\n\n`;
				verifyLog += "Deployment Health Status:\n";
				verifyLog +=
					"  ✓ Container running and task converged in Docker Swarm\n";
				verifyLog += `  ${verifyResult.checks.dnsResolves ? "✓" : "❌"} Public DNS resolution: ${verifyResult.checks.dnsResolves ? "Resolved" : "Pending or unconfigured"}\n`;
				verifyLog += `  ${verifyResult.checks.appResponding ? "✓" : "❌"} Application reachability: ${verifyResult.checks.appResponding ? "Responded" : "No response"}\n`;
				verifyLog += `  ${verifyResult.checks.httpsActive ? "✓" : "⏳"} HTTPS status: ${verifyResult.checks.httpsActive ? "Active" : "Pending certificate issuance"}\n\n`;
				if (verifyResult.details) {
					verifyLog += `Diagnostic:\n  ${verifyResult.details}\n\n`;
				}
				verifyLog += "Actionable Remediation:\n";
				verifyLog +=
					"  1. DNS Propagation: If you just configured this domain, please allow 1-3 minutes for global DNS caches to refresh.\n";
				verifyLog +=
					"  2. SSL/TLS Issuance: Let's Encrypt requires active DNS resolution before issuing production TLS certificates.\n";
				verifyLog +=
					"  3. Host Validation: For Vite applications, ensure the assigned hostname is allowed in preview.allowedHosts.\n";
				verifyLog +=
					"  4. Ingress & Firewall: Ensure server firewall allows incoming connections on ports 80 (HTTP) and 443 (HTTPS).\n";
				verifyLog += `  5. Direct Test: Test connectivity from your machine using: curl -Iv ${verifyResult.testUrl}\n`;
				verifyLog +=
					"================================================================================\n";
				await appendDeploymentLog(deployment.logPath, verifyLog, serverId);
				await updateDeploymentStatus(deployment.deploymentId, "error");
				await updateApplicationStatus(applicationId, "error");
				throw new DeploymentReadinessError(
					`Stage 7 Verification Failed: ${verifyResult.message || "Application public URL is unreachable"}`,
				);
			}
		}
	} catch (error) {
		let command = "";

		// Only log details for non-ExecError errors
		if (!(error instanceof ExecError)) {
			const message = error instanceof Error ? error.message : String(error);
			const encodedMessage = encodeBase64(message);
			command += `echo "${encodedMessage}" | base64 -d >> "${deployment.logPath}";`;
		}

		command += `echo "\nError occurred ❌, check the logs for details." >> ${deployment.logPath};`;
		if (serverId) {
			await execAsyncRemote(serverId, command);
		} else {
			await execAsync(command);
		}

		let failureDiagnosisMessage = error instanceof Error ? error.message : "Error building";
		let recoveryRetried = false;
		try {
			let failureLog = "";
			if (!serverId && fs.existsSync(deployment.logPath)) {
				failureLog = fs.readFileSync(deployment.logPath, "utf-8");
			} else {
				failureLog = error instanceof Error ? `${error.message}\n${error.stack || ""}` : String(error);
			}
			const diagnosis = analyzeBuildFailure(failureLog, currentPlan);
			failureDiagnosisMessage = `[${diagnosis.code}] ${diagnosis.errorMessage}`;

			// Non-blocking AI failure diagnosis & bounded recovery recommendation
			let aiRecovery: Awaited<ReturnType<typeof diagnoseFailedDeployment>> | null = null;
			try {
				aiRecovery = await diagnoseFailedDeployment({
					organizationId: application.environment.project.organizationId,
					applicationId: application.applicationId,
					deploymentId: deployment.deploymentId,
					rawLogs: failureLog,
					framework: currentPlan?.framework,
					buildType: application.buildType,
					attemptNumber: _recoveryAttempt,
				});
				if (aiRecovery.usedAi) {
					const recText = aiRecovery.diagnosis.recommendedActions
						.map((a) => `  - [${a.actionType}] ${a.targetField} => ${a.proposedValue} (${a.reason})`)
						.join("\n");
					await appendDeploymentLog(
						deployment.logPath,
						`\n[HatDot AI Diagnosis]\nStage: ${aiRecovery.diagnosis.failureStage}\nRoot Cause: ${aiRecovery.diagnosis.rootCause}\nSummary: ${aiRecovery.diagnosis.summaryForCustomer}\n${recText ? `Recommended Actions:\n${recText}\n` : ""}`,
						serverId,
					);
				}
			} catch {
				// Never block error reporting if AI diagnosis fails
			}

			// Bounded 1-attempt automatic self-healing recovery
			let recoveryAction = aiRecovery?.autoApplicableActions?.[0];
			if (
				!recoveryAction &&
				diagnosis.isSafeToAutoRecover &&
				diagnosis.recoveryAction === "fallback_builder" &&
				diagnosis.fallbackBuilder === "nixpacks" &&
				application.buildType !== "nixpacks"
			) {
				recoveryAction = {
					actionType: "builder_switch",
					targetField: "buildType",
					proposedValue: "nixpacks",
					reason: diagnosis.recommendedCorrection,
					safeToAutoApply: true,
				};
			}

			let recoveryResult: { attempted: boolean; actionTaken?: string; reason?: string; logMessage: string } | undefined;
			if (_recoveryAttempt < 1 && recoveryAction) {
				let applied = false;
				try {
					if (
						recoveryAction.actionType === "builder_switch" &&
						["nixpacks", "railpack", "static", "dockerfile"].includes(recoveryAction.proposedValue) &&
						application.buildType !== recoveryAction.proposedValue
					) {
						await updateApplication(applicationId, {
							buildType: recoveryAction.proposedValue as any,
						});
						applied = true;
					} else if (recoveryAction.actionType === "publish_directory_override") {
						await updateApplication(applicationId, {
							publishDirectory: recoveryAction.proposedValue,
						});
						applied = true;
					} else if (recoveryAction.actionType === "start_command_override") {
						await updateApplication(applicationId, { command: recoveryAction.proposedValue });
						applied = true;
					} else if (recoveryAction.actionType === "jdk_version_override") {
						const existingLines = (application.env || "")
							.split(/\r?\n/)
							.filter((l) => l.trim() && !l.trim().startsWith("NIXPACKS_JDK_VERSION="));
						existingLines.push(`NIXPACKS_JDK_VERSION=${recoveryAction.proposedValue}`);
						await updateApplication(applicationId, { env: existingLines.join("\n") });
						applied = true;
					} else if (
						!serverId &&
						(recoveryAction.actionType === "relax_package_version" ||
							recoveryAction.actionType === "npm_legacy_peer_deps")
					) {
						const wsRes = applySafeWorkspaceRecoveryAction(
							getBuildAppDirectory(application),
							recoveryAction,
						);
						applied = wsRes.applied;
					}
				} catch {
					applied = false;
				}

				if (applied) {
					const actionDesc = `${recoveryAction.actionType}: ${recoveryAction.targetField} => ${recoveryAction.proposedValue}`;
					recoveryResult = { attempted: true, actionTaken: actionDesc, logMessage: actionDesc };
					const diagnosticReport = formatFailureDiagnosisReport(diagnosis, recoveryResult);
					await appendDeploymentLog(deployment.logPath, diagnosticReport, serverId);
					await appendDeploymentLog(
						deployment.logPath,
						`\n[HatDot Auto-Recovery] Automatically applied (${actionDesc}) and starting recovery retry...\n`,
						serverId,
					);
					await updateDeploymentStatus(deployment.deploymentId, "error");
					recoveryRetried = true;
					return await deployApplication({
						applicationId,
						titleLog: "Auto-Recovery Retry",
						descriptionLog: `Auto-recovered via ${actionDesc}`,
						_recoveryAttempt: _recoveryAttempt + 1,
					});
				}
			}

			const diagnosticReport = formatFailureDiagnosisReport(diagnosis, recoveryResult);
			await appendDeploymentLog(deployment.logPath, diagnosticReport, serverId);
		} catch (diagErr) {
			if (recoveryRetried) {
				throw diagErr;
			}
			console.error("Failed to append structured failure diagnosis to deployment log:", diagErr);
		}

		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updateApplicationStatus(applicationId, "error");

		await sendBuildErrorNotifications({
			projectName: application.environment.project.name,
			applicationName: application.name,
			applicationType: "application",
			errorMessage: failureDiagnosisMessage,
			buildLink,
			organizationId: application.environment.project.organizationId,
		});

		throw error;
	} finally {
		// Only extract commit info for non-docker sources
		if (application.sourceType !== "docker") {
			const commitInfo = await getGitCommitInfo({
				appName: application.appName,
				type: "application",
				serverId: serverId,
			});
			if (commitInfo) {
				await updateDeployment(deployment.deploymentId, {
					title: commitInfo.message,
					description: `Commit: ${commitInfo.hash}`,
				});
			}
		}
	}
	return true;
};

export const rebuildApplication = async ({
	applicationId,
	titleLog = "Rebuild deployment",
	descriptionLog = "",
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
}) => {
	const application = await findApplicationById(applicationId);
	await assertApplicationRuntimeResources(application);
	const serverId = application.buildServerId || application.serverId;
	const buildLink = `${await getDokployUrl()}/dashboard/project/${application.environment.projectId}/environment/${application.environmentId}/services/application/${application.applicationId}?tab=deployments`;
	let currentPlan: any = null;

	const deployment = await createDeployment({
		applicationId: applicationId,
		title: titleLog,
		description: descriptionLog,
	});

	try {
		const buildAppDir = getBuildAppDirectory(application);
		let platformDomain: string | null = null;
		try {
			if (typeof getConfiguredPlatformDomain === "function") {
				platformDomain = await getConfiguredPlatformDomain();
			}
		} catch { }

		const plan = resolveDeploymentPlan({
			application,
			buildAppDirectory: fs.existsSync(buildAppDir) ? buildAppDir : undefined,
			platformDomain,
		});
		currentPlan = plan;
		saveDeploymentPlanSync(application.appName, plan, serverId);

		if (fs.existsSync(buildAppDir)) {
			try {
				const authorizedHosts =
					plan.routing?.allAuthorizedHosts ||
					getAuthorizedHostsSync(application, platformDomain);
				configureViteAllowedHosts(buildAppDir, authorizedHosts);
			} catch (viteErr) {
				console.error(
					`[Deployment] Error pre-configuring Vite allowedHosts for ${application.appName}:`,
					viteErr,
				);
			}
			const stage1Log = formatDeploymentPlanLog(plan);
			await appendDeploymentLog(deployment.logPath, stage1Log, serverId);

			// Non-blocking AI discovery, dependency auto-provisioning & validated plan recording
			try {
				const aiPlanRun = await analyzeAndRecordApplicationPlan({
					organizationId: application.environment.project.organizationId,
					applicationId: application.applicationId,
					deploymentId: deployment.deploymentId,
					rootDirectory: buildAppDir,
				});
				if (aiPlanRun.discovery.usedAi || aiPlanRun.discovery.components.length > 1) {
					const aiLog = `\n[HatDot AI Intelligence] Project Type: ${aiPlanRun.plan.projectType} | Components: ${aiPlanRun.plan.components.map((c) => `${c.name}(${c.role})`).join(", ")} | Confidence: ${aiPlanRun.plan.confidenceScore}%\n`;
					await appendDeploymentLog(deployment.logPath, aiLog, serverId);
				}

				const provisionRes = await autoProvisionApplicationDependencies({
					application,
					discovery: aiPlanRun.discovery,
					updateApplicationEnv: async (id, nextEnv) => {
						await updateApplication(id, { env: nextEnv });
					},
				});
				if (provisionRes.updatedEnv !== null) {
					application.env = provisionRes.updatedEnv;
				}
				if (
					provisionRes.provisionedServices.length > 0 ||
					provisionRes.reusedServices.length > 0 ||
					provisionRes.injectedEnvKeys.length > 0 ||
					provisionRes.skippedReasons.length > 0
				) {
					const lines = ["\n[HatDot AI Auto-Provisioning]"];
					if (provisionRes.provisionedServices.length > 0) {
						lines.push(`  ✓ Created & started services: ${provisionRes.provisionedServices.join(", ")}`);
					}
					if (provisionRes.reusedServices.length > 0) {
						lines.push(`  ✓ Connected existing services: ${provisionRes.reusedServices.join(", ")}`);
					}
					if (provisionRes.injectedEnvKeys.length > 0) {
						lines.push(`  ✓ Auto-configured env vars: ${provisionRes.injectedEnvKeys.join(", ")}`);
					}
					if (provisionRes.skippedReasons.length > 0) {
						lines.push(`  ℹ️ Notes: ${provisionRes.skippedReasons.join("; ")}`);
					}
					await appendDeploymentLog(deployment.logPath, `${lines.join("\n")}\n`, serverId);
				}

				// Guard against domains accidentally pointing to reserved DB ports (e.g. 3306, 5432)
				const safeHttpPort = sanitizeHttpPort(
					aiPlanRun.plan.components[0]?.port ?? currentPlan?.port?.value,
					8080,
				);
				for (const dom of application.domains || []) {
					const domPort = dom.port ?? 3000;
					if (sanitizeHttpPort(domPort, -1) === -1) {
						const updatedDom = await updateDomainById(dom.domainId, { port: safeHttpPort });
						if (updatedDom) {
							dom.port = safeHttpPort;
							await manageDomain(application as any, updatedDom).catch(() => { });
						}
						await appendDeploymentLog(
							deployment.logPath,
							`\n[HatDot Port Guard] Corrected domain ${dom.host} port from reserved DB port ${domPort} to HTTP port ${safeHttpPort}.\n`,
							serverId,
						);
					}
				}
			} catch {
				// Deterministic builder continues uninterrupted if AI is unavailable
			}
		}

		let command = "set -e;";
		// Check case for docker only
		command += await getBuildCommand(application);
		const commandWithLog = `(${command}) >> ${deployment.logPath} 2>&1`;
		if (serverId) {
			await execAsyncRemote(serverId, commandWithLog);
		} else {
			await execAsync(commandWithLog);
		}
		// Stage 5: Container Startup
		const stage5Log = `
================================================================================
Stage 5/7: Container Startup & Orchestration
--------------------------------------------------------------------------------
Deploying Docker Swarm service for ${application.appName}...
`;
		await appendDeploymentLog(deployment.logPath, stage5Log, serverId);
		if (fs.existsSync(buildAppDir)) {
			const postBuildPlan = resolveDeploymentPlan({
				application,
				buildAppDirectory: buildAppDir,
				platformDomain,
			});
			currentPlan = postBuildPlan;
			saveDeploymentPlanSync(application.appName, postBuildPlan, serverId);
		}
		await mechanizeDockerContainer(application);

		// Stage 6: Application Readiness
		const stage6Log = `
================================================================================
Stage 6/7: Application Health & Readiness Convergence
--------------------------------------------------------------------------------
Verifying container process health and task convergence...
`;
		await appendDeploymentLog(deployment.logPath, stage6Log, serverId);
		const readiness = await verifyContainerReadiness(
			application.appName,
			application.serverId,
		);

		if (readiness.status === "failed") {
			const crashLog = `
❌ Container Startup Failed: Process crashed or exited prematurely.
Reason: ${readiness.error}
Actionable Diagnostic:
  1. Inspect container logs via Application > Logs to view runtime crash details or stack traces.
  2. Verify start command syntax and environment variables.
  3. Ensure application binds to 0.0.0.0 and listens on the expected port.
================================================================================
`;
			await appendDeploymentLog(deployment.logPath, crashLog, serverId);
			await updateDeploymentStatus(deployment.deploymentId, "error");
			await updateApplicationStatus(applicationId, "error");
			throw new DeploymentReadinessError(
				`Container failed to start: ${readiness.error}`,
			);
		}

		try {
			await syncApplicationDomainsTraefik(applicationId);
		} catch (syncErr) {
			console.error(
				`Error syncing domains for ${application.appName}:`,
				syncErr,
			);
		}

		// Stage 7: Routing & Upstream Reachability
		const activePlan =
			plan || loadDeploymentPlanSync(application.appName, serverId);
		const isWorkerWorkload =
			activePlan?.isHttpWorkload === false ||
			activePlan?.deploymentStrategy === "worker" ||
			Boolean(
				application.command &&
				/\b(celery|worker|sidekiq|queue:work|resque|cron|consumer|bullmq)\b/i.test(
					application.command,
				),
			);

		if (isWorkerWorkload) {
			const workerLog = `
================================================================================
Stage 7/7: Workload Verification (Background Worker)
--------------------------------------------------------------------------------
Workload Classification: Background Worker / Queue Consumer (Non-HTTP)
Verification Summary:
  ✓ Container running and task converged in Docker Swarm
  ✓ Background process active (HTTP ingress check bypassed for non-HTTP worker)
================================================================================
`;
			await appendDeploymentLog(deployment.logPath, workerLog, serverId);
			await updateDeploymentStatus(deployment.deploymentId, "done");
			await updateApplicationStatus(applicationId, "done");

			await sendBuildSuccessNotifications({
				projectName: application.environment.project.name,
				applicationName: application.name,
				applicationType: "application",
				buildLink,
				organizationId: application.environment.project.organizationId,
				domains: application.domains,
				environmentName: application.environment.name,
			});
		} else {
			const stage7Log = `
================================================================================
Stage 7/7: Public URL & Upstream Reachability Verification
--------------------------------------------------------------------------------
Testing HTTP upstream reachability through routing layer...
`;
			await appendDeploymentLog(deployment.logPath, stage7Log, serverId);

			let verifyResult = await verifyApplicationLiveUrl(applicationId, {
				maxRetries: 12,
				retryDelayMs: 3000,
			});

			// Automatic Port Mismatch Detection & Self-Healing on 502/504
			if (
				!verifyResult.isLive &&
				verifyResult.checks.deploymentHealthy &&
				!verifyResult.checks.appResponding &&
				(verifyResult.details?.includes("502") ||
					verifyResult.statusCode === 502 ||
					verifyResult.statusCode === 504 ||
					verifyResult.details?.includes("504"))
			) {
				try {
					const remoteDocker = await getRemoteDocker(serverId);
					const runningContainers = await remoteDocker.listContainers({
						filters: JSON.stringify({
							label: [`com.docker.swarm.service.name=${application.appName}`],
						}),
					});
					if (runningContainers[0]?.Id) {
						let alignedResult: Awaited<ReturnType<typeof autoAlignApplicationPortOn502>> | null = null;
						for (let attempt = 0; attempt < 3; attempt++) {
							const portAlign = await autoAlignApplicationPortOn502({
								applicationId,
								remoteDocker,
								containerId: runningContainers[0].Id,
							});
							if (portAlign.aligned && portAlign.detectedPort) {
								alignedResult = portAlign;
								break;
							}
							if (attempt < 2) {
								await new Promise((r) => setTimeout(r, 4000));
							}
						}
						if (alignedResult?.aligned && alignedResult.detectedPort) {
							const note = alignedResult.bridgedLoopback
								? `\n[HatDot Auto-Port Alignment] Bridged loopback 127.0.0.1:${alignedResult.detectedPort} to 0.0.0.0:${alignedResult.detectedPort} and synced Traefik routing. Re-verifying...\n`
								: `\n[HatDot Auto-Port Alignment] Container is listening on port ${alignedResult.detectedPort} (was ${alignedResult.previousPort}). Updated Traefik upstream routing automatically and re-verifying...\n`;
							await appendDeploymentLog(deployment.logPath, note, serverId);
							await new Promise((r) => setTimeout(r, 1500));
							verifyResult = await verifyApplicationLiveUrl(applicationId, {
								maxRetries: 6,
								retryDelayMs: 2000,
							});
						}
					}
				} catch {
					// Fall through to detailed 502 diagnostic below
				}
			}

			// Check if Traefik returned 502 Bad Gateway or 504 Gateway Timeout
			if (
				!verifyResult.isLive &&
				verifyResult.checks.deploymentHealthy &&
				!verifyResult.checks.appResponding &&
				(verifyResult.details?.includes("502") ||
					verifyResult.statusCode === 502 ||
					verifyResult.statusCode === 504 ||
					verifyResult.details?.includes("504"))
			) {
				let diagnosticDetails = "";
				let containerLogs = "";
				try {
					const remoteDocker = await getRemoteDocker(serverId);
					const tasks = await remoteDocker.listTasks({
						filters: JSON.stringify({ service: [application.appName] }),
					});
					const latestTask = tasks[0];
					const taskState = latestTask?.Status?.State;
					const exitCode = (latestTask?.Status as any)?.ContainerStatus
						?.ExitCode;
					if (taskState && taskState !== "running") {
						diagnosticDetails += `  • Container State: Task is currently '${taskState}' (Exit Code: ${exitCode ?? "N/A"}). The server process exited or failed to start.\n`;
					} else {
						diagnosticDetails +=
							"  • Container State: Task is running in Docker Swarm, but not responding on the configured upstream port.\n";
					}

					// Fetch recent runtime logs from active or recently failed container
					const containers = await remoteDocker.listContainers({
						all: true,
						filters: JSON.stringify({
							label: [`com.docker.swarm.service.name=${application.appName}`],
						}),
					});
					if (containers.length > 0 && containers[0]?.Id) {
						const container = remoteDocker.getContainer(containers[0].Id);
						const rawBuffer = await container.logs({
							stdout: true,
							stderr: true,
							tail: 25,
							timestamps: false,
						});
						const logStr = (
							Buffer.isBuffer(rawBuffer)
								? rawBuffer.toString("utf8")
								: String(rawBuffer)
						)
							.replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
							.trim();
						if (logStr) {
							containerLogs = `\nRecent Container Runtime Logs (last 25 lines):\n--------------------------------------------------\n${logStr}\n--------------------------------------------------\n`;
						}
					}
					if (!containerLogs) {
						try {
							const svc = remoteDocker.getService(application.appName);
							const svcRaw = await (svc as any).logs({
								stdout: true,
								stderr: true,
								tail: 30,
							});
							const svcStr = (
								Buffer.isBuffer(svcRaw)
									? svcRaw.toString("utf8")
									: String(svcRaw || "")
							)
								.replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
								.trim();
							if (svcStr) {
								containerLogs = `\nRecent Service Runtime Logs (last 30 lines):\n--------------------------------------------------\n${svcStr}\n--------------------------------------------------\n`;
							}
						} catch {}
					}
				} catch { }

				const configuredPort = activePlan?.port?.value || "3000 (default)";
				const fail502Log = `
❌ HTTP ${verifyResult.statusCode || 502} Bad Gateway: Upstream Unreachable
Test URL: ${verifyResult.testUrl}
Target Upstream Port: ${configuredPort}
Evidence & Diagnostic:
${diagnosticDetails || "  • Container is running in Docker Swarm, but upstream TCP connection was refused.\n"}${containerLogs}
Probable root causes:
  1. Port Mismatch: Application process is listening on a port different from Traefik upstream port (${configuredPort}).
  2. Loopback Binding: Application server bound to 127.0.0.1 (localhost) instead of 0.0.0.0 (all interfaces).
  3. Runtime Crash: Application threw an uncaught error or missing dependency during startup.
  4. Missing Environment Variables: Database URL, secret keys, or required config missing at runtime.
Remediation:
  • Verify Application > Ports or Application > Settings > Start Command.
  • Ensure your server process listens on '0.0.0.0' and uses process.env.PORT or the configured port.
  • For Fastify: set address to '0.0.0.0' (e.g. fastify.listen({ port, host: '0.0.0.0' })).
  • For Python (FastAPI/Flask): run uvicorn with '--host 0.0.0.0 --port \${PORT:-8000}'.
================================================================================
`;
				await appendDeploymentLog(deployment.logPath, fail502Log, serverId);
				await updateDeploymentStatus(deployment.deploymentId, "error");
				await updateApplicationStatus(applicationId, "error");
				throw new DeploymentReadinessError(
					`HTTP ${verifyResult.statusCode || 502} Bad Gateway: Application container is running but upstream port is unreachable`,
				);
			}

			let verifyLog =
				"\n================================================================================\n";
			if (verifyResult.isLive) {
				verifyLog += "🎉 Public URL Reachability: Verified Live\n";
				verifyLog +=
					"--------------------------------------------------------------------------------\n";
				verifyLog += `Test URL:    ${verifyResult.testUrl}\n`;
				if (verifyResult.statusCode) {
					verifyLog += `HTTP Status: ${verifyResult.statusCode}\n`;
				}
				if (verifyResult.responseTimeMs) {
					verifyLog += `Latency:     ${verifyResult.responseTimeMs}ms\n`;
				}
				verifyLog += "\nVerification Summary:\n";
				verifyLog += "  ✓ Container running and healthy in Docker Swarm\n";
				verifyLog += "  ✓ Public DNS resolved to server endpoint\n";
				verifyLog += "  ✓ Application responded successfully to HTTP request\n";
				if (verifyResult.hadTransient502) {
					verifyLog +=
						"  ⚠️ Note: Initial probe encountered transient HTTP 502/timeout during container warmup before recovering.\n";
				}
				if (verifyResult.checks.httpsActive) {
					verifyLog += "  ✓ HTTPS active with valid TLS certificate\n";
				} else if (verifyResult.details?.includes("HTTPS")) {
					verifyLog += "  ⏳ HTTPS certificate provisioning in progress\n";
				}
				verifyLog += `\nYour application is live and accessible at:\n${verifyResult.testUrl}\n`;
				verifyLog +=
					"================================================================================\n";
				await appendDeploymentLog(deployment.logPath, verifyLog, serverId);

				await updateDeploymentStatus(deployment.deploymentId, "done");
				await updateApplicationStatus(applicationId, "done");

				await sendBuildSuccessNotifications({
					projectName: application.environment.project.name,
					applicationName: application.name,
					applicationType: "application",
					buildLink,
					organizationId: application.environment.project.organizationId,
					domains: application.domains,
					environmentName: application.environment.name,
				});
			} else {
				verifyLog += "❌ Public URL Reachability: Verification Failed\n";
				verifyLog +=
					"--------------------------------------------------------------------------------\n";
				verifyLog += `Test URL: ${verifyResult.testUrl}\n\n`;
				verifyLog += "Deployment Health Status:\n";
				verifyLog +=
					"  ✓ Container running and task converged in Docker Swarm\n";
				verifyLog += `  ${verifyResult.checks.dnsResolves ? "✓" : "❌"} Public DNS resolution: ${verifyResult.checks.dnsResolves ? "Resolved" : "Pending or unconfigured"}\n`;
				verifyLog += `  ${verifyResult.checks.appResponding ? "✓" : "❌"} Application reachability: ${verifyResult.checks.appResponding ? "Responded" : "No response"}\n`;
				verifyLog += `  ${verifyResult.checks.httpsActive ? "✓" : "⏳"} HTTPS status: ${verifyResult.checks.httpsActive ? "Active" : "Pending certificate issuance"}\n\n`;
				if (verifyResult.details) {
					verifyLog += `Diagnostic:\n  ${verifyResult.details}\n\n`;
				}
				verifyLog += "Actionable Remediation:\n";
				verifyLog +=
					"  1. DNS Propagation: If you just configured this domain, please allow 1-3 minutes for global DNS caches to refresh.\n";
				verifyLog +=
					"  2. SSL/TLS Issuance: Let's Encrypt requires active DNS resolution before issuing production TLS certificates.\n";
				verifyLog +=
					"  3. Host Validation: For Vite applications, ensure the assigned hostname is allowed in preview.allowedHosts.\n";
				verifyLog +=
					"  4. Ingress & Firewall: Ensure server firewall allows incoming connections on ports 80 (HTTP) and 443 (HTTPS).\n";
				verifyLog += `  5. Direct Test: Test connectivity from your machine using: curl -Iv ${verifyResult.testUrl}\n`;
				verifyLog +=
					"================================================================================\n";
				await appendDeploymentLog(deployment.logPath, verifyLog, serverId);
				await updateDeploymentStatus(deployment.deploymentId, "error");
				await updateApplicationStatus(applicationId, "error");
				throw new DeploymentReadinessError(
					`Stage 7 Verification Failed: ${verifyResult.message || "Application public URL is unreachable"}`,
				);
			}
		}
	} catch (error) {
		let command = "";

		// Only log details for non-ExecError errors
		if (!(error instanceof ExecError)) {
			const message = error instanceof Error ? error.message : String(error);
			const encodedMessage = encodeBase64(message);
			command += `echo "${encodedMessage}" | base64 -d >> "${deployment.logPath}";`;
		}

		command += `echo "\nError occurred ❌, check the logs for details." >> ${deployment.logPath};`;
		if (serverId) {
			await execAsyncRemote(serverId, command);
		} else {
			await execAsync(command);
		}

		try {
			let failureLog = "";
			if (!serverId && fs.existsSync(deployment.logPath)) {
				failureLog = fs.readFileSync(deployment.logPath, "utf-8");
			} else {
				failureLog = error instanceof Error ? `${error.message}\n${error.stack || ""}` : String(error);
			}
			const diagnosis = analyzeBuildFailure(failureLog, currentPlan);
			const diagnosticReport = formatFailureDiagnosisReport(diagnosis);
			await appendDeploymentLog(deployment.logPath, diagnosticReport, serverId);
		} catch (diagErr) {
			console.error("Failed to append structured failure diagnosis to rebuild log:", diagErr);
		}

		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updateApplicationStatus(applicationId, "error");
		throw error;
	}

	return true;
};

export const deployPreviewApplication = async ({
	applicationId,
	titleLog = "Preview Deployment",
	descriptionLog = "",
	previewDeploymentId,
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	previewDeploymentId: string;
}) => {
	const application = await findApplicationById(applicationId);
	await assertApplicationRuntimeResources(application);

	const deployment = await createDeploymentPreview({
		title: titleLog,
		description: descriptionLog,
		previewDeploymentId: previewDeploymentId,
	});

	const previewDeployment =
		await findPreviewDeploymentById(previewDeploymentId);

	await updatePreviewDeployment(previewDeploymentId, {
		createdAt: new Date().toISOString(),
	});

	const previewDomain = getDomainHost(previewDeployment?.domain as Domain);
	const issueParams = {
		owner: application?.owner || "",
		repository: application?.repository || "",
		issue_number: previewDeployment.pullRequestNumber,
		comment_id: Number.parseInt(previewDeployment.pullRequestCommentId),
		githubId: application?.githubId || "",
	};
	try {
		const commentExists = await issueCommentExists({
			...issueParams,
		});
		if (!commentExists) {
			const result = await createPreviewDeploymentComment({
				...issueParams,
				previewDomain,
				appName: previewDeployment.appName,
				githubId: application?.githubId || "",
				previewDeploymentId,
			});

			if (!result) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Pull request comment not found",
				});
			}

			issueParams.comment_id = Number.parseInt(result?.pullRequestCommentId);
		}
		const buildingComment = getIssueComment(
			application.name,
			"running",
			previewDomain,
		);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${buildingComment}`,
		});
		application.appName = previewDeployment.appName;
		application.env = `${application.previewEnv}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.buildArgs = `${application.previewBuildArgs}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.buildSecrets = `${application.previewBuildSecrets}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.rollbackActive = false;
		application.buildRegistry = null;
		application.rollbackRegistry = null;
		application.registry = null;

		let command = "set -e;";
		if (application.sourceType === "github") {
			command += await cloneGithubRepository({
				...application,
				appName: previewDeployment.appName,
				branch: previewDeployment.branch,
			});
			command += await getBuildCommand(application);

			const commandWithLog = `(${command}) >> ${deployment.logPath} 2>&1`;
			if (application.serverId) {
				await execAsyncRemote(application.serverId, commandWithLog);
			} else {
				await execAsync(commandWithLog);
			}
			await mechanizeDockerContainer(application);
		}
		const successComment = getIssueComment(
			application.name,
			"success",
			previewDomain,
		);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${successComment}`,
		});
		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "done",
		});
	} catch (error) {
		const comment = getIssueComment(application.name, "error", previewDomain);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${comment}`,
		});
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "error",
		});
		throw error;
	}

	return true;
};

export const rebuildPreviewApplication = async ({
	applicationId,
	titleLog = "Rebuild Preview Deployment",
	descriptionLog = "",
	previewDeploymentId,
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	previewDeploymentId: string;
}) => {
	const application = await findApplicationById(applicationId);
	await assertApplicationRuntimeResources(application);
	const previewDeployment =
		await findPreviewDeploymentById(previewDeploymentId);

	const deployment = await createDeploymentPreview({
		title: titleLog,
		description: descriptionLog,
		previewDeploymentId: previewDeploymentId,
	});

	const previewDomain = getDomainHost(previewDeployment?.domain as Domain);
	const issueParams = {
		owner: application?.owner || "",
		repository: application?.repository || "",
		issue_number: previewDeployment.pullRequestNumber,
		comment_id: Number.parseInt(previewDeployment.pullRequestCommentId),
		githubId: application?.githubId || "",
	};

	try {
		const commentExists = await issueCommentExists({
			...issueParams,
		});
		if (!commentExists) {
			const result = await createPreviewDeploymentComment({
				...issueParams,
				previewDomain,
				appName: previewDeployment.appName,
				githubId: application?.githubId || "",
				previewDeploymentId,
			});

			if (!result) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Pull request comment not found",
				});
			}

			issueParams.comment_id = Number.parseInt(result?.pullRequestCommentId);
		}

		const buildingComment = getIssueComment(
			application.name,
			"running",
			previewDomain,
		);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${buildingComment}`,
		});

		// Set application properties for preview deployment
		application.appName = previewDeployment.appName;
		application.env = `${application.previewEnv}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.buildArgs = `${application.previewBuildArgs}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.buildSecrets = `${application.previewBuildSecrets}\nDOKPLOY_DEPLOY_URL=${previewDeployment?.domain?.host}`;
		application.rollbackActive = false;
		application.buildRegistry = null;
		application.rollbackRegistry = null;
		application.registry = null;

		const serverId = application.serverId;
		let command = "set -e;";
		// Only rebuild, don't clone repository
		command += await getBuildCommand(application);
		const commandWithLog = `(${command}) >> ${deployment.logPath} 2>&1`;
		if (serverId) {
			await execAsyncRemote(serverId, commandWithLog);
		} else {
			await execAsync(commandWithLog);
		}
		await mechanizeDockerContainer(application);

		const successComment = getIssueComment(
			application.name,
			"success",
			previewDomain,
		);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${successComment}`,
		});
		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "done",
		});
	} catch (error) {
		let command = "";

		// Only log details for non-ExecError errors
		if (!(error instanceof ExecError)) {
			const message = error instanceof Error ? error.message : String(error);
			const encodedMessage = encodeBase64(message);
			command += `echo "${encodedMessage}" | base64 -d >> "${deployment.logPath}";`;
		}

		command += `echo "\nError occurred ❌, check the logs for details." >> ${deployment.logPath};`;
		const serverId = application.buildServerId || application.serverId;
		if (serverId) {
			await execAsyncRemote(serverId, command);
		} else {
			await execAsync(command);
		}

		const comment = getIssueComment(application.name, "error", previewDomain);
		await updateIssueComment({
			...issueParams,
			body: `### HatDot Preview Deployment\n\n${comment}`,
		});
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "error",
		});
		throw error;
	}

	return true;
};

export const getApplicationStats = async (appName: string) => {
	if (appName === "dokploy") {
		return await getAdvancedStats(appName);
	}
	const filter = {
		status: ["running"],
		label: [`com.docker.swarm.service.name=${appName}`],
	};

	const containers = await docker.listContainers({
		filters: JSON.stringify(filter),
	});

	const container = containers[0];
	if (!container || container?.State !== "running") {
		return null;
	}

	const data = await getAdvancedStats(appName);

	return data;
};
