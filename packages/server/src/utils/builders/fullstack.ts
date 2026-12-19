import fs from "node:fs";
import path from "node:path";
import { paths } from "@dokploy/server/constants";
import { getCreateFileCommand } from "../docker/utils";
import { getDockerCommand } from "./docker-file";
import type { ApplicationNested } from ".";

export interface FullstackPair {
	baseCodeDir: string;
	frontendDir: string;
	backendDir: string;
	frontendType: "node-static" | "html";
	backendType: "node" | "python" | "go";
	backendStartCmd: string;
	backendHasBuildScript: boolean;
}

const FRONTEND_DIR_NAMES = ["frontend", "client", "web", "ui", "site"];
const BACKEND_DIR_NAMES = ["backend", "server", "api"];
const IGNORED_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "venv", ".venv", "__pycache__"]);

function readPackageJson(dir: string): Record<string, any> | null {
	try {
		const p = path.join(dir, "package.json");
		if (!fs.existsSync(p)) return null;
		return JSON.parse(fs.readFileSync(p, "utf8"));
	} catch {
		return null;
	}
}

function detectBackendCandidate(dir: string): {
	backendType: "node" | "python" | "go";
	backendStartCmd: string;
	backendHasBuildScript: boolean;
} | null {
	const pkg = readPackageJson(dir);
	if (pkg) {
		const scripts = pkg.scripts || {};
		const startScript =
			typeof scripts["start:prod"] === "string"
				? "npm run start:prod"
				: typeof scripts.start === "string"
					? "npm start"
					: fs.existsSync(path.join(dir, "dist/index.js"))
						? "node dist/index.js"
						: fs.existsSync(path.join(dir, "dist/server.js"))
							? "node dist/server.js"
							: fs.existsSync(path.join(dir, "server.js"))
								? "node server.js"
								: fs.existsSync(path.join(dir, "index.js"))
									? "node index.js"
									: fs.existsSync(path.join(dir, "app.js"))
										? "node app.js"
										: "npm start";
		return {
			backendType: "node",
			backendStartCmd: startScript,
			backendHasBuildScript: typeof scripts.build === "string" && scripts.build.trim().length > 0,
		};
	}

	if (
		fs.existsSync(path.join(dir, "requirements.txt")) ||
		fs.existsSync(path.join(dir, "pyproject.toml"))
	) {
		const reqText = fs.existsSync(path.join(dir, "requirements.txt"))
			? fs.readFileSync(path.join(dir, "requirements.txt"), "utf8").toLowerCase()
			: "";
		const pyFiles = fs.readdirSync(dir).filter((f) => f.endsWith(".py"));
		const entryFile =
			pyFiles.includes("main.py")
				? "main"
				: pyFiles.includes("app.py")
					? "app"
					: pyFiles.includes("server.py")
						? "server"
						: pyFiles[0]?.replace(/\.py$/, "") || "main";

		let startCmd = `python ${entryFile}.py`;
		if (fs.existsSync(path.join(dir, "manage.py"))) {
			startCmd = "python manage.py runserver 0.0.0.0:4000";
		} else if (reqText.includes("uvicorn") || reqText.includes("fastapi")) {
			startCmd = `uvicorn ${entryFile}:app --host 0.0.0.0 --port 4000`;
		} else if (reqText.includes("gunicorn")) {
			startCmd = `gunicorn ${entryFile}:app --bind 0.0.0.0:4000`;
		} else if (reqText.includes("flask")) {
			startCmd = `flask --app ${entryFile} run --host=0.0.0.0 --port=4000`;
		}
		return {
			backendType: "python",
			backendStartCmd: startCmd,
			backendHasBuildScript: false,
		};
	}

	if (fs.existsSync(path.join(dir, "go.mod"))) {
		return {
			backendType: "go",
			backendStartCmd: "./server",
			backendHasBuildScript: true,
		};
	}

	return null;
}

function detectFrontendCandidate(dir: string): "node-static" | "html" | null {
	const pkg = readPackageJson(dir);
	if (pkg && typeof pkg.scripts?.build === "string") {
		return "node-static";
	}
	if (fs.existsSync(path.join(dir, "index.html"))) {
		return "html";
	}
	return null;
}

export function detectFullstackPair(baseCodeDir: string): FullstackPair | null {
	if (!baseCodeDir || !fs.existsSync(baseCodeDir)) return null;

	// Never override explicit root Dockerfile or docker-compose
	if (
		fs.existsSync(path.join(baseCodeDir, "Dockerfile")) ||
		fs.existsSync(path.join(baseCodeDir, "docker-compose.yml")) ||
		fs.existsSync(path.join(baseCodeDir, "docker-compose.yaml"))
	) {
		return null;
	}

	// If root itself is a normal single-app (has src/, app.py, main.py, pom.xml, etc.), skip
	const rootPkg = readPackageJson(baseCodeDir);
	if (
		rootPkg &&
		(rootPkg.dependencies?.express ||
			rootPkg.dependencies?.fastify ||
			rootPkg.dependencies?.next ||
			rootPkg.dependencies?.react ||
			rootPkg.dependencies?.vue ||
			rootPkg.dependencies?.["@nestjs/core"])
	) {
		return null;
	}

	let entries: fs.Dirent[] = [];
	try {
		entries = fs.readdirSync(baseCodeDir, { withFileTypes: true });
	} catch {
		return null;
	}

	const subdirs = entries
		.filter((e) => e.isDirectory() && !IGNORED_DIRS.has(e.name) && !e.name.startsWith("."))
		.map((e) => e.name);

	const frontendDir =
		subdirs.find((d) => FRONTEND_DIR_NAMES.includes(d.toLowerCase())) ||
		subdirs.find((d) => {
			const low = d.toLowerCase();
			return !BACKEND_DIR_NAMES.includes(low) && detectFrontendCandidate(path.join(baseCodeDir, d)) !== null;
		});

	const backendDir =
		subdirs.find((d) => BACKEND_DIR_NAMES.includes(d.toLowerCase())) ||
		subdirs.find((d) => {
			const low = d.toLowerCase();
			return d !== frontendDir && !FRONTEND_DIR_NAMES.includes(low) && detectBackendCandidate(path.join(baseCodeDir, d)) !== null;
		});

	if (!frontendDir || !backendDir || frontendDir === backendDir) {
		return null;
	}

	const frontendType = detectFrontendCandidate(path.join(baseCodeDir, frontendDir));
	const backendInfo = detectBackendCandidate(path.join(baseCodeDir, backendDir));
	if (!frontendType || !backendInfo) {
		return null;
	}

	return {
		baseCodeDir,
		frontendDir,
		backendDir,
		frontendType,
		...backendInfo,
	};
}

export function generateFullstackNginxConfig(): string {
	return `worker_processes auto;

events {
  worker_connections 1024;
}

http {
  include       mime.types;
  default_type  application/octet-stream;
  sendfile      on;
  keepalive_timeout 65;

  gzip on;
  gzip_vary on;
  gzip_proxied any;
  gzip_types text/plain text/css application/json application/javascript text/xml application/xml image/svg+xml;

  access_log /dev/stdout;
  error_log /dev/stderr;

  upstream backend_upstream {
    server 127.0.0.1:4000;
  }

  server {
    listen 80;
    server_name localhost;
    root /usr/share/nginx/html;
    index index.html index.htm;

    location ~ ^/(api|auth|graphql|health|ws|socket\\.io|uploads)(/|$) {
      proxy_pass http://backend_upstream;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_read_timeout 120s;
    }

    location ~* \\.(?:css|js|jpg|jpeg|gif|png|ico|svg|woff|woff2|ttf|eot|webp|avif|wasm|json)$ {
      expires 1y;
      add_header Cache-Control "public, max-age=31536000, immutable";
      try_files $uri =404;
    }

    location / {
      add_header Cache-Control "no-cache";
      try_files $uri $uri/ /index.html;
    }
  }
}
`;
}

export function generateFullstackDockerfile(pair: FullstackPair): string {
	const lines: string[] = [];

	// Stage 1: Frontend build
	if (pair.frontendType === "node-static") {
		lines.push(
			"FROM node:22-alpine AS frontend-builder",
			"WORKDIR /frontend",
			`COPY ${pair.frontendDir}/package*.json ./`,
			"RUN npm install --include=dev --include=optional || npm install --legacy-peer-deps --include=dev",
			`COPY ${pair.frontendDir}/ .`,
			"RUN npm run build",
			'RUN mkdir -p /frontend-dist && for d in dist build out public .output/public; do if [ -d "/frontend/$d" ]; then cp -r "/frontend/$d/." /frontend-dist/; break; fi; done',
			"",
		);
	} else {
		lines.push(
			"FROM alpine:3.20 AS frontend-builder",
			"WORKDIR /frontend-dist",
			`COPY ${pair.frontendDir}/ .`,
			"",
		);
	}

	// Stage 2: Backend + Nginx unified runtime
	if (pair.backendType === "node") {
		lines.push(
			"FROM node:22-alpine",
			"RUN apk add --no-cache nginx",
			"WORKDIR /app/backend",
			`COPY ${pair.backendDir}/package*.json ./`,
			"RUN npm install --include=dev --include=optional || npm install --legacy-peer-deps --include=dev",
			`COPY ${pair.backendDir}/ .`,
			...(pair.backendHasBuildScript ? ["RUN npm run build"] : []),
		);
	} else if (pair.backendType === "python") {
		lines.push(
			"FROM python:3.12-slim",
			"RUN apt-get update && apt-get install -y --no-install-recommends nginx && rm -rf /var/lib/apt/lists/*",
			"WORKDIR /app/backend",
			`COPY ${pair.backendDir}/ .`,
			"RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi",
		);
	} else {
		lines.push(
			"FROM golang:1.23-alpine AS backend-builder",
			"WORKDIR /backend",
			`COPY ${pair.backendDir}/ .`,
			"RUN go build -o server .",
			"",
			"FROM alpine:3.20",
			"RUN apk add --no-cache nginx ca-certificates",
			"WORKDIR /app/backend",
			"COPY --from=backend-builder /backend/server /app/backend/server",
		);
	}

	lines.push(
		"COPY --from=frontend-builder /frontend-dist /usr/share/nginx/html",
		"COPY nginx.fullstack.conf /etc/nginx/nginx.conf",
		"COPY start.fullstack.sh /app/start.fullstack.sh",
		"RUN chmod +x /app/start.fullstack.sh",
		"EXPOSE 80",
		'CMD ["/app/start.fullstack.sh"]',
	);

	return lines.join("\n");
}

export function getFullstackCommand(
	application: ApplicationNested,
	pair: FullstackPair,
): string {
	const { APPLICATIONS_PATH } = paths(!!(application.buildServerId || application.serverId));
	const baseCodeDir = pair.baseCodeDir || path.join(APPLICATIONS_PATH, application.appName, "code");

	const startScript = `#!/bin/sh
set -e
cd /app/backend
export PORT=4000
export HOST=0.0.0.0
(
  while true; do
    echo "[HatDot Fullstack] Starting backend (${pair.backendStartCmd}) on internal port 4000..."
    ${pair.backendStartCmd} || true
    echo "[HatDot Fullstack] Backend exited, restarting in 2s..."
    sleep 2
  done
) &
echo "[HatDot Fullstack] Starting Nginx reverse proxy on port 80..."
exec nginx -g "daemon off;"
`;

	let command = "";
	command += 'echo "Detected Full-Stack repository (frontend: ' + pair.frontendDir + ', backend: ' + pair.backendDir + '). Building unified full-stack container..." ;\n';
	command += getCreateFileCommand(baseCodeDir, "nginx.fullstack.conf", generateFullstackNginxConfig());
	command += getCreateFileCommand(baseCodeDir, "start.fullstack.sh", startScript);
	command += getCreateFileCommand(baseCodeDir, "Dockerfile.fullstack", generateFullstackDockerfile(pair));
	command += getDockerCommand({
		...application,
		buildType: "dockerfile",
		dockerfile: "Dockerfile.fullstack",
		dockerContextPath: ".",
	});
	return command;
}

export function getApplicationBaseCodeDir(application: ApplicationNested): string {
	const serverId = application.buildServerId || application.serverId;
	const { APPLICATIONS_PATH } = paths(!!serverId);
	return path.join(APPLICATIONS_PATH, application.appName, "code");
}
