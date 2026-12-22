import http from "node:http";
import {
	createDefaultMiddlewares,
	createDefaultServerTraefikConfig,
	createDefaultTraefikConfig,
	IS_CLOUD,
	initCancelDeployments,
	initCronJobs,
	initEnterpriseBackupCronJobs,
	initializeNetwork,
	initSchedules,
	initVolumeBackupsCronJobs,
	sendDokployRestartNotifications,
	setupDirectories,
} from "@dokploy/server";
import { runBillingCycle } from "@dokploy/server/services/billing-cycle";
import { seedPlans } from "@dokploy/server/services/plan-seed";
import { config } from "dotenv";
import next from "next";
import packageInfo from "../package.json";
import { setupDockerContainerLogsWebSocketServer } from "./wss/docker-container-logs";
import { setupDockerContainerTerminalWebSocketServer } from "./wss/docker-container-terminal";
import { setupDockerStatsMonitoringSocketServer } from "./wss/docker-stats";
import { setupDrawerLogsWebSocketServer } from "./wss/drawer-logs";
import { setupDeploymentLogsWebSocketServer } from "./wss/listen-deployment";
import { setupTerminalWebSocketServer } from "./wss/terminal";

config({ path: ".env" });
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const dev = process.env.NODE_ENV !== "production";
const enableLegacyHostingEngine = process.env.HATDOT_ENABLE_INSTANT_APPS === "true";

// Initialize legacy Docker/Traefik directories only when instant app hosting is explicitly enabled
if (enableLegacyHostingEngine && process.env.NODE_ENV === "production" && !IS_CLOUD) {
	setupDirectories();
	createDefaultTraefikConfig();
	createDefaultServerTraefikConfig();
	console.log("✅ initialization complete");
}

const app = next({ dev, turbopack: process.env.TURBOPACK === "1" });
const handle = app.getRequestHandler();
void app.prepare().then(async () => {
	try {
		console.log("Running HatDot Platform Version: ", packageInfo.version);
		const server = http.createServer((req, res) => {
			handle(req, res);
		});

		if (enableLegacyHostingEngine) {
			setupDrawerLogsWebSocketServer(server);
			setupDeploymentLogsWebSocketServer(server);
			setupDockerContainerLogsWebSocketServer(server);
			setupDockerContainerTerminalWebSocketServer(server);
			setupTerminalWebSocketServer(server);
			if (!IS_CLOUD) {
				setupDockerStatsMonitoringSocketServer(server);
			}
		}

		server.listen(PORT, HOST);
		console.log(`Server Started on: http://${HOST}:${PORT}`);
		if (enableLegacyHostingEngine && process.env.NODE_ENV === "production" && !IS_CLOUD) {
			createDefaultMiddlewares();
			await initializeNetwork();
			await initCronJobs();
			await initSchedules();
			await initCancelDeployments();
			await initVolumeBackupsCronJobs();
			await sendDokployRestartNotifications();
		}
		if (enableLegacyHostingEngine) {
			await initEnterpriseBackupCronJobs();
		}

		// ─── Platform: seed plans + billing cron ──────────────────
		try {
			await seedPlans();
			console.log("[platform] Plan seed: done");
		} catch (e) {
			console.error("[platform] Plan seed failed:", e);
		}

		// Run billing cycle immediately on startup, then every hour
		runBillingCycle().catch(console.error);
		setInterval(() => runBillingCycle().catch(console.error), 60 * 60 * 1000);

		if (enableLegacyHostingEngine) {
			try {
				const { ensureCloudflareDomainSchema, startCloudflareSaasSyncJob } = await import("@dokploy/server");
				await ensureCloudflareDomainSchema();
				startCloudflareSaasSyncJob(2);
			} catch (e) {
				console.error("[platform] Cloudflare SaaS sync job start failed:", e);
			}

			if (!IS_CLOUD) {
				console.log("Starting Deployment Worker");
				const { startDeploymentWorker } = await import("./queues/queueSetup");
				await startDeploymentWorker();
			}
		}
	} catch (e) {
		console.error("Main Server Error", e);
	}
});
