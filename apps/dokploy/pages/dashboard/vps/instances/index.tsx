import Head from "next/head";
import Link from "next/link";
import { type ReactElement } from "react";
import { toast } from "sonner";
import {
	Copy,
	Cpu,
	HardDrive,
	Server,
	Terminal,
} from "lucide-react";
import { brand } from "@paas/branding";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { api } from "@/utils/api";

export default function CustomerVpsInstancesPage() {
	const { data: instances, isLoading } = api.vps.listInstances.useQuery();

	const copySsh = async (username: string, ip: string, port: number) => {
		const cmd = port === 22 ? `ssh ${username}@${ip}` : `ssh -p ${port} ${username}@${ip}`;
		await navigator.clipboard.writeText(cmd);
		toast.success("SSH command copied to clipboard");
	};

	return (
		<>
			<Head>
				<title>My VPS — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "VPS Hosting", href: "/dashboard/vps" },
					{ name: "My VPS", href: "/dashboard/vps/instances" },
				]}
			/>

			<div className="space-y-6 p-4 sm:p-6">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold text-foreground">My VPS Instances</h1>
						<p className="text-sm text-muted-foreground">
							Manage your active virtual private servers, SSH access, backups, and renewals.
						</p>
					</div>
					<Link href="/dashboard/vps">
						<Button size="sm">Order Another VPS</Button>
					</Link>
				</div>

				{isLoading ? (
					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						{[1, 2].map((i) => (
							<div key={i} className="h-56 rounded-xl bg-muted animate-pulse border border-border" />
						))}
					</div>
				) : !instances || instances.length === 0 ? (
					<Card className="p-10 text-center">
						<Server className="size-10 text-muted-foreground mx-auto mb-3" />
						<h3 className="text-lg font-semibold text-foreground">No Active VPS Instances</h3>
						<p className="text-sm text-muted-foreground mt-1 mb-4">
							Once your VPS order is paid and security-verified by our infrastructure team, it will appear here.
						</p>
						<div className="flex justify-center gap-3">
							<Link href="/dashboard/vps">
								<Button>Order Your First VPS</Button>
							</Link>
							<Link href="/dashboard/vps/orders">
								<Button variant="outline">View Pending Orders</Button>
							</Link>
						</div>
					</Card>
				) : (
					<div className="grid grid-cols-1 md:grid-cols-2 gap-5">
						{instances.map((vps) => {
							const sshCmd =
								vps.sshPort === 22
									? `ssh ${vps.username}@${vps.publicIpv4}`
									: `ssh -p ${vps.sshPort} ${vps.username}@${vps.publicIpv4}`;
							return (
								<Card key={vps.id} className="flex flex-col justify-between">
									<CardHeader>
										<div className="flex items-start justify-between gap-2">
											<div>
												<Badge variant="outline" className="font-mono text-[11px] mb-1.5">
													{vps.internalId}
												</Badge>
												<CardTitle className="text-lg">{vps.displayName}</CardTitle>
												<CardDescription>
													{vps.packageName} • {vps.osName} {vps.osVersion}
												</CardDescription>
											</div>
											<Badge
												variant={
													vps.status === "running"
														? "default"
														: vps.status === "suspended" || vps.status === "expired"
															? "destructive"
															: "secondary"
												}
											>
												{vps.status}
											</Badge>
										</div>
									</CardHeader>

									<CardContent className="space-y-3 text-xs">
										<div className="p-2.5 rounded-lg bg-muted/60 border border-border flex items-center justify-between gap-2 font-mono">
											<span className="truncate text-foreground">{sshCmd}</span>
											<Button
												size="icon"
												variant="ghost"
												className="size-7 shrink-0"
												onClick={() => copySsh(vps.username, vps.publicIpv4, vps.sshPort)}
											>
												<Copy className="size-3.5" />
											</Button>
										</div>

										<div className="grid grid-cols-3 gap-2 text-center">
											<div className="p-2 rounded-md bg-muted/40 border border-border">
												<Cpu className="size-3.5 text-primary mx-auto mb-0.5" />
												<span className="font-semibold text-foreground">{vps.cpuCores} vCPU</span>
											</div>
											<div className="p-2 rounded-md bg-muted/40 border border-border">
												<Server className="size-3.5 text-primary mx-auto mb-0.5" />
												<span className="font-semibold text-foreground">
													{vps.ramMb >= 1024 ? `${vps.ramMb / 1024} GB` : `${vps.ramMb} MB`}
												</span>
											</div>
											<div className="p-2 rounded-md bg-muted/40 border border-border">
												<HardDrive className="size-3.5 text-primary mx-auto mb-0.5" />
												<span className="font-semibold text-foreground">{vps.storageGb} GB</span>
											</div>
										</div>

										<div className="flex justify-between text-muted-foreground pt-1">
											<span>IP: <strong className="text-foreground">{vps.publicIpv4}</strong></span>
											<span>Renews: {new Date(vps.nextRenewalAt).toLocaleDateString()}</span>
										</div>
									</CardContent>

									<CardFooter>
										<Link href={`/dashboard/vps/instances/${vps.id}`} className="w-full">
											<Button className="w-full" variant="default">
												<Terminal className="size-4 mr-1.5" /> Manage VPS
											</Button>
										</Link>
									</CardFooter>
								</Card>
							);
						})}
					</div>
				)}
			</div>
		</>
	);
}

CustomerVpsInstancesPage.getLayout = (page: ReactElement) => (
	<DashboardLayout metaName="My VPS">{page}</DashboardLayout>
);

