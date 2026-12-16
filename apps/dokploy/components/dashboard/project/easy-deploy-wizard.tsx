import {
	ArrowLeft,
	ArrowRight,
	CheckCircle2,
	ExternalLink,
	FileArchive,
	GitBranch,
	Globe,
	Loader2,
	Rocket,
	Sparkles,
	XCircle,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "@/components/shared/alert-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dropzone } from "@/components/ui/dropzone";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { slugify } from "@/lib/slug";
import { cn } from "@/lib/utils";
import { api } from "@/utils/api";

type SourceMode = "zip" | "git";
type WizardStep = 1 | 2 | 3;

interface EasyDeployWizardProps {
	defaultEnvironmentId?: string;
	defaultProjectId?: string;
	onCompleted?: (result: {
		applicationId: string;
		projectId: string;
		environmentId: string;
	}) => void;
}

function humanizeFilename(filename: string): string {
	return filename
		.replace(/\.zip$/i, "")
		.replace(/[-_]+/g, " ")
		.replace(/\b\w/g, (c) => c.toUpperCase())
		.trim()
		.slice(0, 40);
}

function humanizeRepoUrl(url: string): string {
	try {
		const cleaned = url.trim().replace(/\.git$/i, "");
		const parts = cleaned.split("/").filter(Boolean);
		const last = parts[parts.length - 1] || "My App";
		return last
			.replace(/[-_]+/g, " ")
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.slice(0, 40);
	} catch {
		return "My App";
	}
}

export const EasyDeployWizard = ({
	defaultEnvironmentId,
	defaultProjectId,
	onCompleted,
}: EasyDeployWizardProps) => {
	const utils = api.useUtils();
	const { data: projects } = api.project.all.useQuery();

	const [step, setStep] = useState<WizardStep>(1);
	const [sourceMode, setSourceMode] = useState<SourceMode>("zip");
	const [zipFile, setZipFile] = useState<File | null>(null);
	const [gitUrl, setGitUrl] = useState("");
	const [gitBranch, setGitBranch] = useState("main");
	const [appTitle, setAppTitle] = useState("");
	const [autoDomain, setAutoDomain] = useState(true);

	const [isLaunching, setIsLaunching] = useState(false);
	const [launchStage, setLaunchStage] = useState<string>("");
	const [launchError, setLaunchError] = useState<string | null>(null);
	const [detectedFramework, setDetectedFramework] = useState<string | null>(null);

	const [createdResult, setCreatedResult] = useState<{
		applicationId: string;
		projectId: string;
		environmentId: string;
		liveUrl: string | null;
		name: string;
	} | null>(null);

	const { mutateAsync: createProject } = api.project.create.useMutation();
	const { mutateAsync: createApplication } = api.application.create.useMutation();
	const { mutateAsync: inspectZip } = api.aiIntelligence.inspectZipUpload.useMutation();
	const { mutateAsync: saveBuildType } = api.application.saveBuildType.useMutation();
	const { mutateAsync: updateApp } = api.application.update.useMutation();
	const { mutateAsync: dropDeploy } = api.application.dropDeployment.useMutation();
	const { mutateAsync: saveGitProvider } = api.application.saveGitProvider.useMutation();
	const { mutateAsync: deployApp } = api.application.deploy.useMutation();
	const { mutateAsync: generateDomain } = api.domain.generateDomain.useMutation();
	const { mutateAsync: createDomain } = api.domain.create.useMutation();

	const { data: deployments } = api.deployment.all.useQuery(
		{ applicationId: createdResult?.applicationId || "" },
		{
			enabled: step === 3 && !!createdResult?.applicationId,
			refetchInterval: (query) => {
				const list = query.state.data;
				const latest = Array.isArray(list) ? list[0] : undefined;
				if (latest?.status === "done" || latest?.status === "error") {
					return false;
				}
				return 3000;
			},
		},
	);

	const latestDeployment = deployments?.[0];
	const deploymentStatus = latestDeployment?.status ?? "running";

	const canContinueStep1 = useMemo(() => {
		if (sourceMode === "zip") {
			return zipFile instanceof File;
		}
		return gitUrl.trim().startsWith("http") || gitUrl.trim().startsWith("git@");
	}, [sourceMode, zipFile, gitUrl]);

	const handleContinueToStep2 = () => {
		if (!canContinueStep1) {
			toast.error(
				sourceMode === "zip"
					? "Please choose a .zip file first."
					: "Please paste a valid GitHub or Git link.",
			);
			return;
		}
		if (!appTitle.trim()) {
			if (sourceMode === "zip" && zipFile) {
				setAppTitle(humanizeFilename(zipFile.name) || "My Website");
			} else if (sourceMode === "git" && gitUrl) {
				setAppTitle(humanizeRepoUrl(gitUrl) || "My App");
			}
		}
		setStep(2);
	};

	const handleLaunch = async () => {
		const cleanTitle = appTitle.trim() || "My App";
		const baseSlug = slugify(cleanTitle) || "my-app";
		const uniqueSuffix = Math.random().toString(36).slice(2, 6);
		const safeAppName = `${baseSlug.slice(0, 28)}-${uniqueSuffix}`;

		setIsLaunching(true);
		setLaunchError(null);
		setDetectedFramework(null);

		try {
			// 1. Resolve or auto-create project & environment
			setLaunchStage("Preparing your workspace...");
			let targetProjectId = defaultProjectId;
			let targetEnvironmentId = defaultEnvironmentId;

			if (!targetEnvironmentId) {
				const existingProject = projects?.[0];
				const existingEnv =
					existingProject?.environments?.find(
						(e) => e.name.toLowerCase() === "production",
					) || existingProject?.environments?.[0];

				if (existingProject && existingEnv) {
					targetProjectId = existingProject.projectId;
					targetEnvironmentId = existingEnv.environmentId;
				} else {
					const createdProj = await createProject({
						name: "My Apps",
						description: "Created automatically by Easy Deploy",
					});
					targetProjectId = createdProj.project.projectId;
					targetEnvironmentId = createdProj.environment?.environmentId;
				}
			}

			if (!targetEnvironmentId || !targetProjectId) {
				throw new Error("Could not prepare a workspace for your app.");
			}

			// 2. Create the application
			setLaunchStage("Creating your app...");
			const app = await createApplication({
				name: cleanTitle,
				appName: safeAppName,
				description: "Deployed with HatDot Easy Deploy",
				environmentId: targetEnvironmentId,
			});

			// 3. Connect source & auto-detect
			let detectedBuildType: string | undefined;
			if (sourceMode === "zip" && zipFile) {
				setLaunchStage("Inspecting your ZIP files with HatDot AI...");
				let dropBuildPath: string | undefined;
				try {
					const inspectForm = new FormData();
					inspectForm.append("applicationId", app.applicationId);
					inspectForm.append("zip", zipFile);
					const inspection = await inspectZip(inspectForm);

					if (inspection.primaryComponent?.framework) {
						setDetectedFramework(inspection.primaryComponent.framework);
					}
					detectedBuildType = inspection.suggestedBuildType;
					if (
						inspection.suggestedDropBuildPath &&
						inspection.suggestedDropBuildPath !== "."
					) {
						dropBuildPath = inspection.suggestedDropBuildPath;
					}

					await saveBuildType({
						applicationId: app.applicationId,
						buildType: inspection.suggestedBuildType,
						publishDirectory: inspection.suggestedPublishDirectory || null,
						dockerfile:
							inspection.suggestedBuildType === "dockerfile"
								? "Dockerfile"
								: null,
						dockerContextPath: null,
						dockerBuildStage: null,
						herokuVersion: null,
						railpackVersion: null,
						isStaticSpa: inspection.suggestedBuildType === "static",
					});

					if (
						inspection.suggestedBuildCommand ||
						inspection.suggestedStartCommand
					) {
						await updateApp({
							applicationId: app.applicationId,
							...(inspection.suggestedBuildCommand
								? { buildCommand: inspection.suggestedBuildCommand }
								: {}),
							...(inspection.suggestedStartCommand
								? { startCommand: inspection.suggestedStartCommand }
								: {}),
						});
					}
				} catch {
					// Non-fatal: fall back to default builder
				}

				// 4. Create free web address before starting deploy so Traefik picks it up
				let liveUrl: string | null = null;
				if (autoDomain) {
					setLaunchStage("Creating your free web address...");
					try {
						const host = await generateDomain({ appName: app.appName });
						if (host) {
							await createDomain({
								applicationId: app.applicationId,
								domainType: "application",
								host,
								path: "/",
								port: detectedBuildType === "static" ? 80 : 3000,
								https: false,
								certificateType: "none",
							});
							liveUrl = `http://${host}`;
						}
					} catch {
						// Non-fatal: user can still add a domain later
					}
				}

				setLaunchStage("Uploading & putting your app online...");
				const deployForm = new FormData();
				deployForm.append("zip", zipFile);
				deployForm.append("applicationId", app.applicationId);
				if (dropBuildPath) {
					deployForm.append("dropBuildPath", dropBuildPath);
				}
				await dropDeploy(deployForm);

				setCreatedResult({
					applicationId: app.applicationId,
					projectId: targetProjectId,
					environmentId: targetEnvironmentId,
					liveUrl,
					name: cleanTitle,
				});
			} else {
				setLaunchStage("Connecting your Git repository...");
				await saveGitProvider({
					applicationId: app.applicationId,
					customGitUrl: gitUrl.trim(),
					customGitBranch: gitBranch.trim() || "main",
					customGitBuildPath: "/",
					watchPaths: [],
					enableSubmodules: false,
				});

				let liveUrl: string | null = null;
				if (autoDomain) {
					setLaunchStage("Creating your free web address...");
					try {
						const host = await generateDomain({ appName: app.appName });
						if (host) {
							await createDomain({
								applicationId: app.applicationId,
								domainType: "application",
								host,
								path: "/",
								port: 3000,
								https: false,
								certificateType: "none",
							});
							liveUrl = `http://${host}`;
						}
					} catch {
						// Non-fatal
					}
				}

				setLaunchStage("Starting your deployment...");
				await deployApp({ applicationId: app.applicationId });

				setCreatedResult({
					applicationId: app.applicationId,
					projectId: targetProjectId,
					environmentId: targetEnvironmentId,
					liveUrl,
					name: cleanTitle,
				});
			}

			await utils.project.all.invalidate();
			await utils.project.homeStats.invalidate();
			setStep(3);
			onCompleted?.({
				applicationId: app.applicationId,
				projectId: targetProjectId,
				environmentId: targetEnvironmentId,
			});
		} catch (err) {
			const message =
				err instanceof Error ? err.message : "Something went wrong while deploying.";
			setLaunchError(message);
			toast.error(message);
		} finally {
			setIsLaunching(false);
			setLaunchStage("");
		}
	};

	const resetWizard = () => {
		setStep(1);
		setZipFile(null);
		setGitUrl("");
		setGitBranch("main");
		setAppTitle("");
		setLaunchError(null);
		setCreatedResult(null);
		setDetectedFramework(null);
	};

	return (
		<div className="w-full max-w-3xl mx-auto flex flex-col gap-6">
			{/* Simple 3-dot progress bar */}
			<div className="flex items-center justify-between gap-2 px-1">
				{[
					{ num: 1, label: "1. Choose Files" },
					{ num: 2, label: "2. Name & Launch" },
					{ num: 3, label: "3. Live Online" },
				].map((item) => {
					const active = step === item.num;
					const done = step > item.num || (item.num === 3 && deploymentStatus === "done");
					return (
						<div key={item.num} className="flex items-center gap-2 flex-1">
							<div
								className={cn(
									"size-7 rounded-full flex items-center justify-center text-xs font-semibold border transition-colors shrink-0",
									done
										? "bg-emerald-500/15 text-emerald-500 border-emerald-500/40"
										: active
											? "bg-primary text-primary-foreground border-primary"
											: "bg-muted text-muted-foreground border-border",
								)}
							>
								{done ? <CheckCircle2 className="size-4" /> : item.num}
							</div>
							<span
								className={cn(
									"text-xs sm:text-sm font-medium truncate",
									active || done ? "text-foreground" : "text-muted-foreground",
								)}
							>
								{item.label}
							</span>
						</div>
					);
				})}
			</div>

			{launchError && <AlertBlock type="error">{launchError}</AlertBlock>}

			{/* STEP 1: Pick Source */}
			{step === 1 && (
				<Card className="bg-background">
					<CardContent className="p-6 flex flex-col gap-6">
						<div>
							<h2 className="text-xl font-semibold tracking-tight">
								How would you like to add your website or app?
							</h2>
							<p className="text-sm text-muted-foreground mt-1">
								Pick one option below. HatDot automatically figures out everything needed to run it.
							</p>
						</div>

						<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
							<button
								type="button"
								onClick={() => setSourceMode("zip")}
								className={cn(
									"text-left rounded-xl border p-4 transition-all flex flex-col gap-2",
									sourceMode === "zip"
										? "border-primary bg-primary/5 ring-1 ring-primary"
										: "border-border hover:border-primary/40",
								)}
							>
								<div className="flex items-center justify-between">
									<div className="size-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
										<FileArchive className="size-5" />
									</div>
									<Badge variant="secondary" className="text-[10px]">
										Easiest
									</Badge>
								</div>
								<div className="font-semibold text-sm mt-1">Upload a ZIP Folder</div>
								<p className="text-xs text-muted-foreground">
									Drop a `.zip` file from your computer. Great for any website, HTML, React, Node, or Python project.
								</p>
							</button>

							<button
								type="button"
								onClick={() => setSourceMode("git")}
								className={cn(
									"text-left rounded-xl border p-4 transition-all flex flex-col gap-2",
									sourceMode === "git"
										? "border-primary bg-primary/5 ring-1 ring-primary"
										: "border-border hover:border-primary/40",
								)}
							>
								<div className="flex items-center justify-between">
									<div className="size-9 rounded-lg bg-indigo-500/10 text-indigo-400 flex items-center justify-center">
										<GitBranch className="size-5" />
									</div>
									<Badge variant="outline" className="text-[10px]">
										GitHub / Git
									</Badge>
								</div>
								<div className="font-semibold text-sm mt-1">Paste a GitHub Link</div>
								<p className="text-xs text-muted-foreground">
									Paste any public GitHub or Git repository URL and we will download and launch it for you.
								</p>
							</button>
						</div>

						{sourceMode === "zip" ? (
							<div className="flex flex-col gap-3">
								<Label className="text-sm font-medium">
									Select or drag your `.zip` file here
								</Label>
								<Dropzone
									dropMessage="Drag & drop your .zip file here, or click to browse"
									accept=".zip"
									onChange={(e) => {
										const file =
											e instanceof FileList ? e[0] : (e as File | null);
										setZipFile(file ?? null);
									}}
								/>
								{zipFile && (
									<div className="flex items-center justify-between rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm">
										<div className="flex items-center gap-2.5 min-w-0">
											<FileArchive className="size-4 text-primary shrink-0" />
											<span className="font-medium truncate">{zipFile.name}</span>
											<span className="text-xs text-muted-foreground shrink-0">
												({(zipFile.size / 1024).toFixed(1)} KB)
											</span>
										</div>
										<CheckCircle2 className="size-4 text-emerald-500 shrink-0" />
									</div>
								)}
							</div>
						) : (
							<div className="flex flex-col gap-4">
								<div className="flex flex-col gap-2">
									<Label htmlFor="easy-git-url">GitHub or Git Link</Label>
									<Input
										id="easy-git-url"
										placeholder="https://github.com/username/my-website"
										value={gitUrl}
										onChange={(e) => setGitUrl(e.target.value)}
									/>
								</div>
								<div className="flex flex-col gap-2 max-w-xs">
									<Label htmlFor="easy-git-branch">Branch (usually main)</Label>
									<Input
										id="easy-git-branch"
										placeholder="main"
										value={gitBranch}
										onChange={(e) => setGitBranch(e.target.value)}
									/>
								</div>
							</div>
						)}

						<div className="flex items-center justify-between pt-2 border-t">
							<p className="text-xs text-muted-foreground flex items-center gap-1.5">
								<Sparkles className="size-3.5 text-primary" />
								No coding setup needed — HatDot handles servers & ports automatically.
							</p>
							<Button
								type="button"
								onClick={handleContinueToStep2}
								disabled={!canContinueStep1}
							>
								Next Step
								<ArrowRight className="size-4 ml-1.5" />
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{/* STEP 2: Name & Launch */}
			{step === 2 && (
				<Card className="bg-background">
					<CardContent className="p-6 flex flex-col gap-6">
						<div>
							<h2 className="text-xl font-semibold tracking-tight">
								Name your app and go live!
							</h2>
							<p className="text-sm text-muted-foreground mt-1">
								Give your app a friendly name. We will handle the rest.
							</p>
						</div>

						<div className="flex flex-col gap-2">
							<Label htmlFor="easy-app-name">Website or App Name</Label>
							<Input
								id="easy-app-name"
								placeholder="e.g. My Portfolio, Company Website"
								value={appTitle}
								onChange={(e) => setAppTitle(e.target.value)}
								disabled={isLaunching}
							/>
						</div>

						<div className="flex items-center justify-between rounded-xl border p-4 bg-muted/20">
							<div className="flex items-center gap-3">
								<div className="size-9 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
									<Globe className="size-5" />
								</div>
								<div>
									<div className="text-sm font-medium">
										Give me a free web address automatically
									</div>
									<p className="text-xs text-muted-foreground">
										Creates a ready-to-share link as soon as your app finishes building.
									</p>
								</div>
							</div>
							<Switch
								checked={autoDomain}
								onCheckedChange={setAutoDomain}
								disabled={isLaunching}
							/>
						</div>

						{isLaunching && (
							<div className="rounded-xl border border-primary/30 bg-primary/5 p-4 flex items-center gap-3">
								<Loader2 className="size-5 animate-spin text-primary shrink-0" />
								<div className="text-sm font-medium">{launchStage || "Starting..."}</div>
							</div>
						)}

						<div className="flex items-center justify-between pt-2 border-t">
							<Button
								type="button"
								variant="ghost"
								onClick={() => setStep(1)}
								disabled={isLaunching}
							>
								<ArrowLeft className="size-4 mr-1.5" />
								Back
							</Button>
							<Button
								type="button"
								onClick={handleLaunch}
								disabled={isLaunching || !appTitle.trim()}
								className="min-w-[170px]"
							>
								{isLaunching ? (
									<>
										<Loader2 className="size-4 mr-2 animate-spin" />
										Launching...
									</>
								) : (
									<>
										<Rocket className="size-4 mr-2" />
										Put Online Now
									</>
								)}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{/* STEP 3: Live Progress & Result */}
			{step === 3 && createdResult && (
				<Card className="bg-background">
					<CardContent className="p-6 flex flex-col items-center text-center gap-5">
						{deploymentStatus === "done" ? (
							<>
								<div className="size-14 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
									<CheckCircle2 className="size-8" />
								</div>
								<div>
									<h2 className="text-2xl font-semibold tracking-tight">
										{createdResult.name} is live!
									</h2>
									<p className="text-sm text-muted-foreground mt-1">
										Your app has been built and published online.
										{detectedFramework ? ` (Detected: ${detectedFramework})` : ""}
									</p>
								</div>
								<div className="flex flex-wrap items-center justify-center gap-3 pt-2">
									{createdResult.liveUrl && (
										<Button asChild size="lg">
											<a
												href={createdResult.liveUrl}
												target="_blank"
												rel="noopener noreferrer"
											>
												Open Website
												<ExternalLink className="size-4 ml-2" />
											</a>
										</Button>
									)}
									<Button asChild variant="outline" size="lg">
										<Link
											href={`/dashboard/project/${createdResult.projectId}/environment/${createdResult.environmentId}/services/application/${createdResult.applicationId}`}
										>
											Manage App
										</Link>
									</Button>
								</div>
							</>
						) : deploymentStatus === "error" ? (
							<>
								<div className="size-14 rounded-full bg-red-500/15 text-red-500 flex items-center justify-center">
									<XCircle className="size-8" />
								</div>
								<div>
									<h2 className="text-xl font-semibold tracking-tight">
										Could not start {createdResult.name}
									</h2>
									<p className="text-sm text-muted-foreground mt-1">
										There was a problem building your app. Open the app page to view HatDot&apos;s automatic fix suggestions.
									</p>
								</div>
								<div className="flex flex-wrap items-center justify-center gap-3 pt-2">
									<Button asChild>
										<Link
											href={`/dashboard/project/${createdResult.projectId}/environment/${createdResult.environmentId}/services/application/${createdResult.applicationId}?tab=deployments`}
										>
											View Error &amp; Fixes
										</Link>
									</Button>
									<Button type="button" variant="outline" onClick={resetWizard}>
										Try Another App
									</Button>
								</div>
							</>
						) : (
							<>
								<div className="size-14 rounded-full bg-primary/10 text-primary flex items-center justify-center">
									<Loader2 className="size-8 animate-spin" />
								</div>
								<div>
									<h2 className="text-xl font-semibold tracking-tight">
										Putting {createdResult.name} online...
									</h2>
									<p className="text-sm text-muted-foreground mt-1">
										This usually takes 30 to 90 seconds. You can stay here or check back anytime.
										{detectedFramework ? ` (Detected: ${detectedFramework})` : ""}
									</p>
								</div>
								<div className="flex flex-wrap items-center justify-center gap-3 pt-2">
									<Button asChild variant="outline">
										<Link
											href={`/dashboard/project/${createdResult.projectId}/environment/${createdResult.environmentId}/services/application/${createdResult.applicationId}?tab=deployments`}
										>
											Watch Live Progress
										</Link>
									</Button>
								</div>
							</>
						)}

						{deploymentStatus === "done" && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={resetWizard}
								className="text-muted-foreground"
							>
								Deploy another website or app
							</Button>
						)}
					</CardContent>
				</Card>
			)}
		</div>
	);
};
