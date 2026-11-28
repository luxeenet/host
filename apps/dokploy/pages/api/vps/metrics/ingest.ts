/**
 * Authenticated VPS Monitoring Agent Metric Ingestion Endpoint
 *
 * Route: POST /api/vps/metrics/ingest
 * Security:
 *  - Requires X-VPS-Instance-Id and X-VPS-Agent-Token headers
 *  - Verifies SHA-256 token hash against vps_instance.agent_token_hash
 *  - Rate-limited per instance (15s minimum interval)
 *  - Strict Zod payload validation; agent output is never trusted for privileged host actions.
 */
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@dokploy/server/db";
import * as schema from "@dokploy/server/db/schema";

const rateLimitMap = new Map<string, number>();

const metricSchema = z.object({
	cpuPercent: z.number().min(0).max(100),
	ramUsedMb: z.number().int().min(0),
	ramTotalMb: z.number().int().min(1),
	diskUsedGb: z.number().min(0),
	diskTotalGb: z.number().min(1),
	networkInBytes: z.number().int().min(0).default(0),
	networkOutBytes: z.number().int().min(0).default(0),
	uptimeSeconds: z.number().int().min(0).default(0),
	powerState: z.enum(["running", "stopped", "unknown"]).default("running"),
});

export default async function handler(
	req: NextApiRequest,
	res: NextApiResponse,
) {
	if (req.method !== "POST") {
		return res.status(405).json({ error: "Method not allowed" });
	}

	const instanceId = String(req.headers["x-vps-instance-id"] || "");
	const rawToken = String(req.headers["x-vps-agent-token"] || "");

	if (!instanceId || !rawToken) {
		return res.status(401).json({ error: "Missing agent credentials" });
	}

	const lastSeen = rateLimitMap.get(instanceId) || 0;
	if (Date.now() - lastSeen < 15_000) {
		return res.status(429).json({ error: "Rate limit exceeded" });
	}

	const parsed = metricSchema.safeParse(req.body);
	if (!parsed.success) {
		return res.status(400).json({ error: "Invalid metric payload" });
	}

	const instance = await db.query.vpsInstances.findFirst({
		where: eq(schema.vpsInstances.id, instanceId),
	});

	if (!instance || !instance.agentTokenHash) {
		return res.status(403).json({ error: "Agent not authorized" });
	}

	const presentedHash = crypto
		.createHash("sha256")
		.update(rawToken)
		.digest("hex");

	if (
		presentedHash.length !== instance.agentTokenHash.length ||
		!crypto.timingSafeEqual(
			Buffer.from(presentedHash, "utf8"),
			Buffer.from(instance.agentTokenHash, "utf8"),
		)
	) {
		return res.status(403).json({ error: "Invalid agent token" });
	}

	rateLimitMap.set(instanceId, Date.now());
	const now = new Date();

	await db.insert(schema.vpsMonitoringMetrics).values({
		id: nanoid(),
		vpsInstanceId: instance.id,
		cpuPercent: String(parsed.data.cpuPercent),
		ramUsedMb: parsed.data.ramUsedMb,
		ramTotalMb: parsed.data.ramTotalMb,
		diskUsedGb: String(parsed.data.diskUsedGb),
		diskTotalGb: String(parsed.data.diskTotalGb),
		networkInBytes: parsed.data.networkInBytes,
		networkOutBytes: parsed.data.networkOutBytes,
		uptimeSeconds: parsed.data.uptimeSeconds,
		powerState: parsed.data.powerState,
		source: "agent",
		recordedAt: now,
	});

	await db
		.update(schema.vpsInstances)
		.set({
			monitoringStatus: "online",
			lastHealthCheckAt: now,
			updatedAt: now,
		})
		.where(eq(schema.vpsInstances.id, instance.id));

	return res.status(200).json({ ok: true });
}

