import { type ReactElement, useState } from "react";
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

export default function AdminDomainResellerPage() {
	const [apiKeyInput, setApiKeyInput] = useState("");
	const [apiSecretInput, setApiSecretInput] = useState("");
	const [baseUrlInput, setBaseUrlInput] = useState("https://spaceship.dev/api");
	const [enabledInput, setEnabledInput] = useState(true);

	// Pricing rule form
	const [ruleTld, setRuleTld] = useState("*");
	const [markupPercent, setMarkupPercent] = useState("20");
	const [fixedMarkupUsd, setFixedMarkupUsd] = useState("2");
	const [usdToTzsRate, setUsdToTzsRate] = useState("2700");
	const [ruleCurrency, setRuleCurrency] = useState<"TZS" | "USD">("TZS");
	const [ruleEnabled, setRuleEnabled] = useState(true);

	const configQuery = api.domainResellerAdmin.getSpaceshipConfigStatus.useQuery();
	const rulesQuery = api.domainResellerAdmin.getPricingRules.useQuery();
	const ordersQuery = api.domainResellerAdmin.listAllOrders.useQuery();
	const domainsQuery = api.domainResellerAdmin.listAllDomains.useQuery();
	const auditQuery = api.domainResellerAdmin.listAuditLogs.useQuery();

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

	const saveRule = api.domainResellerAdmin.savePricingRule.useMutation({
		onSuccess: () => {
			toast.success("Domain pricing rule saved.");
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
							Domain Reseller (Spaceship API)
						</h1>
						<p className="text-sm text-muted-foreground mt-1">
							Configure encrypted Spaceship credentials, retail TLD markups, and monitor domain orders.
						</p>
					</div>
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
						Test Spaceship Connection
					</Button>
				</div>

				<Tabs defaultValue="credentials">
					<TabsList>
						<TabsTrigger value="credentials">API Credentials</TabsTrigger>
						<TabsTrigger value="pricing">Pricing & Markups</TabsTrigger>
						<TabsTrigger value="orders">
							Orders ({ordersQuery.data?.length ?? 0})
						</TabsTrigger>
						<TabsTrigger value="domains">
							Domains ({domainsQuery.data?.length ?? 0})
						</TabsTrigger>
						<TabsTrigger value="audit">Audit Logs</TabsTrigger>
					</TabsList>

					{/* Credentials Tab */}
					<TabsContent value="credentials" className="mt-4">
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
									<Label>Enable Domain Reseller</Label>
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
									Save Encrypted Credentials
								</Button>
							</CardContent>
						</Card>
					</TabsContent>

					{/* Pricing Rules Tab */}
					<TabsContent value="pricing" className="mt-4 space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Add / Update TLD Markup Rule</CardTitle>
								<CardDescription>
									Use &quot;*&quot; for the global default rule or specify a TLD (e.g. com, io, net).
								</CardDescription>
							</CardHeader>
							<CardContent className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-end">
								<div>
									<Label className="text-xs">TLD</Label>
									<Input value={ruleTld} onChange={(e) => setRuleTld(e.target.value)} />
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
											markupPercent: Number(markupPercent) || 0,
											fixedMarkupUsd: Number(fixedMarkupUsd) || 0,
											usdToTzsRate: Number(usdToTzsRate) || 2700,
											currency: ruleCurrency,
											isEnabled: ruleEnabled,
										})
									}
								>
									Save Rule
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Configured Pricing Rules</CardTitle>
							</CardHeader>
							<CardContent className="divide-y divide-border">
								{rulesQuery.data?.map((r) => (
									<div key={r.id} className="py-3 flex items-center justify-between text-sm">
										<div className="flex items-center gap-2">
											<Badge variant="outline">{r.tld === "*" ? "Global (*)" : `.${r.tld}`}</Badge>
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
											<div className="flex items-center gap-2">
												<span className="font-semibold">{o.domainName}</span>
												<Badge variant="outline">{o.orderType}</Badge>
												<Badge variant={o.status === "active" ? "default" : "secondary"}>
													{o.status}
												</Badge>
											</div>
											<p className="text-xs text-muted-foreground mt-0.5">
												{o.orderNumber} • Retail: {formatCurrency(Number(o.retailAmount), o.currency)} •
												Wholesale: ${o.wholesaleAmountUsd} USD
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
											<span className="font-semibold">{d.domainName}</span>
											<p className="text-xs text-muted-foreground">
												Org: {d.organizationId} • NS: {d.nameserverProvider}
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

