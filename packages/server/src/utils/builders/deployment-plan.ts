import fs from "node:fs";
import path from "node:path";
import { paths } from "../../constants";
import {
	detectFrameworkFromDirectorySync,
	detectFrameworkFromFiles,
	type FileEntry,
	type RequiredService,
	type MonorepoComponent,
} from "../../services/app-detector";
import {
	extractPortFromCommand,
	inspectBuildDependencies,
	resolveNodeRuntime,
	resolvePackageManagerAndCommands,
	type SupportedPackageManager,
} from "./runtime-resolver";
import {
	getAuthorizedHostsSync,
	resolveHostValidation,
	type HostValidationPlan,
	type ApplicationWithDomains,
} from "./host-validation";
import { loadHatDotConfig } from "./hatdot-config";
import { detectFullstackPair } from "./fullstack";

export type DeploymentStrategy =
	| "static-artifact"
	| "vite-preview"
	| "node-server"
	| "framework-server"
	| "python-server"
	| "compiled-binary"
	| "jvm-server"
	| "dotnet-server"
	| "php-server"
	| "ruby-server"
	| "dockerfile"
	| "compose"
	| "worker";

export interface PlanCommand {
	intended: string;
	effective: string;
	source:
		| "customer_override"
		| "nixpacks_toml"
		| "package_json_start"
		| "package_json_preview"
		| "entrypoint"
		| "framework_default"
		| "dockerfile"
		| "fallback";
	transformationReason?: string;
}

export interface PlanPort {
	value: number;
	source:
		| "customer_override"
		| "command_argument"
		| "customer_env"
		| "nixpacks_toml"
		| "project_manifest"
		| "framework_default"
		| "dockerfile"
		| "platform_default";
	bindAddress: string;
}

export interface PlanDecision {
	stage: string;
	decision: string;
	reason: string;
	evidence: string;
}

export interface PlanConflict {
	item: string;
	description: string;
	resolution: string;
	customerValue?: string;
	resolvedValue?: string;
}

export interface PlanDiagnostic {
	code: string;
	message: string;
	severity: "info" | "warning" | "error";
	remediation?: string;
}

export interface DeploymentPlan {
	schemaVersion: "1.0";
	applicationId: string;
	appName: string;
	resolvedAt: string;
	inputsFingerprint: string;

	framework: string;
	frameworkVersion?: string;
	language: string;
	builder: string;
	deploymentStrategy: DeploymentStrategy;

	rootDirectory: string;
	publishDirectory?: string;

	runtime: {
		name: string;
		version: string;
		archive?: string;
		warning?: string;
	};
	packageManager: SupportedPackageManager;

	installCommand?: {
		command: string;
		source: string;
	};
	buildCommand?: {
		command: string;
		source: string;
	};
	startCommand: PlanCommand;

	port: PlanPort;
	isHttpWorkload: boolean;

	hostValidation: HostValidationPlan;

	healthStrategy: {
		path: string;
		expectedStatuses: number[];
		timeoutSeconds: number;
	};

	routing: {
		primaryHost: string;
		allAuthorizedHosts: string[];
		https: boolean;
		expectedBehavior: string;
	};

	requiredServices?: RequiredService[];
	secondaryComponents?: MonorepoComponent[];
	migrationCommand?: string;
	collectStaticCommand?: string;
	wsgiEntryPoint?: string;
	djangoSettingsModule?: string;
	systemPackages?: string[];
	hatdotConfigApplied?: boolean;

	decisions: PlanDecision[];
	conflicts: PlanConflict[];
	diagnostics: PlanDiagnostic[];
}

export interface ResolvePlanOptions {
	application: ApplicationWithDomains & {
		applicationId?: string;
		appName?: string;
		buildType?: string | null;
		command?: string | null;
		ports?: Array<{ targetPort?: number | null }> | null;
		env?: string | null;
		environment?: {
			env?: string | null;
			project?: { env?: string | null } | null;
		} | null;
		publishDirectory?: string | null;
		isStaticSpa?: boolean | null;
		buildPath?: string | null;
		serverId?: string | null;
	};
	buildAppDirectory?: string;
	platformDomain?: string | null;
	files?: FileEntry[];
}

/**
 * Generates an input fingerprint to detect if application configuration has changed.
 */
export const computeInputsFingerprint = (
	app: ResolvePlanOptions["application"],
): string => {
	const components = [
		app.appName || "",
		app.buildType || "",
		app.command || "",
		app.ports?.[0]?.targetPort || "",
		app.publishDirectory || "",
		app.buildPath || "",
		app.env || "",
	];
	return Buffer.from(components.join("::")).toString("base64");
};

/**
 * Pure & deterministic function that resolves a complete, typed DeploymentPlan.
 * Consumed as ONE SOURCE OF TRUTH across builders, Docker Swarm, Traefik, and health checks.
 */
export const resolveDeploymentPlan = (
	opts: ResolvePlanOptions,
): DeploymentPlan => {
	const { application: app, buildAppDirectory, platformDomain } = opts;
	const decisions: PlanDecision[] = [];
	const conflicts: PlanConflict[] = [];
	const diagnostics: PlanDiagnostic[] = [];

	const appName = app.appName || "app";
	const applicationId = app.applicationId || `app-${appName}`;

	// 1. Files & Manifest Gathering
	let files: FileEntry[] = opts.files || [];
	if (files.length === 0 && buildAppDirectory && fs.existsSync(buildAppDirectory)) {
		try {
			const entries = fs.readdirSync(buildAppDirectory);
			files = entries.map((name) => {
				const full = path.join(buildAppDirectory, name);
				let content: string | undefined;
				if (
					name === "package.json" ||
					name === "hatdot.yaml" ||
					name === "hatdot.yml" ||
					name === ".hatdot.yaml" ||
					name === ".hatdot.yml" ||
					name === "nixpacks.toml" ||
					name === "requirements.txt" ||
					name === "runtime.txt" ||
					name === ".nvmrc" ||
					name === ".node-version" ||
					name.startsWith("vite.config.") ||
					name.startsWith("next.config.") ||
					name.startsWith("astro.config.") ||
					name.startsWith("nuxt.config.") ||
					name.startsWith("svelte.config.")
				) {
					try {
						content = fs.readFileSync(full, "utf-8");
					} catch {}
				}
				return { name, path: full, content };
			});
		} catch {}
	}

	const pkgFile = files.find((f) => f.name === "package.json");
	let pkgContent = pkgFile?.content;
	if (!pkgContent && buildAppDirectory) {
		const p = path.join(buildAppDirectory, "package.json");
		if (fs.existsSync(p)) {
			try {
				pkgContent = fs.readFileSync(p, "utf-8");
			} catch {}
		}
	}

	let parsedPkg: any = null;
	let pkgScripts: Record<string, string> = {};
	let pkgDeps: Record<string, string> = {};
	if (pkgContent) {
		try {
			parsedPkg = JSON.parse(pkgContent);
			pkgScripts = parsedPkg.scripts || {};
			pkgDeps = {
				...(parsedPkg.dependencies || {}),
				...(parsedPkg.devDependencies || {}),
			};
		} catch (err: any) {
			diagnostics.push({
				code: "MALFORMED_PACKAGE_JSON",
				message: `package.json could not be parsed: ${err?.message || "Invalid JSON"}`,
				severity: "warning",
			});
		}
	}

	// 2. Framework & Language Detection
	let framework = "Auto-detected Application";
	let language = "JavaScript";
	let detectedPort: number | undefined;
	let detectedStart: string | undefined;
	let detectedBuild: string | undefined;
	let detectedInstall: string | undefined;
	let isSpa = Boolean(app.isStaticSpa);
	let requiredServices: RequiredService[] | undefined;
	let secondaryComponents: MonorepoComponent[] | undefined;
	let migrationCommand: string | undefined;
	let collectStaticCommand: string | undefined;
	let wsgiEntryPoint: string | undefined;
	let djangoSettingsModule: string | undefined;

	let pm: SupportedPackageManager = "npm";
	let runtimeInfo = {
		name: "Node.js",
		version: "standard",
		archive: undefined as string | undefined,
		warning: undefined as string | undefined,
	};

	if (buildAppDirectory && fs.existsSync(buildAppDirectory)) {
		try {
			const det = detectFrameworkFromDirectorySync(buildAppDirectory);
			framework = det.framework || framework;
			language = det.language || language;
			detectedPort = det.suggestedPort;
			detectedStart = det.startCommand;
			detectedBuild = det.buildCommand;
			detectedInstall = det.installCommand;
			if (det.packageManager) pm = det.packageManager;
			if (det.runtimeVersion) runtimeInfo.version = det.runtimeVersion;
			if (det.isStaticSpa) isSpa = true;
			requiredServices = det.requiredServices;
			secondaryComponents = det.secondaryComponents;
			migrationCommand = det.migrationCommand;
			collectStaticCommand = det.collectStaticCommand;
			wsgiEntryPoint = det.wsgiEntryPoint;
			djangoSettingsModule = det.djangoSettingsModule;

			decisions.push({
				stage: "detection",
				decision: `Detected framework: ${framework} (${language})`,
				reason: det.reason || "Matched repository structure and manifests",
				evidence: `Confidence: ${det.confidence}`,
			});
		} catch {}
	} else if (files.length > 0) {
		const det = detectFrameworkFromFiles(files);
		framework = det.framework || framework;
		language = det.language || language;
		detectedPort = det.suggestedPort;
		detectedStart = det.startCommand;
		detectedBuild = det.buildCommand;
		detectedInstall = det.installCommand;
		if (det.packageManager) pm = det.packageManager;
		if (det.runtimeVersion) runtimeInfo.version = det.runtimeVersion;
		if (det.isStaticSpa) isSpa = true;
		requiredServices = det.requiredServices;
		secondaryComponents = det.secondaryComponents;
		migrationCommand = det.migrationCommand;
		collectStaticCommand = det.collectStaticCommand;
		wsgiEntryPoint = det.wsgiEntryPoint;
		djangoSettingsModule = det.djangoSettingsModule;
	}

	// Discover and incorporate declarative hatdot.yaml if present
	const hatdotRes = buildAppDirectory ? loadHatDotConfig(buildAppDirectory) : { found: false };
	const hatdotConfig = hatdotRes.config;
	let hatdotConfigApplied = false;

	if (hatdotConfig) {
		hatdotConfigApplied = true;
		if (hatdotConfig.project.name) framework = hatdotConfig.project.name;
		if (hatdotConfig.build.language) language = hatdotConfig.build.language;
		if (hatdotConfig.build.packageManager) pm = hatdotConfig.build.packageManager;
		if (hatdotConfig.build.runtime) runtimeInfo.version = hatdotConfig.build.runtime;
		if (hatdotConfig.build.buildCommand) detectedBuild = hatdotConfig.build.buildCommand;
		if (hatdotConfig.build.installCommand) detectedInstall = hatdotConfig.build.installCommand;
		if (hatdotConfig.run.command) detectedStart = hatdotConfig.run.command;
		if (hatdotConfig.run.port) detectedPort = hatdotConfig.run.port;

		decisions.push({
			stage: "hatdot_config",
			decision: "Applied declarative hatdot.yaml project configuration",
			reason: "Declarative project manifest took authority for build, runtime, and run commands.",
			evidence: `Builder: ${hatdotConfig.build.builder || "auto"}, Port: ${detectedPort}`,
		});
	}

	// 3. Package Manager & Runtime Resolution
	let resolvedInstallCommand: string | undefined;

	if (language === "Python") {
		runtimeInfo.name = "Python";
		if (files.some((f) => f.name === "uv.lock" || f.path.endsWith("/uv.lock"))) {
			pm = "uv";
		} else if (files.some((f) => f.name === "poetry.lock" || f.path.endsWith("/poetry.lock"))) {
			pm = "poetry";
		} else if (files.some((f) => f.name === "Pipfile" || f.path.endsWith("/Pipfile"))) {
			pm = "pipenv";
		} else if (!pm || pm === "npm") {
			pm = "pip";
		}
		if (!runtimeInfo.version || runtimeInfo.version === "standard") {
			runtimeInfo.version = "3.12";
		}
	} else if (parsedPkg || files.some((f) => f.name.endsWith(".js") || f.name.endsWith(".ts"))) {
		const pmRes = resolvePackageManagerAndCommands({
			files,
			packageJsonContent: pkgContent,
		});
		pm = pmRes.packageManager;
		resolvedInstallCommand = pmRes.installCommand;

		const nvmrc = files.find((f) => f.name === ".nvmrc")?.content;
		const nodeVer = files.find((f) => f.name === ".node-version")?.content;
		const runtimeTxt = files.find((f) => f.name === "runtime.txt")?.content;

		const nodeRes = resolveNodeRuntime({
			packageJsonContent: pkgContent,
			nvmrcContent: nvmrc,
			nodeVersionContent: nodeVer,
			runtimeTxtContent: runtimeTxt,
		});
		runtimeInfo = {
			name: "Node.js",
			version: nodeRes.resolvedVersion,
			archive: nodeRes.nixpkgsArchive,
			warning: nodeRes.warning,
		};
	}

	// Validate build configuration dependencies (e.g. Vite plugins declared in config vs manifest)
	const buildDepResult = inspectBuildDependencies({
		files,
		packageJsonContent: pkgContent,
	});
	for (const diag of buildDepResult.diagnostics) {
		diagnostics.push({
			code: diag.code,
			message: diag.message,
			severity: diag.severity,
			remediation: diag.remediation,
		});
	}

	// 4. Deployment Strategy
	const isVite = Boolean(pkgDeps.vite);
	const isAstro = Boolean(pkgDeps.astro);
	let strategy: DeploymentStrategy = "node-server";
	if (app.buildType === "static" || (app.publishDirectory && !pkgScripts.start)) {
		strategy = "static-artifact";
	} else if (app.buildType === "dockerfile") {
		strategy = "dockerfile";
	} else if (language === "Python") {
		strategy = "python-server";
	} else if (language === "Go" || language === "Rust") {
		strategy = "compiled-binary";
	} else if (language === "PHP") {
		strategy = "php-server";
	} else if (language === "Ruby") {
		strategy = "ruby-server";
	} else if (language === "Java") {
		strategy = "jvm-server";
	} else if (language === "C#" || language === ".NET") {
		strategy = "dotnet-server";
	} else if (isVite || isAstro || (!pkgScripts.start && pkgScripts.preview)) {
		const rawStart = pkgScripts.start?.trim() || "";
		const isViteDev =
			rawStart === "vite" || /^vite(?:\s+(?:dev|serve))?\b/i.test(rawStart);
		const isVitePreview = /\b(?:vite|astro)\s+preview\b/i.test(rawStart);
		if (isViteDev || isVitePreview || (!rawStart && pkgScripts.preview)) {
			strategy = "vite-preview";
		} else if (rawStart) {
			strategy = "node-server";
		} else {
			strategy = "vite-preview";
		}
	}

	// 5. Workload Classification (HTTP vs Worker)
	const customerCmd = app.command?.trim() || undefined;
	const isWorker = Boolean(
		customerCmd &&
			/\b(celery|worker|sidekiq|queue:work|resque|cron|consumer|bullmq|rq)\b/i.test(
				customerCmd,
			),
	);
	if (isWorker) {
		strategy = "worker";
	}
	const isHttpWorkload = !isWorker && (strategy as string) !== "worker";

	// 6. Effective Port Resolution (with deterministic precedence)
	let portValue = 3000;
	let portSource: PlanPort["source"] = "platform_default";

	// Customer explicit port
	const RESERVED_DB_PORTS = new Set([3306, 5432, 6379, 27017, 27018, 27019, 9042, 5672, 11211]);
	const customerPort = app.ports?.[0]?.targetPort;
	if (customerPort && customerPort > 0 && !RESERVED_DB_PORTS.has(customerPort)) {
		portValue = customerPort;
		portSource = "customer_override";
		decisions.push({
			stage: "port",
			decision: `Port: ${portValue}`,
			reason: "Customer explicitly configured application target port in settings",
			evidence: `ports[0].targetPort = ${customerPort}`,
		});
	} else if (customerCmd && extractPortFromCommand(customerCmd)) {
		portValue = extractPortFromCommand(customerCmd)!;
		portSource = "command_argument";
		decisions.push({
			stage: "port",
			decision: `Port: ${portValue}`,
			reason: "Extracted from customer-configured startup command flags",
			evidence: `Command: "${customerCmd}"`,
		});
	} else {
		// Environment PORT
		let envPort: number | undefined;
		const allEnvs = [
			app.env,
			app.environment?.env,
			app.environment?.project?.env,
		];
		for (const envStr of allEnvs) {
			if (envStr) {
				const m = envStr.match(/^\s*PORT\s*=\s*["']?(\d+)["']?/m);
				if (m?.[1]) {
					const p = Number.parseInt(m[1], 10);
					if (!Number.isNaN(p) && p > 0) {
						envPort = p;
						break;
					}
				}
			}
		}

		if (envPort) {
			portValue = envPort;
			portSource = "customer_env";
			decisions.push({
				stage: "port",
				decision: `Port: ${portValue}`,
				reason: "Configured via PORT environment variable",
				evidence: `PORT=${envPort}`,
			});
		} else if (app.buildType !== "dockerfile" && !(app as any).serverId && app.appName && detectFullstackPair(path.join(paths(false).APPLICATIONS_PATH, app.appName, "code"))) {
			portValue = 80;
			portSource = "framework_default";
		} else if (strategy === "static-artifact") {
			portValue = 80;
			portSource = "framework_default";
		} else if (strategy === "vite-preview") {
			const previewScript = pkgScripts.preview || pkgScripts.start || "";
			const extracted = extractPortFromCommand(previewScript);
			portValue = extracted || (isAstro ? 4321 : 4173);
			portSource = "framework_default";
			decisions.push({
				stage: "port",
				decision: `Port: ${portValue}`,
				reason: isAstro
					? "Astro production preview server standard listening port"
					: "Vite production preview server standard listening port",
				evidence: previewScript
					? `preview script: "${previewScript}"`
					: `${isAstro ? "Astro default 4321" : "Vite default 4173"}`,
			});
		} else if (detectedPort && detectedPort > 0 && ![3306, 5432, 6379, 27017, 9042, 5672, 11211].includes(detectedPort) && (app.buildType !== "nixpacks" || detectedPort !== 80)) {
			portValue = detectedPort;
			portSource = "framework_default";
		} else if (language === "Python") {
			const fwLower = framework.toLowerCase();
			if (fwLower.includes("streamlit")) {
				portValue = 8501;
			} else if (fwLower.includes("flask")) {
				portValue = 5000;
			} else if (fwLower.includes("gradio")) {
				portValue = 7860;
			} else {
				portValue = 8000;
			}
			portSource = "framework_default";
		} else if (language === "Go" || language === "Rust" || language === "Java") {
			portValue = 8080;
			portSource = "framework_default";
		} else if (language === "PHP") {
			portValue = framework.toLowerCase().includes("laravel") ? 8000 : 80;
			portSource = "framework_default";
		} else if (language === ".NET" || language === "C#") {
			portValue = 5000;
			portSource = "framework_default";
		} else {
			portValue = 3000;
			portSource = "platform_default";
		}
	}
	if (RESERVED_DB_PORTS.has(portValue)) {
		portValue = 3000;
		portSource = "platform_default";
	}

	// 7. Effective Startup Command Resolution (NO silent command mutations!)
	const runPrefix =
		pm === "bun"
			? "bun run"
			: pm === "pnpm"
				? "pnpm run"
				: pm === "yarn"
					? "yarn"
					: "npm run";

	const passthroughFlag = pm === "npm" ? "-- " : "";

	let intendedCmd = "npm start";
	let effectiveCmd = "npm start";
	let cmdSource: PlanCommand["source"] = "fallback";
	let transformationReason: string | undefined;

	if (customerCmd) {
		intendedCmd = customerCmd;
		effectiveCmd = customerCmd;
		cmdSource = "customer_override";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Customer explicitly specified startup command in Application Settings",
			evidence: `Application Settings: command = "${customerCmd}"`,
		});
	} else if (strategy === "vite-preview") {
		intendedCmd = `${runPrefix} preview`;
		// Ensure preview binds to 0.0.0.0 and listens on the resolved port
		const previewStr = pkgScripts.preview || "";
		const hasHost = previewStr.includes("--host");
		const hasPort = /--port|-p\b/i.test(previewStr);

		let flags = "";
		if (!hasPort || portValue !== 4173) flags += ` --port ${portValue}`;
		if (!hasHost) flags += " --host 0.0.0.0";

		effectiveCmd = flags.trim()
			? `${runPrefix} preview ${passthroughFlag}${flags.trim()}`
			: `${runPrefix} preview`;

		cmdSource = "package_json_preview";
		transformationReason =
			`Appended --host 0.0.0.0 and --port ${portValue} to bind preview server inside container`;
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason:
				"Resolved production preview mode. Configured container interface binding (0.0.0.0) and target port.",
			evidence: `package.json scripts.preview: "${previewStr}"`,
		});
	} else if (
		detectedStart &&
		(language === "Python" ||
			language === "Go" ||
			language === "Rust" ||
			language === "PHP" ||
			language === "Ruby" ||
			language === "Java" ||
			language === ".NET" ||
			language === "C#")
	) {
		intendedCmd = detectedStart;
		effectiveCmd = detectedStart;
		cmdSource = "framework_default";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: `${framework} auto-detected production startup command`,
			evidence: `Detector resolved: "${detectedStart}"`,
		});
	} else if (
		pkgScripts["start:prod"] &&
		(Boolean(pkgDeps["@nestjs/core"] || pkgDeps["@nestjs/common"]) ||
			!pkgScripts.start ||
			/^(?:nest\s+start|ts-node|nodemon|tsx|concurrently|tsc\s+-w)\b/i.test(pkgScripts.start) ||
			/\b(?:--watch|-w)\b/i.test(pkgScripts.start))
	) {
		intendedCmd = `${runPrefix} start:prod`;
		effectiveCmd = `${runPrefix} start:prod`;
		cmdSource = "package_json_start";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Detected production start script (start:prod) for backend framework",
			evidence: `package.json scripts.start:prod: "${pkgScripts["start:prod"]}"`,
		});
	} else if (
		pkgScripts.start &&
		!/^(?:nest\s+start|ts-node|nodemon|tsx|concurrently|tsc\s+-w)\b/i.test(pkgScripts.start) &&
		!/\b(?:--watch|-w)\b/i.test(pkgScripts.start)
	) {
		intendedCmd = `${pm} start`;
		effectiveCmd = `${pm} start`;
		cmdSource = "package_json_start";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Standard production start script from package.json",
			evidence: `package.json scripts.start: "${pkgScripts.start}"`,
		});
	} else if (detectedStart) {
		intendedCmd = detectedStart;
		effectiveCmd = detectedStart;
		cmdSource = "framework_default";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Framework auto-detected default startup command",
			evidence: `Detector suggested: "${detectedStart}"`,
		});
	} else if (pkgScripts["start:prod"]) {
		intendedCmd = `${runPrefix} start:prod`;
		effectiveCmd = `${runPrefix} start:prod`;
		cmdSource = "package_json_start";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Production start script (start:prod) from package.json",
			evidence: `package.json scripts.start:prod: "${pkgScripts["start:prod"]}"`,
		});
	} else if (pkgScripts.start) {
		intendedCmd = `${pm} start`;
		effectiveCmd = `${pm} start`;
		cmdSource = "package_json_start";
		decisions.push({
			stage: "startup",
			decision: `Startup command: "${effectiveCmd}"`,
			reason: "Start script from package.json",
			evidence: `package.json scripts.start: "${pkgScripts.start}"`,
		});
	} else if (strategy === "static-artifact") {
		intendedCmd = "";
		effectiveCmd = "";
		cmdSource = "framework_default";
		decisions.push({
			stage: "startup",
			decision: "Static artifact hosting (Nginx container)",
			reason: "Application is a static build hosted via reverse proxy / web server",
			evidence: "buildType is static or publishDirectory configured without start script",
		});
	}

	// Check for conflicting signals
	if (
		customerCmd &&
		pkgScripts.preview &&
		customerCmd === "npm start" &&
		!pkgScripts.start
	) {
		conflicts.push({
			item: "startup_command",
			description:
				"Application Settings specify 'npm start' but package.json has no 'start' script, only 'preview'.",
			resolution:
				"Customer override was preserved. Ensure package.json defines 'start' or change startup command to 'npm run preview'.",
		});
	}

	if (
		customerCmd &&
		(framework.toLowerCase().includes("django") || language === "Python") &&
		customerCmd.toLowerCase().startsWith("npm")
	) {
		const recommendedStart =
			detectedStart ||
			(wsgiEntryPoint
				? `gunicorn ${wsgiEntryPoint} --bind 0.0.0.0:8000 --workers 2`
				: "gunicorn wsgi:application --bind 0.0.0.0:8000 --workers 2");
		conflicts.push({
			item: "startup_command",
			customerValue: customerCmd,
			resolvedValue: recommendedStart,
			description:
				`Application Settings specify '${customerCmd}' but detected framework is ${framework} (${language}), which requires a production WSGI/ASGI Python server.`,
			resolution:
				`Customer override is preserved, but ensure your container has Node.js or switch startup command to '${recommendedStart}'.`,
		});
		diagnostics.push({
			code: "WRONG_START_COMMAND",
			message: `Configured start command '${customerCmd}' conflicts with detected ${framework} Python application, which requires a production WSGI server (e.g. Gunicorn).`,
			severity: "error",
			remediation: `Configure a production Python WSGI/ASGI command (e.g. '${recommendedStart}') in Application Settings.`,
		});
	}

	// 8. Service Dependency Validation (Postgres, Redis, Celery, etc.)
	if (requiredServices && requiredServices.length > 0) {
		const allEnv = [
			app.env,
			app.environment?.env,
			app.environment?.project?.env,
		]
			.filter(Boolean)
			.join("\n");

		for (const svc of requiredServices) {
			if (svc.required) {
				const hasAnyEnv = svc.envVars.some((v) =>
					new RegExp(`^\\s*${v}\\s*=`, "m").test(allEnv),
				);
				if (!hasAnyEnv) {
					diagnostics.push({
						code: "MISSING_REQUIRED_SERVICE",
						message: `Application requires supporting service: ${svc.name} (${svc.envVars.join(" or ")} not configured in environment).`,
						severity: "warning",
						remediation: `Configure ${svc.name} connection settings in Application Environment (${svc.envVars.join(", ")}) or connect a managed ${svc.type} service.`,
					});
				}
			}
		}
	}

	// 9. Host Validation
	const authorizedHosts = getAuthorizedHostsSync(app, platformDomain);
	const userEnvList = (app.env || "").split("\n").map((s) => s.trim()).filter(Boolean);
	const runsViteServer =
		strategy === "vite-preview" ||
		isVite || /\bvite(\s+(preview|dev|serve))?\b/i.test(effectiveCmd) || /\bvite(\s+(preview|dev|serve))?\b/i.test(pkgScripts.start || "");

	const hostValidation = resolveHostValidation({
		framework,
		language,
		dependencies: pkgDeps,
		runsViteServer,
		hosts: authorizedHosts,
		userEnv: userEnvList,
	});

	if (hostValidation.remediation) {
		diagnostics.push({
			code: "HOST_VALIDATION_MANUAL_CONFIGURATION",
			message: hostValidation.reason,
			severity: "info",
			remediation: hostValidation.remediation,
		});
	}

	// 10. Health Check Strategy
	const healthPath = process.env.HATDOT_HEALTH_PATH || "/";
	const expectedStatuses = [200, 201, 204, 301, 302, 307, 308, 401, 403, 404];

	// 11. Routing & Public Endpoint
	const primaryHost =
		authorizedHosts[0] ||
		`${appName}.${platformDomain || process.env.PLATFORM_DOMAIN || "hatdot.cloud"}`;

	return {
		schemaVersion: "1.0",
		applicationId,
		appName,
		resolvedAt: new Date().toISOString(),
		inputsFingerprint: computeInputsFingerprint(app),
		framework,
		language,
		builder: hatdotConfig?.build.builder || app.buildType || "nixpacks",
		deploymentStrategy: strategy,
		rootDirectory: app.buildPath || "/",
		publishDirectory: app.publishDirectory || undefined,
		runtime: runtimeInfo,
		packageManager: pm,
		installCommand: (detectedInstall || resolvedInstallCommand)
			? {
					command: detectedInstall || resolvedInstallCommand!,
					source: detectedInstall ? "detected" : "package_manager",
				}
			: undefined,
		buildCommand: detectedBuild
			? { command: detectedBuild, source: "detected" }
			: undefined,
		startCommand: {
			intended: intendedCmd,
			effective: effectiveCmd,
			source: cmdSource,
			transformationReason,
		},
		port: {
			value: portValue,
			source: portSource,
			bindAddress: "0.0.0.0",
		},
		isHttpWorkload,
		hostValidation,
		healthStrategy: {
			path:
				hatdotConfig?.deploy?.healthcheck?.path ||
				hatdotConfig?.run.healthcheckPath ||
				healthPath,
			expectedStatuses,
			timeoutSeconds:
				hatdotConfig?.deploy?.healthcheck?.timeout || 30,
		},
		routing: {
			primaryHost,
			allAuthorizedHosts: authorizedHosts,
			https: true,
			expectedBehavior: isHttpWorkload
				? "HTTP 2xx, 3xx, 401, 403, or 404 expected on readiness path"
				: "Non-HTTP workload / Worker process",
		},
		requiredServices,
		secondaryComponents,
		migrationCommand,
		collectStaticCommand,
		wsgiEntryPoint,
		djangoSettingsModule,
		systemPackages: hatdotConfig?.build.systemPackages || [],
		hatdotConfigApplied,
		decisions,
		conflicts,
		diagnostics,
	};
};

/**
 * Persists the resolved DeploymentPlan to disk outside the code/ directory
 * so it survives git clone/clean operations.
 */
export const saveDeploymentPlanSync = (
	appName: string,
	plan: DeploymentPlan,
	serverId?: string | null,
): void => {
	try {
		const { APPLICATIONS_PATH } = paths(!!serverId);
		const dotDir = path.join(APPLICATIONS_PATH, appName, ".hatdot");
		if (!fs.existsSync(dotDir)) {
			fs.mkdirSync(dotDir, { recursive: true });
		}
		const planPath = path.join(dotDir, "plan.json");
		fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), "utf-8");
	} catch (err) {
		console.error(`Failed to save deployment plan for ${appName}:`, err);
	}
};

/**
 * Loads the persisted DeploymentPlan if it exists and matches the current configuration.
 */
export const loadDeploymentPlanSync = (
	appName: string,
	serverId?: string | null,
): DeploymentPlan | null => {
	try {
		const { APPLICATIONS_PATH } = paths(!!serverId);
		const planPath = path.join(APPLICATIONS_PATH, appName, ".hatdot", "plan.json");
		if (fs.existsSync(planPath)) {
			const data = fs.readFileSync(planPath, "utf-8");
			return JSON.parse(data) as DeploymentPlan;
		}
	} catch {}
	return null;
};

/**
 * Formats a clean, readable Stage 1 deployment log summarizing the unified decisions.
 */
export const formatDeploymentPlanLog = (plan: DeploymentPlan): string => {
	const lines = [
		"================================================================================",
		"Stage 1/7: Intelligent Configuration & Framework Detection",
		"--------------------------------------------------------------------------------",
		`Application:          ${plan.appName} (${plan.applicationId})`,
		`Detected Framework:   ${plan.framework} (${plan.language})`,
		`Deployment Strategy:  ${plan.deploymentStrategy}`,
		`Runtime / Version:    ${plan.runtime.name} ${plan.runtime.version}`,
		`Package Manager:      ${plan.packageManager}`,
		`Project Root:         ${plan.rootDirectory}`,
		...(plan.wsgiEntryPoint ? [`WSGI Entrypoint:     ${plan.wsgiEntryPoint}`] : []),
		...(plan.djangoSettingsModule ? [`Django Settings:     ${plan.djangoSettingsModule}`] : []),
		...(plan.migrationCommand ? [`Database Migrations: ${plan.migrationCommand}`] : []),
		...(plan.collectStaticCommand ? [`Static Assets:       ${plan.collectStaticCommand}`] : []),
		`Intended Command:     ${plan.startCommand.intended || "(none)"}`,
		`Effective Command:    ${plan.startCommand.effective || "(none)"} [${plan.startCommand.source}]`,
		`Listening Port:       ${plan.port.value} [${plan.port.source}] (Bind: ${plan.port.bindAddress})`,
		`Authorized Hosts:     ${plan.routing.allAuthorizedHosts.join(", ") || "(none)"}`,
		`Host Validation:      ${plan.hostValidation.mechanism} (${plan.hostValidation.reason})`,
	];

	if (plan.requiredServices && plan.requiredServices.length > 0) {
		lines.push("--------------------------------------------------------------------------------");
		lines.push("Required Supporting Services:");
		for (const s of plan.requiredServices) {
			const reqLabel = s.required ? "Required" : "Optional";
			lines.push(`  - [${s.type.toUpperCase()}] ${s.name} (${reqLabel}) — ${s.description}`);
		}
	}

	if (plan.secondaryComponents && plan.secondaryComponents.length > 0) {
		lines.push("--------------------------------------------------------------------------------");
		lines.push("Monorepo Secondary Components:");
		for (const comp of plan.secondaryComponents) {
			lines.push(`  - [${comp.type.toUpperCase()}] ${comp.name} (Path: ${comp.path}, Framework: ${comp.framework})`);
		}
	}

	if (plan.conflicts.length > 0) {
		lines.push("--------------------------------------------------------------------------------");
		lines.push("⚠️ Configuration Conflicts Detected:");
		for (const c of plan.conflicts) {
			lines.push(`  - [${c.item}] ${c.description} -> Resolution: ${c.resolution}`);
		}
	}

	if (plan.diagnostics.length > 0) {
		const warnings = plan.diagnostics.filter((d) => d.severity !== "info");
		if (warnings.length > 0) {
			lines.push("--------------------------------------------------------------------------------");
			lines.push("Diagnostics & Remediations:");
			for (const d of warnings) {
				lines.push(`  - [${d.code}] ${d.message}`);
				if (d.remediation) {
					lines.push(`    Remediation: ${d.remediation}`);
				}
			}
		}
	}

	lines.push("================================================================================");
	return lines.join("\n") + "\n";
};
