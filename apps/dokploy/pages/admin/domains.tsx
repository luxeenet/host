import { type ReactElement, useEffect, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import Head from "next/head";
import { toast } from "sonner";
import { validateRequest } from "@dokploy/server/lib/auth";
import { brand, formatCurrency } from "@paas/branding";
import {
	CheckCircle2,
	Globe,
	KeyRound,
	Loader2,
	RefreshCw,
	Save,
	ShieldCheck,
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

const RESELLER_CO_TZ_SUPPORTED_TLDS = [
	"co.tz",
	"tz",
	"or.tz",
	"ac.tz",
	"go.tz",
	"ne.tz",
	"me.tz",
	"sc.tz",
	"tv.tz",
	"africa",
	"co.ke",
	"co.za",
	"com",
	"net",
	"org",
];

export default function AdminDomainResellerPage() {
	// Spaceship state
	const [apiKeyInput, setApiKeyInput] = useState("");
	const [apiSecretInput, setApiSecretInput] = useState("");
	const [baseUrlInput, setBaseUrlInput] = useState("https://spaceship.dev/api");
	const [enabledInput, setEnabledInput] = useState(true);

	// Reseller.co.tz state
	const [rctEnabled, setRctEnabled] = useState(true);
	const [rctApiKey, setRctApiKey] = useState("");
	const [rctBaseUrl, setRctBaseUrl] = useState("https://reseller.co.tz/api/v1");
	const [rctNs1, setRctNs1] = useState("ns1.reseller.co.tz");
	const [rctNs2, setRctNs2] = useState("ns2.reseller.co.tz");
	const [defaultProvider, setDefaultProvider] = useState<"spaceship" | "reseller_co_tz">("spaceship");

	// Pricing & routing rule form
	const [ruleTld, setRuleTld] = useState("*");
	const [ruleProvider, setRuleProvider] = useState<"spaceship" | "reseller_co_tz">("spaceship");
	const [markupPercent, setMarkupPercent] = useState("20");
	const [fixedMarkupUsd, setFixedMarkupUsd] = useState("2");
	const [usdToTzsRate, setUsdToTzsRate] = useState("2700");
	const [ruleCurrency, setRuleCurrency] = useState<"TZS" | "USD">("TZS");

	const configQuery = api.domainResellerAdmin.getSpaceshipConfigStatus.useQuery();
	const rctQuery = api.domainResellerAdmin.getResellerCoTzConfigStatus.useQuery();
	const rulesQuery = api.domainResellerAdmin.getPricingRules.useQuery();
	const ordersQuery = api.domainResellerAdmin.listAllOrders.useQuery();
	const domainsQuery = api.domainResellerAdmin.listAllDomains.useQuery();
	const auditQuery = api.domainResellerAdmin.listAuditLogs.useQuery();

	useEffect(() => {
		if (rctQuery.data) {
			setRctEnabled(rctQuery.data.enabled);
			setRctBaseUrl(rctQuery.data.baseUrl);
			setRctNs1(rctQuery.data.defaultNs1);
			setRctNs2(rctQuery.data.defaultNs2);
			setDefaultProvider(rctQuery.data.defaultDomainProvider);
		}
	}, [rctQuery.data]);

	const saveCreds = api.domainResellerAdmin.saveSpaceshipCredentials.useMutation({
		onSuccess: () => {
			toast.success("Spaceship API credentials encrypted and saved.");
			setApiKeyInput("");
			setApiSecretInput("");
			void configQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const testConn = api.domainResellerAdmin.testSpaceshipConnection.useMutation({
		onSuccess: (res) => {
			if (res.success) toast.success(`${res.message} (${res.latencyMs}ms)`);
			else toast.error(res.message);
		},
		onError: (e) => toast.error(e.message),
	});

	const saveRctCreds = api.domainResellerAdmin.saveResellerCoTzCredentials.useMutation({
		onSuccess: () => {
			toast.success("Reseller.co.tz API credentials encrypted and saved.");
			setRctApiKey("");
			void rctQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const testRctConn = api.domainResellerAdmin.testResellerCoTzConnection.useMutation({
		onSuccess: (res) => {
			if (res.success) toast.success(`${res.message} (${res.latencyMs}ms)`);
			else toast.error(res.message);
		},
		onError: (e) => toast.error(e.message),
	});

	const saveDefaultProvider = api.domainResellerAdmin.setDefaultDomainProvider.useMutation({
		onSuccess: (res) => {
			toast.success(`Default domain registrar set to ${res.provider}.`);
			void rctQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const saveRule = api.domainResellerAdmin.savePricingRule.useMutation({
		onSuccess: () => {
			toast.success("Domain pricing & routing rule saved.");
			void rulesQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const retryFulfillment = api.domainResellerAdmin.retryFulfillment.useMutation({
		onSuccess: (order) => {
			toast.success(`Fulfillment retried: status is now ${order.status}`);
			void ordersQuery.refetch();
			void domainsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const runSync = api.domainResellerAdmin.runSyncAndReconciliation.useMutation({
		onSuccess: (rep) => {
			toast.success(
				`Synced ${rep.syncedCount} domain(s), ${rep.expiringSoon.length} expiring soon, ${rep.untrackedAtResellerCoTz.length} untracked at Reseller.co.tz.`,
			);
			void domainsQuery.refetch();
			void auditQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	return (
		<>
			<Head>
				<title>Domain Reseller — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
							<Globe className="size-6 text-primary" />
							Domain Reseller (Multi-Registrar)
						</h1>
						<p className="text-sm text-muted-foreground mt-1">
							Configure Spaceship & Reseller.co.tz credentials, TLD routing, markups, and domain reconciliation.
						</p>
					</div>
					<div className="flex flex-wrap gap-2">
						<Button
							variant="outline"
							disabled={testConn.isPending}
							onClick={() => testConn.mutate()}
						>
							{testConn.isPending ? (
								<Loader2 className="mr-2 size-4 animate-spin" />
							) : (
								<Zap className="mr-2 size-4" />
							)}
							Test Spaceship
						</Button>
						<Button
							variant="outline"
							disabled={testRctConn.isPending}
							onClick={() => testRctConn.mutate()}
						>
							{testRctConn.isPending ? (
								<Loader2 className="mr-2 size-4 animate-spin" />
							) : (
								<Zap className="mr-2 size-4" />
							)}
							Test Reseller.co.tz
						</Button>
						<Button
							disabled={runSync.isPending}
							onClick={() => runSync.mutate()}
						>
							{runSync.isPending ? (
								<Loader2 className="mr-2 size-4 animate-spin" />
							) : (
								<RefreshCw className="mr-2 size-4" />
							)}
							Sync & Reconcile
						</Button>
					</div>
				</div>

				<Tabs defaultValue="credentials">
					<TabsList>
						<TabsTrigger value="credentials">Registrar Providers</TabsTrigger>
						<TabsTrigger value="pricing">Pricing & TLD Routing</TabsTrigger>
						<TabsTrigger value="orders">
							Orders ({ordersQuery.data?.length ?? 0})
						</TabsTrigger>
						<TabsTrigger value="domains">
							Domains ({domainsQuery.data?.length ?? 0})
						</TabsTrigger>
						<TabsTrigger value="audit">Audit Logs</TabsTrigger>
					</TabsList>

					{/* Credentials Tab */}
					<TabsContent value="credentials" className="mt-4 space-y-4">
						{/* Reseller.co.tz Card */}
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<KeyRound className="size-4 text-primary" />
									Reseller.co.tz API Credentials (`X-API-KEY`)
								</CardTitle>
								<CardDescription>
									Tanzanian (.co.tz, .tz, .or.tz, .ac.tz) & African/global domain registrar. Requires server IP whitelisting in the Reseller.co.tz portal.
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								{rctQuery.data && (
									<div className="rounded-lg border p-3 bg-muted/30 flex flex-wrap items-center gap-2 text-xs">
										<Badge variant={rctQuery.data.hasApiKey ? "default" : "secondary"}>
											Key: {rctQuery.data.hasApiKey ? rctQuery.data.maskedApiKey : "Not set"}
										</Badge>
										<Badge variant="outline">Source: {rctQuery.data.source}</Badge>
										{rctQuery.data.outboundIpHint && (
											<Badge variant="outline">
												Outbound IP to Whitelist: {rctQuery.data.outboundIpHint}
											</Badge>
										)}
									</div>
								)}

								<div className="flex items-center justify-between max-w-md">
									<Label>Enable Reseller.co.tz</Label>
									<Switch checked={rctEnabled} onCheckedChange={setRctEnabled} />
								</div>

								<div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl">
									<div>
										<Label className="text-xs">X-API-KEY (leave blank to keep existing)</Label>
										<Input
											type="password"
											placeholder="Enter Reseller.co.tz API key"
											value={rctApiKey}
											onChange={(e) => setRctApiKey(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">API Base URL</Label>
										<Input
											value={rctBaseUrl}
											onChange={(e) => setRctBaseUrl(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">Default Nameserver 1</Label>
										<Input
											value={rctNs1}
											onChange={(e) => setRctNs1(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">Default Nameserver 2</Label>
										<Input
											value={rctNs2}
											onChange={(e) => setRctNs2(e.target.value)}
										/>
									</div>
								</div>

								<div className="space-y-1.5">
									<Label className="text-xs text-muted-foreground">Supported TLDs</Label>
									<div className="flex flex-wrap gap-1.5">
										{RESELLER_CO_TZ_SUPPORTED_TLDS.map((t) => (
											<Badge key={t} variant="outline" className="text-[11px]">
												.{t}
											</Badge>
										))}
									</div>
								</div>

								<Button
									disabled={saveRctCreds.isPending}
									onClick={() =>
										saveRctCreds.mutate({
											enabled: rctEnabled,
											apiKey: rctApiKey.trim() ? rctApiKey.trim() : undefined,
											baseUrl: rctBaseUrl.trim() || undefined,
											defaultNs1: rctNs1.trim() || undefined,
											defaultNs2: rctNs2.trim() || undefined,
										})
									}
								>
									<Save className="mr-2 size-4" />
									Save Reseller.co.tz Credentials
								</Button>
							</CardContent>
						</Card>

						{/* Spaceship Card */}
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<KeyRound className="size-4 text-primary" />
									Spaceship External API Credentials
								</CardTitle>
								<CardDescription>
									Stored AES-256-GCM encrypted in the database. Plaintext keys are never exposed to clients.
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								{configQuery.data && (
									<div className="rounded-lg border p-3 bg-muted/30 flex flex-wrap items-center gap-3 text-xs">
										<Badge variant={configQuery.data.hasApiKey ? "default" : "secondary"}>
											Key: {configQuery.data.hasApiKey ? configQuery.data.maskedApiKey : "Not set"}
										</Badge>
										<Badge variant={configQuery.data.hasApiSecret ? "default" : "secondary"}>
											Secret: {configQuery.data.hasApiSecret ? configQuery.data.maskedApiSecret : "Not set"}
										</Badge>
										<Badge variant="outline">Source: {configQuery.data.source}</Badge>
									</div>
								)}

								<div className="flex items-center justify-between max-w-md">
									<Label>Enable Spaceship</Label>
									<Switch checked={enabledInput} onCheckedChange={setEnabledInput} />
								</div>

								<div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl">
									<div>
										<Label className="text-xs">Spaceship API Key (leave blank to keep existing)</Label>
										<Input
											type="password"
											placeholder="Enter new API key"
											value={apiKeyInput}
											onChange={(e) => setApiKeyInput(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">Spaceship API Secret (leave blank to keep existing)</Label>
										<Input
											type="password"
											placeholder="Enter new API secret"
											value={apiSecretInput}
											onChange={(e) => setApiSecretInput(e.target.value)}
										/>
									</div>
									<div className="md:col-span-2">
										<Label className="text-xs">API Base URL</Label>
										<Input
											value={baseUrlInput}
											onChange={(e) => setBaseUrlInput(e.target.value)}
										/>
									</div>
								</div>

								<Button
									disabled={saveCreds.isPending}
									onClick={() =>
										saveCreds.mutate({
											enabled: enabledInput,
											apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
											apiSecret: apiSecretInput.trim() ? apiSecretInput.trim() : undefined,
											baseUrl: baseUrlInput.trim() || undefined,
										})
									}
								>
									<Save className="mr-2 size-4" />
									Save Spaceship Credentials
								</Button>
							</CardContent>
						</Card>
					</TabsContent>

					{/* Pricing & Routing Rules Tab */}
					<TabsContent value="pricing" className="mt-4 space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Default Fallback Registrar</CardTitle>
								<CardDescription>
									Used when no exact TLD rule matches (note: .tz domains route to Reseller.co.tz automatically unless overridden by an exact TLD rule).
								</CardDescription>
							</CardHeader>
							<CardContent className="flex flex-wrap items-center gap-3">
								<Select
									value={defaultProvider}
									onValueChange={(v) => setDefaultProvider(v as "spaceship" | "reseller_co_tz")}
								>
									<SelectTrigger className="w-60">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="spaceship">Spaceship</SelectItem>
										<SelectItem value="reseller_co_tz">Reseller.co.tz</SelectItem>
									</SelectContent>
								</Select>
								<Button
									disabled={saveDefaultProvider.isPending}
									onClick={() => saveDefaultProvider.mutate({ provider: defaultProvider })}
								>
									Save Default Provider
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Add / Update TLD Routing & Markup Rule</CardTitle>
								<CardDescription>
									Assign each extension (e.g. co.tz, tz, com, io, or * for global default) to Spaceship or Reseller.co.tz and set retail markup.
								</CardDescription>
							</CardHeader>
							<CardContent className="grid grid-cols-2 sm:grid-cols-7 gap-3 items-end">
								<div>
									<Label className="text-xs">TLD</Label>
									<Input value={ruleTld} onChange={(e) => setRuleTld(e.target.value)} />
								</div>
								<div>
									<Label className="text-xs">Provider</Label>
									<Select
										value={ruleProvider}
										onValueChange={(v) => setRuleProvider(v as "spaceship" | "reseller_co_tz")}
									>
										<SelectTrigger>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="spaceship">Spaceship</SelectItem>
											<SelectItem value="reseller_co_tz">Reseller.co.tz</SelectItem>
										</SelectContent>
									</Select>
								</div>
								<div>
									<Label className="text-xs">Markup %</Label>
									<Input value={markupPercent} onChange={(e) => setMarkupPercent(e.target.value)} />
								</div>
								<div>
									<Label className="text-xs">Fixed +USD</Label>
									<Input value={fixedMarkupUsd} onChange={(e) => setFixedMarkupUsd(e.target.value)} />
								</div>
								<div>
									<Label className="text-xs">USD → TZS</Label>
									<Input value={usdToTzsRate} onChange={(e) => setUsdToTzsRate(e.target.value)} />
								</div>
								<div>
									<Label className="text-xs">Currency</Label>
									<Select
										value={ruleCurrency}
										onValueChange={(v) => setRuleCurrency(v as "TZS" | "USD")}
									>
										<SelectTrigger>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="TZS">TZS</SelectItem>
											<SelectItem value="USD">USD</SelectItem>
										</SelectContent>
									</Select>
								</div>
								<Button
									disabled={saveRule.isPending}
									onClick={() =>
										saveRule.mutate({
											tld: ruleTld,
											provider: ruleProvider,
											markupPercent: Number(markupPercent) || 0,
											fixedMarkupUsd: Number(fixedMarkupUsd) || 0,
											usdToTzsRate: Number(usdToTzsRate) || 2700,
											currency: ruleCurrency,
											isEnabled: true,
										})
									}
								>
									Save Rule
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Configured TLD Routing & Pricing Rules</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{rulesQuery.data?.map((r) => (
									<div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
										<div className="flex items-center gap-2 flex-wrap">
											<Badge variant="outline">{r.tld === "*" ? "Global (*)" : `.${r.tld}`}</Badge>
											<Badge variant="secondary">{r.provider}</Badge>
											<span>
												+{r.markupPercent}% + ${r.fixedMarkupUsd} USD (Rate: {r.usdToTzsRate}{" "}
												{r.currency}/USD)
											</span>
										</div>
										<Badge variant={r.isEnabled ? "default" : "secondary"}>
											{r.isEnabled ? "Enabled" : "Disabled"}
										</Badge>
									</div>
								))}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Orders Tab */}
					<TabsContent value="orders" className="mt-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">All Customer Domain Orders</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{ordersQuery.data?.map((o) => (
									<div
										key={o.id}
										className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
									>
										<div>
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-semibold">{o.domainName}</span>
												<Badge variant="outline">{o.orderType}</Badge>
												<Badge variant="secondary">{o.provider}</Badge>
												<Badge variant={o.status === "active" ? "default" : "secondary"}>
													{o.status}
												</Badge>
											</div>
											<p className="text-xs text-muted-foreground mt-0.5">
												{o.orderNumber} • Retail: {formatCurrency(Number(o.retailAmount), o.currency)} •
												Wholesale: {o.wholesaleAmount ?? o.wholesaleAmountUsd} {o.wholesaleCurrency}
											</p>
											{o.failureReason && (
												<p className="text-xs text-destructive mt-0.5">{o.failureReason}</p>
											)}
										</div>
										{(o.status === "failed" || o.status === "paid") && (
											<Button
												size="sm"
												variant="outline"
												disabled={retryFulfillment.isPending}
												onClick={() => retryFulfillment.mutate({ orderId: o.id })}
											>
												<RefreshCw className="mr-1.5 size-3.5" />
												Retry Fulfillment
											</Button>
										)}
									</div>
								))}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Domains Tab */}
					<TabsContent value="domains" className="mt-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Provisioned Customer Domains</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{domainsQuery.data?.map((d) => (
									<div key={d.id} className="py-3 flex items-center justify-between text-sm">
										<div>
											<div className="flex items-center gap-2">
												<span className="font-semibold">{d.domainName}</span>
												<Badge variant="secondary">{d.provider}</Badge>
											</div>
											<p className="text-xs text-muted-foreground">
												Org: {d.organizationId} • NS: {d.nameserverProvider} • Last Synced:{" "}
												{d.lastSyncedAt ? new Date(d.lastSyncedAt).toLocaleString() : "Never"}
											</p>
										</div>
										<Badge>{d.status}</Badge>
									</div>
								))}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Audit Tab */}
					<TabsContent value="audit" className="mt-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<ShieldCheck className="size-4 text-primary" />
									Domain Reseller Audit Logs
								</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{auditQuery.data?.map((a) => (
									<div key={a.id} className="py-2.5 text-xs flex items-center justify-between gap-3">
										<div>
											<span className="font-medium text-foreground">{a.action}</span> —{" "}
											<span className="text-muted-foreground">{a.summary}</span>
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<CheckCircle2 className="size-3.5 text-emerald-500" />
											<span className="text-muted-foreground">
												{new Date(a.createdAt).toLocaleString()}
											</span>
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

AdminDomainResellerPage.getLayout = (page: ReactElement) => <AdminLayout>{page}</AdminLayout>;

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
