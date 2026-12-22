import { assertIntegrationAvailable } from "@dokploy/server/services/integration-settings";
import {
	checkDeploymentReadiness,
	clearOldDeployments,
	createApplication,
	createDomain,
	deleteAllMiddlewares,
	findApplicationById,
	findEnvironmentById,
	findPreviewDeploymentsByApplicationId,
	findProjectById,
	findServiceByAppName,
	formatBytes,
	generateTraefikMeDomain,
	getAccessibleServerIds,
	getApplicationStats,
	getBuilderAnalytics,
	getContainerLogs,
	getWebServerSettings,
	inspectApplication,
	IS_CLOUD,
	mechanizeDockerContainer,
	readConfig,
	readRemoteConfig,
	removeDeployments,
	removeDirectoryCode,
	removeMonitoringDirectory,
	removePreviewDeployment,
	removeService,
	removeTraefikConfig,
	resolveGeneratedApplicationDomain,
	runPreflightCheck,
	startService,
	startServiceRemote,
	stopService,
	stopServiceRemote,
	unzipDrop,
	updateApplication,
	updateApplicationStatus,
	updateDeploymentStatus,
	verifyApplicationLiveUrl,
	writeConfig,
	writeConfigRemote,
	execAsync,
	execAsyncRemote,
} from "@dokploy/server";
import path from "node:path";
import fsPromises from "node:fs/promises";
import { paths } from "@dokploy/server/constants";
import { getCreateFileCommand } from "@dokploy/server/utils/docker/utils";
import { quote } from "shell-quote";
import { db } from "@dokploy/server/db";
import { ArchiveValidationError } from "@dokploy/server/utils/builders/archive-validation";
import { canEditDeployGitSource } from "@dokploy/server/services/git-provider";
import {
	addNewService,
	checkServiceAccess,
	checkServicePermissionAndAccess,
	findMemberByUserId,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
	createTRPCRouter,
	platformAdminProcedure,
	protectedProcedure,
	withPermission,
} from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import {
	PlanEntitlementService,
	assertEntitlement,
} from "@dokploy/server/services/plan-entitlement";
import {
	apiCreateApplication,
	apiDeployApplication,
	apiFindMonitoringStats,
	apiFindOneApplication,
	apiRedeployApplication,
	apiReloadApplication,
	apiSaveBitbucketProvider,
	apiSaveBuildType,
	apiSaveDockerProvider,
	apiSaveEnvironmentVariables,
	apiSaveGiteaProvider,
	apiSaveGithubProvider,
	apiSaveGitlabProvider,
	apiSaveGitProvider,
	apiUpdateApplication,
	applications,
	environments,
	projects,
} from "@/server/db/schema";
import type { DeploymentJob } from "@/server/queues/queue-types";
import {
	cleanQueuesByApplication,
	killDockerBuild,
	myQueue,
} from "@/server/queues/queueSetup";
import { cancelDeployment, deploy } from "@/server/utils/deploy";

export const applicationRouter = createTRPCRouter({
	create: protectedProcedure
		.input(apiCreateApplication)
		.mutation(async ({ input, ctx }) => {
			if (process.env.HATDOT_ENABLE_INSTANT_APPS !== "true") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message:
						"Instant application hosting is disabled. Please use VPS Hosting, Domains, or Web Hosting packages.",
				});
			}
			try {
				const environment = await findEnvironmentById(input.environmentId);
				const project = await findProjectById(environment.projectId);

				await checkServiceAccess(ctx, project.projectId, "create");

				return await PlanEntitlementService.withAtomicQuotaLock(
					ctx.session.activeOrganizationId,
					async (tx) => {
						// Plan entitlement — enforce application quota
						await assertEntitlement(
							PlanEntitlementService.checkCanCreateApplication(
								ctx.session.activeOrganizationId,
								tx,
							),
						);

						const webServerSettings = await getWebServerSettings();
						if (
							(IS_CLOUD || webServerSettings?.remoteServersOnly) &&
							!input.serverId
						) {
							throw new TRPCError({
								code: "UNAUTHORIZED",
								message:
									"You need to use a server to create an application",
							});
						}

						if (
							project.organizationId !==
							ctx.session.activeOrganizationId
						) {
							throw new TRPCError({
								code: "UNAUTHORIZED",
								message:
									"You are not authorized to access this project",
							});
						}

						if (input.serverId) {
							const accessibleIds = await getAccessibleServerIds(
								ctx.session,
							);
							if (!accessibleIds.has(input.serverId)) {
								throw new TRPCError({
									code: "UNAUTHORIZED",
									message:
										"You are not authorized to access this server",
								});
							}
						}

						const newApplication = await createApplication(input, tx);

						// Automatically provision a default stable application URL so the customer can access it immediately
						try {
							const { host, supportsHttps } =
								await resolveGeneratedApplicationDomain(
									newApplication.appName,
									newApplication.serverId || undefined,
								);
							if (host) {
								let port = 3000;
								if (newApplication.buildType === "static") {
									port = 80;
								}
								await createDomain(
									{
										applicationId: newApplication.applicationId,
										domainType: "application",
										host,
										https: supportsHttps,
										certificateType: supportsHttps ? "letsencrypt" : "none",
										port,
										path: "/",
									},
									tx,
								);
							}
						} catch (domainErr) {
							console.error(
								"Failed to auto-provision initial application domain:",
								domainErr,
							);
						}

						await addNewService(ctx, newApplication.applicationId);
						await audit(ctx, {
							action: "create",
							resourceType: "service",
							resourceId: newApplication.applicationId,
							resourceName: newApplication.appName,
						});
						return newApplication;
					},
				);
			} catch (error: unknown) {
				console.log("error", error);
				if (error instanceof TRPCError) {
					throw error;
				}
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Error creating the application",
					cause: error,
				});
			}
		}),

	deployNginxQuickstart: protectedProcedure
		.input(
			z.object({
				environmentId: z.string().min(1),
				serverId: z.string().min(1).optional(),
				buildType: z.enum(["nixpacks", "static", "dockerfile"]).optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const environment = await findEnvironmentById(input.environmentId);
			const project = await findProjectById(environment.projectId);

			await checkServiceAccess(ctx, project.projectId, "create");

			// Plan entitlement — check active subscription and application quota
			await assertEntitlement(
				PlanEntitlementService.checkSubscriptionActive(
					ctx.session.activeOrganizationId,
				),
			);
			await assertEntitlement(
				PlanEntitlementService.checkCanCreateApplication(
					ctx.session.activeOrganizationId,
				),
			);

			if (project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to access this project",
				});
			}

			const accessibleIds = await getAccessibleServerIds(ctx.session);
			let effectiveServerId = input.serverId;

			if (IS_CLOUD && !effectiveServerId) {
				if (accessibleIds.size > 0) {
					effectiveServerId = Array.from(accessibleIds)[0];
				} else {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "No active server available to deploy the application",
					});
				}
			}

			if (effectiveServerId && !accessibleIds.has(effectiveServerId)) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to access this server",
				});
			}

			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
			const builderEntitlements =
				await PlanEntitlementService.getBuilderEntitlements(
					ctx.session.activeOrganizationId,
					isPlatformAdmin,
				);
			const allowed = builderEntitlements.allowedBuildTypes;

			// Intelligent runtime builder selection based on active plan entitlements:
			// 1. If user explicitly requested nixpacks and nixpacks is allowed -> Nixpacks
			// 2. If user explicitly requested static and static is allowed -> Static
			// 3. If plan supports nixpacks and NOT dockerfile -> Nixpacks (zero-config dynamic app)
			// 4. If plan is static-only (e.g. Free plan) -> Static (zero-build pre-packaged website)
			// 5. Default fallback -> Nixpacks if allowed, otherwise Static
			let selectedBuildType: "nixpacks" | "static" = "static";
			if (input.buildType === "nixpacks" && allowed.nixpacks) {
				selectedBuildType = "nixpacks";
			} else if (input.buildType === "static" && allowed.static) {
				selectedBuildType = "static";
			} else if (allowed.nixpacks && !allowed.dockerfile) {
				selectedBuildType = "nixpacks";
			} else if (!allowed.nixpacks && allowed.static) {
				selectedBuildType = "static";
			} else {
				selectedBuildType = allowed.nixpacks ? "nixpacks" : "static";
			}

			const suffix = nanoid(6).toLowerCase();
			const appName = `${selectedBuildType === "nixpacks" ? "dynamic-app" : "static-app"}-${suffix}`;
			const appTitle =
				selectedBuildType === "nixpacks"
					? "Sample Dynamic App"
					: "Sample Static Website";
			const appDesc =
				selectedBuildType === "nixpacks"
					? "Pre-configured Node.js web application deployed with the Universal Nixpacks Engine"
					: "Pre-configured static website deployed by onboarding wizard";
			const targetPort = selectedBuildType === "nixpacks" ? 3000 : 80;

			// Sample Node.js application for Nixpacks
			const samplePackageJson = JSON.stringify(
				{
					name: "hatdot-quickstart-app",
					version: "1.0.0",
					description: "HatDot Dynamic Application",
					main: "index.js",
					scripts: {
						start: "node index.js",
					},
					engines: {
						node: ">=18",
					},
				},
				null,
				2,
			);

			const sampleNodeIndex = `const http = require("http");

const port = process.env.PORT || 3000;
const host = "0.0.0.0";

const html = \`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to HatDot Cloud</title>
  <style>
    :root {
      --bg: #090d16;
      --card: #111827;
      --border: #1f2937;
      --text: #f9fafb;
      --muted: #9ca3af;
      --accent: #f59e0b;
      --cyan: #06b6d4;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      padding: 2rem;
      text-align: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.35rem 0.85rem;
      border-radius: 9999px;
      font-size: 0.8rem;
      font-weight: 600;
      background: rgba(6, 182, 212, 0.1);
      border: 1px solid rgba(6, 182, 212, 0.3);
      color: var(--cyan);
      margin-bottom: 1.5rem;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--cyan);
      box-shadow: 0 0 10px var(--cyan);
    }
    h1 {
      font-size: 2.75rem;
      font-weight: 800;
      letter-spacing: -0.03em;
      margin-bottom: 1rem;
      line-height: 1.2;
    }
    h1 span { color: var(--accent); }
    p.sub {
      font-size: 1.15rem;
      color: var(--muted);
      max-width: 580px;
      margin: 0 auto 2.5rem;
      line-height: 1.6;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 1.25rem;
      max-width: 760px;
      width: 100%;
      margin-bottom: 2.5rem;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 1rem;
      padding: 1.5rem;
      text-align: left;
    }
    .card h3 {
      font-size: 1rem;
      font-weight: 700;
      margin-bottom: 0.5rem;
      color: #fff;
    }
    .card p {
      font-size: 0.85rem;
      color: var(--muted);
      line-height: 1.5;
    }
    footer { font-size: 0.85rem; color: var(--muted); }
  </style>
</head>
<body>
  <div class="badge">
    <span class="dot"></span>
    Universal Dynamic Engine (Nixpacks) Active
  </div>
  <h1>Your Dynamic App is <span>Live</span></h1>
  <p class="sub">
    Provisioned using the HatDot Universal Nixpacks Engine. Automatically detected Node.js runtime and connected to global edge routing.
  </p>
  <div class="grid">
    <div class="card">
      <h3>🚀 Dynamic Runtime</h3>
      <p>Powered by Node.js with automated lifecycle controls and health checks.</p>
    </div>
    <div class="card">
      <h3>🔒 Edge SSL Active</h3>
      <p>Enterprise SSL certificate automatically issued with zero configuration.</p>
    </div>
    <div class="card">
      <h3>⚡ Code-to-Cloud</h3>
      <p>Push from Git anytime — Nixpacks automatically detects dependencies and builds.</p>
    </div>
  </div>
  <footer>Powered by HatDot Cloud</footer>
</body>
</html>\`;

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "healthy", uptime: process.uptime() }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(port, host, () => {
  console.log(\`[HatDot] Server listening on http://\${host}:\${port}\`);
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
`;

			// Sample Static Website code for Static plans
			const sampleHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to HatDot Cloud</title>
  <style>
    :root {
      --bg: #090d16;
      --card: #111827;
      --border: #1f2937;
      --text: #f9fafb;
      --muted: #9ca3af;
      --accent: #f59e0b;
      --emerald: #10b981;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      padding: 2rem;
      text-align: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.35rem 0.85rem;
      border-radius: 9999px;
      font-size: 0.8rem;
      font-weight: 600;
      background: rgba(16, 185, 129, 0.1);
      border: 1px solid rgba(16, 185, 129, 0.3);
      color: var(--emerald);
      margin-bottom: 1.5rem;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
    }
    h1 {
      font-size: 2.75rem;
      font-weight: 800;
      letter-spacing: -0.03em;
      margin-bottom: 1rem;
      line-height: 1.2;
    }
    h1 span {
      color: var(--accent);
    }
    p.sub {
      font-size: 1.15rem;
      color: var(--muted);
      max-width: 580px;
      margin: 0 auto 2.5rem;
      line-height: 1.6;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 1.25rem;
      max-width: 760px;
      width: 100%;
      margin-bottom: 2.5rem;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 1rem;
      padding: 1.5rem;
      text-align: left;
    }
    .card h3 {
      font-size: 1rem;
      font-weight: 700;
      margin-bottom: 0.5rem;
      color: #fff;
    }
    .card p {
      font-size: 0.85rem;
      color: var(--muted);
      line-height: 1.5;
    }
    footer {
      font-size: 0.85rem;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <div class="badge">
    <span class="dot"></span>
    Live on HatDot Edge Network
  </div>
  <h1>Your Website is <span>Live</span></h1>
  <p class="sub">
    Congratulations! Your static application has been provisioned and deployed with automated SSL and global edge routing.
  </p>
  <div class="grid">
    <div class="card">
      <h3>⚡ Lightning Fast</h3>
      <p>Optimized static delivery with zero runtime overhead and instant edge caching.</p>
    </div>
    <div class="card">
      <h3>🔒 Edge Security</h3>
      <p>Automated SSL certificate issued with 256-bit encryption and DDoS defense.</p>
    </div>
    <div class="card">
      <h3>🚀 Ready to Build</h3>
      <p>Update code via Git, Zip upload, or deploy custom static frameworks anytime.</p>
    </div>
  </div>
  <footer>
    Powered by HatDot Cloud
  </footer>
</body>
</html>`;

			const sampleNginxConfig = `worker_processes auto;
events { worker_connections 1024; }
http {
  include mime.types;
  default_type application/octet-stream;
  sendfile on;
  keepalive_timeout 65;
  gzip on;
  gzip_types text/plain text/css application/json application/javascript text/xml application/xml;
  server {
    listen 80;
    server_name localhost;
    root /usr/share/nginx/html;
    index index.html index.htm;
    location / {
      try_files $uri $uri/ /index.html;
    }
  }
}`;

			const sampleDockerfile = `FROM nginx:alpine
WORKDIR /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/nginx.conf
COPY . .
CMD ["nginx", "-g", "daemon off;"]`;

			const newApplication = await createApplication({
				name: appTitle,
				appName,
				description: appDesc,
				environmentId: input.environmentId,
				serverId: effectiveServerId,
				sourceType: "drop",
			});

			await addNewService(ctx, newApplication.applicationId);

			await updateApplication(newApplication.applicationId, {
				sourceType: "drop",
				buildType: selectedBuildType,
				applicationStatus: "idle",
			});

			// Write pre-configured sample codes into the application code directory matching the builder
			const { APPLICATIONS_PATH } = paths(!!effectiveServerId);
			const codeDirectory = path.join(
				APPLICATIONS_PATH,
				newApplication.appName,
				"code",
			);

			if (selectedBuildType === "nixpacks") {
				if (effectiveServerId) {
					const cmd = [
						getCreateFileCommand(codeDirectory, "package.json", samplePackageJson),
						getCreateFileCommand(codeDirectory, "index.js", sampleNodeIndex),
					].join("\n");
					await execAsyncRemote(effectiveServerId, cmd);
				} else {
					await fsPromises.mkdir(codeDirectory, { recursive: true });
					await Promise.all([
						fsPromises.writeFile(
							path.join(codeDirectory, "package.json"),
							samplePackageJson,
							"utf-8",
						),
						fsPromises.writeFile(
							path.join(codeDirectory, "index.js"),
							sampleNodeIndex,
							"utf-8",
						),
					]);
				}
			} else {
				if (effectiveServerId) {
					const cmd = [
						getCreateFileCommand(codeDirectory, "index.html", sampleHtml),
						getCreateFileCommand(codeDirectory, "nginx.conf", sampleNginxConfig),
						getCreateFileCommand(codeDirectory, "Dockerfile", sampleDockerfile),
					].join("\n");
					await execAsyncRemote(effectiveServerId, cmd);
				} else {
					await fsPromises.mkdir(codeDirectory, { recursive: true });
					await Promise.all([
						fsPromises.writeFile(
							path.join(codeDirectory, "index.html"),
							sampleHtml,
							"utf-8",
						),
						fsPromises.writeFile(
							path.join(codeDirectory, "nginx.conf"),
							sampleNginxConfig,
							"utf-8",
						),
						fsPromises.writeFile(
							path.join(codeDirectory, "Dockerfile"),
							sampleDockerfile,
							"utf-8",
						),
					]);
				}
			}

			const { host, supportsHttps } =
				await resolveGeneratedApplicationDomain(
					newApplication.appName,
					effectiveServerId ?? undefined,
				);

			const domain = await createDomain({
				host,
				port: targetPort,
				https: supportsHttps,
				certificateType: supportsHttps ? "letsencrypt" : "none",
				applicationId: newApplication.applicationId,
				domainType: "application",
			});

			await audit(ctx, {
				action: "create",
				resourceType: "service",
				resourceId: newApplication.applicationId,
				resourceName: newApplication.appName,
			});

			const jobData: DeploymentJob = {
				applicationId: newApplication.applicationId,
				organizationId: ctx.session.activeOrganizationId,
				projectId: (newApplication as any).environment?.projectId,
				titleLog:
					selectedBuildType === "nixpacks"
						? "Onboarding dynamic app deployment"
						: "Onboarding static website deployment",
				descriptionLog: "",
				type: "deploy",
				applicationType: "application",
				server: !!effectiveServerId,
				serverId: effectiveServerId ?? undefined,
			};

			if (IS_CLOUD && effectiveServerId) {
				deploy(jobData).catch((error) => {
					console.error("Background deployment failed:", error);
				});
			} else {
				await myQueue.add(
					"deployments",
					{ ...jobData },
					{ removeOnComplete: true, removeOnFail: true },
				);
			}

			await audit(ctx, {
				action: "deploy",
				resourceType: "application",
				resourceId: newApplication.applicationId,
				resourceName: newApplication.appName,
			});

			return {
				applicationId: newApplication.applicationId,
				domainUrl: `http://${domain.host}`,
			};
		}),

	one: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			const application = await findApplicationById(input.applicationId);
			if (
				application.environment.project.organizationId !==
				ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to access this application",
				});
			}

			let hasGitProviderAccess = true;
			let unauthorizedProvider: string | null = null;

			const getGitProviderId = () => {
				switch (application.sourceType) {
					case "github":
						return application.github?.gitProviderId;
					case "gitlab":
						return application.gitlab?.gitProviderId;
					case "bitbucket":
						return application.bitbucket?.gitProviderId;
					case "gitea":
						return application.gitea?.gitProviderId;
					default:
						return null;
				}
			};

			const gitProviderId = getGitProviderId();

			if (gitProviderId) {
				const canEdit = await canEditDeployGitSource(
					gitProviderId,
					ctx.session,
				);
				if (!canEdit) {
					hasGitProviderAccess = false;
					unauthorizedProvider = application.sourceType;
				}
			}

			return {
				...application,
				security: application.security?.map((sec) => ({
					...sec,
					password: "••••••••",
				})),
				hasGitProviderAccess,
				unauthorizedProvider,
			};
		}),

	reload: protectedProcedure
		.input(apiReloadApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const application = await findApplicationById(input.applicationId);
			await PlanEntitlementService.assertRuntimeResources(
				ctx.session.activeOrganizationId,
				application,
			);

			try {
				await updateApplicationStatus(input.applicationId, "idle");
				await mechanizeDockerContainer(application);
				await updateApplicationStatus(input.applicationId, "done");
				await audit(ctx, {
					action: "reload",
					resourceType: "application",
					resourceId: application.applicationId,
					resourceName: application.appName,
				});
				return true;
			} catch (error) {
				await updateApplicationStatus(input.applicationId, "error");
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "Error reloading application",
					cause: error,
				});
			}
		}),

	delete: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "delete");
			const application = await findApplicationById(input.applicationId);

			if (
				application.environment.project.organizationId !==
				ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to delete this application",
				});
			}

			const previewDeploymentsList =
				await findPreviewDeploymentsByApplicationId(input.applicationId);

			for (const previewDeployment of previewDeploymentsList) {
				try {
					await removePreviewDeployment(previewDeployment.previewDeploymentId);
				} catch (_) { }
			}

			const result = await db
				.delete(applications)
				.where(eq(applications.applicationId, input.applicationId))
				.returning();

			if (!IS_CLOUD) {
				await cleanQueuesByApplication(input.applicationId);
			}

			const cleanupOperations = [
				async () => await deleteAllMiddlewares(application),
				async () => await removeDeployments(application),
				async () =>
					await removeDirectoryCode(application.appName, application.serverId),
				async () =>
					await removeMonitoringDirectory(
						application.appName,
						application.serverId,
					),
				async () =>
					await removeTraefikConfig(application.appName, application.serverId),
				async () =>
					await removeService(application?.appName, application.serverId),
			];

			for (const operation of cleanupOperations) {
				try {
					await operation();
				} catch (_) { }
			}

			await audit(ctx, {
				action: "delete",
				resourceType: "service",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return application;
		}),

	stop: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const service = await findApplicationById(input.applicationId);
			if (service.serverId) {
				await stopServiceRemote(service.serverId, service.appName);
			} else {
				await stopService(service.appName);
			}
			await updateApplicationStatus(input.applicationId, "idle");
			await audit(ctx, {
				action: "stop",
				resourceType: "application",
				resourceId: service.applicationId,
				resourceName: service.appName,
			});
			return service;
		}),

	start: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const service = await findApplicationById(input.applicationId);
			await PlanEntitlementService.assertRuntimeResources(
				ctx.session.activeOrganizationId,
				service,
			);
			if (service.serverId) {
				await startServiceRemote(service.serverId, service.appName);
			} else {
				await startService(service.appName);
			}
			await updateApplicationStatus(input.applicationId, "done");
			await audit(ctx, {
				action: "start",
				resourceType: "application",
				resourceId: service.applicationId,
				resourceName: service.appName,
			});
			return service;
		}),

	redeploy: protectedProcedure
		.input(apiRedeployApplication)
		.mutation(async ({ input, ctx }) => {
			if (process.env.HATDOT_ENABLE_INSTANT_APPS !== "true") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message:
						"Instant application hosting is disabled. Please use VPS Hosting, Domains, or Web Hosting packages.",
				});
			}
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const application = await findApplicationById(input.applicationId);
			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
			if (!isPlatformAdmin) {
				await assertEntitlement(
					PlanEntitlementService.checkBuildType(
						ctx.session.activeOrganizationId,
						application.buildType,
						false,
					),
				);
			}
			await PlanEntitlementService.assertRuntimeResources(
				ctx.session.activeOrganizationId,
				application,
			);
			const jobData: DeploymentJob = {
				applicationId: input.applicationId,
				organizationId: ctx.session.activeOrganizationId || application.environment?.project?.organizationId,
				projectId: application.environment?.projectId,
				titleLog: input.title || "Rebuild deployment",
				descriptionLog: input.description || "",
				type: "redeploy",
				applicationType: "application",
				server: !!application.serverId,
				serverId: application.serverId ?? undefined,
			};

			if (IS_CLOUD && application.serverId) {
				deploy(jobData).catch((error) => {
					console.error("Background deployment failed:", error);
				});
				await audit(ctx, {
					action: "rebuild",
					resourceType: "application",
					resourceId: application.applicationId,
					resourceName: application.appName,
				});
				return true;
			}
			await myQueue.add(
				"deployments",
				{ ...jobData },
				{
					removeOnComplete: true,
					removeOnFail: true,
				},
			);
			await audit(ctx, {
				action: "rebuild",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
		}),
	saveEnvironment: protectedProcedure
		.input(apiSaveEnvironmentVariables)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				envVars: ["write"],
			});
			await updateApplication(input.applicationId, {
				env: input.env,
				buildArgs: input.buildArgs,
				buildSecrets: input.buildSecrets,
				createEnvFile: input.createEnvFile,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	getBuilderEntitlements: protectedProcedure.query(async ({ ctx }) => {
		const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
		return await PlanEntitlementService.getBuilderEntitlements(
			ctx.session.activeOrganizationId,
			isPlatformAdmin,
		);
	}),
	saveBuildType: protectedProcedure
		.input(apiSaveBuildType)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
			if (!isPlatformAdmin) {
				await assertEntitlement(
					PlanEntitlementService.checkBuildType(
						ctx.session.activeOrganizationId,
						input.buildType,
						false,
					),
				);
			}
			await updateApplication(input.applicationId, {
				buildType: input.buildType,
				dockerfile: input.dockerfile,
				publishDirectory: input.publishDirectory,
				dockerContextPath: input.dockerContextPath,
				dockerBuildStage: input.dockerBuildStage,
				herokuVersion: input.herokuVersion,
				isStaticSpa: input.isStaticSpa,
				railpackVersion: input.railpackVersion,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveGithubProvider: protectedProcedure
		.input(apiSaveGithubProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("github");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				repository: input.repository,
				branch: input.branch,
				sourceType: "github",
				owner: input.owner,
				buildPath: input.buildPath,
				applicationStatus: "idle",
				githubId: input.githubId,
				watchPaths: input.watchPaths,
				triggerType: input.triggerType,
				enableSubmodules: input.enableSubmodules,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveGitlabProvider: protectedProcedure
		.input(apiSaveGitlabProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("gitlab");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				gitlabRepository: input.gitlabRepository,
				gitlabOwner: input.gitlabOwner,
				gitlabBranch: input.gitlabBranch,
				gitlabBuildPath: input.gitlabBuildPath,
				sourceType: "gitlab",
				applicationStatus: "idle",
				gitlabId: input.gitlabId,
				gitlabProjectId: input.gitlabProjectId,
				gitlabPathNamespace: input.gitlabPathNamespace,
				watchPaths: input.watchPaths,
				enableSubmodules: input.enableSubmodules,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveBitbucketProvider: protectedProcedure
		.input(apiSaveBitbucketProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("bitbucket");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				bitbucketRepository: input.bitbucketRepository,
				bitbucketRepositorySlug: input.bitbucketRepositorySlug,
				bitbucketOwner: input.bitbucketOwner,
				bitbucketBranch: input.bitbucketBranch,
				bitbucketBuildPath: input.bitbucketBuildPath,
				sourceType: "bitbucket",
				applicationStatus: "idle",
				bitbucketId: input.bitbucketId,
				watchPaths: input.watchPaths,
				enableSubmodules: input.enableSubmodules,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveGiteaProvider: protectedProcedure
		.input(apiSaveGiteaProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("gitea");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				giteaRepository: input.giteaRepository,
				giteaOwner: input.giteaOwner,
				giteaBranch: input.giteaBranch,
				giteaBuildPath: input.giteaBuildPath,
				sourceType: "gitea",
				applicationStatus: "idle",
				giteaId: input.giteaId,
				watchPaths: input.watchPaths,
				enableSubmodules: input.enableSubmodules,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveDockerProvider: protectedProcedure
		.input(apiSaveDockerProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("docker");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
			if (!isPlatformAdmin) {
				await assertEntitlement(
					PlanEntitlementService.checkBuildType(
						ctx.session.activeOrganizationId,
						"dockerfile",
						false,
					),
				);
			}
			await updateApplication(input.applicationId, {
				dockerImage: input.dockerImage,
				username: input.username,
				password: input.password,
				sourceType: "docker",
				applicationStatus: "idle",
				registryUrl: input.registryUrl,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	saveGitProvider: protectedProcedure
		.input(apiSaveGitProvider)
		.mutation(async ({ input, ctx }) => {
			await assertIntegrationAvailable("git");
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				customGitBranch: input.customGitBranch,
				customGitBuildPath: input.customGitBuildPath,
				customGitUrl: input.customGitUrl,
				customGitSSHKeyId: input.customGitSSHKeyId,
				sourceType: "git",
				applicationStatus: "idle",
				watchPaths: input.watchPaths,
				enableSubmodules: input.enableSubmodules,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	disconnectGitProvider: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				repository: null,
				branch: null,
				owner: null,
				buildPath: "/",
				githubId: null,
				triggerType: "push",

				gitlabRepository: null,
				gitlabOwner: null,
				gitlabBranch: null,
				gitlabBuildPath: null,
				gitlabId: null,
				gitlabProjectId: null,
				gitlabPathNamespace: null,

				bitbucketRepository: null,
				bitbucketOwner: null,
				bitbucketBranch: null,
				bitbucketBuildPath: null,
				bitbucketId: null,

				giteaRepository: null,
				giteaOwner: null,
				giteaBranch: null,
				giteaBuildPath: null,
				giteaId: null,

				customGitBranch: null,
				customGitBuildPath: null,
				customGitUrl: null,
				customGitSSHKeyId: null,

				sourceType: "github", // Reset to default
				applicationStatus: "idle",
				watchPaths: null,
				enableSubmodules: false,
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	markRunning: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			await updateApplicationStatus(input.applicationId, "running");
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "deploy",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
		}),
	update: protectedProcedure
		.input(apiUpdateApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});

			if (input.buildServerId) {
				const accessibleIds = await getAccessibleServerIds(ctx.session);
				if (!accessibleIds.has(input.buildServerId)) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You are not authorized to access this build server",
					});
				}
			}

			const { applicationId, ...rest } = input;

			const current = await findApplicationById(applicationId);
			if (
				rest.memoryLimit !== undefined ||
				rest.memoryReservation !== undefined ||
				rest.cpuLimit !== undefined ||
				rest.cpuReservation !== undefined
			) {
				await PlanEntitlementService.assertRuntimeResources(
					ctx.session.activeOrganizationId,
					{
						memoryLimit:
							rest.memoryLimit !== undefined
								? rest.memoryLimit
								: current.memoryLimit,
						memoryReservation:
							rest.memoryReservation !== undefined
								? rest.memoryReservation
								: current.memoryReservation,
						cpuLimit:
							rest.cpuLimit !== undefined ? rest.cpuLimit : current.cpuLimit,
						cpuReservation:
							rest.cpuReservation !== undefined
								? rest.cpuReservation
								: current.cpuReservation,
					},
				);
			}

			if (!(ctx.user as any)?.isPlatformAdmin) {
				const forbiddenInfraKeys = [
					"ulimitsSwarm",
					"placementSwarm",
					"modeSwarm",
					"labelsSwarm",
					"networkSwarm",
					"networkIds",
					"detachDokployNetwork",
				];
				for (const key of forbiddenInfraKeys) {
					delete (rest as any)[key];
				}
			}

			const updateApp = await updateApplication(applicationId, {
				...rest,
			});

			if (!updateApp) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Error updating application",
				});
			}
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: updateApp.applicationId,
				resourceName: updateApp.appName,
			});
			return true;
		}),
	refreshToken: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			await updateApplication(input.applicationId, {
				refreshToken: nanoid(),
			});
			const application = await findApplicationById(input.applicationId);
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	deploy: protectedProcedure
		.input(apiDeployApplication)
		.mutation(async ({ input, ctx }) => {
			if (process.env.HATDOT_ENABLE_INSTANT_APPS !== "true") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message:
						"Instant application hosting is disabled. Please use VPS Hosting, Domains, or Web Hosting packages.",
				});
			}
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const application = await findApplicationById(input.applicationId);
			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);
			if (!isPlatformAdmin) {
				await assertEntitlement(
					PlanEntitlementService.checkBuildType(
						ctx.session.activeOrganizationId,
						application.buildType,
						false,
					),
				);
			}
			await PlanEntitlementService.assertRuntimeResources(
				ctx.session.activeOrganizationId,
				application,
			);
			const jobData: DeploymentJob = {
				applicationId: input.applicationId,
				organizationId: ctx.session.activeOrganizationId || application.environment?.project?.organizationId,
				projectId: application.environment?.projectId,
				titleLog: input.title || "Manual deployment",
				descriptionLog: input.description || "",
				type: "deploy",
				applicationType: "application",
				server: !!application.serverId,
				serverId: application.serverId ?? undefined,
			};
			if (IS_CLOUD && application.serverId) {
				deploy(jobData).catch((error) => {
					console.error("Background deployment failed:", error);
				});
				await audit(ctx, {
					action: "deploy",
					resourceType: "application",
					resourceId: application.applicationId,
					resourceName: application.appName,
				});
				return true;
			}
			await myQueue.add(
				"deployments",
				{ ...jobData },
				{
					removeOnComplete: true,
					removeOnFail: true,
				},
			);
			await audit(ctx, {
				action: "deploy",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
		}),

	cleanQueues: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["cancel"],
			});
			await cleanQueuesByApplication(input.applicationId);
		}),
	clearDeployments: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["create"],
			});
			const application = await findApplicationById(input.applicationId);
			await clearOldDeployments(application.appName, application.serverId);
			await audit(ctx, {
				action: "delete",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	killBuild: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["cancel"],
			});
			const application = await findApplicationById(input.applicationId);
			await killDockerBuild("application", application.serverId, application.appName);
			await audit(ctx, {
				action: "stop",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
		}),
	readTraefikConfig: platformAdminProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				traefikFiles: ["read"],
			});
			const application = await findApplicationById(input.applicationId);
			let traefikConfig = null;
			if (application.serverId) {
				traefikConfig = await readRemoteConfig(
					application.serverId,
					application.appName,
				);
			} else {
				traefikConfig = readConfig(application.appName);
			}
			return traefikConfig;
		}),

	dropDeployment: protectedProcedure
		.input(
			zfd.formData({
				applicationId: z.string(),
				zip: zfd.file(),
				dropBuildPath: z.string().optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			if (process.env.HATDOT_ENABLE_INSTANT_APPS !== "true") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message:
						"Instant application hosting is disabled. Please use VPS Hosting, Domains, or Web Hosting packages.",
				});
			}
			await assertIntegrationAvailable("drop");
			const zipFile = input.zip;
			const applicationId = input.applicationId;
			const dropBuildPath = input.dropBuildPath ?? null;

			await checkServicePermissionAndAccess(ctx, applicationId, {
				deployment: ["create"],
			});
			const app = await findApplicationById(applicationId);
			await PlanEntitlementService.assertRuntimeResources(
				ctx.session.activeOrganizationId,
				app,
			);

			try {
				await unzipDrop(zipFile, app);
			} catch (error) {
				if (error instanceof ArchiveValidationError) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: error.message,
					});
				}
				if (error instanceof TRPCError) throw error;
				console.error("Source archive processing failed:", error);
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message:
						"We couldn't process your ZIP file. Please check it and try again.",
				});
			}

			await updateApplication(applicationId, {
				sourceType: "drop",
				dropBuildPath: dropBuildPath || "",
			});
			const jobData: DeploymentJob = {
				applicationId: app.applicationId,
				organizationId: ctx.session.activeOrganizationId || app.environment?.project?.organizationId,
				projectId: app.environment?.projectId,
				titleLog: "Manual deployment",
				descriptionLog: "",
				type: "deploy",
				applicationType: "application",
				server: !!app.serverId,
				serverId: app.serverId ?? undefined,
			};
			if (IS_CLOUD && app.serverId) {
				deploy(jobData).catch((error) => {
					console.error("Background deployment failed:", error);
				});
				return true;
			}

			await myQueue.add(
				"deployments",
				{ ...jobData },
				{
					removeOnComplete: true,
					removeOnFail: true,
				},
			);
			await audit(ctx, {
				action: "deploy",
				resourceType: "application",
				resourceId: app.applicationId,
				resourceName: app.appName,
			});
			return true;
		}),
	updateTraefikConfig: platformAdminProcedure
		.input(z.object({ applicationId: z.string(), traefikConfig: z.string() }))
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				traefikFiles: ["write"],
			});
			const application = await findApplicationById(input.applicationId);
			if (application.serverId) {
				await writeConfigRemote(
					application.serverId,
					application.appName,
					input.traefikConfig,
				);
			} else {
				writeConfig(application.appName, input.traefikConfig);
			}
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: application.applicationId,
				resourceName: application.appName,
			});
			return true;
		}),
	runContainerCommand: protectedProcedure
		.input(
			z.object({
				applicationId: z.string(),
				command: z
					.string()
					.min(1, "Command cannot be empty")
					.max(2048, "Command cannot exceed 2048 characters"),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});
			const application = await findApplicationById(input.applicationId);

			const appOrgId =
				application.environment?.project?.organizationId ||
				(application as any).organizationId;

			if (appOrgId && appOrgId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message:
						"You are not authorized to run commands on this application",
				});
			}

			if (!(ctx.user as any)?.isPlatformAdmin) {
				await assertEntitlement(
					PlanEntitlementService.checkCanUseTerminal(
						ctx.session.activeOrganizationId,
					),
				);
			}

			// Locate running container strictly for this application
			const findContainerCmd = `docker ps -q --filter "status=running" --filter "label=com.docker.swarm.service.name=${application.appName}" | head -n 1`;
			let containerId = "";
			try {
				if (application.serverId) {
					const { stdout } = await execAsyncRemote(
						application.serverId,
						findContainerCmd,
					);
					containerId = stdout.trim();
				} else {
					const { stdout } = await execAsync(findContainerCmd);
					containerId = stdout.trim();
				}
			} catch {
				const fallbackCmd = `docker ps -q --filter "status=running" --filter "name=${application.appName}" | head -n 1`;
				try {
					if (application.serverId) {
						const { stdout } = await execAsyncRemote(
							application.serverId,
							fallbackCmd,
						);
						containerId = stdout.trim();
					} else {
						const { stdout } = await execAsync(fallbackCmd);
						containerId = stdout.trim();
					}
				} catch { }
			}

			if (!containerId || !/^[a-zA-Z0-9_-]+$/.test(containerId)) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message:
						"Application container is not currently running. Please deploy or start the application before running commands.",
				});
			}

			const startTime = Date.now();
			const execInsideCmd = `docker exec -i ${containerId} sh -c ${quote([input.command])}`;

			let stdout = "";
			let stderr = "";
			let exitCode = 0;
			const MAX_OUTPUT_BYTES = 100 * 1024;
			const TIMEOUT_MS = 30000;

			try {
				if (application.serverId) {
					const res = await Promise.race([
						execAsyncRemote(application.serverId, execInsideCmd),
						new Promise<never>((_, reject) =>
							setTimeout(
								() =>
									reject(
										new Error("Command execution timed out (30s limit)"),
									),
								TIMEOUT_MS,
							),
						),
					]);
					stdout = res.stdout || "";
					stderr = res.stderr || "";
				} else {
					const res = await Promise.race([
						execAsync(execInsideCmd),
						new Promise<never>((_, reject) =>
							setTimeout(
								() =>
									reject(
										new Error("Command execution timed out (30s limit)"),
									),
								TIMEOUT_MS,
							),
						),
					]);
					stdout = res.stdout || "";
					stderr = res.stderr || "";
				}
			} catch (error: any) {
				exitCode = error.exitCode ?? error.code ?? 1;
				stdout = error.stdout || "";
				let rawErr = error.stderr || error.message || "Command failed";
				stderr = rawErr
					.replace(
						/Command failed:\s*docker exec (?:-i\s+|-t\s+|-it\s+)?[a-f0-9]{12,64}\s+sh -c\s+(['"]?)([\s\S]*?)\1/gi,
						"",
					)
					.replace(/docker exec (?:-i\s+|-t\s+|-it\s+)?[a-f0-9]{12,64}\s+/gi, "")
					.replace(/Command execution failed:\s*/gi, "")
					.replace(/Command failed:\s*/gi, "")
					.replace(/[a-f0-9]{64}/gi, "")
					.trim();
				if (!stderr && rawErr) {
					stderr = "Command failed with exit code " + exitCode;
				}
			}

			let truncated = false;
			if (stdout.length > MAX_OUTPUT_BYTES) {
				stdout =
					stdout.slice(0, MAX_OUTPUT_BYTES) +
					"\n... [Output truncated - exceeded 100KB limit]";
				truncated = true;
			}
			if (stderr.length > MAX_OUTPUT_BYTES) {
				stderr =
					stderr.slice(0, MAX_OUTPUT_BYTES) +
					"\n... [Error output truncated - exceeded 100KB limit]";
				truncated = true;
			}

			const executionTimeMs = Date.now() - startTime;

			await audit(ctx, {
				action: "run",
				resourceType: "service",
				resourceId: application.applicationId,
				resourceName: application.appName,
				metadata: {
					command: input.command.slice(0, 100),
					exitCode,
					executionTimeMs,
				},
			});

			return {
				stdout,
				stderr,
				exitCode,
				executionTimeMs,
				truncated,
			};
		}),
	readAppMonitoring: withPermission("monitoring", "read")
		.input(apiFindMonitoringStats)
		.query(async ({ input, ctx }) => {
			if (IS_CLOUD) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "Functionality not available in cloud version",
				});
			}

			const isPlatformAdmin = Boolean((ctx.user as any)?.isPlatformAdmin);

			// Special case: host-level monitoring
			if (input.appName === "dokploy") {
				if (!isPlatformAdmin) {
					throw new TRPCError({
						code: "FORBIDDEN",
						message: "Host system monitoring requires platform administrator privileges.",
					});
				}
				const stats = await getApplicationStats(input.appName);
				return {
					stats,
					serviceLimit: null,
					entitlements: {
						hasAdvancedIoMetrics: true,
						hasHistoricalCharts: true,
						maxDataPoints: 300,
						retentionHours: 24,
					},
				};
			}

			// Service lookup and tenant isolation
			const service = await findServiceByAppName(input.appName);
			if (!service) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Service not found",
				});
			}

			if (
				service.organizationId !== ctx.session.activeOrganizationId &&
				!isPlatformAdmin
			) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "You are not authorized to view monitoring for this service",
				});
			}

			await checkServiceAccess(ctx, service.serviceId, "read");

			const entitlements =
				await PlanEntitlementService.getMonitoringEntitlements(
					ctx.session.activeOrganizationId,
					isPlatformAdmin,
				);

			const rawStats = await getApplicationStats(input.appName);

			const memoryLimitBytes = service.memoryLimit
				? Number(service.memoryLimit)
				: null;
			const memoryLimitMb = memoryLimitBytes
				? Math.round(memoryLimitBytes / (1024 * 1024))
				: null;
			const cpuLimitNano = service.cpuLimit ? Number(service.cpuLimit) : null;
			const cpuLimitMillicores = cpuLimitNano
				? Math.round(cpuLimitNano / 1_000_000)
				: null;

			const serviceLimit = {
				memoryLimitBytes,
				memoryLimitMb,
				memoryLimitFormatted: memoryLimitBytes
					? formatBytes(memoryLimitBytes)
					: null,
				cpuLimitMillicores,
				cpuLimitFormatted: cpuLimitMillicores
					? `${(cpuLimitMillicores / 1000).toFixed(2)} CPU`
					: null,
			};

			if (!rawStats) {
				return {
					stats: null,
					serviceLimit,
					entitlements,
				};
			}

			const sanitizedStats = { ...rawStats };

			if (Array.isArray(sanitizedStats.memory)) {
				sanitizedStats.memory = sanitizedStats.memory.map((entry: any) => ({
					...entry,
					value: {
						used: entry?.value?.used ?? 0,
						total: serviceLimit.memoryLimitFormatted ?? null,
					},
				}));
			}

			if (!entitlements.hasAdvancedIoMetrics) {
				sanitizedStats.block = [];
				sanitizedStats.network = [];
			}

			if (!entitlements.hasHistoricalCharts) {
				if (Array.isArray(sanitizedStats.cpu)) {
					sanitizedStats.cpu = sanitizedStats.cpu.slice(-1);
				}
				if (Array.isArray(sanitizedStats.memory)) {
					sanitizedStats.memory = sanitizedStats.memory.slice(-1);
				}
			}

			return {
				stats: sanitizedStats,
				serviceLimit,
				entitlements,
			};
		}),
	move: protectedProcedure
		.input(
			z.object({
				applicationId: z.string(),
				targetEnvironmentId: z.string(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				service: ["create"],
			});

			const updatedApplication = await db
				.update(applications)
				.set({
					environmentId: input.targetEnvironmentId,
				})
				.where(eq(applications.applicationId, input.applicationId))
				.returning()
				.then((res) => res[0]);

			if (!updatedApplication) {
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "Failed to move application",
				});
			}
			await audit(ctx, {
				action: "update",
				resourceType: "application",
				resourceId: updatedApplication.applicationId,
				resourceName: updatedApplication.appName,
			});
			return updatedApplication;
		}),

	cancelDeployment: protectedProcedure
		.input(apiFindOneApplication)
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				deployment: ["cancel"],
			});
			const application = await findApplicationById(input.applicationId);

			if (IS_CLOUD && application.serverId) {
				try {
					await updateApplicationStatus(input.applicationId, "idle");

					if (application.deployments[0]) {
						await updateDeploymentStatus(
							application.deployments[0].deploymentId,
							"done",
						);
					}

					await cancelDeployment({
						applicationId: input.applicationId,
						applicationType: "application",
					});
					await audit(ctx, {
						action: "stop",
						resourceType: "application",
						resourceId: application.applicationId,
						resourceName: application.appName,
					});
					return {
						success: true,
						message: "Deployment cancellation requested",
					};
				} catch (error) {
					throw new TRPCError({
						code: "INTERNAL_SERVER_ERROR",
						message:
							error instanceof Error
								? error.message
								: "Failed to cancel deployment",
					});
				}
			}

			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Deployment cancellation only available in cloud version",
			});
		}),

	search: protectedProcedure
		.input(
			z.object({
				q: z.string().optional(),
				name: z.string().optional(),
				appName: z.string().optional(),
				description: z.string().optional(),
				repository: z.string().optional(),
				owner: z.string().optional(),
				dockerImage: z.string().optional(),
				projectId: z.string().optional(),
				environmentId: z.string().optional(),
				limit: z.number().min(1).max(100).default(20),
				offset: z.number().min(0).default(0),
			}),
		)
		.query(async ({ ctx, input }) => {
			const baseConditions = [
				eq(projects.organizationId, ctx.session.activeOrganizationId),
			];

			if (input.projectId) {
				baseConditions.push(eq(environments.projectId, input.projectId));
			}
			if (input.environmentId) {
				baseConditions.push(
					eq(applications.environmentId, input.environmentId),
				);
			}

			if (input.q?.trim()) {
				const term = `%${input.q.trim()}%`;
				baseConditions.push(
					or(
						ilike(applications.name, term),
						ilike(applications.appName, term),
						ilike(applications.description ?? "", term),
						ilike(applications.repository ?? "", term),
						ilike(applications.owner ?? "", term),
						ilike(applications.dockerImage ?? "", term),
					)!,
				);
			}

			if (input.name?.trim()) {
				baseConditions.push(ilike(applications.name, `%${input.name.trim()}%`));
			}
			if (input.appName?.trim()) {
				baseConditions.push(
					ilike(applications.appName, `%${input.appName.trim()}%`),
				);
			}
			if (input.description?.trim()) {
				baseConditions.push(
					ilike(
						applications.description ?? "",
						`%${input.description.trim()}%`,
					),
				);
			}
			if (input.repository?.trim()) {
				baseConditions.push(
					ilike(applications.repository ?? "", `%${input.repository.trim()}%`),
				);
			}
			if (input.owner?.trim()) {
				baseConditions.push(
					ilike(applications.owner ?? "", `%${input.owner.trim()}%`),
				);
			}
			if (input.dockerImage?.trim()) {
				baseConditions.push(
					ilike(
						applications.dockerImage ?? "",
						`%${input.dockerImage.trim()}%`,
					),
				);
			}

			const { accessedServices } = await findMemberByUserId(
				ctx.user.id,
				ctx.session.activeOrganizationId,
			);
			if (accessedServices.length === 0) return { items: [], total: 0 };
			baseConditions.push(
				sql`${applications.applicationId} IN (${sql.join(
					accessedServices.map((id) => sql`${id}`),
					sql`, `,
				)})`,
			);

			const where = and(...baseConditions);

			const [items, countResult] = await Promise.all([
				db
					.select({
						applicationId: applications.applicationId,
						name: applications.name,
						appName: applications.appName,
						description: applications.description,
						environmentId: applications.environmentId,
						applicationStatus: applications.applicationStatus,
						sourceType: applications.sourceType,
						createdAt: applications.createdAt,
					})
					.from(applications)
					.innerJoin(
						environments,
						eq(applications.environmentId, environments.environmentId),
					)
					.innerJoin(projects, eq(environments.projectId, projects.projectId))
					.where(where)
					.orderBy(desc(applications.createdAt))
					.limit(input.limit)
					.offset(input.offset),
				db
					.select({ count: sql<number>`count(*)::int` })
					.from(applications)
					.innerJoin(
						environments,
						eq(applications.environmentId, environments.environmentId),
					)
					.innerJoin(projects, eq(environments.projectId, projects.projectId))
					.where(where),
			]);

			return {
				items,
				total: countResult[0]?.count ?? 0,
			};
		}),

	readLogs: protectedProcedure
		.input(
			apiFindOneApplication.extend({
				tail: z.number().int().min(1).max(10000).default(100),
				since: z
					.string()
					.regex(/^(all|\d+[smhd])$/, "Invalid since format")
					.default("all"),
				search: z
					.string()
					.regex(/^[a-zA-Z0-9 ._-]{0,500}$/)
					.optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			const application = await findApplicationById(input.applicationId);
			if (
				application.environment.project.organizationId !==
				ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to access this application",
				});
			}
			return await getContainerLogs(
				application.appName,
				input.tail,
				input.since,
				input.search,
				application.serverId,
			);
		}),

	inspectApp: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			return await inspectApplication(input.applicationId);
		}),

	preflightCheck: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			return await runPreflightCheck(input.applicationId);
		}),

	verifyLiveUrl: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			return await verifyApplicationLiveUrl(input.applicationId);
		}),
	getReadinessCheck: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.applicationId, "read");
			return await checkDeploymentReadiness(input.applicationId);
		}),
	getBuilderAnalytics: protectedProcedure
		.query(async ({ ctx }) => {
			return await getBuilderAnalytics(ctx.session.activeOrganizationId);
		}),
});
