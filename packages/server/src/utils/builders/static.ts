import { getDockerCommand } from "@dokploy/server/utils/builders/docker-file";
import { getCreateFileCommand } from "../docker/utils";
import { getBuildAppDirectory } from "../filesystem/directory";
import type { ApplicationNested } from ".";

export const generateNginxConfig = (isSpa: boolean): string => `
worker_processes auto;

events {
  worker_connections 1024;
}

http {
  include       mime.types;
  default_type  application/octet-stream;

  sendfile        on;
  keepalive_timeout  65;

  # Gzip compression
  gzip on;
  gzip_vary on;
  gzip_proxied any;
  gzip_comp_level 6;
  gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript image/svg+xml;

  access_log /dev/stdout;
  error_log /dev/stderr;

  server {
    listen 80;
    server_name localhost;
    root /usr/share/nginx/html;
    index index.html index.htm;

    # Custom 404 page if present
    error_page 404 /404.html;
    location = /404.html {
      internal;
    }

    # Static assets: immutable cache, strict 404 (never rewrite assets to index.html)
    location ~* \\.(?:css|js|jpg|jpeg|gif|png|ico|svg|woff|woff2|ttf|eot|webp|avif|wasm|json)$ {
      expires 1y;
      add_header Cache-Control "public, max-age=31536000, immutable";
      try_files $uri =404;
    }

    # API routes should never be rewritten to index.html
    location /api/ {
      try_files $uri =404;
    }

    # HTML / SPA fallback configuration
    location / {
      add_header Cache-Control "no-cache";
      ${
				isSpa
					? "try_files $uri $uri/ /index.html;"
					: "try_files $uri $uri/ /index.html =404;"
			}
    }
  }
}
`;

export const generateStaticDockerfile = (publishDirectory = "."): string =>
	[
		"FROM nginx:alpine",
		"WORKDIR /usr/share/nginx/html/",
		"COPY nginx.conf /etc/nginx/nginx.conf",
		`COPY ${publishDirectory} .`,
		'CMD ["nginx", "-g", "daemon off;"]',
	].join("\n");

export const generateCompiledStaticDockerfile = (
	publishDirectory = "dist",
): string =>
	[
		"FROM node:22-alpine AS builder",
		"WORKDIR /app",
		"COPY package*.json ./",
		"RUN npm install --include=dev --include=optional || npm install --legacy-peer-deps --include=dev",
		"COPY . .",
		"RUN npm run build",
		`RUN if [ ! -d "/app/${publishDirectory}" ]; then mkdir -p "/app/${publishDirectory}" && for d in dist build out public .output/public; do if [ -d "/app/$d" ]; then cp -r "/app/$d/." "/app/${publishDirectory}/"; break; fi; done; fi`,
		"",
		"FROM nginx:alpine",
		"WORKDIR /usr/share/nginx/html/",
		"COPY nginx.conf /etc/nginx/nginx.conf",
		`COPY --from=builder /app/${publishDirectory} .`,
		'CMD ["nginx", "-g", "daemon off;"]',
	].join("\n");

export const getStaticCommand = (application: ApplicationNested) => {
	const { publishDirectory, isStaticSpa } = application;
	const buildAppDirectory = getBuildAppDirectory(application);
	const nginxConfig = generateNginxConfig(Boolean(isStaticSpa));
	const pubDir = publishDirectory?.trim() ? publishDirectory.trim() : ".";

	let command = "";
	// Always write optimized nginx configuration
	command += getCreateFileCommand(buildAppDirectory, "nginx.conf", nginxConfig);

	command += getCreateFileCommand(
		buildAppDirectory,
		".dockerignore",
		[".git", ".env", "Dockerfile", ".dockerignore"].join("\n"),
	);

	command += getCreateFileCommand(
		buildAppDirectory,
		"Dockerfile",
		generateStaticDockerfile(pubDir),
	);

	// Validate document root and auto-adapt Dockerfile if publish directory is missing
	const compiledDockerfile = generateCompiledStaticDockerfile(
		pubDir === "." ? "dist" : pubDir,
	);
	const fallbackDockerfile = generateStaticDockerfile(".");
	const validateScript = `
echo "Validating static document root..." ;
if [ ! -d "${buildAppDirectory}/${pubDir}" ] && [ "${pubDir}" != "." ]; then
  if [ -f "${buildAppDirectory}/package.json" ] && grep -q '"build"' "${buildAppDirectory}/package.json"; then
    echo "ℹ️ Publish directory '${pubDir}' not pre-built, but package.json has a build script. Switching to multi-stage Node.js static build..." ;
    cat << 'EOF_DOCKERFILE' > "${buildAppDirectory}/Dockerfile"
${compiledDockerfile}
EOF_DOCKERFILE
  else
    FOUND_STATIC_DIR="."
    for d in dist build out public frontend client web site; do
      if [ -f "${buildAppDirectory}/$d/index.html" ]; then
        FOUND_STATIC_DIR="$d"
        break
      fi
    done
    echo "⚠️ Warning: Publish directory '${pubDir}' not found in ${buildAppDirectory}, using '$FOUND_STATIC_DIR'" ;
    sed "s|COPY ${pubDir} \\.|COPY $FOUND_STATIC_DIR .|" "${buildAppDirectory}/Dockerfile" > "${buildAppDirectory}/Dockerfile.tmp" && mv "${buildAppDirectory}/Dockerfile.tmp" "${buildAppDirectory}/Dockerfile"
  fi
fi
`;

	command += validateScript;

	command += getDockerCommand({
		...application,
		buildType: "dockerfile",
		dockerfile: "Dockerfile",
	});

	return command;
};
