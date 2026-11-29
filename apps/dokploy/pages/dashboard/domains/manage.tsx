import { type ReactElement } from "react";
import Head from "next/head";
import Link from "next/link";
import { toast } from "sonner";
import {
	ExternalLink,
	Globe,
	Loader2,
	Plus,
	RefreshCw,
	Settings2,
} from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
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
import { api } from "@/utils/api";

export default function ManageDomainsPage() {
	const domainsQuery = api.domainReseller.listMyDomains.useQuery();
	const ordersQuery = api.domainReseller.listOrders.useQuery();

	const syncMutation = api.domainReseller.syncDomainStatus.useMutation({
		onSuccess: () => {
			toast.success("Domain status synced from registry.");
			void domainsQuery.refetch();
			void ordersQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const verifyPayment = api.domainReseller.verifyOrderPayment.useMutation({
		onSuccess: (res) => {
			if (res.paid) {
				toast.success("Payment confirmed and domain provisioned!");
				void domainsQuery.refetch();
				void ordersQuery.refetch();
			} else {
				toast.info(`Current gateway status: ${res.gatewayStatus || res.status}`);
			}
		},
		onError: (e) => toast.error(e.message),
	});

	return (
		<>
			<Head>
				<title>My Domains — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "Domains", href: "/dashboard/domains" },
					{ name: "My Domains" },
				]}
			/>

			<div className="flex flex-col gap-6 p-4 md:p-8 max-w-6xl mx-auto w-full">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
							<Globe className="size-6 text-primary" />
							My Registered Domains
						</h1>
						<p className="text-sm text-muted-foreground mt-1">
							Manage DNS records, nameservers, WHOIS privacy, auto-renewal, and transfer locks.
						</p>
					</div>
					<Button asChild>
						<Link href="/dashboard/domains/register">
							<Plus className="mr-2 size-4" />
							Buy New Domain
						</Link>
					</Button>
				</div>

				{/* Active Domains */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Active & Provisioning Domains</CardTitle>
						<CardDescription>
							Select any domain to edit DNS records, nameservers, or security settings.
						</CardDescription>
					</CardHeader>
					<CardContent>
						{domainsQuery.isLoading ? (
							<div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
								<Loader2 className="size-4 animate-spin" />
								Loading your domains...
							</div>
						) : !domainsQuery.data || domainsQuery.data.length === 0 ? (
							<div className="text-center py-10 space-y-3">
								<Globe className="size-10 text-muted-foreground mx-auto opacity-50" />
								<p className="text-sm text-muted-foreground">
									You haven&apos;t registered any domains yet.
								</p>
								<Button variant="outline" asChild>
									<Link href="/dashboard/domains/register">Search Available Domains</Link>
								</Button>
							</div>
						) : (
							<div className="divide-y divide-border">
								{domainsQuery.data.map((d) => (
									<div
										key={d.id}
										className="py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
									>
										<div className="space-y-1">
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-semibold text-base">{d.domainName}</span>
												<Badge
													variant={d.status === "active" ? "default" : "secondary"}
												>
													{d.status}
												</Badge>
												{d.autoRenew && (
													<Badge variant="outline">Auto-Renew</Badge>
												)}
												{d.privacyLevel === "high" && (
													<Badge variant="outline">Privacy On</Badge>
												)}
											</div>
											<p className="text-xs text-muted-foreground">
												Expires:{" "}
												{d.expirationDate
													? new Date(d.expirationDate).toLocaleDateString()
													: "Pending registry sync"}{" "}
												• Nameservers: {d.nameserverProvider}
											</p>
										</div>

										<div className="flex items-center gap-2">
											<Button
												variant="outline"
												size="sm"
												disabled={syncMutation.isPending}
												onClick={() => syncMutation.mutate({ domainName: d.domainName })}
											>
												<RefreshCw className="mr-1.5 size-3.5" />
												Sync
											</Button>
											<Button size="sm" asChild>
												<Link href={`/dashboard/domains/${encodeURIComponent(d.domainName)}`}>
													<Settings2 className="mr-1.5 size-3.5" />
													Manage
												</Link>
											</Button>
										</div>
									</div>
								))}
							</div>
						)}
					</CardContent>
				</Card>

				{/* Domain Orders */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Domain Order History</CardTitle>
						<CardDescription>
							Track registrations, renewals, transfers, and pending mobile money payments.
						</CardDescription>
					</CardHeader>
					<CardContent>
						{ordersQuery.isLoading ? (
							<div className="text-sm text-muted-foreground py-4">Loading orders...</div>
						) : !ordersQuery.data || ordersQuery.data.length === 0 ? (
							<div className="text-sm text-muted-foreground py-4">No domain orders found.</div>
						) : (
							<div className="divide-y divide-border">
								{ordersQuery.data.map((o) => (
									<div
										key={o.id}
										className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
									>
										<div>
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-medium text-sm">{o.domainName}</span>
												<Badge variant="outline" className="uppercase text-[10px]">
													{o.orderType}
												</Badge>
												<Badge
													variant={
														o.status === "active"
															? "default"
															: o.status === "failed"
																? "destructive"
																: "secondary"
													}
												>
													{o.status}
												</Badge>
											</div>
											<p className="text-xs text-muted-foreground mt-0.5">
												{o.orderNumber} • {o.years} {o.years === 1 ? "yr" : "yrs"} •{" "}
												{formatCurrency(Number(o.retailAmount), o.currency)} •{" "}
												{new Date(o.createdAt).toLocaleString()}
											</p>
											{o.failureReason && (
												<p className="text-xs text-destructive mt-0.5">{o.failureReason}</p>
											)}
										</div>

										<div className="flex items-center gap-2">
											{o.status === "payment_processing" && (
												<Button
													size="sm"
													variant="outline"
													disabled={verifyPayment.isPending}
													onClick={() => verifyPayment.mutate({ orderId: o.id })}
												>
													<RefreshCw className="mr-1.5 size-3.5" />
													Verify Payment
												</Button>
											)}
											{o.status === "active" && (
												<Button size="sm" variant="ghost" asChild>
													<Link href={`/dashboard/domains/${encodeURIComponent(o.domainName)}`}>
														Open <ExternalLink className="ml-1 size-3" />
													</Link>
												</Button>
											)}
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

ManageDomainsPage.getLayout = (page: ReactElement) => (
	<DashboardLayout>{page}</DashboardLayout>
);

