import Head from "next/head";
import { type ReactElement, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { toast } from "sonner";
import { CheckCircle, XCircle } from "lucide-react";
import { brand } from "@paas/branding";
import { AdminLayout } from "@/components/layouts/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/utils/api";

export default function AdminVpsInstancesPage() {
	const { data: instances, refetch: refetchInstances } = api.vpsAdmin.listInstances.useQuery();
	const { data: operations, refetch: refetchOps } = api.vpsAdmin.listOperations.useQuery();
	const { data: backups, refetch: refetchBackups } = api.vpsAdmin.listBackups.useQuery();

	const setStatusMutation = api.vpsAdmin.setInstanceStatus.useMutation();
	const completeOpMutation = api.vpsAdmin.completeOperation.useMutation();
	const failOpMutation = api.vpsAdmin.failOperation.useMutation();
	const updateBackupMutation = api.vpsAdmin.updateBackupStatus.useMutation();

	const [actionTarget, setActionTarget] = useState<{
		id: string;
		internalId: string;
		action: "suspend" | "reactivate" | "terminate";
	} | null>(null);
	const [reason, setReason] = useState("");

	const handleStatusChange = async () => {
		if (!actionTarget || reason.trim().length < 3) {
			toast.error("Please provide a reason (min 3 chars).");
			return;
		}
		try {
			await setStatusMutation.mutateAsync({
				vpsInstanceId: actionTarget.id,
				action: actionTarget.action,
				reason: reason.trim(),
			});
			toast.success(`VPS ${actionTarget.internalId} updated.`);
			setActionTarget(null);
			setReason("");
			await refetchInstances();
		} catch (err: any) {
			toast.error(err?.message || "Failed to update VPS status.");
		}
	};

	return (
		<>
			<Head>
				<title>VPS Instances & Operations — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div>
					<h1 className="text-2xl font-bold text-white">VPS Instances, Operations & Backups</h1>
					<p className="text-sm text-slate-400">
						Manage active customer servers, process admin-assisted operations, and complete backups.
					</p>
				</div>

				<Tabs defaultValue="instances" className="space-y-4">
					<TabsList>
						<TabsTrigger value="instances">Instances ({instances?.length ?? 0})</TabsTrigger>
						<TabsTrigger value="operations">Operations Queue ({operations?.filter((o) => o.status === "queued" || o.status === "pending").length ?? 0})</TabsTrigger>
						<TabsTrigger value="backups">Backups ({backups?.length ?? 0})</TabsTrigger>
					</TabsList>

					<TabsContent value="instances" className="space-y-3">
						{!instances?.length ? (
							<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
								No assigned VPS instances yet.
							</div>
						) : (
							instances.map((inst) => (
								<div key={inst.id} className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
									<div className="space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="font-mono font-bold text-white text-sm">{inst.internalId}</span>
											<Badge variant="outline">{inst.infrastructure?.publicIpv4}</Badge>
											<Badge variant={inst.status === "running" ? "default" : "destructive"}>{inst.status}</Badge>
											<Badge variant="secondary">{inst.plan?.name}</Badge>
										</div>
										<p className="text-slate-300">
											Owner: {inst.user?.email} ({inst.organization?.name})
										</p>
										<p className="text-slate-400">
											Expires: {new Date(inst.expiresAt).toLocaleDateString()} • Sub Status: {inst.subscription?.status}
										</p>
									</div>
									<div className="flex flex-wrap gap-2">
										{inst.status !== "suspended" && inst.status !== "terminated" && (
											<Button
												size="sm"
												variant="outline"
												className="text-amber-300 border-amber-500/40"
												onClick={() => setActionTarget({ id: inst.id, internalId: inst.internalId, action: "suspend" })}
											>
												Suspend
											</Button>
										)}
										{inst.status === "suspended" && (
											<Button
												size="sm"
												className="bg-emerald-600 text-white"
												onClick={() => setActionTarget({ id: inst.id, internalId: inst.internalId, action: "reactivate" })}
											>
												Reactivate
											</Button>
										)}
										{inst.status !== "terminated" && (
											<Button
												size="sm"
												variant="destructive"
												onClick={() => setActionTarget({ id: inst.id, internalId: inst.internalId, action: "terminate" })}
											>
												Terminate
											</Button>
										)}
									</div>
								</div>
							))
						)}
					</TabsContent>

					<TabsContent value="operations" className="space-y-3">
						{!operations?.length ? (
							<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
								No operations in queue.
							</div>
						) : (
							operations.map((op) => (
								<div key={op.id} className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
									<div className="space-y-1">
										<div className="flex items-center gap-2">
											<span className="font-bold uppercase text-white">{op.operationType.replace("_", " ")}</span>
											<Badge variant="outline">{op.instance?.internalId}</Badge>
											<Badge variant={op.status === "completed" ? "default" : op.status === "failed" ? "destructive" : "secondary"}>
												{op.status}
											</Badge>
										</div>
										<p className="text-slate-400">
											IP: {op.instance?.infrastructure?.publicIpv4} • Requested by: {op.requester?.email} •{" "}
											{new Date(op.createdAt).toLocaleString()}
										</p>
										{op.payload && (
											<p className="text-slate-400 font-mono">Payload: {JSON.stringify(op.payload)}</p>
										)}
									</div>
									{(op.status === "queued" || op.status === "pending" || op.status === "in_progress") && (
										<div className="flex items-center gap-2">
											<Button
												size="sm"
												className="bg-emerald-600 text-white"
												onClick={() =>
													completeOpMutation.mutate(
														{ operationId: op.id },
														{ onSuccess: () => { toast.success("Operation marked completed"); refetchOps(); refetchInstances(); } },
													)
												}
											>
												<CheckCircle className="size-3.5 mr-1" /> Complete
											</Button>
											<Button
												size="sm"
												variant="destructive"
												onClick={() =>
													failOpMutation.mutate(
														{ operationId: op.id, failureReason: "Operator marked operation as failed" },
														{ onSuccess: () => { toast.info("Operation marked failed"); refetchOps(); refetchInstances(); } },
													)
												}
											>
												<XCircle className="size-3.5 mr-1" /> Fail
											</Button>
										</div>
									)}
								</div>
							))
						)}
					</TabsContent>

					<TabsContent value="backups" className="space-y-3">
						{!backups?.length ? (
							<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
								No backups recorded yet.
							</div>
						) : (
							backups.map((b) => (
								<div key={b.id} className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
									<div>
										<p className="font-bold text-white">{b.instance?.internalId} — {b.name}</p>
										<p className="text-slate-400">Status: {b.status} • Size: {b.sizeMb ?? "N/A"} MB</p>
									</div>
									{b.status === "pending" && (
										<Button
											size="sm"
											className="bg-emerald-600 text-white"
											onClick={() =>
												updateBackupMutation.mutate(
													{ backupId: b.id, status: "completed", sizeMb: 4096, storageLocation: "offsite-vault-01" },
													{ onSuccess: () => { toast.success("Backup completed"); refetchBackups(); } },
												)
											}
										>
											Mark Completed
										</Button>
									)}
								</div>
							))
						)}
					</TabsContent>
				</Tabs>
			</div>

			<Dialog open={!!actionTarget} onOpenChange={(o) => !o && setActionTarget(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle className="capitalize">
							{actionTarget?.action} {actionTarget?.internalId}
						</DialogTitle>
						<DialogDescription>
							All lifecycle changes are recorded in the immutable VPS audit log.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2 py-2">
						<Label>Reason</Label>
						<Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Enter administrative reason" />
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setActionTarget(null)}>Cancel</Button>
						<Button onClick={handleStatusChange} isLoading={setStatusMutation.isPending}>Confirm</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

AdminVpsInstancesPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

