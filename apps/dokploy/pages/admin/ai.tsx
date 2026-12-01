import { type ReactElement, useEffect, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import Head from "next/head";
import { toast } from "sonner";
import { validateRequest } from "@dokploy/server/lib/auth";
import { brand } from "@paas/branding";
import {
	Activity,
	Bot,
	CheckCircle2,
	Loader2,
	Plus,
	Save,
	ShieldCheck,
	Trash2,
	XCircle,
	Zap,
} from "lucide-react";
import { AdminLayout } from "@/components/layouts/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/utils/api";

type ProviderType =
	| "deepseek"
	| "openai"
	| "gemini"
	| "anthropic"
	| "openai_compatible";

const PROVIDER_DEFAULTS: Record<
	ProviderType,
	{ name: string; baseUrl: string; model: string }
> = {
	deepseek: {
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com",
		model: "deepseek-chat",
	},
	openai: {
		name: "OpenAI / ChatGPT",
		baseUrl: "https://api.openai.com/v1",
		model: "gpt-4o-mini",
	},
	gemini: {
		name: "Google Gemini",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		model: "gemini-2.5-flash",
	},
	anthropic: {
		name: "Anthropic Claude",
		baseUrl: "https://api.anthropic.com/v1",
		model: "claude-3-5-sonnet-latest",
	},
	openai_compatible: {
		name: "OpenAI-Compatible",
		baseUrl: "https://api.openai.com/v1",
		model: "gpt-4o-mini",
	},
};

export default function AdminAiIntelligencePage() {
	const [providerType, setProviderType] = useState<ProviderType>("deepseek");
	const [name, setName] = useState("DeepSeek");
	const [baseUrl, setBaseUrl] = useState("https://api.deepseek.com");
	const [defaultModel, setDefaultModel] = useState("deepseek-chat");
	const [modelsText, setModelsText] = useState("deepseek-chat, deepseek-reasoner");
	const [apiKey, setApiKey] = useState("");
	const [priority, setPriority] = useState("10");
	const [isDefault, setIsDefault] = useState(true);
	const [isEnabled, setIsEnabled] = useState(true);

	const [level, setLevel] = useState<"off" | "assist" | "plan" | "recover" | "full">("full");
	const [budget, setBudget] = useState("50");
	const [maxRecovery, setMaxRecovery] = useState("2");
	const [maxTokens, setMaxTokens] = useState("4096");

	const globalQuery = api.aiIntelligence.getGlobalSettings.useQuery();
	const providersQuery = api.aiIntelligence.listProviders.useQuery();
	const routesQuery = api.aiIntelligence.listTaskRoutes.useQuery();
	const statsQuery = api.aiIntelligence.getUsageStats.useQuery();

	useEffect(() => {
		if (globalQuery.data) {
			setLevel(globalQuery.data.level);
			setBudget(String(globalQuery.data.monthlyBudgetUsd));
			setMaxRecovery(String(globalQuery.data.maxRecoveryAttempts));
			setMaxTokens(String(globalQuery.data.maxTokensPerRequest));
		}
	}, [globalQuery.data]);

	const handleProviderTypeChange = (next: ProviderType) => {
		setProviderType(next);
		const def = PROVIDER_DEFAULTS[next];
		setName(def.name);
		setBaseUrl(def.baseUrl);
		setDefaultModel(def.model);
		setModelsText(def.model);
	};

	const saveGlobal = api.aiIntelligence.updateGlobalSettings.useMutation({
		onSuccess: () => {
			toast.success("Global AI intelligence policy saved.");
			void globalQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const upsertProvider = api.aiIntelligence.upsertProvider.useMutation({
		onSuccess: () => {
			toast.success("AI provider saved with AES-256-GCM encrypted key.");
			setApiKey("");
			void providersQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const deleteProvider = api.aiIntelligence.deleteProvider.useMutation({
		onSuccess: () => {
			toast.success("AI provider removed.");
			void providersQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const testProvider = api.aiIntelligence.testProvider.useMutation({
		onSuccess: (res) => {
			if (res.success) toast.success(`${res.message} (${res.latencyMs}ms)`);
			else toast.error(res.message);
			void providersQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const upsertRoute = api.aiIntelligence.upsertTaskRoute.useMutation({
		onSuccess: () => {
			toast.success("Task routing updated.");
			void routesQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	return (
		<>
			<Head>
				<title>AI Intelligence — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div>
					<h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
						<Bot className="size-6 text-primary" />
						AI Universal Builder Intelligence
					</h1>
					<p className="text-sm text-muted-foreground mt-1">
						Manage DeepSeek, OpenAI, Gemini, and Anthropic Claude providers, task-level model routing, budgets, and recovery limits.
					</p>
				</div>

				{/* Global Policy Card */}
				<Card>
					<CardHeader>
						<CardTitle className="text-base">Global AI Policy & Cost Guardrails</CardTitle>
						<CardDescription>
							The deterministic HatDot builder always works even if AI is disabled or unavailable.
						</CardDescription>
					</CardHeader>
					<CardContent className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
						<div>
							<Label className="text-xs">Intelligence Mode</Label>
							<Select value={level} onValueChange={(v) => setLevel(v as typeof level)}>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="off">Off (Deterministic Only)</SelectItem>
									<SelectItem value="assist">Assist (Discovery)</SelectItem>
									<SelectItem value="plan">Plan (Discovery + Planning)</SelectItem>
									<SelectItem value="recover">Recover (Diagnosis + Recovery)</SelectItem>
									<SelectItem value="full">Full Intelligence</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div>
							<Label className="text-xs">Monthly Budget (USD)</Label>
							<Input value={budget} onChange={(e) => setBudget(e.target.value)} />
						</div>
						<div>
							<Label className="text-xs">Max Recovery Retries</Label>
							<Input value={maxRecovery} onChange={(e) => setMaxRecovery(e.target.value)} />
						</div>
						<div>
							<Label className="text-xs">Max Tokens / Request</Label>
							<Input value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} />
						</div>
						<Button
							disabled={saveGlobal.isPending}
							onClick={() =>
								saveGlobal.mutate({
									level,
									monthlyBudgetUsd: Number(budget) || 0,
									maxRecoveryAttempts: Number(maxRecovery) || 2,
									maxTokensPerRequest: Number(maxTokens) || 4096,
								})
							}
						>
							<Save className="mr-2 size-4" />
							Save Policy
						</Button>
					</CardContent>
				</Card>

				<Tabs defaultValue="providers">
					<TabsList>
						<TabsTrigger value="providers">
							Providers ({providersQuery.data?.length ?? 0})
						</TabsTrigger>
						<TabsTrigger value="routing">Task Routing</TabsTrigger>
						<TabsTrigger value="usage">Usage & Audit Logs</TabsTrigger>
					</TabsList>

					{/* Providers Tab */}
					<TabsContent value="providers" className="mt-4 space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Add AI Provider</CardTitle>
								<CardDescription>
									DeepSeek is recommended as the initial default provider. API keys are encrypted at rest using AES-256-GCM.
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								<div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
									<div>
										<Label className="text-xs">Provider</Label>
										<Select
											value={providerType}
											onValueChange={(v) => handleProviderTypeChange(v as ProviderType)}
										>
											<SelectTrigger>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value="deepseek">DeepSeek</SelectItem>
												<SelectItem value="openai">OpenAI / ChatGPT</SelectItem>
												<SelectItem value="gemini">Google Gemini</SelectItem>
												<SelectItem value="anthropic">Anthropic Claude</SelectItem>
												<SelectItem value="openai_compatible">OpenAI-Compatible</SelectItem>
											</SelectContent>
										</Select>
									</div>
									<div>
										<Label className="text-xs">Display Name</Label>
										<Input value={name} onChange={(e) => setName(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">Priority (lower = first)</Label>
										<Input value={priority} onChange={(e) => setPriority(e.target.value)} />
									</div>
									<div className="sm:col-span-2">
										<Label className="text-xs">API Base URL</Label>
										<Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">Default Model ID</Label>
										<Input value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} />
									</div>
									<div className="sm:col-span-2">
										<Label className="text-xs">API Key</Label>
										<Input
											type="password"
											placeholder="Enter provider API key"
											value={apiKey}
											onChange={(e) => setApiKey(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">Available Models (comma-separated)</Label>
										<Input value={modelsText} onChange={(e) => setModelsText(e.target.value)} />
									</div>
								</div>

								<div className="flex flex-wrap items-center gap-6">
									<div className="flex items-center gap-2">
										<Switch checked={isEnabled} onCheckedChange={setIsEnabled} />
										<Label className="text-xs">Enabled</Label>
									</div>
									<div className="flex items-center gap-2">
										<Switch checked={isDefault} onCheckedChange={setIsDefault} />
										<Label className="text-xs">Set as Default Provider</Label>
									</div>
								</div>

								<Button
									disabled={upsertProvider.isPending}
									onClick={() =>
										upsertProvider.mutate({
											providerType,
											name,
											baseUrl,
											defaultModel,
											models: modelsText
												.split(",")
												.map((s) => s.trim())
												.filter(Boolean),
											apiKey: apiKey.trim() || undefined,
											priority: Number(priority) || 10,
											isDefault,
											isEnabled,
										})
									}
								>
									<Plus className="mr-2 size-4" />
									Save Provider
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Configured AI Providers</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{providersQuery.data?.map((p) => (
									<div
										key={p.id}
										className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
									>
										<div>
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-semibold">{p.name}</span>
												<Badge variant="outline">{p.providerType}</Badge>
												{p.isDefault && <Badge>Default</Badge>}
												<Badge variant={p.lastHealthStatus === "healthy" ? "default" : "secondary"}>
													{p.lastHealthStatus}
												</Badge>
											</div>
											<p className="text-xs text-muted-foreground mt-0.5">
												Model: {p.defaultModel} • Key: {p.hasApiKey ? p.maskedApiKey : "Not set"} • Priority: {p.priority}
											</p>
											{p.lastHealthMessage && (
												<p className="text-xs text-muted-foreground">{p.lastHealthMessage}</p>
											)}
										</div>
										<div className="flex items-center gap-2">
											<Button
												size="sm"
												variant="outline"
												disabled={testProvider.isPending}
												onClick={() => testProvider.mutate({ id: p.id })}
											>
												{testProvider.isPending ? (
													<Loader2 className="mr-1.5 size-3.5 animate-spin" />
												) : (
													<Zap className="mr-1.5 size-3.5" />
												)}
												Test
											</Button>
											<Button
												size="sm"
												variant="ghost"
												onClick={() => deleteProvider.mutate({ id: p.id })}
											>
												<Trash2 className="size-4 text-destructive" />
											</Button>
										</div>
									</div>
								))}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Task Routing Tab */}
					<TabsContent value="routing" className="mt-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Task-to-Model Routing</CardTitle>
								<CardDescription>
									Assign specific providers/models per AI responsibility, or leave unset to use the default priority order.
								</CardDescription>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{routesQuery.data?.taskKeys.map((taskKey) => {
									const route = routesQuery.data?.routes.find((r) => r.taskKey === taskKey);
									return (
										<div key={taskKey} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
											<div>
												<div className="font-mono text-xs font-semibold">{taskKey}</div>
												<div className="text-xs text-muted-foreground">
													Current: {route?.modelId || "Default provider model"}
												</div>
											</div>
											<div className="flex items-center gap-2">
												<Select
													value={route?.providerId || "default"}
													onValueChange={(val) => {
														const provId = val === "default" ? null : val;
														const prov = providersQuery.data?.find((p) => p.id === provId);
														upsertRoute.mutate({
															taskKey,
															providerId: provId,
															modelId: prov?.defaultModel ?? null,
														});
													}}
												>
													<SelectTrigger className="w-52">
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														<SelectItem value="default">Default Priority</SelectItem>
														{providersQuery.data?.map((p) => (
															<SelectItem key={p.id} value={p.id}>
																{p.name} ({p.defaultModel})
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											</div>
										</div>
									);
								})}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Usage & Audit Tab */}
					<TabsContent value="usage" className="mt-4 space-y-4">
						<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
							<Card>
								<CardHeader className="pb-2">
									<CardTitle className="text-xs text-muted-foreground">Total Requests</CardTitle>
								</CardHeader>
								<CardContent className="text-2xl font-bold">
									{statsQuery.data?.summary.totalRequests ?? 0}
								</CardContent>
							</Card>
							<Card>
								<CardHeader className="pb-2">
									<CardTitle className="text-xs text-muted-foreground">Success Rate</CardTitle>
								</CardHeader>
								<CardContent className="text-2xl font-bold">
									{statsQuery.data?.summary.successRate ?? 100}%
								</CardContent>
							</Card>
							<Card>
								<CardHeader className="pb-2">
									<CardTitle className="text-xs text-muted-foreground">Total Tokens</CardTitle>
								</CardHeader>
								<CardContent className="text-2xl font-bold">
									{(statsQuery.data?.summary.totalTokens ?? 0).toLocaleString()}
								</CardContent>
							</Card>
							<Card>
								<CardHeader className="pb-2">
									<CardTitle className="text-xs text-muted-foreground">Est. Cost (USD)</CardTitle>
								</CardHeader>
								<CardContent className="text-2xl font-bold">
									${(statsQuery.data?.summary.totalCostUsd ?? 0).toFixed(4)}
								</CardContent>
							</Card>
						</div>

						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<Activity className="size-4 text-primary" />
									Recent AI Requests (Secrets Redacted)
								</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{statsQuery.data?.recentLogs.map((l) => (
									<div key={l.id} className="py-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
										<div className="space-y-0.5 min-w-0">
											<div>
												<span className="font-mono font-semibold">{l.taskKey}</span> •{" "}
												<span>{l.providerType}/{l.modelId}</span> •{" "}
												<span className="text-muted-foreground">{l.totalTokens} tokens</span> •{" "}
												<span className="text-muted-foreground">{new Date(l.createdAt).toLocaleString()}</span>
											</div>
											{l.errorMessage && (
												<div className="text-destructive break-all">{l.errorMessage}</div>
											)}
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<Badge variant={l.status === "failed" ? "destructive" : "outline"}>
												{l.status}
											</Badge>
											{l.status === "failed" ? (
												<XCircle className="size-3.5 text-destructive" />
											) : (
												<CheckCircle2 className="size-3.5 text-emerald-500" />
											)}
										</div>
									</div>
								))}
							</CardContent>
						</Card>
					</TabsContent>
				</Tabs>
			</div>
		</>
	);
}

AdminAiIntelligencePage.getLayout = (page: ReactElement) => <AdminLayout>{page}</AdminLayout>;

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { user } = await validateRequest(ctx.req);
	if (!user || !(user as { isPlatformAdmin?: boolean }).isPlatformAdmin) {
		return {
			redirect: {
				destination: "/dashboard/projects",
				permanent: false,
			},
		};
	}
	return { props: {} };
}

