import fs from "node:fs";
import { resolveServiceNetworks } from "@dokploy/server/services/network";
import { PlanEntitlementService } from "@dokploy/server/services/plan-entitlement";
import { findRegistryByIdWithCredentials } from "@dokploy/server/services/registry";
import type { InferResultType } from "@dokploy/server/types/with";
import type { CreateServiceOptions } from "dockerode";
import { getBuildAppDirectory } from "../filesystem/directory";
import { getRegistryTag, uploadImageRemoteCommand } from "../cluster/upload";
import {
	calculateResources,
	generateBindMounts,
	generateConfigContainer,
	generateFileMounts,
	generateVolumeMounts,
	prepareEnvironmentVariables,
} from "../docker/utils";
import { getRemoteDocker } from "../servers/remote-docker";
import { withResolvedVaultRefs } from "../vault";
import { getDockerCommand } from "./docker-file";
import {
	detectFullstackPair,
	getApplicationBaseCodeDir,
	getFullstackCommand,
} from "./fullstack";
import { getHerokuCommand } from "./heroku";
import { getNixpacksCommand } from "./nixpacks";
import { getPaketoCommand } from "./paketo";
import { getRailpackCommand } from "./railpack";
import { getStaticCommand } from "./static";
import { extractPortFromCommand } from "./runtime-resolver";
import { getAuthorizedHostsSync } from "./host-validation";
import {
	loadDeploymentPlanSync,
	resolveDeploymentPlan,
} from "./deployment-plan";

// NIXPACKS codeDirectory = where is the path of the code directory
// HEROKU codeDirectory = where is the path of the code directory
// PAKETO codeDirectory = where is the path of the code directory
// DOCKERFILE codeDirectory = where is the exact path of the (Dockerfile)
export type ApplicationNested = InferResultType<
	"applications",
	{
		mounts: true;
		security: true;
		redirects: true;
		ports: true;
		registry: { columns: { password: false } };
		buildRegistry: { columns: { password: false } };
		rollbackRegistry: { columns: { password: false } };
		deployments: true;
		environment: { with: { project: true } };
	}
>;

export const getBuildCommand = async (rawApplication: ApplicationNested) => {
	const application = await withResolvedVaultRefs(rawApplication);
	let command = "";

	if (application.sourceType !== "docker") {
		const { buildType } = application;
		const fullstackPair =
			buildType !== "dockerfile" && !(application.buildServerId || application.serverId)
				? detectFullstackPair(getApplicationBaseCodeDir(application))
				: null;

		if (fullstackPair) {
			command = getFullstackCommand(application, fullstackPair);
		} else {
			switch (buildType) {
				case "nixpacks":
					command = getNixpacksCommand(application);
					break;
				case "heroku_buildpacks":
					command = getHerokuCommand(application);
					break;
				case "paketo_buildpacks":
					command = getPaketoCommand(application);
					break;
				case "static":
					command = getStaticCommand(application);
					break;
				case "dockerfile":
					command = getDockerCommand(application);
					break;
				case "railpack":
					command = getRailpackCommand(application);
					break;
			}
		}
	}

	if (
		application.registry ||
		application.buildRegistry ||
		application.rollbackRegistry
	) {
		command += await uploadImageRemoteCommand(application);
	}

	return command;
};

export const buildContainerEnvironmentVariables = (
	application: ApplicationNested,
	explicitPlan?: any,
): string[] => {
	const { env, appName } = application;
	const envVariables = prepareEnvironmentVariables(
		env,
		application.environment?.project?.env || "",
		application.environment?.env || "",
	);

	// Ensure container binds to 0.0.0.0 and listens on the expected port across all backend runtimes
	const hasHost = envVariables.some((e) => e.startsWith("HOST="));
	const hasPort = envVariables.some((e) => e.startsWith("PORT="));
	if (!hasHost) {
		envVariables.push("HOST=0.0.0.0");
		envVariables.push("NIXPACKS_HOST=0.0.0.0");
		envVariables.push("FASTIFY_ADDRESS=0.0.0.0");
		envVariables.push("UVICORN_HOST=0.0.0.0");
		envVariables.push("FLASK_RUN_HOST=0.0.0.0");
		envVariables.push("STREAMLIT_SERVER_ADDRESS=0.0.0.0");
		envVariables.push("SERVER_HOST=0.0.0.0");
		envVariables.push("BIND_HOST=0.0.0.0");
		envVariables.push("ADDRESS=0.0.0.0");
	}
	if (!envVariables.some((e) => e.startsWith("PYTHONUNBUFFERED="))) {
		envVariables.push("PYTHONUNBUFFERED=1");
	}
	// Resolve single source of truth deployment plan for ports and environment
	let plan = explicitPlan || loadDeploymentPlanSync(appName, application.serverId);
	if (!plan) {
		try {
			const buildDir = getBuildAppDirectory(application);
			plan = resolveDeploymentPlan({
				application,
				buildAppDirectory: fs.existsSync(buildDir) ? buildDir : undefined,
			});
		} catch {
			plan = resolveDeploymentPlan({ application });
		}
	}

	if (!hasPort && plan?.port?.value) {
		const targetPort = plan.port.value;
		envVariables.push(`PORT=${targetPort}`);
		envVariables.push(`NIXPACKS_PORT=${targetPort}`);
		envVariables.push(`UVICORN_PORT=${targetPort}`);
		envVariables.push(`FLASK_RUN_PORT=${targetPort}`);
		envVariables.push(`STREAMLIT_SERVER_PORT=${targetPort}`);
		envVariables.push("STREAMLIT_SERVER_HEADLESS=true");
		envVariables.push("STREAMLIT_SERVER_ENABLE_CORS=false");
		envVariables.push("STREAMLIT_SERVER_ENABLE_XSRF_PROTECTION=false");
		envVariables.push(`ASPNETCORE_URLS=http://0.0.0.0:${targetPort}`);
		envVariables.push(`ASPNETCORE_HTTP_PORTS=${targetPort}`);
	}

	// Inject authorized hostnames only for frameworks that enforce Host validation (e.g. Vite)
	const liveHosts = getAuthorizedHostsSync(application as any);
	const hasExplicitDomains = Array.isArray((application as any).domains);
	const effectiveHosts = hasExplicitDomains
		? liveHosts
		: plan?.routing?.allAuthorizedHosts && plan.routing.allAuthorizedHosts.length > 0
			? plan.routing.allAuthorizedHosts
			: liveHosts;
	const appCommand = (typeof application.command === "string" ? application.command : "").toLowerCase();
	const appStartCmd = (typeof (application as any).startCommand === "string" ? (application as any).startCommand : "").toLowerCase();
	const planStartCmd = (
		typeof plan?.startCommand === "string"
			? plan.startCommand
			: (plan?.startCommand as any)?.effective || (plan?.startCommand as any)?.value || ""
	).toLowerCase();
	const isPort4173 =
		(application as any).suggestedPort === 4173 ||
		plan?.port?.value === 4173 ||
		(Array.isArray(application.ports) && application.ports.some((p) => p.targetPort === 4173));
	const hasViteOrPreviewCommand =
		appCommand.includes("preview") ||
		appCommand.includes("vite") ||
		appStartCmd.includes("preview") ||
		appStartCmd.includes("vite") ||
		planStartCmd.includes("preview") ||
		planStartCmd.includes("vite");

	const usesViteHostValidation =
		!plan ||
		plan?.hostValidation?.mechanism === "env" ||
		Boolean(plan?.framework && String(plan.framework).toLowerCase().includes("vite")) ||
		plan?.deploymentStrategy === "vite-preview" ||
		Boolean(plan?.hostValidation?.env && plan.hostValidation.env.length > 0) ||
		(plan?.framework === "Generic Application (Auto)") ||
		(plan?.framework === "Auto-detected Application") ||
		isPort4173 ||
		hasViteOrPreviewCommand;

	if (usesViteHostValidation && effectiveHosts.length > 0) {
		const existingIdx = envVariables.findIndex((e) =>
			e.startsWith("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="),
		);
		if (existingIdx >= 0 && envVariables[existingIdx]) {
			const existingVal = envVariables[existingIdx]?.split("=")[1] || "";
			const existingList = existingVal
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			const merged = Array.from(new Set([...effectiveHosts, ...existingList]));
			envVariables[existingIdx] = `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${merged.join(",")}`;
		} else {
			envVariables.push(`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${effectiveHosts.join(",")}`);
		}
	}
	if (plan?.hostValidation?.env && plan.hostValidation.env.length > 0) {
		for (const envItem of plan.hostValidation.env) {
			const [k] = envItem.split("=");
			if (k && !envVariables.some((e) => e.startsWith(`${k}=`))) {
				envVariables.push(envItem);
			}
		}
	}

	// Inject Django production defaults (SECURE_PROXY_SSL_HEADER, DJANGO_SETTINGS_MODULE, ALLOWED_HOSTS, CSRF_TRUSTED_ORIGINS)
	// if not explicitly defined by customer.
	if (plan?.framework === "Django" || plan?.language === "Python") {
		if (plan.djangoSettingsModule && !envVariables.some((e: string) => e.startsWith("DJANGO_SETTINGS_MODULE="))) {
			envVariables.push(`DJANGO_SETTINGS_MODULE=${plan.djangoSettingsModule}`);
		}
		if (!envVariables.some((e: string) => e.startsWith("SECURE_PROXY_SSL_HEADER="))) {
			envVariables.push("SECURE_PROXY_SSL_HEADER=HTTP_X_FORWARDED_PROTO,https");
		}
		const hosts = effectiveHosts;
		if (hosts.length > 0) {
			if (!envVariables.some((e: string) => e.startsWith("DJANGO_ALLOWED_HOSTS=")) && !envVariables.some((e: string) => e.startsWith("ALLOWED_HOSTS="))) {
				envVariables.push(`DJANGO_ALLOWED_HOSTS=${hosts.join(",")}`);
				envVariables.push(`ALLOWED_HOSTS=${hosts.join(",")}`);
			}
			if (!envVariables.some((e: string) => e.startsWith("CSRF_TRUSTED_ORIGINS="))) {
				envVariables.push(`CSRF_TRUSTED_ORIGINS=${hosts.map((h: string) => `https://${h}`).join(",")}`);
			}
		}
	}

	return envVariables;
};

export const mechanizeDockerContainer = async (
	rawApplication: ApplicationNested,
) => {
	const application = await withResolvedVaultRefs(rawApplication);
	const {
		appName,
		env,
		mounts,
		cpuLimit,
		memoryLimit,
		memoryReservation,
		cpuReservation,
		command,
		args,
		ports,
	} = application;

	const orgId = application.environment?.project?.organizationId;
	const effectiveCpuNano = orgId
		? await PlanEntitlementService.resolveEffectiveCpuLimitNano(
				orgId,
				cpuLimit,
			)
		: (cpuLimit ? Number(cpuLimit) : undefined);
	const effectiveCpuReservationNano = orgId
		? await PlanEntitlementService.resolveEffectiveCpuReservationNano(
				orgId,
				cpuReservation,
				effectiveCpuNano,
			)
		: (cpuReservation ? Number(cpuReservation) : undefined);

	const resources = calculateResources({
		memoryLimit,
		memoryReservation,
		cpuLimit: effectiveCpuNano ? String(effectiveCpuNano) : null,
		cpuReservation: effectiveCpuReservationNano
			? String(effectiveCpuReservationNano)
			: null,
	});

	const volumesMount = generateVolumeMounts(mounts);

	const resolvedNetworks = await resolveServiceNetworks(application);

	const {
		HealthCheck,
		RestartPolicy,
		Placement,
		Labels,
		Mode,
		RollbackConfig,
		UpdateConfig,
		StopGracePeriod,
		EndpointSpec,
		Ulimits,
	} = generateConfigContainer(application);

	const bindsMount = generateBindMounts(mounts);
	const filesMount = generateFileMounts(appName, application);
	const envVariables = buildContainerEnvironmentVariables(application);

	const image = await getImageName(application);
	const authConfig = await getAuthConfig(application);
	const docker = await getRemoteDocker(application.serverId);

	const settings: CreateServiceOptions = {
		authconfig: authConfig,
		Name: appName,
		TaskTemplate: {
			ContainerSpec: {
				HealthCheck,
				Image: image,
				Env: envVariables,
				Mounts: [...volumesMount, ...bindsMount, ...filesMount],
				...(StopGracePeriod !== null &&
					StopGracePeriod !== undefined && { StopGracePeriod }),
				...(command && {
					Command: command.split(" "),
				}),
				...(args &&
					args.length > 0 && {
						Args: args,
					}),
				...(Ulimits && { Ulimits }),
				Labels,
			},
			Networks: resolvedNetworks,
			RestartPolicy,
			Placement,
			Resources: {
				...resources,
			},
		},
		Mode,
		RollbackConfig,
		EndpointSpec: EndpointSpec
			? EndpointSpec
			: {
					Ports: ports.map((port) => ({
						PublishMode: port.publishMode,
						Protocol: port.protocol,
						TargetPort: port.targetPort,
						PublishedPort: port.publishedPort,
					})),
				},
		UpdateConfig,
	};

	try {
		const service = docker.getService(appName);
		const inspect = await service.inspect();

		await service.update({
			version: Number.parseInt(inspect.Version.Index, 10),
			...settings,
			TaskTemplate: {
				...settings.TaskTemplate,
				ForceUpdate: inspect.Spec.TaskTemplate.ForceUpdate + 1,
			},
		});
	} catch (error) {
		console.log(error);
		if (authConfig) {
			await docker.createService(authConfig, settings);
		} else {
			await docker.createService(settings);
		}
	}
};

const getImageName = async (application: ApplicationNested) => {
	const { appName, sourceType, dockerImage, registry, buildRegistry } =
		application;
	const imageName = `${appName}:latest`;
	if (sourceType === "docker") {
		return dockerImage || "ERROR-NO-IMAGE-PROVIDED";
	}

	if (registry) {
		const r = await findRegistryByIdWithCredentials(registry.registryId);
		return getRegistryTag(r, imageName);
	}
	if (buildRegistry) {
		const r = await findRegistryByIdWithCredentials(buildRegistry.registryId);
		return getRegistryTag(r, imageName);
	}

	return imageName;
};

export const getAuthConfig = async (application: ApplicationNested) => {
	const {
		registry,
		buildRegistry,
		username,
		password,
		sourceType,
		registryUrl,
	} = application;

	if (sourceType === "docker") {
		if (username && password) {
			return { password, username, serveraddress: registryUrl || "" };
		}
	} else if (registry) {
		const r = await findRegistryByIdWithCredentials(registry.registryId);
		return {
			password: r.password,
			username: r.username,
			serveraddress: r.registryUrl,
		};
	} else if (buildRegistry) {
		const r = await findRegistryByIdWithCredentials(buildRegistry.registryId);
		return {
			password: r.password,
			username: r.username,
			serveraddress: r.registryUrl,
		};
	}

	return undefined;
};

export * from "./docker-file";
export * from "./heroku";
export * from "./nixpacks";
export * from "./paketo";
export * from "./railpack";
export * from "./runtime-catalog";
export * from "./runtime-resolver";
export * from "./static";
export * from "./vite-config";
export * from "./host-validation";
export * from "./deployment-plan";
export * from "./native-dependency-resolver";
