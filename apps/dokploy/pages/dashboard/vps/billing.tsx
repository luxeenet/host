import Head from "next/head";
import Link from "next/link";
import { type ReactElement } from "react";
import { CreditCard, Receipt } from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/utils/api";

export default function CustomerVpsBillingPage() {
	const { data, isLoading } = api.vps.listBillingHistory.useQuery();

	return (
		<>
			<Head>
				<title>VPS Billing — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "VPS Hosting", href: "/dashboard/vps" },
					{ name: "VPS Billing", href: "/dashboard/vps/billing" },
				]}
			/>

			<div className="space-y-6 p-4 sm:p-6">
				<div className="flex items-center justify-between">
					<div>
						<h1 className="text-2xl font-bold text-foreground">VPS Billing & Renewals</h1>
						<p className="text-sm text-muted-foreground">
							Active VPS subscriptions, renewal schedules, and order payment records.
						</p>
					</div>
					<Link href="/dashboard/vps/orders">
						<Button variant="outline" size="sm">View All Orders</Button>
					</Link>
				</div>

				<Card>
					<CardHeader>
						<CardTitle className="text-base flex items-center gap-2">
							<CreditCard className="size-4 text-primary" /> Active VPS Subscriptions
						</CardTitle>
					</CardHeader>
					<CardContent>
						{isLoading ? (
							<div className="h-24 bg-muted animate-pulse rounded-lg" />
						) : !data?.subscriptions?.length ? (
							<p className="text-sm text-muted-foreground">No active VPS subscriptions.</p>
						) : (
							<div className="space-y-3">
								{data.subscriptions.map((sub: any) => (
									<div
										key={sub.id}
										className="p-3.5 rounded-lg border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
									>
										<div>
											<p className="font-semibold text-foreground">
												{sub.instance?.internalId} — {sub.plan?.name}
											</p>
											<p className="text-xs text-muted-foreground">
												Cycle: <span className="capitalize">{sub.billingCycle}</span> •
												Next Billing: {new Date(sub.nextBillingDate).toLocaleDateString()}
											</p>
										</div>
										<div className="flex items-center gap-3">
											<span className="font-bold">
												{formatCurrency(Number(sub.price), sub.currency)}
											</span>
											<Badge
												variant={
													sub.status === "active"
														? "default"
														: sub.status === "suspended"
															? "destructive"
															: "secondary"
												}
											>
												{sub.status}
											</Badge>
										</div>
									</div>
								))}
							</div>
						)}
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle className="text-base flex items-center gap-2">
							<Receipt className="size-4 text-primary" /> Payment & Order History
						</CardTitle>
					</CardHeader>
					<CardContent>
						{isLoading ? (
							<div className="h-24 bg-muted animate-pulse rounded-lg" />
						) : !data?.orders?.length ? (
							<p className="text-sm text-muted-foreground">No VPS payment history yet.</p>
						) : (
							<div className="space-y-2">
								{data.orders.map((ord: any) => (
									<div
										key={ord.id}
										className="p-3 rounded-lg border border-border flex flex-wrap items-center justify-between gap-2 text-xs"
									>
										<div>
											<span className="font-mono font-semibold text-foreground">{ord.orderNumber}</span>
											<span className="text-muted-foreground ml-2">
												{ord.plan?.name} ({ord.billingCycle})
											</span>
										</div>
										<div className="flex items-center gap-3">
											<span className="font-semibold text-foreground">
												{formatCurrency(Number(ord.totalAmount), ord.currency)}
											</span>
											<Badge variant="outline">{ord.status.replace(/_/g, " ")}</Badge>
										</div>
									</div>
								))}
							</div>
						)}
					</CardContent>
				</Card>
			</div>
		</>
	);
}

CustomerVpsBillingPage.getLayout = (page: ReactElement) => (
	<DashboardLayout metaName="VPS Billing">{page}</DashboardLayout>
);

