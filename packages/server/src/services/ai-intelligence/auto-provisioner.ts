/**
 * HatDot AI Auto-Provisioner
 *
 * Inspects discovered project dependencies (databases, caches, required secrets)
 * and automatically provisions missing services when the organization's plan allows,
 * wires connection environment variables without overwriting user-defined values,
 * and ensures HTTP domains never point to reserved database ports.
 */
import crypto from "node:crypto";
import { findEnvironmentById } from "../environment";
import { createMariadb, deployMariadb } from "../mariadb";
import { createMongo, deployMongo } from "../mongo";
import { createMysql, deployMySql } from "../mysql";
import { PlanEntitlementService } from "../plan-entitlement";
import { createPostgres, deployPostgres } from "../postgres";
import { createRedis, deployRedis } from "../redis";
import type { ProjectDiscoveryReport } from "./project-discovery";

const RESERVED_DB_PORTS = new Set([3306, 5432, 6379, 27017, 27018, 27019, 9042, 5672, 11211]);
const AUTO_SECRET_ENV_REGEX = /^(JWT_SECRET|SECRET_KEY|SESSION_SECRET|NEXTAUTH_SECRET|AUTH_SECRET|APP_KEY)$/i;

function parseEnvMap(envText?: string | null): Map<string, string> {
	const map = new Map<string, string>();
	if (!envText) return map;
	for (const rawLine of envText.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eqIdx = line.indexOf("=");
		if (eqIdx <= 0) continue;
		const key = line.slice(0, eqIdx).trim();
		const value = line.slice(eqIdx + 1).trim();
		if (key) map.set(key, value);
	}
	return map;
}

function serializeEnvMap(map: Map<string, string>): string {
	return Array.from(map.entries())
		.map(([k, v]) => `${k}=${v}`)
		.join("\n");
}

export function sanitizeHttpPort(port: number | undefined, fallback = 8080): number {
	if (!port || !Number.isFinite(port) || port < 80 || port >= 32768 || RESERVED_DB_PORTS.has(port)) {
		return fallback;
	}
	return port;
}

export interface AutoProvisionResult {
	provisionedServices: string[];
	reusedServices: string[];
	injectedEnvKeys: string[];
	skippedReasons: string[];
	updatedEnv: string | null;
}

export async function autoProvisionApplicationDependencies(params: {
	application: {
		applicationId: string;
		name: string;
		appName: string;
		env?: string | null;
		environmentId: string;
		serverId?: string | null;
		environment?: {
			env?: string | null;
			project?: {
				organizationId: string;
				env?: string | null;
			};
		};
	};
	discovery: ProjectDiscoveryReport;
	updateApplicationEnv: (applicationId: string, env: string) => Promise<unknown>;
}): Promise<AutoProvisionResult> {
	const provisionedServices: string[] = [];
	const reusedServices: string[] = [];
	const injectedEnvKeys: string[] = [];
	const skippedReasons: string[] = [];

	const { application, discovery } = params;
	const organizationId = application.environment?.project?.organizationId;
	if (!organizationId || !application.environmentId) {
		return {
			provisionedServices,
			reusedServices,
			injectedEnvKeys,
			skippedReasons,
			updatedEnv: null,
		};
	}

	const appEnvMap = parseEnvMap(application.env);
	const existingAllKeys = new Set<string>([
		...appEnvMap.keys(),
		...parseEnvMap(application.environment?.env).keys(),
		...parseEnvMap(application.environment?.project?.env).keys(),
	]);

	const setIfMissing = (key: string, value: string) => {
		if (!existingAllKeys.has(key) && value) {
			appEnvMap.set(key, value);
			existingAllKeys.add(key);
			injectedEnvKeys.push(key);
		}
	};

	const envRecord = await findEnvironmentById(application.environmentId).catch(() => null);
	const shortSlug = application.appName.slice(0, 20).replace(/[^a-z0-9-]/gi, "-");

	for (const reqSvc of discovery.requiredServices) {
		const svcType = reqSvc.type;
		try {
			if (svcType === "postgres") {
				const existing = (envRecord as any)?.postgres?.[0];
				if (existing) {
					reusedServices.push(`postgres (${existing.appName})`);
					const url = `postgresql://${existing.databaseUser || "postgres"}:${existing.databasePassword}@${existing.appName}:5432/${existing.databaseName || "postgres"}`;
					setIfMissing("DATABASE_URL", url);
					setIfMissing("POSTGRES_URL", url);
					setIfMissing("SPRING_DATASOURCE_URL", `jdbc:postgresql://${existing.appName}:5432/${existing.databaseName || "postgres"}`);
					setIfMissing("SPRING_DATASOURCE_USERNAME", existing.databaseUser || "postgres");
					setIfMissing("SPRING_DATASOURCE_PASSWORD", existing.databasePassword);
					continue;
				}
				const quota = await PlanEntitlementService.checkCanCreateDatabase(organizationId);
				if (!quota.allowed) {
					skippedReasons.push(`PostgreSQL auto-creation skipped: ${quota.reason || "plan service limit reached"}`);
					continue;
				}
				const created = await createPostgres({
					name: `${application.name} Postgres`.slice(0, 60),
					appName: `${shortSlug}-pg-${crypto.randomBytes(2).toString("hex")}`,
					databaseName: "appdb",
					databaseUser: "postgres",
					environmentId: application.environmentId,
					serverId: application.serverId || undefined,
				} as any);
				await deployPostgres(created.postgresId).catch(() => {});
				provisionedServices.push(`postgres (${created.appName})`);
				const url = `postgresql://${created.databaseUser}:${created.databasePassword}@${created.appName}:5432/${created.databaseName}`;
				setIfMissing("DATABASE_URL", url);
				setIfMissing("POSTGRES_URL", url);
				setIfMissing("SPRING_DATASOURCE_URL", `jdbc:postgresql://${created.appName}:5432/${created.databaseName}`);
				setIfMissing("SPRING_DATASOURCE_USERNAME", created.databaseUser);
				setIfMissing("SPRING_DATASOURCE_PASSWORD", created.databasePassword);
			} else if (svcType === "mysql") {
				const existing = (envRecord as any)?.mysql?.[0];
				if (existing) {
					reusedServices.push(`mysql (${existing.appName})`);
					const url = `mysql://${existing.databaseUser || "mysql"}:${existing.databasePassword}@${existing.appName}:3306/${existing.databaseName || "mysql"}`;
					setIfMissing("DATABASE_URL", url);
					setIfMissing("MYSQL_URL", url);
					setIfMissing("SPRING_DATASOURCE_URL", `jdbc:mysql://${existing.appName}:3306/${existing.databaseName || "mysql"}?useSSL=false&allowPublicKeyRetrieval=true`);
					setIfMissing("SPRING_DATASOURCE_USERNAME", existing.databaseUser || "mysql");
					setIfMissing("SPRING_DATASOURCE_PASSWORD", existing.databasePassword);
					continue;
				}
				const quota = await PlanEntitlementService.checkCanCreateDatabase(organizationId);
				if (!quota.allowed) {
					skippedReasons.push(`MySQL auto-creation skipped: ${quota.reason || "plan service limit reached"}`);
					continue;
				}
				const created = await createMysql({
					name: `${application.name} MySQL`.slice(0, 60),
					appName: `${shortSlug}-mysql-${crypto.randomBytes(2).toString("hex")}`,
					databaseName: "appdb",
					databaseUser: "mysql",
					environmentId: application.environmentId,
					serverId: application.serverId || undefined,
				} as any);
				await deployMySql(created.mysqlId).catch(() => {});
				provisionedServices.push(`mysql (${created.appName})`);
				const url = `mysql://${created.databaseUser}:${created.databasePassword}@${created.appName}:3306/${created.databaseName}`;
				setIfMissing("DATABASE_URL", url);
				setIfMissing("MYSQL_URL", url);
				setIfMissing("SPRING_DATASOURCE_URL", `jdbc:mysql://${created.appName}:3306/${created.databaseName}?useSSL=false&allowPublicKeyRetrieval=true`);
				setIfMissing("SPRING_DATASOURCE_USERNAME", created.databaseUser);
				setIfMissing("SPRING_DATASOURCE_PASSWORD", created.databasePassword);
			} else if (svcType === "mariadb") {
				const existing = (envRecord as any)?.mariadb?.[0];
				if (existing) {
					reusedServices.push(`mariadb (${existing.appName})`);
					const url = `mysql://${existing.databaseUser || "mariadb"}:${existing.databasePassword}@${existing.appName}:3306/${existing.databaseName || "mariadb"}`;
					setIfMissing("DATABASE_URL", url);
					setIfMissing("SPRING_DATASOURCE_URL", `jdbc:mariadb://${existing.appName}:3306/${existing.databaseName || "mariadb"}`);
					setIfMissing("SPRING_DATASOURCE_USERNAME", existing.databaseUser || "mariadb");
					setIfMissing("SPRING_DATASOURCE_PASSWORD", existing.databasePassword);
					continue;
				}
				const quota = await PlanEntitlementService.checkCanCreateDatabase(organizationId);
				if (!quota.allowed) {
					skippedReasons.push(`MariaDB auto-creation skipped: ${quota.reason || "plan service limit reached"}`);
					continue;
				}
				const created = await createMariadb({
					name: `${application.name} MariaDB`.slice(0, 60),
					appName: `${shortSlug}-maria-${crypto.randomBytes(2).toString("hex")}`,
					databaseName: "appdb",
					databaseUser: "mariadb",
					environmentId: application.environmentId,
					serverId: application.serverId || undefined,
				} as any);
				await deployMariadb(created.mariadbId).catch(() => {});
				provisionedServices.push(`mariadb (${created.appName})`);
				const url = `mysql://${created.databaseUser}:${created.databasePassword}@${created.appName}:3306/${created.databaseName}`;
				setIfMissing("DATABASE_URL", url);
				setIfMissing("SPRING_DATASOURCE_URL", `jdbc:mariadb://${created.appName}:3306/${created.databaseName}`);
				setIfMissing("SPRING_DATASOURCE_USERNAME", created.databaseUser);
				setIfMissing("SPRING_DATASOURCE_PASSWORD", created.databasePassword);
			} else if (svcType === "mongo") {
				const existing = (envRecord as any)?.mongo?.[0];
				if (existing) {
					reusedServices.push(`mongo (${existing.appName})`);
					const url = `mongodb://${existing.databaseUser || "mongo"}:${existing.databasePassword}@${existing.appName}:27017`;
					setIfMissing("MONGODB_URI", url);
					setIfMissing("MONGO_URL", url);
					setIfMissing("MONGO_URI", url);
					setIfMissing("DB_URI", url);
					setIfMissing("SPRING_DATA_MONGODB_URI", url);
					continue;
				}
				const quota = await PlanEntitlementService.checkCanCreateDatabase(organizationId);
				if (!quota.allowed) {
					skippedReasons.push(`MongoDB auto-creation skipped: ${quota.reason || "plan service limit reached"}`);
					continue;
				}
				const created = await createMongo({
					name: `${application.name} MongoDB`.slice(0, 60),
					appName: `${shortSlug}-mongo-${crypto.randomBytes(2).toString("hex")}`,
					databaseUser: "mongo",
					environmentId: application.environmentId,
					serverId: application.serverId || undefined,
				} as any);
				await deployMongo(created.mongoId).catch(() => {});
				provisionedServices.push(`mongo (${created.appName})`);
				const url = `mongodb://${created.databaseUser}:${created.databasePassword}@${created.appName}:27017`;
				setIfMissing("MONGODB_URI", url);
				setIfMissing("MONGO_URL", url);
				setIfMissing("MONGO_URI", url);
				setIfMissing("DB_URI", url);
				setIfMissing("SPRING_DATA_MONGODB_URI", url);
			} else if (svcType === "redis") {
				const existing = (envRecord as any)?.redis?.[0];
				if (existing) {
					reusedServices.push(`redis (${existing.appName})`);
					const url = `redis://default:${existing.databasePassword}@${existing.appName}:6379`;
					setIfMissing("REDIS_URL", url);
					setIfMissing("SPRING_DATA_REDIS_HOST", existing.appName);
					setIfMissing("SPRING_DATA_REDIS_PORT", "6379");
					setIfMissing("SPRING_DATA_REDIS_PASSWORD", existing.databasePassword);
					continue;
				}
				const quota = await PlanEntitlementService.checkCanCreateDatabase(organizationId);
				if (!quota.allowed) {
					skippedReasons.push(`Redis auto-creation skipped: ${quota.reason || "plan service limit reached"}`);
					continue;
				}
				const created = await createRedis({
					name: `${application.name} Redis`.slice(0, 60),
					appName: `${shortSlug}-redis-${crypto.randomBytes(2).toString("hex")}`,
					environmentId: application.environmentId,
					serverId: application.serverId || undefined,
				} as any);
				await deployRedis(created.redisId).catch(() => {});
				provisionedServices.push(`redis (${created.appName})`);
				const url = `redis://default:${created.databasePassword}@${created.appName}:6379`;
				setIfMissing("REDIS_URL", url);
				setIfMissing("SPRING_DATA_REDIS_HOST", created.appName);
				setIfMissing("SPRING_DATA_REDIS_PORT", "6379");
				setIfMissing("SPRING_DATA_REDIS_PASSWORD", created.databasePassword);
			}
		} catch (err) {
			skippedReasons.push(
				`${svcType} provisioning failed: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	// Auto-generate missing cryptographic secrets detected in .env.example or code
	for (const envVar of discovery.detectedEnvVars) {
		if (AUTO_SECRET_ENV_REGEX.test(envVar.name)) {
			setIfMissing(envVar.name, crypto.randomBytes(32).toString("hex"));
		}
	}

	if (injectedEnvKeys.length > 0) {
		const updatedEnv = serializeEnvMap(appEnvMap);
		await params.updateApplicationEnv(application.applicationId, updatedEnv);
		return {
			provisionedServices,
			reusedServices,
			injectedEnvKeys,
			skippedReasons,
			updatedEnv,
		};
	}

	return {
		provisionedServices,
		reusedServices,
		injectedEnvKeys,
		skippedReasons,
		updatedEnv: null,
	};
}
