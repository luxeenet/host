import {
	ArrowLeft,
	ArrowRight,
	Ban,
	CheckCircle2,
	ChevronDown,
	ChevronUp,
	Hammer,
	RefreshCcw,
	Rocket,
	Terminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { useRouter } from "next/router";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { toast } from "sonner";
import { AiDeploymentIntelligenceCard } from "@/components/dashboard/application/ai-deployment-intelligence";
import { ShowBuildChooseForm } from "@/components/dashboard/application/build/show";
import { DeploymentPreflightCard } from "@/components/dashboard/application/general/preflight-card";
import { LiveStatusCard } from "@/components/dashboard/application/general/live-status-card";
import { ShowProviderForm } from "@/components/dashboard/application/general/generic/show";
import { DialogAction } from "@/components/shared/dialog-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { api } from "@/utils/api";
import { DockerTerminalModal } from "../../settings/web-server/docker-terminal-modal";

interface Props {
	applicationId: string;
}

export const ShowGeneralApplication = ({ applicationId }: Props) => {
	const router = useRouter();
	const [showAdvancedBuild, setShowAdvancedBuild] = useState(false);
	const [step, setStep] = useState<1 | 2>(1);
	const [hasInitializedStep, setHasInitializedStep] = useState(false);
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canDeploy = permissions?.deployment.create ?? false;
	const canUpdateService = permissions?.service.create ?? false;
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);

	useEffect(() => {
		if (!hasInitializedStep && data) {
			const hasSource = Boolean(
				data.githubId ||
					data.customGitUrl ||
					data.gitlabId ||
					data.bitbucketId ||
					data.giteaId ||
					data.dockerImage ||
					data.dropBuildPath ||
					data.applicationStatus === "done" ||
					data.applicationStatus === "running",
			);
			setStep(hasSource ? 2 : 1);
			setHasInitializedStep(true);
		}
	}, [data, hasInitializedStep]);
	const { mutateAsync: update } = api.application.update.useMutation();
	const { mutateAsync: start, isPending: isStarting } =
		api.application.start.useMutation();
	const { mutateAsync: stop, isPending: isStopping } =
		api.application.stop.useMutation();

	const { mutateAsync: deploy } = api.application.deploy.useMutation();

	const { mutateAsync: reload, isPending: isReloading } =
		api.application.reload.useMutation();

	const { mutateAsync: redeploy } = api.application.redeploy.useMutation();

	return (
		<div className="flex flex-col gap-4">
			{/* Compact 2-Step Switcher — no scrolling needed */}
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/20 px-4 py-3">
				<div className="flex items-center gap-2 sm:gap-4">
					<button
						type="button"
						onClick={() => setStep(1)}
						className={cn(
							"flex items-center gap-2 text-sm font-medium transition-colors",
							step === 1
								? "text-primary font-semibold"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						<span
							className={cn(
								"size-6 rounded-full flex items-center justify-center text-xs font-semibold border",
								step === 1
									? "bg-primary text-primary-foreground border-primary"
									: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
							)}
						>
							1
						</span>
						<span>Add Your Files</span>
					</button>
					<ArrowRight className="size-4 text-muted-foreground shrink-0" />
					<button
						type="button"
						onClick={() => setStep(2)}
						className={cn(
							"flex items-center gap-2 text-sm font-medium transition-colors",
							step === 2
								? "text-primary font-semibold"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						<span
							className={cn(
								"size-6 rounded-full flex items-center justify-center text-xs font-semibold border",
								step === 2
									? "bg-primary text-primary-foreground border-primary"
									: "bg-muted text-muted-foreground border-border",
							)}
						>
							2
						</span>
						<span>Put It Online</span>
					</button>
				</div>

				{step === 1 ? (
					<Button type="button" size="sm" onClick={() => setStep(2)}>
						Next: Put Online
						<ArrowRight className="size-4 ml-1.5" />
					</Button>
				) : (
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => setStep(1)}
					>
						<ArrowLeft className="size-4 mr-1.5" />
						Change Files
					</Button>
				)}
			</div>

			{step === 1 && (
				<div className="flex flex-col gap-4">
					<ShowProviderForm
						applicationId={applicationId}
						onDeployed={() => setStep(2)}
					/>
					<div className="flex justify-end">
						<Button type="button" onClick={() => setStep(2)}>
							Next: Put Online
							<ArrowRight className="size-4 ml-1.5" />
						</Button>
					</div>
				</div>
			)}

			{step === 2 && (
				<>
					<Card className="bg-background">
						<CardHeader>
							<CardTitle className="text-xl">Put Your App Online</CardTitle>
						</CardHeader>
						<CardContent className="grid grid-cols-2 lg:flex lg:flex-row lg:flex-wrap gap-4">
					<TooltipProvider delayDuration={0} disableHoverableContent={false}>
						{canDeploy && (
							<DialogAction
								title="Deploy Application"
								description="Are you sure you want to deploy this application?"
								type="default"
								onClick={async () => {
									await deploy({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application deployed successfully");
											refetch();
											router.push(
												`/dashboard/project/${data?.environment.projectId}/environment/${data?.environmentId}/services/application/${applicationId}?tab=deployments`,
											);
										})
										.catch(() => {
											toast.error("Error deploying application");
										});
								}}
							>
								<Button
									variant="default"
									isLoading={data?.applicationStatus === "running"}
									className="flex items-center gap-1.5 group focus-visible:ring-2 focus-visible:ring-offset-2"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center">
												<Rocket className="size-4 mr-1" />
												Deploy
											</div>
										</TooltipTrigger>
										<TooltipPrimitive.Portal>
											<TooltipContent sideOffset={5} className="z-60">
												<p>
													Downloads the source code and performs a complete
													build
												</p>
											</TooltipContent>
										</TooltipPrimitive.Portal>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && showAdvancedBuild && (
							<DialogAction
								title="Reload Application"
								description="Are you sure you want to reload this application?"
								type="default"
								onClick={async () => {
									await reload({
										applicationId: applicationId,
										appName: data?.appName || "",
									})
										.then(() => {
											toast.success("Application reloaded successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error reloading application");
										});
								}}
							>
								<Button
									variant="secondary"
									isLoading={isReloading}
									className="flex items-center gap-1.5 group focus-visible:ring-2 focus-visible:ring-offset-2"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center">
												<RefreshCcw className="size-4 mr-1" />
												Reload
											</div>
										</TooltipTrigger>
										<TooltipPrimitive.Portal>
											<TooltipContent sideOffset={5} className="z-60">
												<p>Reload the application without rebuilding it</p>
											</TooltipContent>
										</TooltipPrimitive.Portal>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && showAdvancedBuild && (
							<DialogAction
								title="Rebuild Application"
								description="Are you sure you want to rebuild this application?"
								type="default"
								onClick={async () => {
									await redeploy({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application rebuilt successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error rebuilding application");
										});
								}}
							>
								<Button
									variant="secondary"
									isLoading={data?.applicationStatus === "running"}
									className="flex items-center gap-1.5 group focus-visible:ring-2 focus-visible:ring-offset-2"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center">
												<Hammer className="size-4 mr-1" />
												Rebuild
											</div>
										</TooltipTrigger>
										<TooltipPrimitive.Portal>
											<TooltipContent sideOffset={5} className="z-60">
												<p>
													Only rebuilds the application without downloading new
													code
												</p>
											</TooltipContent>
										</TooltipPrimitive.Portal>
									</Tooltip>
								</Button>
							</DialogAction>
						)}

						{canDeploy && data?.applicationStatus === "idle" ? (
							<DialogAction
								title="Start Application"
								description="Are you sure you want to start this application?"
								type="default"
								onClick={async () => {
									await start({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application started successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error starting application");
										});
								}}
							>
								<Button
									variant="secondary"
									isLoading={isStarting}
									className="flex items-center gap-1.5 group focus-visible:ring-2 focus-visible:ring-offset-2"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center">
												<CheckCircle2 className="size-4 mr-1" />
												Start
											</div>
										</TooltipTrigger>
										<TooltipPrimitive.Portal>
											<TooltipContent sideOffset={5} className="z-60">
												<p>
													Start the application (requires a previous successful
													build)
												</p>
											</TooltipContent>
										</TooltipPrimitive.Portal>
									</Tooltip>
								</Button>
							</DialogAction>
						) : canDeploy ? (
							<DialogAction
								title="Stop Application"
								description="Are you sure you want to stop this application?"
								onClick={async () => {
									await stop({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application stopped successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error stopping application");
										});
								}}
							>
								<Button
									variant="destructive"
									isLoading={isStopping}
									className="flex items-center gap-1.5 group focus-visible:ring-2 focus-visible:ring-offset-2"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center">
												<Ban className="size-4 mr-1" />
												Stop
											</div>
										</TooltipTrigger>
										<TooltipPrimitive.Portal>
											<TooltipContent sideOffset={5} className="z-60">
												<p>Stop the currently running application</p>
											</TooltipContent>
										</TooltipPrimitive.Portal>
									</Tooltip>
								</Button>
							</DialogAction>
						) : null}
					</TooltipProvider>
					{showAdvancedBuild && (
						<DockerTerminalModal
							appName={data?.appName || ""}
							serverId={data?.serverId || ""}
							serviceId={applicationId}
						>
							<Button
								variant="outline"
								className="flex items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-offset-2 col-span-2"
							>
								<Terminal className="size-4 mr-1" />
								Open Terminal
							</Button>
						</DockerTerminalModal>
					)}
					{canUpdateService && showAdvancedBuild && (
						<div className="flex flex-row items-center gap-2 justify-between rounded-md px-4 py-2 border col-span-2 md:col-span-1">
							<span className="text-sm font-medium">Autodeploy</span>
							<Switch
								aria-label="Toggle autodeploy"
								checked={data?.autoDeploy || false}
								onCheckedChange={async (enabled) => {
									await update({
										applicationId,
										autoDeploy: enabled,
									})
										.then(async () => {
											toast.success("Auto Deploy Updated");
											await refetch();
										})
										.catch(() => {
											toast.error("Error updating Auto Deploy");
										});
								}}
								className="flex flex-row gap-2 items-center data-[state=checked]:bg-primary"
							/>
						</div>
					)}

					{canUpdateService && showAdvancedBuild && (
						<div className="flex flex-row items-center gap-2 justify-between rounded-md px-4 py-2 border col-span-2 md:col-span-1">
							<span className="text-sm font-medium">Clean Cache</span>
							<Switch
								aria-label="Toggle clean cache"
								checked={data?.cleanCache || false}
								onCheckedChange={async (enabled) => {
									await update({
										applicationId,
										cleanCache: enabled,
									})
										.then(async () => {
											toast.success("Clean Cache Updated");
											await refetch();
										})
										.catch(() => {
											toast.error("Error updating Clean Cache");
										});
								}}
								className="flex flex-row gap-2 items-center data-[state=checked]:bg-primary"
							/>
						</div>
					)}
					</CardContent>
				</Card>
				<LiveStatusCard applicationId={applicationId} />
				<div className="space-y-4">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => setShowAdvancedBuild((v) => !v)}
						className="w-full sm:w-auto justify-between"
					>
						<span>
							{showAdvancedBuild
								? "Hide Advanced Controls & Diagnostics"
								: "Advanced Controls, Diagnostics & Build Settings"}
						</span>
						{showAdvancedBuild ? (
							<ChevronUp className="ml-2 size-4" />
						) : (
							<ChevronDown className="ml-2 size-4" />
						)}
					</Button>
					{showAdvancedBuild && (
						<div className="flex flex-col gap-4">
							<AiDeploymentIntelligenceCard applicationId={applicationId} />
							<DeploymentPreflightCard applicationId={applicationId} />
							<ShowBuildChooseForm applicationId={applicationId} />
						</div>
					)}
				</div>
				</>
			)}
		</div>
	);
};
