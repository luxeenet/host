import {
	ArrowRight,
	CreditCard,
	Globe,
	HardDrive,
	LifeBuoy,
	Server,
	Sparkles,
} from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api } from "@/utils/api";

export const ShowHome = () => {
	const { data: auth } = api.user.get.useQuery();
	const { data: usage } = api.subscription.customerUsage.useQuery(undefined, {
		refetchInterval: 60000,
	});
	const { data: vpsInstances } = api.vps.listInstances.useQuery(undefined, {
		retry: false,
	});
	const { data: myDomains } = api.domainReseller.listMyDomains.useQuery(
		undefined,
		{ retry: false },
	);

	const firstName = auth?.user?.firstName?.trim();
	const vpsCount = Array.isArray(vpsInstances) ? vpsInstances.length : 0;
	const activeVpsCount = Array.isArray(vpsInstances)
		? vpsInstances.filter((v: any) => v.status === "active").length
		: 0;
	const domainCount = Array.isArray(myDomains) ? myDomains.length : 0;

	return (
		<div className="w-full">
			<Card className="h-full bg-sidebar p-2.5 rounded-xl min-h-[85vh]">
				<div className="rounded-xl bg-background shadow-md p-6 flex flex-col gap-6 h-full">
					<div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
						<div>
							<h1 className="text-3xl font-semibold tracking-tight">
								{firstName ? `Welcome back, ${firstName}` : "Welcome back"}
							</h1>
							<p className="text-sm text-muted-foreground mt-1">
								Manage your VPS servers, domain names, and web hosting plans in one place.
							</p>
						</div>
						<div className="flex items-center gap-2 flex-wrap">
							<Button asChild className="w-fit">
								<Link href="/dashboard/vps">
									<Server className="size-4 mr-2" />
									Order VPS
								</Link>
							</Button>
							<Button asChild variant="outline" className="w-fit">
								<Link href="/dashboard/domains/register">
									<Globe className="size-4 mr-2" />
									Buy Domain
								</Link>
							</Button>
							<Button asChild variant="outline" className="w-fit">
								<Link href="/dashboard/billing">
									<CreditCard className="size-4 mr-2" />
									Billing &amp; Plans
								</Link>
							</Button>
						</div>
					</div>

					<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
						<Link
							href="/dashboard/vps/instances"
							className="rounded-xl border bg-background p-5 min-h-[140px] flex flex-col justify-between hover:border-primary/40 transition-colors"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs uppercase tracking-wider text-muted-foreground">
									VPS Servers
								</span>
								<HardDrive className="size-4 text-primary" />
							</div>
							<div className="flex flex-col gap-1">
								<span className="text-3xl font-semibold tracking-tight">
									{vpsCount}
								</span>
								<span className="text-xs text-muted-foreground">
									{activeVpsCount} active · Manage VPS →
								</span>
							</div>
						</Link>

						<Link
							href="/dashboard/domains/manage"
							className="rounded-xl border bg-background p-5 min-h-[140px] flex flex-col justify-between hover:border-primary/40 transition-colors"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs uppercase tracking-wider text-muted-foreground">
									Domains
								</span>
								<Globe className="size-4 text-primary" />
							</div>
							<div className="flex flex-col gap-1">
								<span className="text-3xl font-semibold tracking-tight">
									{domainCount}
								</span>
								<span className="text-xs text-muted-foreground">
									DNS &amp; Renewals →
								</span>
							</div>
						</Link>

						<Link
							href="/dashboard/billing"
							className="rounded-xl border bg-background p-5 min-h-[140px] flex flex-col justify-between hover:border-primary/40 transition-colors"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs uppercase tracking-wider text-muted-foreground">
									Web Hosting Plan
								</span>
								<Sparkles className="size-4 text-primary" />
							</div>
							<div className="flex flex-col gap-1">
								<span className="text-2xl font-semibold tracking-tight truncate">
									{usage?.planName || "Standard"}
								</span>
								<span className="text-xs text-muted-foreground">
									Manage plan &amp; invoices →
								</span>
							</div>
						</Link>

						<Link
							href="/dashboard/support"
							className="rounded-xl border bg-background p-5 min-h-[140px] flex flex-col justify-between hover:border-primary/40 transition-colors"
						>
							<div className="flex items-center justify-between">
								<span className="text-xs uppercase tracking-wider text-muted-foreground">
									Support
								</span>
								<LifeBuoy className="size-4 text-primary" />
							</div>
							<div className="flex flex-col gap-1">
								<span className="text-2xl font-semibold tracking-tight">
									24/7 Help
								</span>
								<span className="text-xs text-muted-foreground">
									Open a support ticket →
								</span>
							</div>
						</Link>
					</div>

					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div className="rounded-xl border bg-muted/20 p-5 flex flex-col justify-between gap-4">
							<div className="flex items-start gap-3">
								<div className="size-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
									<Server className="size-5" />
								</div>
								<div>
									<h2 className="text-base font-semibold tracking-tight">
										High-Performance VPS Hosting
									</h2>
									<p className="text-xs sm:text-sm text-muted-foreground mt-1">
										Deploy dedicated virtual private servers with full root access, public IPv4, and automated billing.
									</p>
								</div>
							</div>
							<div className="flex items-center gap-2">
								<Button asChild size="sm">
									<Link href="/dashboard/vps">
										Browse VPS Plans
										<ArrowRight className="size-4 ml-1.5" />
									</Link>
								</Button>
								<Button asChild size="sm" variant="outline">
									<Link href="/dashboard/vps/orders">View Orders</Link>
								</Button>
							</div>
						</div>

						<div className="rounded-xl border bg-muted/20 p-5 flex flex-col justify-between gap-4">
							<div className="flex items-start gap-3">
								<div className="size-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
									<Globe className="size-5" />
								</div>
								<div>
									<h2 className="text-base font-semibold tracking-tight">
										Domain Registration &amp; DNS
									</h2>
									<p className="text-xs sm:text-sm text-muted-foreground mt-1">
										Search and register `.com`, `.co.tz`, `.tz`, `.net`, `.org`, and more with full DNS &amp; nameserver control.
									</p>
								</div>
							</div>
							<div className="flex items-center gap-2">
								<Button asChild size="sm">
									<Link href="/dashboard/domains/register">
										Search Domains
										<ArrowRight className="size-4 ml-1.5" />
									</Link>
								</Button>
								<Button asChild size="sm" variant="outline">
									<Link href="/dashboard/domains/manage">Manage Domains</Link>
								</Button>
							</div>
						</div>
					</div>
				</div>
			</Card>
		</div>
	);
};
