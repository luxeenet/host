/**
 * HatDot Deep Project Discovery Engine
 *
 * Inspects repository structure, manifests, lockfiles, entrypoints, bots, workers,
 * cron jobs, env references, and monorepo components. Distinguishes between
 * confirmed findings, strong inferences, and uncertain assumptions.
 * Optionally enriches with AI reasoning (with redacted context) while retaining
 * full deterministic fallback.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { detectFrameworkFromDirectorySync } from "../app-detector";
import { loadHatDotConfig } from "../../utils/builders/hatdot-config";
import { runAiTask } from "./manager";
import { redactSecretsFromText } from "./secret-redactor";

export type ComponentRole =
	| "frontend"
	| "backend"
	| "static"
	| "fullstack"
	| "worker"
	| "bot"
	| "cron"
	| "shared"
	| "docker_compose"
	| "unknown";

export type CertaintyLevel = "confirmed" | "strong_inference" | "uncertain";

export interface DiscoveredComponent {
	name: string;
	directory: string;
	role: ComponentRole;
	framework: string;
	language: string;
	version?: string;
	packageManager?: string;
	buildStrategy: string;
	installCommand?: string;
	buildCommand?: string;
	startCommand?: string;
	outputDirectory?: string;
	suggestedPort?: number;
	requiresPublicPort: boolean;
	certainty: CertaintyLevel;
	confidenceScore: number; // 0..100
	evidence: string[];
	dependsOn: string[];
}

export interface DetectedEnvVar {
	name: string;
	required: boolean;
	source: string;
}

export interface ProjectDiscoveryReport {
	rootDirectory: string;
	projectType: "single" | "fullstack" | "monorepo" | "compose" | "unknown";
	hasHatDotYaml: boolean;
	components: DiscoveredComponent[];
	requiredServices: Array<{
		type: string;
		name: string;
		reason: string;
	}>;
	detectedEnvVars: DetectedEnvVar[];
	conflicts: string[];
	questionsForCustomer: string[];
	overallConfidence: number;
	usedAi: boolean;
	aiProviderType?: string;
	aiModelId?: string;
	aiSummary?: string;
}

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	".next",
	"dist",
	"build",
	"out",
	"vendor",
	"target",
	"__pycache__",
	".venv",
	"venv",
	".nuxt",
	".svelte-kit",
]);

function safeReadText(filePath: string, maxBytes = 16384): string {
	try {
		const buf = fs.readFileSync(filePath);
		return buf.subarray(0, maxBytes).toString("utf8");
	} catch {
		return "";
	}
}

function listProjectFiles(rootDir: string, maxDepth = 3): string[] {
	const files: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (depth > maxDepth) return;
		let entries: fs.Dirent[] = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			if (SKIP_DIRS.has(ent.name)) continue;
			const full = path.join(dir, ent.name);
			const rel = path.relative(rootDir, full).replace(/\\/g, "/");
			if (ent.isDirectory()) {
				walk(full, depth + 1);
			} else {
				files.push(rel);
			}
		}
	};
	walk(rootDir, 0);
	return files;
}

function classifyPackageJson(pkgRaw: string, relDir: string, allFiles: string[]): DiscoveredComponent | null {
	let pkg: Record<string, unknown> = {};
	try {
		pkg = JSON.parse(pkgRaw);
	} catch {
		return null;
	}
	const deps = {
		...((pkg.dependencies as Record<string, string>) || {}),
		...((pkg.devDependencies as Record<string, string>) || {}),
	};
	const scripts = (pkg.scripts as Record<string, string>) || {};
	const name = String(pkg.name || (relDir === "." ? "root-app" : path.basename(relDir)));

	const evidence: string[] = [`${relDir === "." ? "" : `${relDir}/`}package.json`];
	const depNames = Object.keys(deps);

	// Package manager detection
	const prefix = relDir === "." ? "" : `${relDir}/`;
	const pm = allFiles.includes(`${prefix}pnpm-lock.yaml`)
		? "pnpm"
		: allFiles.includes(`${prefix}yarn.lock`)
			? "yarn"
			: allFiles.includes(`${prefix}bun.lockb`) || allFiles.includes(`${prefix}bun.lock`)
				? "bun"
				: "npm";

	// Bot detection (Telegram / Discord / WhatsApp)
	const botLibs = [
		"telegraf",
		"grammy",
		"node-telegram-bot-api",
		"discord.js",
		"whatsapp-web.js",
		"@whiskeysockets/baileys",
	];
	const matchedBot = botLibs.find((b) => deps[b]);
	if (matchedBot) {
		evidence.push(`Bot SDK dependency: ${matchedBot}`);
		const hasWebServer = Boolean(deps.express || deps.fastify || deps.hono);
		return {
			name,
			directory: relDir,
			role: "bot",
			framework: matchedBot,
			language: deps.typescript ? "TypeScript" : "JavaScript",
			version: deps[matchedBot],
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			startCommand: scripts.start ? `${pm} run start` : "node index.js",
			requiresPublicPort: hasWebServer,
			suggestedPort: hasWebServer ? 3000 : undefined,
			certainty: "confirmed",
			confidenceScore: 92,
			evidence,
			dependsOn: [],
		};
	}

	// Worker / Cron detection
	if ((deps.bullmq || deps.bull || deps.agenda || deps["node-cron"]) && !deps.next && !deps.react && !deps.express && !deps["@nestjs/core"]) {
		const lib = deps.bullmq ? "BullMQ Worker" : deps["node-cron"] ? "Scheduled Cron Job" : "Background Worker";
		evidence.push(`Worker/Queue dependency detected`);
		return {
			name,
			directory: relDir,
			role: deps["node-cron"] ? "cron" : "worker",
			framework: lib,
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			startCommand: scripts.start ? `${pm} run start` : "node index.js",
			requiresPublicPort: false,
			certainty: "confirmed",
			confidenceScore: 88,
			evidence,
			dependsOn: deps.bullmq || deps.bull || deps.ioredis ? ["redis"] : [],
		};
	}

	// Frontend / Fullstack / Backend frameworks
	if (deps.next) {
		evidence.push(`next@${deps.next}`);
		const nextCfg = safeReadText(path.join(relDir, "next.config.mjs")) || safeReadText(path.join(relDir, "next.config.js"));
		const isStaticExport = /output:\s*["']export["']/.test(nextCfg);
		return {
			name,
			directory: relDir,
			role: isStaticExport ? "static" : "fullstack",
			framework: "Next.js",
			language: deps.typescript ? "TypeScript" : "JavaScript",
			version: deps.next,
			packageManager: pm,
			buildStrategy: isStaticExport ? "static" : "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : "next build",
			startCommand: isStaticExport ? undefined : scripts.start ? `${pm} run start` : "next start",
			outputDirectory: isStaticExport ? "out" : ".next",
			suggestedPort: isStaticExport ? undefined : 3000,
			requiresPublicPort: !isStaticExport,
			certainty: "confirmed",
			confidenceScore: 95,
			evidence,
			dependsOn: [],
		};
	}

	if (deps.nuxt) {
		evidence.push(`nuxt@${deps.nuxt}`);
		return {
			name,
			directory: relDir,
			role: "fullstack",
			framework: "Nuxt",
			language: "TypeScript",
			version: deps.nuxt,
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: `${pm} run build`,
			startCommand: "node .output/server/index.mjs",
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 93,
			evidence,
			dependsOn: [],
		};
	}

	if (deps["@sveltejs/kit"]) {
		evidence.push(`@sveltejs/kit@${deps["@sveltejs/kit"]}`);
		return {
			name,
			directory: relDir,
			role: "fullstack",
			framework: "SvelteKit",
			language: "TypeScript",
			version: deps["@sveltejs/kit"],
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: `${pm} run build`,
			startCommand: scripts.start || "node build",
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 91,
			evidence,
			dependsOn: [],
		};
	}

	if (deps.astro) {
		evidence.push(`astro@${deps.astro}`);
		return {
			name,
			directory: relDir,
			role: "static",
			framework: "Astro",
			language: "TypeScript",
			version: deps.astro,
			packageManager: pm,
			buildStrategy: "static",
			installCommand: `${pm} install`,
			buildCommand: `${pm} run build`,
			outputDirectory: "dist",
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 92,
			evidence,
			dependsOn: [],
		};
	}

	if (deps["@angular/core"]) {
		evidence.push(`@angular/core@${deps["@angular/core"]}`);
		return {
			name,
			directory: relDir,
			role: "frontend",
			framework: "Angular",
			language: "TypeScript",
			version: deps["@angular/core"],
			packageManager: pm,
			buildStrategy: "static",
			installCommand: `${pm} install`,
			buildCommand: `${pm} run build`,
			outputDirectory: "dist",
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 91,
			evidence,
			dependsOn: [],
		};
	}

	if (deps.react || deps.vue || deps.svelte) {
		const fw = deps.react ? "React" : deps.vue ? "Vue" : "Svelte";
		evidence.push(`${fw} frontend dependency`);
		return {
			name,
			directory: relDir,
			role: "frontend",
			framework: fw,
			language: deps.typescript ? "TypeScript" : "JavaScript",
			version: deps.react || deps.vue || deps.svelte,
			packageManager: pm,
			buildStrategy: "static",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : "vite build",
			outputDirectory: "dist",
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 92,
			evidence,
			dependsOn: [],
		};
	}

	if (deps["@nestjs/core"]) {
		evidence.push(`@nestjs/core@${deps["@nestjs/core"]}`);
		return {
			name,
			directory: relDir,
			role: "backend",
			framework: "NestJS",
			language: "TypeScript",
			version: deps["@nestjs/core"],
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : "nest build",
			startCommand: scripts["start:prod"] || scripts.start || "node dist/main.js",
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 94,
			evidence,
			dependsOn: [],
		};
	}

	if (deps.express || deps.fastify || deps.hono || deps.koa) {
		const fw = deps.express ? "Express.js" : deps.fastify ? "Fastify" : deps.hono ? "Hono" : "Koa";
		evidence.push(`Node.js HTTP framework: ${fw}`);
		return {
			name,
			directory: relDir,
			role: "backend",
			framework: fw,
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			startCommand: scripts.start ? `${pm} run start` : "node index.js",
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 92,
			evidence,
			dependsOn: [],
		};
	}

	// Live Server / Static Server (e.g. live-server, http-server, serve, vite preview)
	const startAndDev = `${scripts.start || ""} ${scripts.dev || ""}`.toLowerCase();
	if (
		deps["live-server"] ||
		deps["http-server"] ||
		deps.serve ||
		/\b(live-server|http-server|serve|browser-sync|vite preview)\b/.test(startAndDev)
	) {
		const isCompiled = Boolean(scripts.build);
		evidence.push("Live/static server package or script detected");
		return {
			name,
			directory: relDir,
			role: isCompiled ? "static" : "backend",
			framework: "Live Server",
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: isCompiled ? "static" : "railpack",
			installCommand: `${pm} install`,
			buildCommand: isCompiled ? `${pm} run build` : undefined,
			startCommand: scripts.start
				? `${pm} run start`
				: "npx serve -s . -l $PORT",
			outputDirectory: isCompiled ? "dist" : ".",
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 90,
			evidence,
			dependsOn: [],
		};
	}

	// Non-framework Static Site that requires compilation (Tailwind CLI, Sass, Parcel, esbuild, Webpack, Gulp, 11ty, Vite vanilla)
	const staticBuildTools = [
		"@11ty/eleventy",
		"tailwindcss",
		"@tailwindcss/cli",
		"sass",
		"postcss-cli",
		"parcel",
		"esbuild",
		"webpack",
		"gulp",
		"grunt",
		"vite",
	];
	const matchedStaticTool = staticBuildTools.find((t) => deps[t]);
	if (
		(matchedStaticTool && !scripts.start) ||
		(relDir === "." && Boolean(scripts.build) && !scripts.start && !pkg.main)
	) {
		const fw = deps["@11ty/eleventy"]
			? "Eleventy (11ty)"
			: deps.tailwindcss || deps["@tailwindcss/cli"]
				? "Tailwind Static Site"
				: "Compiled Static Site";
		const buildStr = String(scripts.build || "");
		const outDir = /\b_site\b/.test(buildStr)
			? "_site"
			: /\bpublic\b/.test(buildStr)
				? "public"
				: /\bbuild\b/.test(buildStr)
					? "build"
					: /\bout\b/.test(buildStr)
						? "out"
						: allFiles.includes(`${prefix}public/index.html`)
							? "public"
							: allFiles.includes(`${prefix}build/index.html`)
								? "build"
								: "dist";
		evidence.push(
			matchedStaticTool
				? `Static compiler/bundler detected: ${matchedStaticTool}`
				: "Non-framework build script without server start",
		);
		return {
			name,
			directory: relDir,
			role: "static",
			framework: fw,
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: "static",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			outputDirectory: outDir,
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 90,
			evidence,
			dependsOn: [],
		};
	}

	// Non-framework Node.js / TypeScript / Bun server (no Express/Nest, just node/tsx/start/main)
	const vanillaEntry = ["server.js", "app.js", "index.js", "main.js", "src/index.ts", "index.ts"].find(
		(e) => allFiles.includes(`${prefix}${e}`),
	);
	if (scripts.start || pkg.main || (relDir === "." && vanillaEntry)) {
		const entry = String(pkg.main || vanillaEntry || "index.js");
		evidence.push(
			scripts.start ? "package.json start script" : `Entry point: ${entry}`,
		);
		return {
			name,
			directory: relDir,
			role: "backend",
			framework: deps.typescript ? "TypeScript (Vanilla)" : "Node.js (Vanilla)",
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			startCommand: scripts.start ? `${pm} run start` : `node ${entry}`,
			suggestedPort: 3000,
			requiresPublicPort: true,
			certainty: "strong_inference",
			confidenceScore: 86,
			evidence,
			dependsOn: [],
		};
	}

	// Shared library inside a monorepo (no start script, only build/types)
	if (relDir !== "." && !scripts.start && !scripts.dev && depNames.length >= 0) {
		return {
			name,
			directory: relDir,
			role: "shared",
			framework: "Shared Package",
			language: deps.typescript ? "TypeScript" : "JavaScript",
			packageManager: pm,
			buildStrategy: "railpack",
			installCommand: `${pm} install`,
			buildCommand: scripts.build ? `${pm} run build` : undefined,
			requiresPublicPort: false,
			certainty: "strong_inference",
			confidenceScore: 78,
			evidence: [...evidence, "No start script; treated as shared library"],
			dependsOn: [],
		};
	}

	return null;
}

function detectEnvVarsFromFiles(rootDir: string, relFiles: string[]): DetectedEnvVar[] {
	const found = new Map<string, DetectedEnvVar>();
	const ignored = new Set(["NODE_ENV", "PORT", "PATH", "HOME", "PWD"]);

	// 1. .env.example / .env.sample
	for (const envFile of relFiles.filter((f) => /\.env\.(example|sample|template)$/i.test(f))) {
		const raw = safeReadText(path.join(rootDir, envFile));
		for (const line of raw.split(/\r?\n/)) {
			const m = /^\s*([A-Z][A-Z0-9_]{1,60})\s*=/.exec(line);
			if (m?.[1] && !ignored.has(m[1])) {
				found.set(m[1], { name: m[1], required: true, source: envFile });
			}
		}
	}

	// 2. Source code references (process.env.X, os.getenv("X"), os.environ["X"])
	const codeFiles = relFiles
		.filter((f) => /\.(ts|tsx|js|jsx|mjs|py|go|php|rb)$/i.test(f))
		.slice(0, 40);

	for (const rel of codeFiles) {
		const raw = safeReadText(path.join(rootDir, rel), 8192);
		for (const m of raw.matchAll(/process\.env\.([A-Z][A-Z0-9_]{1,60})/g)) {
			if (m[1] && !ignored.has(m[1]) && !found.has(m[1])) {
				found.set(m[1], { name: m[1], required: false, source: rel });
			}
		}
		for (const m of raw.matchAll(/os\.(?:getenv|environ\.get)\(\s*["']([A-Z][A-Z0-9_]{1,60})["']/g)) {
			if (m[1] && !ignored.has(m[1]) && !found.has(m[1])) {
				found.set(m[1], { name: m[1], required: false, source: rel });
			}
		}
	}

	return Array.from(found.values()).slice(0, 40);
}

const AiDiscoveryEnrichmentSchema = z.object({
	summary: z.string().optional(),
	projectType: z.enum(["single", "fullstack", "monorepo", "compose", "unknown"]).optional(),
	additionalQuestions: z.array(z.string()).optional(),
});

export async function discoverRepositoryArchitecture(params: {
	rootDirectory: string;
	organizationId?: string;
	applicationId?: string;
	enableAi?: boolean;
}): Promise<ProjectDiscoveryReport> {
	const rootDir = params.rootDirectory;
	const files = listProjectFiles(rootDir, 3);
	const hatdotCfg = loadHatDotConfig(rootDir);
	const baseDetection = detectFrameworkFromDirectorySync(rootDir);

	const components: DiscoveredComponent[] = [];
	const conflicts: string[] = [];
	const questionsForCustomer: string[] = [];

	// Check Docker Compose
	const hasCompose = files.some((f) =>
		/^(docker-compose|compose)\.(ya?ml)$/i.test(path.basename(f)),
	);
	if (hasCompose) {
		components.push({
			name: "docker-compose-stack",
			directory: ".",
			role: "docker_compose",
			framework: "Docker Compose",
			language: "Docker",
			buildStrategy: "compose",
			requiresPublicPort: true,
			certainty: "confirmed",
			confidenceScore: 95,
			evidence: ["docker-compose.yml / compose.yaml"],
			dependsOn: [],
		});
	}

	// Scan all package.json manifests (root + subdirectories for monorepos)
	const pkgJsonFiles = files.filter((f) => path.basename(f) === "package.json");
	for (const relPkg of pkgJsonFiles) {
		const relDir = path.dirname(relPkg) === "." ? "." : path.dirname(relPkg);
		const raw = safeReadText(path.join(rootDir, relPkg));
		const comp = classifyPackageJson(raw, relDir, files);
		if (comp) {
			components.push(comp);
		}
	}

	// Python projects (Django / FastAPI / Flask / Telegram or Discord bots / Celery)
	const pyManifests = files.filter(
		(f) => path.basename(f) === "requirements.txt" || path.basename(f) === "pyproject.toml",
	);
	for (const relPy of pyManifests) {
		const relDir = path.dirname(relPy) === "." ? "." : path.dirname(relPy);
		const raw = safeReadText(path.join(rootDir, relPy)).toLowerCase();
		const name = relDir === "." ? "python-app" : path.basename(relDir);
		if (raw.includes("python-telegram-bot") || raw.includes("aiogram") || raw.includes("discord.py")) {
			components.push({
				name,
				directory: relDir,
				role: "bot",
				framework: raw.includes("discord.py") ? "discord.py Bot" : "Python Telegram Bot",
				language: "Python",
				packageManager: relPy.endsWith("pyproject.toml") ? "poetry" : "pip",
				buildStrategy: "railpack",
				installCommand: "pip install -r requirements.txt",
				startCommand: "python main.py",
				requiresPublicPort: false,
				certainty: "confirmed",
				confidenceScore: 90,
				evidence: [relPy],
				dependsOn: [],
			});
		} else if (raw.includes("django") || raw.includes("fastapi") || raw.includes("flask")) {
			const fw = raw.includes("django") ? "Django" : raw.includes("fastapi") ? "FastAPI" : "Flask";
			components.push({
				name,
				directory: relDir,
				role: "backend",
				framework: fw,
				language: "Python",
				packageManager: "pip",
				buildStrategy: "railpack",
				installCommand: "pip install -r requirements.txt",
				startCommand:
					fw === "FastAPI"
						? "uvicorn main:app --host 0.0.0.0 --port $PORT"
						: fw === "Django"
							? "gunicorn config.wsgi:application --bind 0.0.0.0:$PORT"
							: "gunicorn app:app --bind 0.0.0.0:$PORT",
				suggestedPort: 8000,
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 92,
				evidence: [relPy],
				dependsOn: [],
			});
		}
	}

	// Non-JS Static Site Generators (Hugo, MkDocs, Jekyll, Zola) & Non-Framework Runtimes (Vanilla Python, PHP, Deno, Procfile)
	if (components.length === 0) {
		if (files.includes("hugo.toml") || files.includes("hugo.yaml")) {
			components.push({
				name: "hugo-site",
				directory: ".",
				role: "static",
				framework: "Hugo",
				language: "Go/Markdown",
				buildStrategy: "static",
				buildCommand: "hugo --minify",
				outputDirectory: "public",
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 94,
				evidence: ["hugo.toml / hugo.yaml"],
				dependsOn: [],
			});
		} else if (files.includes("mkdocs.yml")) {
			components.push({
				name: "mkdocs-site",
				directory: ".",
				role: "static",
				framework: "MkDocs",
				language: "Python/Markdown",
				buildStrategy: "static",
				installCommand: "pip install mkdocs",
				buildCommand: "mkdocs build",
				outputDirectory: "site",
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 92,
				evidence: ["mkdocs.yml"],
				dependsOn: [],
			});
		} else if (files.includes("_config.yml") && files.includes("Gemfile")) {
			components.push({
				name: "jekyll-site",
				directory: ".",
				role: "static",
				framework: "Jekyll",
				language: "Ruby",
				packageManager: "bundler",
				buildStrategy: "static",
				installCommand: "bundle install",
				buildCommand: "bundle exec jekyll build",
				outputDirectory: "_site",
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 92,
				evidence: ["_config.yml", "Gemfile"],
				dependsOn: [],
			});
		} else if (files.includes("deno.json") || files.includes("deno.jsonc")) {
			components.push({
				name: "deno-app",
				directory: ".",
				role: "backend",
				framework: "Deno",
				language: "TypeScript",
				buildStrategy: "railpack",
				startCommand: "deno task start",
				suggestedPort: 8000,
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 90,
				evidence: ["deno.json"],
				dependsOn: [],
			});
		} else if (files.includes("index.php") && !files.includes("composer.json") && !files.includes("wp-config-sample.php")) {
			components.push({
				name: "php-app",
				directory: ".",
				role: "backend",
				framework: "PHP (Vanilla)",
				language: "PHP",
				buildStrategy: "railpack",
				startCommand: "php -S 0.0.0.0:$PORT",
				suggestedPort: 8080,
				requiresPublicPort: true,
				certainty: "confirmed",
				confidenceScore: 88,
				evidence: ["index.php"],
				dependsOn: [],
			});
		} else if (files.includes("Procfile")) {
			const procRaw = safeReadText(path.join(rootDir, "Procfile"));
			const webLine = /^web:\s*(.+)$/m.exec(procRaw);
			const workerLine = /^worker:\s*(.+)$/m.exec(procRaw);
			components.push({
				name: "procfile-app",
				directory: ".",
				role: webLine ? "backend" : "worker",
				framework: "Procfile",
				language: baseDetection.language || "Auto",
				buildStrategy: "railpack",
				startCommand: (webLine?.[1] || workerLine?.[1] || "").trim() || undefined,
				suggestedPort: webLine ? 3000 : undefined,
				requiresPublicPort: Boolean(webLine),
				certainty: "confirmed",
				confidenceScore: 90,
				evidence: ["Procfile"],
				dependsOn: [],
			});
		} else {
			const pyEntry = ["main.py", "app.py", "server.py"].find((f) => files.includes(f));
			if (pyEntry) {
				components.push({
					name: "python-app",
					directory: ".",
					role: "backend",
					framework: "Python (Vanilla)",
					language: "Python",
					packageManager: "pip",
					buildStrategy: "railpack",
					installCommand: files.includes("requirements.txt")
						? "pip install -r requirements.txt"
						: undefined,
					startCommand: `python ${pyEntry}`,
					suggestedPort: 8000,
					requiresPublicPort: true,
					certainty: "strong_inference",
					confidenceScore: 85,
					evidence: [pyEntry],
					dependsOn: [],
				});
			}
		}
	}

	// Fallback to base HatDot detector if no specialized component was added yet
	if (components.length === 0) {
		const hasDockerfile = files.some((f) => path.basename(f) === "Dockerfile");
		const hasIndexHtml = files.includes("index.html");
		const isUnknown =
			!hasDockerfile &&
			!hasIndexHtml &&
			!baseDetection.buildCommand &&
			!baseDetection.startCommand &&
			(baseDetection.framework === "unknown" ||
				baseDetection.framework === "Generic Application" ||
				baseDetection.confidence === "low" ||
				baseDetection.framework === "static" ||
				baseDetection.framework === "custom" ||
				baseDetection.framework === "generic" ||
				baseDetection.language === "unknown");

		components.push({
			name: path.basename(rootDir) || "app",
			directory: ".",
			role: isUnknown
				? "unknown"
				: baseDetection.framework === "static" || hasIndexHtml
					? "static"
					: "backend",
			framework:
				hasDockerfile && baseDetection.framework === "unknown"
					? "Dockerfile"
					: hasIndexHtml && baseDetection.framework === "unknown"
						? "Static HTML"
						: baseDetection.framework,
			language: baseDetection.language,
			packageManager: baseDetection.packageManager,
			buildStrategy: hasDockerfile
				? "dockerfile"
				: hasIndexHtml && baseDetection.framework === "unknown"
					? "static"
					: baseDetection.buildType,
			buildCommand: baseDetection.buildCommand,
			startCommand: baseDetection.startCommand,
			publishDirectory: baseDetection.publishDirectory,
			suggestedPort: baseDetection.suggestedPort,
			requiresPublicPort: !isUnknown,
			certainty: isUnknown ? "uncertain" : "confirmed",
			confidenceScore: isUnknown ? 35 : 88,
			evidence: files.slice(0, 5),
			dependsOn: [],
		} as DiscoveredComponent & { publishDirectory?: string });
	}

	// Detect conflicting lockfiles
	const lockfiles = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"].filter(
		(l) => files.includes(l),
	);
	if (lockfiles.length > 1) {
		conflicts.push(
			`Multiple Node.js lockfiles found in root: ${lockfiles.join(", ")}.`,
		);
	}

	const detectedEnvVars = detectEnvVarsFromFiles(rootDir, files);
	const deployable = components.filter((c) => c.role !== "shared");
	const projectType: ProjectDiscoveryReport["projectType"] = hasCompose
		? "compose"
		: deployable.length > 1
			? components.some((c) => c.role === "frontend" || c.role === "static") &&
				components.some((c) => c.role === "backend")
				? "fullstack"
				: "monorepo"
			: components[0]?.role === "unknown"
				? "unknown"
				: "single";

	const requiredServices = (baseDetection.requiredServices ?? []).map((s) => ({
		type: s.type,
		name: s.name,
		reason: s.description,
	}));

	const overallConfidence = Math.round(
		components.reduce((acc, c) => acc + c.confidenceScore, 0) /
		Math.max(1, components.length),
	);

	if (projectType === "unknown") {
		questionsForCustomer.push(
			"Could not automatically confirm the build and start commands. Please specify the build command, start command, or Dockerfile path.",
		);
	}

	let usedAi = false;
	let aiProviderType: string | undefined;
	let aiModelId: string | undefined;
	let aiSummary: string | undefined;

	if (params.enableAi !== false) {
		const aiPrompt = redactSecretsFromText(
			JSON.stringify({
				files: files.slice(0, 80),
				deterministicComponents: components.map((c) => ({
					name: c.name,
					dir: c.directory,
					role: c.role,
					framework: c.framework,
					language: c.language,
					certainty: c.certainty,
				})),
				requiredServices,
				conflicts,
			}),
		);

		const aiRes = await runAiTask({
			taskKey: projectType === "monorepo" || projectType === "fullstack"
				? "monorepo_analysis"
				: "project_discovery",
			systemPrompt:
				"You are a senior DevOps architect. Analyze the redacted repository structure and return JSON with keys: summary (1-2 sentences), projectType ('single'|'fullstack'|'monorepo'|'compose'|'unknown'), additionalQuestions (string[]).",
			userPrompt: aiPrompt,
			jsonMode: true,
			organizationId: params.organizationId,
			applicationId: params.applicationId,
		});

		if (aiRes.usedAi && aiRes.content) {
			usedAi = true;
			aiProviderType = aiRes.providerType;
			aiModelId = aiRes.modelId;
			try {
				const parsed = AiDiscoveryEnrichmentSchema.safeParse(
					JSON.parse(aiRes.content),
				);
				if (parsed.success) {
					aiSummary = parsed.data.summary;
					if (parsed.data.additionalQuestions) {
						questionsForCustomer.push(...parsed.data.additionalQuestions.slice(0, 3));
					}
				}
			} catch {
				// Non-fatal: deterministic report remains intact
			}
		}
	}

	return {
		rootDirectory: rootDir,
		projectType,
		hasHatDotYaml: hatdotCfg.found,
		components,
		requiredServices,
		detectedEnvVars,
		conflicts,
		questionsForCustomer: Array.from(new Set(questionsForCustomer)),
		overallConfidence,
		usedAi,
		aiProviderType,
		aiModelId,
		aiSummary,
	};
}