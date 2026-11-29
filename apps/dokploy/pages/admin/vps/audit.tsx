import Head from "next/head";
import { type ReactElement, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { toast } from "sonner";
import { brand } from "@paas/branding";
import { AdminLayout } from "@/components/layouts/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/utils/api";

export default function AdminVpsAuditAndSettingsPage() {
	const { data: logs } = api.vpsAdmin.listAuditLogs.useQuery({ limit: 100 });
	const { data: settings, refetch } = api.vpsAdmin.getSettings.useQuery();
	const { data: providers, refetch: refetchProviders } = api.vpsAdmin.getProviderStatuses.useQuery();
	const updateSettingMutation = api.vpsAdmin.updateSetting.useMutation();
	const saveHetznerMutation = api.vpsAdmin.saveHetznerCredentials.useMutation();
	const saveContaboMutation = api.vpsAdmin.saveContaboCredentials.useMutation();
	const testProviderMutation = api.vpsAdmin.testVpsProviderConnection.useMutation();
	const reconcileMutation = api.vpsAdmin.reconcileProviders.useMutation();

	const [graceDays, setGraceDays] = useState("5");
	const [termReviewDays, setTermReviewDays] = useState("14");
	const [hetznerEnabled, setHetznerEnabled] = useState(true);
	const [hetznerToken, setHetznerToken] = useState("");
	const [contaboEnabled, setContaboEnabled] = useState(true);
	const [contaboClientId, setContaboClientId] = useState("");
	const [contaboSecret, setContaboSecret] = useState("");
	const [contaboUser, setContaboUser] = useState("");
	const [contaboPass, setContaboPass] = useState("");

	const saveSetting = async (key: string, value: string, description: string) => {
		await updateSettingMutation.mutateAsync({ key, value, description });
		toast.success(`Saved ${key}`);
		await refetch();
	};

	return (
		<>
			<Head>
				<title>VPS Audit Logs & Settings — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div>
					<h1 className="text-2xl font-bold text-white">VPS Audit Logs & Lifecycle Settings</h1>
					<p className="text-sm text-slate-400">
						Immutable security audit trail (secrets redacted) and configurable grace period policies.
					</p>
				</div>

				<Tabs defaultValue="audit" className="space-y-4">
					<TabsList>
						<TabsTrigger value="audit">Audit Logs ({logs?.length ?? 0})</TabsTrigger>
						<TabsTrigger value="providers">VPS Providers & Reconciliation</TabsTrigger>
						<TabsTrigger value="settings">Lifecycle Settings</TabsTrigger>
					</TabsList>

					<TabsContent value="audit" className="space-y-2">
						{!logs?.length ? (
							<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
								No VPS audit events recorded yet.
							</div>
						) : (
							logs.map((l) => (
								<div key={l.id} className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
									<div className="space-y-0.5">
										<div className="flex items-center gap-2">
											<span className="font-mono font-semibold text-amber-300">{l.action}</span>
											<Badge variant={l.outcome === "success" ? "default" : "destructive"}>{l.outcome}</Badge>
										</div>
										<p className="text-white">{l.summary}</p>
										<p className="text-slate-400">Actor: {l.actorEmail || l.actorId || "system"}</p>
									</div>
									<span className="text-slate-400">{new Date(l.createdAt).toLocaleString()}</span>
								</div>
							))
						)}
					</TabsContent>

					<TabsContent value="providers" className="space-y-4">
						<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
							{/* Hetzner Cloud */}
							<div className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3 text-xs">
								<div className="flex items-center justify-between">
									<h3 className="text-sm font-semibold text-white">Hetzner Cloud Adapter</h3>
									<Badge variant={providers?.hetzner.configured ? "default" : "secondary"}>
										{providers?.hetzner.configured ? providers.hetzner.maskedToken : "Not Configured"}
									</Badge>
								</div>
								<div className="space-y-1.5">
									<Label className="text-white">API Token (AES-256-GCM Encrypted)</Label>
									<Input
										type="password"
										value={hetznerToken}
										onChange={(e) => setHetznerToken(e.target.value)}
										placeholder="Enter Hetzner Cloud API token"
										className="bg-slate-950 border-slate-800 text-white"
									/>
								</div>
								<div className="flex items-center justify-between pt-1">
									<label className="flex items-center gap-2 text-slate-300">
										<input type="checkbox" checked={hetznerEnabled} onChange={(e) => setHetznerEnabled(e.target.checked)} />
										Enable Hetzner Adapter
									</label>
									<div className="flex gap-2">
										<Button
											size="sm"
											variant="outline"
											onClick={() =>
												testProviderMutation.mutate(
													{ provider: "hetzner" },
													{
														onSuccess: (r) => (r.success ? toast.success(r.message) : toast.error(r.message)),
													},
												)
											}
										>
											Test
										</Button>
										<Button
											size="sm"
											onClick={async () => {
												await saveHetznerMutation.mutateAsync({
													enabled: hetznerEnabled,
													apiToken: hetznerToken.trim() || undefined,
												});
												setHetznerToken("");
												toast.success("Hetzner credentials saved.");
												await refetchProviders();
											}}
										>
											Save
										</Button>
									</div>
								</div>
							</div>

							{/* Contabo */}
							<div className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3 text-xs">
								<div className="flex items-center justify-between">
									<h3 className="text-sm font-semibold text-white">Contabo API Adapter</h3>
									<Badge variant={providers?.contabo.configured ? "default" : "secondary"}>
										{providers?.contabo.configured ? providers.contabo.maskedClientId : "Not Configured"}
									</Badge>
								</div>
								<div className="grid grid-cols-2 gap-2">
									<div>
										<Label className="text-white">Client ID</Label>
										<Input value={contaboClientId} onChange={(e) => setContaboClientId(e.target.value)} className="bg-slate-950 border-slate-800 text-white" />
									</div>
									<div>
										<Label className="text-white">Client Secret</Label>
										<Input type="password" value={contaboSecret} onChange={(e) => setContaboSecret(e.target.value)} className="bg-slate-950 border-slate-800 text-white" />
									</div>
									<div>
										<Label className="text-white">API User</Label>
										<Input value={contaboUser} onChange={(e) => setContaboUser(e.target.value)} className="bg-slate-950 border-slate-800 text-white" />
									</div>
									<div>
										<Label className="text-white">API Password</Label>
										<Input type="password" value={contaboPass} onChange={(e) => setContaboPass(e.target.value)} className="bg-slate-950 border-slate-800 text-white" />
									</div>
								</div>
								<div className="flex items-center justify-between pt-1">
									<label className="flex items-center gap-2 text-slate-300">
										<input type="checkbox" checked={contaboEnabled} onChange={(e) => setContaboEnabled(e.target.checked)} />
										Enable Contabo Adapter
									</label>
									<div className="flex gap-2">
										<Button
											size="sm"
											variant="outline"
											onClick={() =>
												testProviderMutation.mutate(
													{ provider: "contabo" },
													{
														onSuccess: (r) => (r.success ? toast.success(r.message) : toast.error(r.message)),
													},
												)
											}
										>
											Test
										</Button>
										<Button
											size="sm"
											onClick={async () => {
												await saveContaboMutation.mutateAsync({
													enabled: contaboEnabled,
													clientId: contaboClientId.trim() || undefined,
													clientSecret: contaboSecret.trim() || undefined,
													apiUser: contaboUser.trim() || undefined,
													apiPassword: contaboPass.trim() || undefined,
												});
												setContaboSecret("");
												setContaboPass("");
												toast.success("Contabo credentials saved.");
												await refetchProviders();
											}}
										>
											Save
										</Button>
									</div>
								</div>
							</div>
						</div>

						{/* Reconciliation */}
						<div className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3 text-xs">
							<div className="flex items-center justify-between">
								<div>
									<h3 className="text-sm font-semibold text-white">Provisioning Reconciliation</h3>
									<p className="text-slate-400">Compare HatDot VPS inventory against live automated provider servers.</p>
								</div>
								<Button
									size="sm"
									disabled={reconcileMutation.isPending}
									onClick={() => reconcileMutation.mutate()}
								>
									Run Reconciliation
								</Button>
							</div>
							{reconcileMutation.data && (
								<div className="space-y-2 pt-2">
									{reconcileMutation.data.map((r) => (
										<div key={r.provider} className="p-3 rounded-lg bg-slate-950 border border-slate-800">
											<div className="font-semibold text-white uppercase">{r.provider}</div>
											{r.error ? (
												<p className="text-amber-400">{r.error}</p>
											) : (
												<p className="text-slate-300">
													Untracked at provider: {r.untrackedAtProvider.length} • Missing at provider: {r.missingAtProvider.length} • IP drift: {r.ipDrift.length}
												</p>
											)}
										</div>
									))}
								</div>
							)}
						</div>
					</TabsContent>

					<TabsContent value="settings" className="space-y-4">
						<div className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-4 max-w-lg text-xs">
							<div className="space-y-1.5">
								<Label className="text-white">Grace Period Days Before Suspension</Label>
								<div className="flex gap-2">
									<Input value={graceDays} onChange={(e) => setGraceDays(e.target.value)} type="number" className="bg-slate-950 border-slate-800 text-white" />
									<Button onClick={() => saveSetting("vps_grace_period_days", graceDays, "Days after due date before VPS suspension")}>
										Save
									</Button>
								</div>
							</div>
							<div className="space-y-1.5">
								<Label className="text-white">Days Suspended Before Termination Review</Label>
								<div className="flex gap-2">
									<Input value={termReviewDays} onChange={(e) => setTermReviewDays(e.target.value)} type="number" className="bg-slate-950 border-slate-800 text-white" />
									<Button onClick={() => saveSetting("vps_termination_review_days", termReviewDays, "Days suspended before manual termination review")}>
										Save
									</Button>
								</div>
							</div>
							{settings && settings.length > 0 && (
								<div className="pt-2 border-t border-slate-800 space-y-1 text-slate-400">
									<p className="font-semibold text-white">Active Stored Settings:</p>
									{settings.map((s) => (
										<p key={s.key}>{s.key}: <span className="text-emerald-400">{s.value}</span></p>
									))}
								</div>
							)}
						</div>
					</TabsContent>
				</Tabs>
			</div>
		</>
	);
}

AdminVpsAuditAndSettingsPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

