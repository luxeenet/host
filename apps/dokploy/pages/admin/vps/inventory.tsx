import Head from "next/head";
import { type ReactElement, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { toast } from "sonner";
import { Archive, KeyRound, Plus, ShieldCheck } from "lucide-react";
import { brand } from "@paas/branding";
import { AdminLayout } from "@/components/layouts/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/utils/api";

const CHECKLIST_ITEMS = [
	{ key: "vpsAccessible", label: "VPS is accessible over public network" },
	{ key: "correctOsInstalled", label: "Correct operating system is installed" },
	{ key: "securityUpdatesApplied", label: "OS security updates & patches applied" },
	{ key: "rootAuthConfigured", label: "Root authentication configured per policy" },
	{ key: "firewallConfigured", label: "Firewall (UFW/iptables) configured" },
	{ key: "sshAccessWorks", label: "SSH access verified on configured port" },
	{ key: "specsVerified", label: "CPU, RAM, disk & bandwidth specs verified" },
	{ key: "backupPolicyConfigured", label: "Backup policy configured or marked N/A" },
	{ key: "initialCredentialsReady", label: "Initial encrypted credentials ready" },
	{ key: "readyForHandover", label: "Server is 100% ready for customer handover" },
] as const;

export default function AdminVpsInventoryPage() {
	const { data: inventory, isLoading, refetch } = api.vpsAdmin.listInventory.useQuery();
	const registerMutation = api.vpsAdmin.registerInfrastructure.useMutation();
	const checklistMutation = api.vpsAdmin.verifyChecklist.useMutation();
	const rotateMutation = api.vpsAdmin.rotateCredential.useMutation();
	const archiveMutation = api.vpsAdmin.archiveInfrastructure.useMutation();

	const [search, setSearch] = useState("");
	const [regOpen, setRegOpen] = useState(false);
	const [form, setForm] = useState({
		vpsName: "",
		provider: "spaceship",
		providerServerId: "",
		publicIpv4: "",
		publicIpv6: "",
		sshPort: 22,
		rootUsername: "root",
		osName: "Ubuntu",
		osVersion: "24.04 LTS",
		cpuCores: 2,
		ramMb: 4096,
		storageGb: 50,
		bandwidthGb: 1000,
		location: "US-East",
		purchaseCost: "12.00",
		purchaseCurrency: "USD",
		notes: "",
		initialRootPassword: "",
	});

	// Checklist modal
	const [checklistInfra, setChecklistInfra] = useState<any | null>(null);
	const [checks, setChecks] = useState<Record<string, boolean>>({});

	const openChecklist = (infra: any) => {
		setChecklistInfra(infra);
		const existing = infra.checklistData || {};
		const init: Record<string, boolean> = {};
		for (const item of CHECKLIST_ITEMS) {
			init[item.key] = Boolean(existing[item.key]);
		}
		setChecks(init);
	};

	const handleRegister = async () => {
		try {
			await registerMutation.mutateAsync({
				...form,
				sshPort: Number(form.sshPort),
				cpuCores: Number(form.cpuCores),
				ramMb: Number(form.ramMb),
				storageGb: Number(form.storageGb),
				bandwidthGb: Number(form.bandwidthGb),
				initialRootPassword: form.initialRootPassword.trim() || undefined,
			});
			toast.success("Spaceship VPS registered with AES-256-GCM encrypted credentials.");
			setRegOpen(false);
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Failed to register VPS.");
		}
	};

	const handleSaveChecklist = async () => {
		if (!checklistInfra) return;
		try {
			const res = await checklistMutation.mutateAsync({
				infrastructureId: checklistInfra.id,
				checklist: checks as any,
			});
			toast.success(
				res.checklistCompleted
					? "Security verification passed! Server is ready for customer assignment."
					: "Partial checklist saved.",
			);
			setChecklistInfra(null);
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Failed to save checklist.");
		}
	};

	const filtered = (inventory || []).filter(
		(i) =>
			i.vpsName.toLowerCase().includes(search.toLowerCase()) ||
			i.publicIpv4.includes(search) ||
			(i.providerServerId || "").toLowerCase().includes(search.toLowerCase()),
	);

	return (
		<>
			<Head>
				<title>VPS Inventory — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold text-white">VPS Infrastructure Inventory</h1>
						<p className="text-sm text-slate-400">
							Register manually purchased Spaceship servers, complete the 10-point security checklist, and manage credentials.
						</p>
					</div>
					<Button className="bg-amber-600 hover:bg-amber-500 text-white" onClick={() => setRegOpen(true)}>
						<Plus className="size-4 mr-1.5" /> Register Spaceship VPS
					</Button>
				</div>

				<Input
					placeholder="Search by VPS name, IPv4, or provider ID..."
					className="max-w-md bg-slate-900 border-slate-800 text-white"
					value={search}
					onChange={(e) => setSearch(e.target.value)}
				/>

				{isLoading ? (
					<div className="h-40 rounded-xl bg-slate-900/60 animate-pulse" />
				) : filtered.length === 0 ? (
					<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
						No VPS infrastructure registered yet.
					</div>
				) : (
					<div className="space-y-3">
						{filtered.map((s) => (
							<div
								key={s.id}
								className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
							>
								<div className="space-y-1 text-xs text-slate-300">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-bold text-white text-sm">{s.vpsName}</span>
										<Badge variant="outline" className="font-mono">{s.publicIpv4}</Badge>
										<Badge variant={s.status === "unassigned" ? "default" : "secondary"}>
											{s.status}
										</Badge>
										{s.checklistCompleted ? (
											<Badge className="bg-emerald-600 text-white">Security Verified</Badge>
										) : (
											<Badge variant="destructive">Checklist Incomplete</Badge>
										)}
										{s.instance && (
											<Badge variant="outline" className="text-cyan-300 border-cyan-500/40">
												Assigned: {s.instance.internalId}
											</Badge>
										)}
									</div>
									<p className="text-slate-400">
										Provider: {s.provider} ({s.providerServerId || "N/A"}) • {s.osName} {s.osVersion} •{" "}
										{s.cpuCores} vCPU / {s.ramMb}MB / {s.storageGb}GB • Location: {s.location} • Cost:{" "}
										{s.purchaseCost ? `${s.purchaseCurrency} ${s.purchaseCost}/${s.providerBillingPeriod}` : "N/A"}
									</p>
								</div>

								<div className="flex flex-wrap items-center gap-2">
									<Button size="sm" variant="outline" onClick={() => openChecklist(s)}>
										<ShieldCheck className="size-3.5 mr-1" /> Security Checklist
									</Button>
									<Button
										size="sm"
										variant="outline"
										onClick={() =>
											rotateMutation.mutate(
												{ infrastructureId: s.id },
												{ onSuccess: () => toast.success("Credentials rotated & new reveal token issued.") },
											)
										}
									>
										<KeyRound className="size-3.5 mr-1" /> Rotate Password
									</Button>
									{s.status !== "assigned" && s.status !== "archived" && (
										<Button
											size="sm"
											variant="ghost"
											className="text-rose-400"
											onClick={() =>
												archiveMutation.mutate(
													{ infrastructureId: s.id },
													{
														onSuccess: () => { toast.success("Server archived"); refetch(); },
														onError: (e) => toast.error(e.message),
													},
												)
											}
										>
											<Archive className="size-3.5 mr-1" /> Archive
										</Button>
									)}
								</div>
							</div>
						))}
					</div>
				)}
			</div>

			{/* Register Spaceship VPS Modal */}
			<Dialog open={regOpen} onOpenChange={setRegOpen}>
				<DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>Register Spaceship VPS Infrastructure</DialogTitle>
						<DialogDescription>
							Provider costs & IDs are strictly hidden from customers. Initial root password is encrypted with AES-256-GCM.
						</DialogDescription>
					</DialogHeader>
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-2 text-xs">
						<div><Label>VPS Name</Label><Input value={form.vpsName} onChange={(e) => setForm({ ...form, vpsName: e.target.value })} placeholder="Spaceship Node 01" /></div>
						<div><Label>Provider Server ID</Label><Input value={form.providerServerId} onChange={(e) => setForm({ ...form, providerServerId: e.target.value })} placeholder="SP-98123" /></div>
						<div><Label>Public IPv4</Label><Input value={form.publicIpv4} onChange={(e) => setForm({ ...form, publicIpv4: e.target.value })} placeholder="185.100.20.45" /></div>
						<div><Label>Public IPv6 (Optional)</Label><Input value={form.publicIpv6} onChange={(e) => setForm({ ...form, publicIpv6: e.target.value })} /></div>
						<div><Label>SSH Port</Label><Input type="number" value={form.sshPort} onChange={(e) => setForm({ ...form, sshPort: Number(e.target.value) })} /></div>
						<div><Label>Root Username</Label><Input value={form.rootUsername} onChange={(e) => setForm({ ...form, rootUsername: e.target.value })} /></div>
						<div><Label>OS Name</Label><Input value={form.osName} onChange={(e) => setForm({ ...form, osName: e.target.value })} /></div>
						<div><Label>OS Version</Label><Input value={form.osVersion} onChange={(e) => setForm({ ...form, osVersion: e.target.value })} /></div>
						<div><Label>CPU Cores</Label><Input type="number" value={form.cpuCores} onChange={(e) => setForm({ ...form, cpuCores: Number(e.target.value) })} /></div>
						<div><Label>RAM (MB)</Label><Input type="number" value={form.ramMb} onChange={(e) => setForm({ ...form, ramMb: Number(e.target.value) })} /></div>
						<div><Label>Storage (GB)</Label><Input type="number" value={form.storageGb} onChange={(e) => setForm({ ...form, storageGb: Number(e.target.value) })} /></div>
						<div><Label>Bandwidth (GB)</Label><Input type="number" value={form.bandwidthGb} onChange={(e) => setForm({ ...form, bandwidthGb: Number(e.target.value) })} /></div>
						<div><Label>Location</Label><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></div>
						<div><Label>Purchase Cost (USD)</Label><Input value={form.purchaseCost} onChange={(e) => setForm({ ...form, purchaseCost: e.target.value })} /></div>
						<div className="sm:col-span-2">
							<Label>Initial Root Password (leave blank to auto-generate strong CSPRNG password)</Label>
							<Input type="password" value={form.initialRootPassword} onChange={(e) => setForm({ ...form, initialRootPassword: e.target.value })} />
						</div>
						<div className="sm:col-span-2">
							<Label>Internal Notes</Label>
							<Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setRegOpen(false)}>Cancel</Button>
						<Button onClick={handleRegister} isLoading={registerMutation.isPending}>Register VPS</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* 10-Point Security Verification Checklist Modal */}
			<Dialog open={!!checklistInfra} onOpenChange={(o) => !o && setChecklistInfra(null)}>
				<DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>Security Verification Checklist — {checklistInfra?.vpsName}</DialogTitle>
						<DialogDescription>
							All 10 checks must be confirmed before this VPS can be assigned to a customer.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2.5 py-2">
						{CHECKLIST_ITEMS.map((item) => (
							<div key={item.key} className="flex items-center gap-2.5 p-2 rounded-lg border border-border">
								<Checkbox
									id={item.key}
									checked={Boolean(checks[item.key])}
									onCheckedChange={(v) => setChecks({ ...checks, [item.key]: Boolean(v) })}
								/>
								<label htmlFor={item.key} className="text-xs font-medium cursor-pointer flex-1">
									{item.label}
								</label>
							</div>
						))}
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setChecklistInfra(null)}>Cancel</Button>
						<Button onClick={handleSaveChecklist} isLoading={checklistMutation.isPending}>
							Save Verification Status
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

AdminVpsInventoryPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

