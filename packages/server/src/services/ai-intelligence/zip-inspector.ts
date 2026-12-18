/**
 * HatDot ZIP Archive Auto-Detection Service
 *
 * Safely validates an uploaded ZIP archive, extracts it to an isolated
 * temporary workspace, runs Deep Project Discovery + AI Deployment Planning,
 * detects nested root folders (e.g. GitHub archive wrappers), and cleans up
 * the temporary workspace immediately.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import {
	ArchiveValidationError,
	validateArchiveEntries,
} from "../../utils/builders/archive-validation";
import { generateValidatedAiDeploymentPlan } from "./ai-planner";
import { discoverRepositoryArchitecture } from "./project-discovery";

const SKIP_JUNK = (entryName: string) => {
	const n = entryName.replace(/\\/g, "/");
	return (
		n.startsWith("__MACOSX/") ||
		n === "__MACOSX" ||
		n.endsWith("/.DS_Store") ||
		n === ".DS_Store" ||
		n.endsWith("/Thumbs.db") ||
		n === "Thumbs.db"
	);
};

export interface ZipInspectionResult {
	suggestedDropBuildPath: string;
	suggestedBuildType:
		| "railpack"
		| "nixpacks"
		| "dockerfile"
		| "static"
		| "paketo_buildpacks"
		| "heroku_buildpacks";
	suggestedPort?: number;
	suggestedBuildCommand?: string;
	suggestedStartCommand?: string;
	suggestedPublishDirectory?: string;
	primaryComponent: {
		name: string;
		role: string;
		framework: string;
		language: string;
		packageManager?: string;
		requiresPublicPort: boolean;
		confidenceScore: number;
	} | null;
	discovery: Awaited<ReturnType<typeof discoverRepositoryArchitecture>>;
	plan: Awaited<ReturnType<typeof generateValidatedAiDeploymentPlan>>["plan"];
}

export async function inspectZipBufferForDeployment(params: {
	buffer: Buffer;
	organizationId?: string;
	applicationId?: string;
	enableAi?: boolean;
}): Promise<ZipInspectionResult> {
	let zip: AdmZip;
	try {
		zip = new AdmZip(params.buffer);
	} catch {
		throw new ArchiveValidationError(
			"The uploaded file is not a valid ZIP archive.",
			"INVALID_ARCHIVE",
		);
	}

	const validation = validateArchiveEntries(
		zip.getEntries().map((entry) => ({
			entryName: entry.entryName,
			isDirectory: entry.isDirectory,
			size: entry.header.size,
			compressedSize: entry.header.compressedSize,
			externalAttributes: entry.header.attr,
		})),
	);

	const allowedNames = new Set(validation.entries.map((e) => e.entryName));
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hatdot-zip-inspect-"));

	try {
		for (const entry of zip.getEntries()) {
			if (!allowedNames.has(entry.entryName) || SKIP_JUNK(entry.entryName)) {
				continue;
			}
			const rel = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
			if (!rel || rel.includes("..")) continue;
			const destPath = path.join(tempRoot, rel);
			if (!destPath.startsWith(tempRoot)) continue;

			if (entry.isDirectory) {
				fs.mkdirSync(destPath, { recursive: true });
			} else {
				fs.mkdirSync(path.dirname(destPath), { recursive: true });
				fs.writeFileSync(destPath, entry.getData());
			}
		}

		// Detect single top-level wrapper folder (common in GitHub / macOS ZIPs)
		let inspectRoot = tempRoot;
		let suggestedDropBuildPath = ".";
		const topEntries = fs
			.readdirSync(tempRoot, { withFileTypes: true })
			.filter((d) => !d.name.startsWith(".") && d.name !== "__MACOSX");

		if (topEntries.length === 1 && topEntries[0]?.isDirectory()) {
			const wrapper = topEntries[0].name;
			inspectRoot = path.join(tempRoot, wrapper);
			suggestedDropBuildPath = `./${wrapper}`;
		}

		const discovery = await discoverRepositoryArchitecture({
			rootDirectory: inspectRoot,
			organizationId: params.organizationId,
			applicationId: params.applicationId,
			enableAi: params.enableAi ?? true,
		});

		const { plan } = await generateValidatedAiDeploymentPlan({
			discovery,
			organizationId: params.organizationId,
			applicationId: params.applicationId,
			enableAi: params.enableAi ?? true,
		});

		const primary =
			discovery.components.find((c) => c.role !== "shared") ??
			discovery.components[0] ??
			null;
		const primaryPlanComp =
			plan.components.find((c) => c.role !== "shared") ??
			plan.components[0] ??
			null;

		const rawStrategy =
			primaryPlanComp?.buildStrategy === "railpack"
				? "nixpacks"
				: primaryPlanComp?.buildStrategy || "nixpacks";
		const suggestedBuildType = (
			[
				"nixpacks",
				"dockerfile",
				"static",
				"paketo_buildpacks",
				"heroku_buildpacks",
			].includes(rawStrategy)
				? rawStrategy
				: "nixpacks"
		) as ZipInspectionResult["suggestedBuildType"];

		return {
			suggestedDropBuildPath,
			suggestedBuildType,
			suggestedPort: primaryPlanComp?.port ?? primary?.suggestedPort,
			suggestedBuildCommand: primaryPlanComp?.buildCommand ?? primary?.buildCommand,
			suggestedStartCommand: primaryPlanComp?.startCommand ?? primary?.startCommand,
			suggestedPublishDirectory:
				primaryPlanComp?.outputDirectory ?? primary?.outputDirectory,
			primaryComponent: primary
				? {
						name: primary.name,
						role: primary.role,
						framework: primary.framework,
						language: primary.language,
						packageManager: primary.packageManager,
						requiresPublicPort: primary.requiresPublicPort,
						confidenceScore: primary.confidenceScore,
					}
				: null,
			discovery,
			plan,
		};
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
}

