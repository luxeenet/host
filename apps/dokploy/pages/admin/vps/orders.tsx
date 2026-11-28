import Head from "next/head";
import { type ReactElement, useState } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { toast } from "sonner";
import { CheckCircle, Server } from "lucide-react";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/utils/api";

export default function AdminVpsOrdersPage() {
	const [statusFilter, setStatusFilter] = useState<string>("all");
	const { data: orders, isLoading, refetch } = api.vpsAdmin.listOrders.useQuery(
		statusFilter === "all" ? undefined : { status: statusFilter },
	);
	const { data: inventory } = api.vpsAdmin.listInventory.useQuery();

	const verifyManualMutation = api.vpsAdmin.verifyManualOrderPayment.useMutation();
	const updateStatusMutation = api.vpsAdmin.updateOrderStatus.useMutation();
	const assignMutation = api.vpsAdmin.assignVpsToOrder.useMutation();

	// Assign VPS Modal
	const [assignOrder, setAssignOrder] = useState<any | null>(null);
	const [selectedInfraId, setSelectedInfraId] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [specException, setSpecException] = useState(false);
	const [specReason, setSpecReason] = useState("");

	// Verify Manual Payment Modal
	const [payOrder, setPayOrder] = useState<any | null>(null);
	const [payRef, setPayRef] = useState("");
	const [payNotes, setPayNotes] = useState("");

	const readyInventory = (inventory || []).filter(
		(i) =>
			(i.status === "unassigned" || i.status === "reserved") &&
			i.checklistCompleted &&
			Boolean(i.credential),
	);

	const handleAssign = async () => {
		if (!assignOrder || !selectedInfraId) {
			toast.error("Please select a verified VPS from inventory.");
			return;
		}
		try {
			const inst = await assignMutation.mutateAsync({
				orderId: assignOrder.id,
				infrastructureId: selectedInfraId,
				displayName: displayName || undefined,
				specExceptionApproved: specException,
				specExceptionReason: specReason || undefined,
			});
			toast.success(`Assigned ${inst.internalId} to ${assignOrder.orderNumber}!`);
			setAssignOrder(null);
			setSelectedInfraId("");
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Assignment failed.");
		}
	};

	const handleManualVerify = async () => {
		if (!payOrder || !payRef.trim() || !payNotes.trim()) {
			toast.error("Payment reference and verification notes are required.");
			return;
		}
		try {
			await verifyManualMutation.mutateAsync({
				orderId: payOrder.id,
				paymentReference: payRef.trim(),
				notes: payNotes.trim(),
			});
			toast.success("Manual payment verified! Order moved to Pending Provisioning.");
			setPayOrder(null);
			setPayRef("");
			setPayNotes("");
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Failed to verify payment.");
		}
	};

	return (
		<>
			<Head>
				<title>VPS Orders — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold text-white">VPS Orders & Provisioning</h1>
						<p className="text-sm text-slate-400">
							Verify payments, manage order states, and assign verified Spaceship VPS instances.
						</p>
					</div>
					<Select value={statusFilter} onValueChange={setStatusFilter}>
						<SelectTrigger className="w-56 bg-slate-900 border-slate-800 text-white">
							<SelectValue placeholder="Filter by status" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All Orders</SelectItem>
							<SelectItem value="pending_provisioning">Pending Provisioning</SelectItem>
							<SelectItem value="pending_payment">Pending Payment</SelectItem>
							<SelectItem value="active">Active</SelectItem>
							<SelectItem value="cancelled">Cancelled</SelectItem>
						</SelectContent>
					</Select>
				</div>

				{isLoading ? (
					<div className="h-40 rounded-xl bg-slate-900/60 animate-pulse" />
				) : !orders?.length ? (
					<div className="p-8 rounded-xl bg-slate-900/60 border border-slate-800 text-center text-slate-400 text-sm">
						No VPS orders match the selected filter.
					</div>
				) : (
					<div className="space-y-3">
						{orders.map((order) => (
							<div
								key={order.id}
								className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
							>
								<div className="space-y-1 text-xs text-slate-300">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-mono font-bold text-white text-sm">{order.orderNumber}</span>
										<Badge variant="outline" className="text-amber-300 border-amber-500/30">
											{order.status.replace(/_/g, " ")}
										</Badge>
										<Badge variant="secondary">{order.plan?.name}</Badge>
									</div>
									<p>
										Customer: <strong className="text-white">{order.customerName}</strong> ({order.customerEmail})
									</p>
									<p className="text-slate-400">
										OS: {order.osLabel} • Cycle: {order.billingCycle} • Amount:{" "}
										<strong className="text-emerald-400">
											{formatCurrency(Number(order.totalAmount), order.currency)}
										</strong>{" "}
										• Ref: {order.paymentReference || "N/A"}
									</p>
								</div>

								<div className="flex flex-wrap items-center gap-2">
									{(order.status === "pending_payment" || order.status === "payment_processing") && (
										<Button
											size="sm"
											variant="outline"
											onClick={() => setPayOrder(order)}
										>
											<CheckCircle className="size-3.5 mr-1" /> Verify Manual Payment
										</Button>
									)}
									{(order.status === "paid" ||
										order.status === "pending_provisioning" ||
										order.status === "provisioning") && (
										<Button
											size="sm"
											className="bg-emerald-600 hover:bg-emerald-500 text-white"
											onClick={() => {
												setAssignOrder(order);
												setDisplayName(`${order.plan?.name} — ${order.osLabel}`);
												setSpecException(false);
												setSpecReason("");
											}}
										>
											<Server className="size-3.5 mr-1.5" /> Assign VPS
										</Button>
									)}
									{order.status !== "cancelled" && order.status !== "active" && (
										<Button
											size="sm"
											variant="destructive"
											onClick={() =>
												updateStatusMutation.mutate(
													{ orderId: order.id, status: "cancelled" },
													{ onSuccess: () => { toast.success("Order cancelled"); refetch(); } },
												)
											}
										>
											Cancel
										</Button>
									)}
								</div>
							</div>
						))}
					</div>
				)}
			</div>

			{/* Assign VPS Modal */}
			<Dialog open={!!assignOrder} onOpenChange={(o) => !o && setAssignOrder(null)}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>Assign VPS to {assignOrder?.orderNumber}</DialogTitle>
						<DialogDescription>
							Only unassigned servers that passed the 10-point security checklist and have encrypted credentials are eligible.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-4 py-2">
						<div className="space-y-2">
							<Label>Verified Inventory Server</Label>
							<Select value={selectedInfraId} onValueChange={setSelectedInfraId}>
								<SelectTrigger><SelectValue placeholder="Select verified Spaceship VPS" /></SelectTrigger>
								<SelectContent>
									{readyInventory.length === 0 ? (
										<SelectItem value="none" disabled>
											No verified unassigned VPS available in inventory
										</SelectItem>
									) : (
										readyInventory.map((s) => (
											<SelectItem key={s.id} value={s.id}>
												{s.vpsName} ({s.publicIpv4}) — {s.cpuCores}c / {s.ramMb}MB / {s.storageGb}GB
											</SelectItem>
										))
									)}
								</SelectContent>
							</Select>
						</div>
						<div className="space-y-2">
							<Label>Customer Display Name</Label>
							<Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
						</div>
						<div className="flex items-start gap-2">
							<Checkbox id="spec-ex" checked={specException} onCheckedChange={(v) => setSpecException(Boolean(v))} />
							<label htmlFor="spec-ex" className="text-xs text-muted-foreground cursor-pointer">
								Approve specification exception (if inventory specs differ from package)
							</label>
						</div>
						{specException && (
							<div className="space-y-1.5">
								<Label>Exception Reason</Label>
								<Input value={specReason} onChange={(e) => setSpecReason(e.target.value)} placeholder="Explain approved exception" />
							</div>
						)}
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setAssignOrder(null)}>Cancel</Button>
						<Button onClick={handleAssign} isLoading={assignMutation.isPending}>
							Confirm & Activate VPS
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Verify Manual Payment Modal */}
			<Dialog open={!!payOrder} onOpenChange={(o) => !o && setPayOrder(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Verify Manual Payment — {payOrder?.orderNumber}</DialogTitle>
						<DialogDescription>
							Requires verified bank/mobile transaction reference. Recorded permanently in audit logs.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-3 py-2">
						<div className="space-y-1.5">
							<Label>Transaction Reference</Label>
							<Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. MPESA-9X821K" />
						</div>
						<div className="space-y-1.5">
							<Label>Verification Notes</Label>
							<Textarea value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="Confirmed in merchant portal" />
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setPayOrder(null)}>Cancel</Button>
						<Button onClick={handleManualVerify} isLoading={verifyManualMutation.isPending}>
							Verify & Queue Provisioning
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

AdminVpsOrdersPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

