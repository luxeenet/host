import { toast } from "sonner";
import {
	Bot,
	CheckCircle2,
	Cpu,
	Layers,
	Loader2,
	RefreshCw,
	ShieldCheck,
	Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { api } from "@/utils/api";

export function AiDeploymentIntelligenceCard({
	applicationId,
}: {
	applicationId: string;
}) {
	const runsQuery = api.aiIntelligence.listApplicationRuns.useQuery(
		{ applicationId },
		{ enabled: Boolean(applicationId) },
	);

	const analyzeMutation = api.aiIntelligence.analyzeApplication.useMutation({
		onSuccess: () => {
			toast.success("Project architecture & deployment plan analyzed.");
			void runsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const diagnoseMutation = api.aiIntelligence.diagnoseApplicationFailure.useMutation({
		onSuccess: () => {
			toast.success("Deployment diagnosis generated.");
			void runsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const latestPlanRun = runsQuery.data?.find((r) => r.mode === "planning");
	const latestRecoveryRun = runsQuery.data?.find((r) => r.mode === "recovery");
	const plan = latestPlanRun?.deploymentPlan as
		| {
				projectType?: string;
				components?: Array<{
					name: string;
					role: string;
					framework: string;
					directory: string;
					buildStrategy: string;
					port?: number;
					requiresPublicPort?: boolean;
				}>;
				requiredServices?: string[];
				confidenceScore?: number;
		  }
		| undefined;
	const diagnosis = latestRecoveryRun?.diagnosis as
		| {
				failureStage?: string;
				rootCause?: string;
				summaryForCustomer?: string;
		  }
		| undefined;

	return (
		<Card>
			<CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
				<div>
					<CardTitle className="text-base flex items-center gap-2">
						<Bot className="size-4 text-primary" />
						HatDot Deployment Intelligence
					</CardTitle>
					<CardDescription>
						Architecture discovery, component breakdown, and AI-assisted failure diagnosis.
					</CardDescription>
				</div>
				<div className="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={analyzeMutation.isPending}
						onClick={() => analyzeMutation.mutate({ applicationId, enableAi: true })}
					>
						{analyzeMutation.isPending ? (
							<Loader2 className="mr-1.5 size-3.5 animate-spin" />
						) : (
							<RefreshCw className="mr-1.5 size-3.5" />
						)}
						Analyze Repo
					</Button>
					<Button
						size="sm"
						variant="outline"
						disabled={diagnoseMutation.isPending}
						onClick={() => diagnoseMutation.mutate({ applicationId })}
					>
						<Wrench className="mr-1.5 size-3.5" />
						Diagnose Logs
					</Button>
				</div>
			</CardHeader>
			<CardContent className="space-y-4">
				{plan ? (
					<div className="space-y-3">
						<div className="flex flex-wrap items-center gap-2 text-xs">
							<Badge variant="outline">
								<Layers className="mr-1 size-3" />
								Type: {plan.projectType}
							</Badge>
							<Badge variant="secondary">
								Confidence: {plan.confidenceScore ?? latestPlanRun?.confidenceScore}%
							</Badge>
							{latestPlanRun?.usedAi && (
								<Badge className="bg-primary/15 text-primary border-primary/30">
									AI Assisted ({latestPlanRun.aiProviderType})
								</Badge>
							)}
						</div>

						<div className="divide-y divide-border rounded-lg border">
							{plan.components?.map((c) => (
								<div key={`${c.name}-${c.directory}`} className="p-3 flex items-center justify-between gap-3 text-xs">
									<div className="flex items-center gap-2">
										<Cpu className="size-3.5 text-primary" />
										<span className="font-semibold">{c.name}</span>
										<Badge variant="outline">{c.role}</Badge>
										<span className="text-muted-foreground">{c.framework}</span>
										<span className="font-mono text-muted-foreground">({c.directory})</span>
									</div>
									<div className="flex items-center gap-2">
										<Badge variant="secondary">{c.buildStrategy}</Badge>
										{c.requiresPublicPort && c.port ? (
											<span className="font-mono">:{c.port}</span>
										) : (
											<span className="text-muted-foreground">internal/worker</span>
										)}
									</div>
								</div>
							))}
						</div>
					</div>
				) : (
					<p className="text-xs text-muted-foreground flex items-center gap-2">
						<ShieldCheck className="size-4 text-primary" />
						Run a deployment or click &quot;Analyze Repo&quot; to inspect detected components and deployment strategy.
					</p>
				)}

				{diagnosis && (
					<div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs space-y-1">
						<div className="font-semibold flex items-center gap-1.5">
							<CheckCircle2 className="size-3.5 text-amber-500" />
							Latest Failure Diagnosis ({diagnosis.failureStage})
						</div>
						<p>{diagnosis.summaryForCustomer || diagnosis.rootCause}</p>
					</div>
				)}
			</CardContent>
		</Card>
	);
}

