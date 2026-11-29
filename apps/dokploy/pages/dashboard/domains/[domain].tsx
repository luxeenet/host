import { type ReactElement, useEffect, useState } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { toast } from "sonner";
import {
	Globe,
	KeyRound,
	Loader2,
	Plus,
	RefreshCw,
	Save,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { brand } from "@paas/branding";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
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

type DnsRecordType = "A" | "AAAA" | "CNAME" | "MX" | "TXT" | "NS";

export default function SingleDomainManagePage() {
	const router = useRouter();
	const domainParam = typeof router.query.domain === "string" ? router.query.domain : "";

	const [nsProvider, setNsProvider] = useState<"basic" | "custom">("basic");
	const [nsHostsText, setNsHostsText] = useState("");
	const [revealedAuthCode, setRevealedAuthCode] = useState<string | null>(null);

	// New DNS record form
	const [recType, setRecType] = useState<DnsRecordType>("A");
	const [recName, setRecName] = useState("@");
	const [recValue, setRecValue] = useState("");
	const [recTtl, setRecTtl] = useState("3600");
	const [recPref, setRecPref] = useState("10");

	const detailsQuery = api.domainReseller.getDomainDetails.useQuery(
		{ domainName: domainParam },
		{ enabled: Boolean(domainParam) },
	);

	const dnsQuery = api.domainReseller.listDnsRecords.useQuery(
		{ domainName: domainParam },
		{ enabled: Boolean(domainParam) },
	);

	useEffect(() => {
		if (detailsQuery.data?.domain) {
			setNsProvider(
				detailsQuery.data.domain.nameserverProvider === "custom" ? "custom" : "basic",
			);
			setNsHostsText((detailsQuery.data.domain.nameservers || []).join("\n"));
		}
	}, [detailsQuery.data]);

	const syncMutation = api.domainReseller.syncDomainStatus.useMutation({
		onSuccess: () => {
			toast.success("Synced with registry.");
			void detailsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const updateAutorenew = api.domainReseller.updateAutorenew.useMutation({
		onSuccess: () => {
			toast.success("Auto-renew updated.");
			void detailsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const updatePrivacy = api.domainReseller.updatePrivacy.useMutation({
		onSuccess: () => {
			toast.success("WHOIS privacy updated.");
			void detailsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const updateLock = api.domainReseller.updateTransferLock.useMutation({
		onSuccess: () => {
			toast.success("Transfer lock updated.");
			void detailsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const getAuthCode = api.domainReseller.getAuthCode.useMutation({
		onSuccess: (res) => {
			setRevealedAuthCode(res.authCode);
			toast.success("EPP Auth Code retrieved.");
		},
		onError: (e) => toast.error(e.message),
	});

	const updateNameservers = api.domainReseller.updateNameservers.useMutation({
		onSuccess: () => {
			toast.success("Nameservers updated.");
			void detailsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const saveDnsRecord = api.domainReseller.saveDnsRecords.useMutation({
		onSuccess: () => {
			toast.success("DNS record saved.");
			setRecValue("");
			void dnsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const deleteDnsRecord = api.domainReseller.deleteDnsRecords.useMutation({
		onSuccess: () => {
			toast.success("DNS record deleted.");
			void dnsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const provisionDns = api.domainReseller.provisionDns.useMutation({
		onSuccess: () => {
			toast.success("Managed DNS enabled for this domain.");
			void dnsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const handleAddDnsRecord = (e: React.FormEvent) => {
		e.preventDefault();
		if (!recName.trim() || !recValue.trim()) {
			toast.error("Record host and value are required.");
			return;
		}
		const ttl = Math.max(60, Number(recTtl) || 3600);
		const item: Record<string, unknown> = {
			type: recType,
			name: recName.trim(),
			ttl,
		};
		if (recType === "A" || recType === "AAAA") item.address = recValue.trim();
		else if (recType === "CNAME") item.cname = recValue.trim();
		else if (recType === "MX") {
			item.exchange = recValue.trim();
			item.preference = Number(recPref) || 10;
		} else if (recType === "NS") item.nameserver = recValue.trim();
		else if (recType === "TXT") item.value = recValue.trim();

		saveDnsRecord.mutate({
			domainName: domainParam,
			force: true,
			items: [item as never],
		});
	};

	const domain = detailsQuery.data?.domain;
	const capabilities = detailsQuery.data?.capabilities;

	return (
		<>
			<Head>
				<title>{domainParam || "Domain"} — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "My Domains", href: "/dashboard/domains/manage" },
					{ name: domainParam || "Manage" },
				]}
			/>

			<div className="flex flex-col gap-6 p-4 md:p-8 max-w-6xl mx-auto w-full">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<div className="flex items-center gap-2">
							<Globe className="size-6 text-primary" />
							<h1 className="text-2xl font-bold tracking-tight">{domainParam}</h1>
							{domain && <Badge>{domain.status}</Badge>}
						</div>
						<p className="text-sm text-muted-foreground mt-1">
							Expires:{" "}
							{domain?.expirationDate
								? new Date(domain.expirationDate).toLocaleDateString()
								: "Pending sync"}
						</p>
					</div>
					<Button
						variant="outline"
						disabled={syncMutation.isPending || !domainParam}
						onClick={() => syncMutation.mutate({ domainName: domainParam })}
					>
						{syncMutation.isPending ? (
							<Loader2 className="mr-2 size-4 animate-spin" />
						) : (
							<RefreshCw className="mr-2 size-4" />
						)}
						Sync Registry
					</Button>
				</div>

				<Tabs defaultValue="dns">
					<TabsList>
						<TabsTrigger value="dns">DNS Records</TabsTrigger>
						<TabsTrigger value="nameservers">Nameservers</TabsTrigger>
						<TabsTrigger value="security">Security & Privacy</TabsTrigger>
					</TabsList>

					{/* DNS Records Tab */}
					<TabsContent value="dns" className="space-y-4 mt-4">
						{capabilities?.supportsDnsProvisioningToggle && dnsQuery.data && !dnsQuery.data.dnsActive && (
							<Card className="border-amber-500/40">
								<CardContent className="pt-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
									<div className="text-sm">
										<p className="font-medium">Managed DNS is not enabled for this domain yet.</p>
										<p className="text-xs text-muted-foreground">
											Enable free Managed DNS to add or edit A, AAAA, CNAME, MX, and TXT records here.
										</p>
									</div>
									<Button
										disabled={provisionDns.isPending}
										onClick={() => provisionDns.mutate({ domainName: domainParam })}
									>
										{provisionDns.isPending && <Loader2 className="mr-2 size-4 animate-spin" />}
										Enable Managed DNS
									</Button>
								</CardContent>
							</Card>
						)}
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Add / Update DNS Record</CardTitle>
								<CardDescription>
									Changes apply immediately when using HatDot Managed DNS nameservers.
								</CardDescription>
							</CardHeader>
							<CardContent>
								<form onSubmit={handleAddDnsRecord} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
									<div className="sm:col-span-2">
										<Label className="text-xs">Type</Label>
										<Select value={recType} onValueChange={(v) => setRecType(v as DnsRecordType)}>
											<SelectTrigger>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{["A", "AAAA", "CNAME", "MX", "TXT", "NS"].map((t) => (
													<SelectItem key={t} value={t}>
														{t}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</div>
									<div className="sm:col-span-3">
										<Label className="text-xs">Host (e.g. @, www)</Label>
										<Input value={recName} onChange={(e) => setRecName(e.target.value)} />
									</div>
									<div className={recType === "MX" ? "sm:col-span-3" : "sm:col-span-4"}>
										<Label className="text-xs">Value / Target</Label>
										<Input
											placeholder={recType === "A" ? "1.2.3.4" : "target.example.com"}
											value={recValue}
											onChange={(e) => setRecValue(e.target.value)}
										/>
									</div>
									{recType === "MX" && (
										<div className="sm:col-span-1">
											<Label className="text-xs">Prio</Label>
											<Input value={recPref} onChange={(e) => setRecPref(e.target.value)} />
										</div>
									)}
									<div className="sm:col-span-1">
										<Label className="text-xs">TTL</Label>
										<Input value={recTtl} onChange={(e) => setRecTtl(e.target.value)} />
									</div>
									<div className="sm:col-span-2">
										<Button type="submit" className="w-full" disabled={saveDnsRecord.isPending}>
											<Plus className="mr-1.5 size-4" />
											Save
										</Button>
									</div>
								</form>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Current DNS Records</CardTitle>
							</CardHeader>
							<CardContent>
								{dnsQuery.isLoading ? (
									<div className="text-sm text-muted-foreground py-4">Loading DNS records...</div>
								) : !dnsQuery.data?.items?.length ? (
									<div className="text-sm text-muted-foreground py-4">No DNS records found.</div>
								) : (
									<div className="divide-y divide-border">
										{dnsQuery.data.items.map((rec, idx) => {
											return (
												<div
													key={`${rec.type}-${rec.name}-${idx}`}
													className="py-3 flex items-center justify-between gap-3 text-sm"
												>
													<div className="flex items-center gap-3 min-w-0">
														<Badge variant="outline" className="w-16 justify-center shrink-0">
															{rec.type}
														</Badge>
														<span className="font-mono font-medium shrink-0">{rec.name}</span>
														<span className="font-mono text-muted-foreground truncate">
															{rec.value}
														</span>
													</div>
													<div className="flex items-center gap-2 shrink-0">
														<span className="text-xs text-muted-foreground">TTL {rec.ttl ?? 3600}</span>
														<Button
															variant="ghost"
															size="icon"
															disabled={deleteDnsRecord.isPending}
															onClick={() =>
																deleteDnsRecord.mutate({
																	domainName: domainParam,
																	items: [rec as unknown as Record<string, unknown>],
																})
															}
														>
															<Trash2 className="size-4 text-destructive" />
														</Button>
													</div>
												</div>
											);
										})}
									</div>
								)}
							</CardContent>
						</Card>
					</TabsContent>

					{/* Nameservers Tab */}
					<TabsContent value="nameservers" className="mt-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Nameserver Configuration</CardTitle>
								<CardDescription>
									Use Spaceship Basic DNS to manage records here, or point to custom nameservers (e.g. Cloudflare).
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								<Select
									value={nsProvider}
									onValueChange={(v) => setNsProvider(v as "basic" | "custom")}
								>
									<SelectTrigger className="max-w-xs">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="basic">Spaceship Basic DNS</SelectItem>
										<SelectItem value="custom">Custom Nameservers</SelectItem>
									</SelectContent>
								</Select>

								{nsProvider === "custom" && (
									<div>
										<Label className="text-xs">Nameservers (one per line, minimum 2)</Label>
										<textarea
											className="mt-1.5 w-full min-h-[110px] rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
											placeholder={"ns1.example.com\nns2.example.com"}
											value={nsHostsText}
											onChange={(e) => setNsHostsText(e.target.value)}
										/>
									</div>
								)}

								<Button
									disabled={updateNameservers.isPending}
									onClick={() => {
										const hosts = nsHostsText
											.split(/[\n,]/)
											.map((s) => s.trim())
											.filter(Boolean);
										updateNameservers.mutate({
											domainName: domainParam,
											provider: nsProvider,
											hosts: nsProvider === "custom" ? hosts : undefined,
										});
									}}
								>
									<Save className="mr-2 size-4" />
									Save Nameservers
								</Button>
							</CardContent>
						</Card>
					</TabsContent>

					{/* Security & Privacy Tab */}
					<TabsContent value="security" className="mt-4 space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<ShieldCheck className="size-4 text-primary" />
									Domain Security Controls
								</CardTitle>
							</CardHeader>
							<CardContent className="space-y-5">
								<div className="flex items-center justify-between">
									<div>
										<div className="font-medium text-sm">Auto-Renew</div>
										<div className="text-xs text-muted-foreground">
											Automatically renew this domain before expiration
										</div>
									</div>
									<Switch
										checked={Boolean(domain?.autoRenew)}
										disabled={updateAutorenew.isPending || capabilities?.supportsAutoRenewToggle === false}
										onCheckedChange={(checked) =>
											updateAutorenew.mutate({
												domainName: domainParam,
												isEnabled: checked,
											})
										}
									/>
								</div>

								<div className="flex items-center justify-between">
									<div>
										<div className="font-medium text-sm">WHOIS Privacy Protection</div>
										<div className="text-xs text-muted-foreground">
											{capabilities?.supportsPrivacy === false
												? "Not supported for this domain extension (e.g. .tz)"
												: "Mask personal WHOIS contact information"}
										</div>
									</div>
									<Switch
										checked={domain?.privacyLevel === "high"}
										disabled={updatePrivacy.isPending || capabilities?.supportsPrivacy === false}
										onCheckedChange={(checked) =>
											updatePrivacy.mutate({
												domainName: domainParam,
												privacyLevel: checked ? "high" : "public",
											})
										}
									/>
								</div>

								<div className="flex items-center justify-between">
									<div>
										<div className="font-medium text-sm">Registrar Transfer Lock</div>
										<div className="text-xs text-muted-foreground">
											Prevent unauthorized domain transfers
										</div>
									</div>
									<Switch
										checked={Boolean(domain?.transferLocked)}
										disabled={updateLock.isPending}
										onCheckedChange={(checked) =>
											updateLock.mutate({
												domainName: domainParam,
												isLocked: checked,
											})
										}
									/>
								</div>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<KeyRound className="size-4 text-primary" />
									EPP Transfer Authorization Code
								</CardTitle>
								<CardDescription>
									Required if you want to transfer this domain to another registrar.
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-3">
								{revealedAuthCode && (
									<div className="p-3 rounded-md border bg-muted font-mono text-sm select-all">
										{revealedAuthCode}
									</div>
								)}
								<Button
									variant="outline"
									disabled={getAuthCode.isPending}
									onClick={() => getAuthCode.mutate({ domainName: domainParam })}
								>
									{getAuthCode.isPending && (
										<Loader2 className="mr-2 size-4 animate-spin" />
									)}
									Request EPP Auth Code
								</Button>
							</CardContent>
						</Card>
					</TabsContent>
				</Tabs>
			</div>
		</>
	);
}

SingleDomainManagePage.getLayout = (page: ReactElement) => (
	<DashboardLayout>{page}</DashboardLayout>
);

