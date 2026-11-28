import Head from "next/head";
import Link from "next/link";
import { type ReactElement } from "react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import {
	Activity,
	AlertCircle,
	CreditCard,
	Database,
	DollarSign,
	Server,
	ShieldCheck,
	Zap,
} from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
import { AdminLayout } from "@/components/layouts/admin-layout";
import { Button } from "@/components/ui/button";
import { api } from "@/utils/api";

export default function AdminVpsOverviewPage() {
	const { data, isLoading } = api.vpsAdmin.getOverview.useQuery();

	const cards = [
		{ label: "Total VPS Instances", value: data?.totalVps ?? 0, icon: Server, color: "text-blue-400" },
		{ label: "Active VPS", value: data?.activeVps ?? 0, icon: Activity, color: "text-emerald-400" },
		{ label: "Pending Provisioning", value: data?.pendingProvisioning ?? 0, icon: Zap, color: "text-amber-400" },
		{ label: "Unassigned Inventory", value: data?.unassignedInventory ?? 0, icon: Database, color: "text-cyan-400" },
		{ label: "Suspended VPS", value: data?.suspendedVps ?? 0, icon: AlertCircle, color: "text-rose-400" },
		{ label: "Expired VPS", value: data?.expiredVps ?? 0, icon: AlertCircle, color: "text-slate-400" },
		{ label: "Monthly Recurring Revenue", value: formatCurrency(data?.mrr ?? 0), icon: DollarSign, color: "text-emerald-400" },
		{ label: "Outstanding Payments", value: formatCurrency(data?.outstandingPayments ?? 0), icon: CreditCard, color: "text-amber-400" },
		{ label: "Provider Monthly Costs (Admin)", value: `$${(data?.providerMonthlyCosts ?? 0).toFixed(2)}`, icon: ShieldCheck, color: "text-purple-400" },
	];

	return (
		<>
			<Head>
				<title>VPS Overview — Admin — {brand.APP_NAME}</title>
			</Head>
			<div className="space-y-8">
				<div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
					<div>
						<span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
							HATDOT VPS HOSTING • SPACESHIP MANUAL PROVISIONING
						</span>
						<h1 className="text-2xl font-bold text-white tracking-tight mt-1">
							VPS Infrastructure & Business Overview
						</h1>
						<p className="text-slate-400 text-sm mt-0.5">
							Real-time VPS inventory, provisioning queue, subscriptions, and provider cost metrics.
						</p>
					</div>
					<div className="flex flex-wrap gap-2">
						<Link href="/admin/vps/orders">
							<Button size="sm" variant="outline" className="border-amber-500/40 text-amber-300">
								Pending Orders ({data?.pendingProvisioning ?? 0})
							</Button>
						</Link>
						<Link href="/admin/vps/inventory">
							<Button size="sm" className="bg-amber-600 hover:bg-amber-500 text-white">
								Register Spaceship VPS
							</Button>
						</Link>
					</div>
				</div>

				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
					{cards.map((c) => {
						const Icon = c.icon;
						return (
							<div
								key={c.label}
								className="rounded-xl bg-slate-900/60 border border-slate-800 p-5 flex items-center justify-between"
							>
								<div>
									<span className="text-xs text-slate-400 font-medium">{c.label}</span>
									<p className="text-2xl font-bold text-white mt-1">
										{isLoading ? "..." : c.value}
									</p>
								</div>
								<div className="w-10 h-10 rounded-lg bg-slate-800/80 border border-slate-700 flex items-center justify-center">
									<Icon className={`w-5 h-5 ${c.color}`} />
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</>
	);
}

AdminVpsOverviewPage.getLayout = (page: ReactElement) => (
	<AdminLayout>{page}</AdminLayout>
);

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { session, user } = await validateRequest(ctx.req);
	if (!session || !(user as any)?.isPlatformAdmin) {
		return { redirect: { destination: "/dashboard/home", permanent: false } };
	}
	return { props: {} };
}

