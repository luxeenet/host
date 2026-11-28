import Head from "next/head";
import Link from "next/link";
import { type ReactElement, useState } from "react";
import { toast } from "sonner";
import {
	ClipboardList,
	RefreshCw,
	Server,
	Smartphone,
} from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { api } from "@/utils/api";

export default function CustomerVpsOrdersPage() {
	const { data: orders, isLoading, refetch } = api.vps.listOrders.useQuery();
	const initiateMutation = api.vps.initiateOrderPayment.useMutation();
	const verifyMutation = api.vps.verifyOrderPayment.useMutation();

	const [payingOrder, setPayingOrder] = useState<any | null>(null);
	const [provider, setProvider] = useState<"mpesa" | "tigopesa" | "airtel" | "halopesa">("mpesa");
	const [phone, setPhone] = useState("");

	const handleVerify = async (orderId: string) => {
		try {
			const res = await verifyMutation.mutateAsync({ orderId });
			if (res.isPaid) {
				toast.success("Payment confirmed! Order is now pending provisioning.");
				setPayingOrder(null);
				await refetch();
			} else {
				toast.info((res as any).message || `Status: ${res.status}`);
			}
		} catch (err: any) {
			toast.error(err?.message || "Verification failed");
		}
	};

	const handleRetryPay = async () => {
		if (!payingOrder || phone.trim().length < 9) {
			toast.error("Enter a valid phone number.");
			return;
		}
		try {
			await initiateMutation.mutateAsync({
				orderId: payingOrder.id,
				provider,
				phone: phone.trim(),
			});
			toast.success("Payment prompt sent! Approve on your phone, then click Verify.");
			await refetch();
		} catch (err: any) {
			toast.error(err?.message || "Payment initiation failed.");
		}
	};

	return (
		<>
			<Head>
				<title>VPS Orders — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "VPS Hosting", href: "/dashboard/vps" },
					{ name: "Orders", href: "/dashboard/vps/orders" },
				]}
			/>

			<div className="space-y-6 p-4 sm:p-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold text-foreground">VPS Orders</h1>
						<p className="text-sm text-muted-foreground">
							Track payment verification and manual security provisioning status.
						</p>
					</div>
					<Link href="/dashboard/vps">
						<Button size="sm">Order New VPS</Button>
					</Link>
				</div>

				{isLoading ? (
					<div className="h-48 rounded-xl bg-muted animate-pulse border border-border" />
				) : !orders || orders.length === 0 ? (
					<Card className="p-10 text-center">
						<ClipboardList className="size-10 text-muted-foreground mx-auto mb-3" />
						<h3 className="text-lg font-semibold text-foreground">No VPS Orders Yet</h3>
						<p className="text-sm text-muted-foreground mt-1 mb-4">
							Browse our VPS packages to launch your first dedicated server.
						</p>
						<Link href="/dashboard/vps">
							<Button>Browse VPS Packages</Button>
						</Link>
					</Card>
				) : (
					<div className="space-y-3">
						{orders.map((order) => (
							<Card key={order.id}>
								<CardHeader className="pb-2">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<CardTitle className="text-base font-semibold flex items-center gap-2">
											<span>{order.orderNumber}</span>
											<Badge variant="outline">{order.plan?.name}</Badge>
										</CardTitle>
										<Badge
											variant={
												order.status === "active"
													? "default"
													: order.status === "failed_provisioning" || order.status === "cancelled"
														? "destructive"
														: "secondary"
											}
										>
											{order.status.replace(/_/g, " ")}
										</Badge>
									</div>
								</CardHeader>
								<CardContent className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-muted-foreground">
									<div className="space-y-1">
										<p>
											OS: <span className="text-foreground font-medium">{order.osLabel}</span> •
											Cycle: <span className="text-foreground font-medium capitalize">{order.billingCycle}</span> •
											Location: <span className="text-foreground font-medium">{order.location}</span>
										</p>
										<p>
											Total: <span className="text-foreground font-semibold">{formatCurrency(Number(order.totalAmount), order.currency)}</span> •
											Created: {new Date(order.createdAt).toLocaleString()}
										</p>
										{order.failureReason && (
											<p className="text-destructive font-medium">{order.failureReason}</p>
										)}
									</div>
									<div className="flex items-center gap-2">
										{(order.status === "pending_payment" || order.status === "payment_processing") && (
											<>
												<Button size="sm" variant="outline" onClick={() => setPayingOrder(order)}>
													Pay / Retry
												</Button>
												<Button
													size="sm"
													onClick={() => handleVerify(order.id)}
													isLoading={verifyMutation.isPending}
												>
													<RefreshCw className="size-3.5 mr-1" /> Verify
												</Button>
											</>
										)}
										{order.assignedVpsId && (
											<Link href={`/dashboard/vps/instances/${order.assignedVpsId}`}>
												<Button size="sm">
													<Server className="size-3.5 mr-1.5" /> Open VPS
												</Button>
											</Link>
										)}
									</div>
								</CardContent>
							</Card>
						))}
					</div>
				)}
			</div>

			<Dialog open={!!payingOrder} onOpenChange={(o) => !o && setPayingOrder(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Pay Order {payingOrder?.orderNumber}</DialogTitle>
						<DialogDescription>
							Amount: {payingOrder ? formatCurrency(Number(payingOrder.totalAmount), payingOrder.currency) : ""}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-4 py-2">
						<div className="space-y-2">
							<Label>Operator</Label>
							<Select value={provider} onValueChange={(v: any) => setProvider(v)}>
								<SelectTrigger><SelectValue /></SelectTrigger>
								<SelectContent>
									<SelectItem value="mpesa">Vodacom M-Pesa</SelectItem>
									<SelectItem value="tigopesa">Tigo Pesa</SelectItem>
									<SelectItem value="airtel">Airtel Money</SelectItem>
									<SelectItem value="halopesa">Halopesa</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div className="space-y-2">
							<Label>Phone Number</Label>
							<div className="relative">
								<Smartphone className="size-4 text-muted-foreground absolute left-3 top-2.5" />
								<Input
									className="pl-9"
									placeholder="0712345678"
									value={phone}
									onChange={(e) => setPhone(e.target.value)}
								/>
							</div>
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setPayingOrder(null)}>Cancel</Button>
						<Button onClick={handleRetryPay} isLoading={initiateMutation.isPending}>Send Prompt</Button>
						<Button onClick={() => payingOrder && handleVerify(payingOrder.id)} isLoading={verifyMutation.isPending}>
							Verify
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

CustomerVpsOrdersPage.getLayout = (page: ReactElement) => (
	<DashboardLayout metaName="VPS Orders">{page}</DashboardLayout>
);

