import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import {
	parseEnvironmentKeyValuePair,
	prepareEnvironmentVariables,
	prepareEnvironmentVariablesForShell,
} from "../docker/utils";
import { getBuildAppDirectory } from "../filesystem/directory";
import { getAuthorizedHostsSync } from "./host-validation";
import type { ApplicationNested } from ".";

const calculateSecretsHash = (envVariables: string[]): string => {
	const hash = createHash("sha256");
	for (const env of envVariables.sort()) {
		hash.update(env);
	}
	return hash.digest("hex");
};

export const getRailpackCommand = (application: ApplicationNested) => {
	const { env, appName, cleanCache } = application;
	const buildAppDirectory = getBuildAppDirectory(application);
	const envVariables = prepareEnvironmentVariablesForShell(
		env,
		application.environment.project.env,
		application.environment.env,
	);

	// Prepare command
	const prepareArgs = [
		"prepare",
		buildAppDirectory,
		"--plan-out",
		`${buildAppDirectory}/railpack-plan.json`,
		"--info-out",
		`${buildAppDirectory}/railpack-info.json`,
	];

	const railpackAuthorizedHosts = getAuthorizedHostsSync(application);
	if (
		railpackAuthorizedHosts.length > 0 &&
		!envVariables.some((e) => e.startsWith("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="))
	) {
		prepareArgs.push("--env", `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${railpackAuthorizedHosts.join(",")}`);
	}
	for (const env of envVariables) {
		prepareArgs.push("--env", env);
	}

	// Calculate secrets hash for layer invalidation
	const secretsHash = calculateSecretsHash(envVariables);

	const cacheKey = cleanCache ? nanoid(10) : undefined;
	// Build command.
	// Use a unique builder name per build so concurrent deployments don't race
	// on a shared "builder-containerd" instance (create/use/rm collisions).
	const builderName = `railpack-${appName}-${nanoid(6)}`;
	const safeRailpackVersion = (
		application.railpackVersion && application.railpackVersion !== "null"
			? application.railpackVersion
			: "0.15.4"
	).replace(/^v/i, "");

	const buildArgs = [
		"buildx",
		"build",
		"--builder",
		builderName,
		"--build-arg",
		`secrets-hash=${secretsHash}`,
		...(cacheKey ? ["--build-arg", `cache-key=${cacheKey}`] : []),
		"--build-arg",
		`BUILDKIT_SYNTAX=ghcr.io/railwayapp/railpack-frontend:v${safeRailpackVersion}`,
		"-f",
		`${buildAppDirectory}/railpack-plan.json`,
		"--output",
		`type=docker,name=${appName}`,
	];

	// Add secrets properly formatted
	// Use prepareEnvironmentVariables (without ForShell) to get raw values for parsing
	const rawEnvVariables = prepareEnvironmentVariables(
		env,
		application.environment.project.env,
		application.environment.env,
	);
	const exportEnvs = [];
	const hasViteAllowedHostsInRaw = rawEnvVariables.some((pair) =>
		pair.startsWith("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="),
	);
	if (railpackAuthorizedHosts.length > 0 && !hasViteAllowedHostsInRaw) {
		const hostVal = railpackAuthorizedHosts.join(",");
		buildArgs.push(
			"--secret",
			"id=__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS,env=__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS",
		);
		exportEnvs.push(
			`export __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${quote([hostVal])}`,
		);
	}
	for (const pair of rawEnvVariables) {
		const [key, value] = parseEnvironmentKeyValuePair(pair);
		if (key && value) {
			buildArgs.push("--secret", `id=${key},env=${key}`);
			exportEnvs.push(`export ${key}=${quote([value])}`);
		}
	}

	buildArgs.push(buildAppDirectory);

	const bashCommand = `

# Ensure we have a builder with containerd (isolated per build)

export RAILPACK_VERSION=${safeRailpackVersion}
if ! command -v railpack >/dev/null 2>&1; then
	# use sudo for non-root so the install can write to /usr/local/bin
	if [ "$(id -u 2>/dev/null)" = "0" ]; then
		SUDO_CMD=""
	elif sudo -n true 2>/dev/null; then
		SUDO_CMD="sudo"
	else
		SUDO_CMD=""
	fi
	$SUDO_CMD bash -c "$(curl -fsSL https://railpack.com/install.sh)"
fi
docker buildx create --name ${builderName} --driver docker-container || true

echo "Preparing Railpack build plan..." ;
railpack ${prepareArgs.join(" ")} || {
	echo "❌ Railpack prepare failed" ;
	docker buildx rm ${builderName} || true
	exit 1;
}
echo "✅ Railpack prepare completed." ;

echo "Building with Railpack frontend..." ;
# Export environment variables for secrets
${exportEnvs.join("\n")}
docker ${buildArgs.join(" ")} || {
	echo "❌ Railpack build failed" ;
	docker buildx rm ${builderName} || true
	exit 1;
}
echo "✅ Railpack build completed." ;
docker buildx rm ${builderName} || true
`;

	return bashCommand;
};
