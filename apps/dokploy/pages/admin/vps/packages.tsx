import Head from "next/head";
import { type ReactElement, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { toast } from "sonner";
import { Archive, Edit3, Plus } from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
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

export default function AdminVpsPackagesPage() {
	const { data: plans, isLoading, refetch } = api.vpsAdmin.listPlans.useQuery();
	const saveMutation = api.vpsAdmin.savePlan.useMutation();
	const toggleMutation = api.vpsAdmin.togglePlanStatus.useMutation();

	const [open, setOpen] = useState(false);
	const [form, setForm] = useState({
		id: undefined as string | undefined,
		name: "",
		slug: "",
		description: "",
		cpuCores: 2,
		ramMb: 4096,
		storageGb: 50,
		storageType: "NVMe SSD",
		bandwidthGb: 1000,
		monthlyPrice: "45000",
		quarterlyPrice: "125000",
		annualPrice: "450000",
		setupFee: "0",
		currency: "TZS",
		locations: "US-East, EU-Central",
		backupsIncluded: false,
		backupAddonPriceMonthly: "10000",
		isFeatured: false,
		isAvailable: true,
		providerType: "manual" as "manual" | "hetzner" | "contabo",
		providerPlanCode: "",
		providerRegion: "",
		autoProvision: false,
	});

	const openCreate = () => {
		setForm({
			id: undefined,
			name: "",
			slug: "",
			description: "",
			cpuCores: 2,
			ramMb: 4096,
			storageGb: 50,
			storageType: "NVMe SSD",
			bandwidthGb: 1000,
			monthlyPrice: "45000",
			quarterlyPrice: "125000",
			annualPrice: "450000",
			setupFee: "0",
			currency: "TZS",
			locations: "US-East, EU-Central",
			backupsIncluded: false,
			backupAddonPriceMonthly: "10000",
			isFeatured: false,
			isAvailable: true,
			providerType: "manual",
			providerPlanCode: "",
			providerRegion: "",
			autoProvision: false,
		});
		setOpen(true);
	};

	const openEdit = (p: any) => {
		setForm({
			id: p.id,
			name: p.name,
			slug: p.slug,
			description: p.description || "",
			cpuCores: p.cpuCores,
			ramMb: p.ramMb,
			storageGb: p.storageGb,
			storageType: p.storageType,
			bandwidthGb: p.bandwidthGb,
			monthlyPrice: p.monthlyPrice,
			quarterlyPrice: p.quarterlyPrice || "",
			annualPrice: p.annualPrice || "",
			setupFee: p.setupFee || "0",
			currency: p.currency,
			locations: (p.availableLocations || []).join(", "),
			backupsIncluded: p.backupsIncluded,
			backupAddonPriceMonthly: p.backupAddonPriceMonthly || "0",
			isFeatured: p.isFeatured,
			isAvailable: p.isAvailable,
			providerType: p.providerType || "manual",
			providerPlanCode: p.providerPlanCode || "",
			providerRegion: p.providerRegion || "",
			autoProvision: Boolean(p.autoProvision),
		});
		setOpen(true);
	};

	const handleSave = async () => {
		try {
			await saveMutation.mutateAsync({
				id: form.id,
				name: form.name,
				slug: form.slug,
				description: form.description,
				cpuCores: Number(form.cpuCores),
				ramMb: Number(form.ramMb),
				storageGb: Number(form.storageGb),
				storageType: form.storageType,
				bandwidthGb: Number(form.bandwidthGb),
				monthlyPrice: form.monthlyPrice,
				quarterlyPrice: form.quarterlyPrice || null,
				annualPrice: form.annualPrice || null,
				setupFee: form.setupFee || "0",
				currency: form.currency,
				availableLocations: form.locations
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean),
				backupsIncluded: form.backupsIncluded,
				backupAddonPriceMonthly: form.backupAddonPriceMonthly || "0",
				isFeatured: form.isFeatured,
				isAvailable: form.isAvailable,
				providerType: form.providerType,
				providerPlanCode: form.providerPlanCode.trim() || null,
				providerRegion: form.providerRegion.trim() || null,
				autoProvision: form.autoProvision,
				status: "published",
				isPublic: true,
			});
			toast.success("VPS package saved and published.");
			setOpen(false);
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Failed to save package.");
		}
	};

	return (
		<>
			<Head>
				<title>VPS Packages — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold text-white">VPS Package Catalogue</h1>
						<p className="text-sm text-slate-400">
							Configure real VPS specifications matching your Spaceship inventory.
						</p>
					</div>
					<Button className="bg-amber-600 hover:bg-amber-500 text-white" onClick={openCreate}>
						<Plus className="size-4 mr-1.5" /> Create VPS Package
					</Button>
				</div>

				{isLoading ? (
					<div className="h-40 rounded-xl bg-slate-900/60 animate-pulse" />
				) : !plans?.length ? (
					<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
						No VPS packages created yet. Click &ldquo;Create VPS Package&rdquo; to publish your first tier.
					</div>
				) : (
					<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
						{plans.map((p) => (
							<div key={p.id} className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3">
								<div className="flex items-start justify-between gap-2">
									<div>
										<h3 className="font-bold text-white text-base">{p.name}</h3>
										<p className="text-xs text-slate-400 font-mono">{p.slug}</p>
									</div>
									<Badge variant={p.status === "published" ? "default" : "secondary"}>{p.status}</Badge>
								</div>
								<p className="text-lg font-extrabold text-emerald-400">
									{formatCurrency(Number(p.monthlyPrice), p.currency)} / mo
								</p>
								<p className="text-xs text-slate-300">
									{p.cpuCores} vCPU • {p.ramMb} MB RAM • {p.storageGb} GB {p.storageType} • {p.bandwidthGb} GB BW
								</p>
								<div className="flex flex-wrap gap-2 pt-2">
									<Button size="sm" variant="outline" onClick={() => openEdit(p)}>
										<Edit3 className="size-3.5 mr-1" /> Edit
									</Button>
									<Button
										size="sm"
										variant="outline"
										onClick={() =>
											toggleMutation.mutate(
												{ planId: p.id, status: p.status === "published" ? "unpublished" : "published" },
												{ onSuccess: () => refetch() },
											)
										}
									>
										{p.status === "published" ? "Unpublish" : "Publish"}
									</Button>
									{p.status !== "archived" && (
										<Button
											size="sm"
											variant="ghost"
											className="text-rose-400"
											onClick={() =>
												toggleMutation.mutate(
													{ planId: p.id, status: "archived" },
													{ onSuccess: () => refetch() },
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

			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{form.id ? "Edit VPS Package" : "Create VPS Package"}</DialogTitle>
						<DialogDescription>Configure hardware specs, multi-cycle pricing, and locations.</DialogDescription>
					</DialogHeader>
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-2 text-xs">
						<div><Label>Package Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="VPS Basic" /></div>
						<div><Label>Slug</Label><Input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="vps-basic" /></div>
						<div className="sm:col-span-2"><Label>Description</Label><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
						<div><Label>CPU Cores</Label><Input type="number" value={form.cpuCores} onChange={(e) => setForm({ ...form, cpuCores: Number(e.target.value) })} /></div>
						<div><Label>RAM (MB)</Label><Input type="number" value={form.ramMb} onChange={(e) => setForm({ ...form, ramMb: Number(e.target.value) })} /></div>
						<div><Label>Storage (GB)</Label><Input type="number" value={form.storageGb} onChange={(e) => setForm({ ...form, storageGb: Number(e.target.value) })} /></div>
						<div><Label>Bandwidth (GB)</Label><Input type="number" value={form.bandwidthGb} onChange={(e) => setForm({ ...form, bandwidthGb: Number(e.target.value) })} /></div>
						<div><Label>Monthly Price</Label><Input value={form.monthlyPrice} onChange={(e) => setForm({ ...form, monthlyPrice: e.target.value })} /></div>
						<div><Label>Quarterly Price</Label><Input value={form.quarterlyPrice} onChange={(e) => setForm({ ...form, quarterlyPrice: e.target.value })} /></div>
						<div><Label>Annual Price</Label><Input value={form.annualPrice} onChange={(e) => setForm({ ...form, annualPrice: e.target.value })} /></div>
						<div><Label>Currency</Label><Input value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} /></div>
						<div className="sm:col-span-2"><Label>Locations (comma-separated)</Label><Input value={form.locations} onChange={(e) => setForm({ ...form, locations: e.target.value })} /></div>
						<div>
							<Label>Infrastructure Provider</Label>
							<select
								className="w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
								value={form.providerType}
								onChange={(e) => setForm({ ...form, providerType: e.target.value as "manual" | "hetzner" | "contabo" })}
							>
								<option value="manual">Manual / Spaceship</option>
								<option value="hetzner">Hetzner Cloud (API)</option>
								<option value="contabo">Contabo (API)</option>
							</select>
						</div>
						<div>
							<Label>Supplier Plan Code (e.g. cx22 / V92)</Label>
							<Input value={form.providerPlanCode} onChange={(e) => setForm({ ...form, providerPlanCode: e.target.value })} placeholder="cx22" />
						</div>
						<div>
							<Label>Default Supplier Region (e.g. nbg1 / EU)</Label>
							<Input value={form.providerRegion} onChange={(e) => setForm({ ...form, providerRegion: e.target.value })} placeholder="nbg1" />
						</div>
						<div className="flex items-center gap-2 pt-5">
							<Checkbox checked={form.autoProvision} onCheckedChange={(v) => setForm({ ...form, autoProvision: Boolean(v) })} />
							<Label>Auto-Provision on Payment</Label>
						</div>
						<div className="flex items-center gap-2 pt-1">
							<Checkbox checked={form.backupsIncluded} onCheckedChange={(v) => setForm({ ...form, backupsIncluded: Boolean(v) })} />
							<Label>Backups Included</Label>
						</div>
						<div className="flex items-center gap-2 pt-1">
							<Checkbox checked={form.isFeatured} onCheckedChange={(v) => setForm({ ...form, isFeatured: Boolean(v) })} />
							<Label>Featured Package</Label>
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
						<Button onClick={handleSave} isLoading={saveMutation.isPending}>Save & Publish</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

AdminVpsPackagesPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

