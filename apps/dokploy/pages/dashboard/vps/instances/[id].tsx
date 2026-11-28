import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { type ReactElement, useState } from "react";
import { toast } from "sonner";
import {
	Activity,
	AlertTriangle,
	Copy,
	Cpu,
	Database,
	Eye,
	HardDrive,
	KeyRound,
	Lock,
	Power,
	RefreshCw,
	RotateCcw,
	Server,
	ShieldAlert,
	Terminal,
	Trash2,
} from "lucide-react";
import { brand, formatCurrency } from "@paas/branding";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
import { AlertBlock } from "@/components/shared/alert-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/utils/api";

export default function CustomerVpsDetailPage() {
	const router = useRouter();
	const vpsInstanceId = String(router.query.id || "");

	const { data: vps, isLoading, refetch: refetchVps } = api.vps.getInstance.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);
	const { data: credStatus, refetch: refetchCredStatus } = api.vps.getCredentialStatus.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);
	const { data: operations, refetch: refetchOps } = api.vps.listOperations.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);
	const { data: backups, refetch: refetchBackups } = api.vps.listBackups.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);
	const { data: sshKeys, refetch: refetchKeys } = api.vps.listSshKeys.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);
	const { data: metricsData } = api.vps.getMetrics.useQuery(
		{ vpsInstanceId },
		{ enabled: Boolean(vpsInstanceId) },
	);

	const requestOpMutation = api.vps.requestOperation.useMutation();
	const requestRevealMutation = api.vps.requestRevealToken.useMutation();
	const consumeRevealMutation = api.vps.consumeRevealToken.useMutation();
	const rotateReqMutation = api.vps.requestCredentialRotation.useMutation();
	const addKeyMutation = api.vps.addSshKey.useMutation();
	const deleteKeyMutation = api.vps.deleteSshKey.useMutation();
	const requestBackupMutation = api.vps.requestBackup.useMutation();
	const requestRestoreMutation = api.vps.requestRestore.useMutation();

	// Credential Reveal Modal State
	const [revealModalOpen, setRevealModalOpen] = useState(false);
	const [revealedPassword, setRevealedPassword] = useState<string | null>(null);

	// Reinstall Modal State (2-step destructive confirmation)
	const [reinstallOpen, setReinstallOpen] = useState(false);
	const [reinstallOs, setReinstallOs] = useState("");
	const [confirmDataLoss, setConfirmDataLoss] = useState(false);
	const [confirmSecondaryAck, setConfirmSecondaryAck] = useState(false);
	const [backupChecked, setBackupChecked] = useState(false);

	// Shutdown Modal State
	const [shutdownOpen, setShutdownOpen] = useState(false);

	// SSH Key Form
	const [keyName, setKeyName] = useState("");
	const [keyPublic, setKeyPublic] = useState("");

	// Backup & Restore State
	const [backupName, setBackupName] = useState("");
	const [restoreBackup, setRestoreBackup] = useState<any | null>(null);
	const [confirmRestoreOverwrite, setConfirmRestoreOverwrite] = useState(false);

	const copyText = async (label: string, val: string) => {
		await navigator.clipboard.writeText(val);
		toast.success(`${label} copied to clipboard`);
	};

	const handleOneTimeReveal = async () => {
		try {
			setRevealedPassword(null);
			setRevealModalOpen(true);
			const tokenRes = await requestRevealMutation.mutateAsync({ vpsInstanceId });
			const consumed = await consumeRevealMutation.mutateAsync({
				vpsInstanceId,
				revealToken: tokenRes.revealToken,
			});
			setRevealedPassword(consumed.rootPassword);
			await refetchCredStatus();
		} catch (err: any) {
			toast.error(err?.message || "Failed to reveal credentials.");
			setRevealModalOpen(false);
		}
	};

	const handlePowerAction = async (op: "restart" | "shutdown" | "power_on") => {
		try {
			await requestOpMutation.mutateAsync({
				vpsInstanceId,
				operationType: op,
			});
			toast.success(`Requested ${op.replace("_", " ")} operation. Track progress in Operations.`);
			setShutdownOpen(false);
			await Promise.all([refetchVps(), refetchOps()]);
		} catch (err: any) {
			toast.error(err?.message || "Failed to queue operation.");
		}
	};

	const handleReinstall = async () => {
		if (!reinstallOs || !confirmDataLoss || !confirmSecondaryAck) {
			toast.error("Please select an OS and confirm both destructive acknowledgements.");
			return;
		}
		try {
			await requestOpMutation.mutateAsync({
				vpsInstanceId,
				operationType: "reinstall",
				osKey: reinstallOs,
				confirmDataLoss: true,
				confirmSecondaryAck: true,
				backupChecked,
			});
			toast.success("OS reinstall request queued for administrator execution.");
			setReinstallOpen(false);
			setConfirmDataLoss(false);
			setConfirmSecondaryAck(false);
			await Promise.all([refetchVps(), refetchOps()]);
		} catch (err: any) {
			toast.error(err?.message || "Reinstall request failed.");
		}
	};

	const handleAddSshKey = async () => {
		if (!keyName.trim() || !keyPublic.trim()) {
			toast.error("Key name and public key are required.");
			return;
		}
		try {
			await addKeyMutation.mutateAsync({
				vpsInstanceId,
				name: keyName.trim(),
				publicKey: keyPublic.trim(),
			});
			toast.success("SSH public key saved.");
			setKeyName("");
			setKeyPublic("");
			await refetchKeys();
		} catch (err: any) {
			toast.error(err?.message || "Failed to add SSH key.");
		}
	};

	const handleRestore = async () => {
		if (!restoreBackup || !confirmRestoreOverwrite) return;
		try {
			await requestRestoreMutation.mutateAsync({
				vpsInstanceId,
				backupId: restoreBackup.id,
				confirmOverwrite: true,
			});
			toast.success("Backup restore request queued.");
			setRestoreBackup(null);
			setConfirmRestoreOverwrite(false);
			await refetchOps();
		} catch (err: any) {
			toast.error(err?.message || "Failed to request restore.");
		}
	};

	if (isLoading) {
		return <div className="p-6 text-sm text-muted-foreground">Loading VPS details...</div>;
	}

	if (!vps) {
		return (
			<div className="p-6">
				<Card className="p-8 text-center">
					<h2 className="text-lg font-semibold">VPS Not Found</h2>
					<p className="text-sm text-muted-foreground mt-1 mb-4">
						This VPS does not exist or you do not have permission to view it.
					</p>
					<Link href="/dashboard/vps/instances">
						<Button>Back to My VPS</Button>
					</Link>
				</Card>
			</div>
		);
	}

	const sshCommand =
		vps.sshPort === 22
			? `ssh ${vps.username}@${vps.publicIpv4}`
			: `ssh -p ${vps.sshPort} ${vps.username}@${vps.publicIpv4}`;

	const latestMetric = metricsData?.metrics?.[0];

	return (
		<>
			<Head>
				<title>
					{vps.internalId} ({vps.displayName}) — {brand.APP_NAME}
				</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "VPS Hosting", href: "/dashboard/vps" },
					{ name: "My VPS", href: "/dashboard/vps/instances" },
					{ name: vps.internalId, href: `/dashboard/vps/instances/${vps.id}` },
				]}
			/>

			<div className="space-y-6 p-4 sm:p-6">
				{/* Top Summary Header */}
				<div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-border pb-5">
					<div className="space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<Badge variant="outline" className="font-mono text-xs">
								{vps.internalId}
							</Badge>
							<Badge
								variant={
									vps.status === "running"
										? "default"
										: vps.status === "suspended" || vps.status === "expired"
											? "destructive"
											: "secondary"
								}
							>
								Status: {vps.status}
							</Badge>
							<Badge variant="secondary">{vps.packageName}</Badge>
						</div>
						<h1 className="text-2xl font-bold text-foreground">{vps.displayName}</h1>
						<p className="text-sm text-muted-foreground">
							Public IP: <span className="font-mono font-semibold text-foreground">{vps.publicIpv4}</span> •{" "}
							{vps.osName} {vps.osVersion} • {vps.location}
						</p>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						<Button variant="outline" size="sm" onClick={() => copyText("SSH Command", sshCommand)}>
							<Copy className="size-3.5 mr-1.5" />
							Copy SSH Command
						</Button>
						<Button
							size="sm"
							onClick={handleOneTimeReveal}
							disabled={requestRevealMutation.isPending || consumeRevealMutation.isPending}
						>
							<Eye className="size-3.5 mr-1.5" />
							Reveal Root Credentials
						</Button>
					</div>
				</div>

				<Tabs defaultValue="overview" className="space-y-4">
					<TabsList className="flex flex-wrap h-auto">
						<TabsTrigger value="overview">Overview & SSH</TabsTrigger>
						<TabsTrigger value="operations">Operations</TabsTrigger>
						<TabsTrigger value="console">Console / SSH Guide</TabsTrigger>
						<TabsTrigger value="ssh-keys">SSH Keys</TabsTrigger>
						<TabsTrigger value="backups">Backups</TabsTrigger>
						<TabsTrigger value="monitoring">Monitoring</TabsTrigger>
					</TabsList>

					{/* ─── Overview & SSH ─── */}
					<TabsContent value="overview" className="space-y-4">
						<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
							<Card>
								<CardHeader>
									<CardTitle className="text-base">Connection Details</CardTitle>
									<CardDescription>
										Direct public IP access. Protect SSH and configure your firewall.
									</CardDescription>
								</CardHeader>
								<CardContent className="space-y-3 text-xs">
									<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
										<span className="text-muted-foreground">SSH Command</span>
										<div className="flex items-center gap-2 font-mono text-foreground">
											<span>{sshCommand}</span>
											<Button size="icon" variant="ghost" className="size-6" onClick={() => copyText("SSH Command", sshCommand)}>
												<Copy className="size-3" />
											</Button>
										</div>
									</div>
									<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
										<span className="text-muted-foreground">Public IPv4</span>
										<div className="flex items-center gap-2 font-mono text-foreground">
											<span>{vps.publicIpv4}</span>
											<Button size="icon" variant="ghost" className="size-6" onClick={() => copyText("Public IP", vps.publicIpv4)}>
												<Copy className="size-3" />
											</Button>
										</div>
									</div>
									{vps.publicIpv6 && (
										<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
											<span className="text-muted-foreground">Public IPv6</span>
											<div className="flex items-center gap-2 font-mono text-foreground">
												<span>{vps.publicIpv6}</span>
												<Button size="icon" variant="ghost" className="size-6" onClick={() => copyText("IPv6", vps.publicIpv6!)}>
													<Copy className="size-3" />
												</Button>
											</div>
										</div>
									)}
									<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
										<span className="text-muted-foreground">Username</span>
										<div className="flex items-center gap-2 font-mono text-foreground">
											<span>{vps.username}</span>
											<Button size="icon" variant="ghost" className="size-6" onClick={() => copyText("Username", vps.username)}>
												<Copy className="size-3" />
											</Button>
										</div>
									</div>
									<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
										<span className="text-muted-foreground">SSH Port</span>
										<div className="flex items-center gap-2 font-mono text-foreground">
											<span>{vps.sshPort}</span>
											<Button size="icon" variant="ghost" className="size-6" onClick={() => copyText("SSH Port", String(vps.sshPort))}>
												<Copy className="size-3" />
											</Button>
										</div>
									</div>
									<div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/50 border border-border">
										<span className="text-muted-foreground">Root Password</span>
										<div className="flex items-center gap-2">
											<span className="text-muted-foreground flex items-center gap-1">
												<Lock className="size-3" /> Encrypted (One-Time Reveal)
											</span>
											<Button
												size="sm"
												variant="outline"
												className="h-7 text-xs"
												onClick={() =>
													rotateReqMutation.mutate(
														{ vpsInstanceId },
														{
															onSuccess: () => {
																toast.success("Password rotation request queued.");
																refetchOps();
															},
														},
													)
												}
											>
												Rotate
											</Button>
										</div>
									</div>
								</CardContent>
							</Card>

							<Card>
								<CardHeader>
									<CardTitle className="text-base">Server Specifications & Billing</CardTitle>
									<CardDescription>Allocated compute resources and subscription dates.</CardDescription>
								</CardHeader>
								<CardContent className="space-y-3 text-xs">
									<div className="grid grid-cols-2 gap-2.5">
										<div className="p-2.5 rounded-lg bg-muted/40 border border-border">
											<span className="text-muted-foreground">CPU</span>
											<p className="font-semibold text-foreground text-sm">{vps.cpuCores} vCPU</p>
										</div>
										<div className="p-2.5 rounded-lg bg-muted/40 border border-border">
											<span className="text-muted-foreground">RAM</span>
											<p className="font-semibold text-foreground text-sm">
												{vps.ramMb >= 1024 ? `${vps.ramMb / 1024} GB` : `${vps.ramMb} MB`}
											</p>
										</div>
										<div className="p-2.5 rounded-lg bg-muted/40 border border-border">
											<span className="text-muted-foreground">Storage</span>
											<p className="font-semibold text-foreground text-sm">{vps.storageGb} GB</p>
										</div>
										<div className="p-2.5 rounded-lg bg-muted/40 border border-border">
											<span className="text-muted-foreground">Bandwidth</span>
											<p className="font-semibold text-foreground text-sm">{vps.bandwidthGb} GB</p>
										</div>
									</div>
									<div className="space-y-1.5 pt-2 border-t border-border">
										<div className="flex justify-between">
											<span className="text-muted-foreground">Activated</span>
											<span className="font-medium text-foreground">{new Date(vps.activatedAt).toLocaleDateString()}</span>
										</div>
										<div className="flex justify-between">
											<span className="text-muted-foreground">Expiration Date</span>
											<span className="font-medium text-foreground">{new Date(vps.expiresAt).toLocaleDateString()}</span>
										</div>
										<div className="flex justify-between">
											<span className="text-muted-foreground">Next Renewal</span>
											<span className="font-medium text-foreground">{new Date(vps.nextRenewalAt).toLocaleDateString()}</span>
										</div>
										{vps.subscription && (
											<div className="flex justify-between">
												<span className="text-muted-foreground">Billing Status</span>
												<Badge variant="outline">{vps.subscription.status}</Badge>
											</div>
										)}
										<div className="flex justify-between">
											<span className="text-muted-foreground">Credential Reveals</span>
											<span className="font-medium text-foreground">{credStatus?.revealedCount ?? 0}</span>
										</div>
									</div>
								</CardContent>
							</Card>
						</div>
					</TabsContent>

					{/* ─── Operations ─── */}
					<TabsContent value="operations" className="space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base">Power & Lifecycle Operations</CardTitle>
								<CardDescription>
									Operations are logged, validated, and executed through HatDot&apos;s administrator-assisted operations queue.
								</CardDescription>
							</CardHeader>
							<CardContent className="flex flex-wrap gap-3">
								<Button
									variant="outline"
									onClick={() => handlePowerAction("restart")}
									disabled={requestOpMutation.isPending || vps.status === "suspended"}
								>
									<RefreshCw className="size-4 mr-1.5" /> Restart VPS
								</Button>
								<Button
									variant="outline"
									onClick={() => setShutdownOpen(true)}
									disabled={requestOpMutation.isPending || vps.status === "stopped" || vps.status === "suspended"}
								>
									<Power className="size-4 mr-1.5" /> Shutdown VPS
								</Button>
								<Button
									variant="outline"
									onClick={() => handlePowerAction("power_on")}
									disabled={requestOpMutation.isPending || vps.status === "running" || vps.status === "suspended"}
								>
									<Power className="size-4 mr-1.5 text-emerald-500" /> Power On
								</Button>
								<Button
									variant="destructive"
									onClick={() => {
										setReinstallOs(vps.supportedOperatingSystems?.[0]?.osKey || "");
										setReinstallOpen(true);
									}}
									disabled={requestOpMutation.isPending || vps.status === "suspended"}
								>
									<RotateCcw className="size-4 mr-1.5" /> Reinstall OS
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Operation History</CardTitle>
							</CardHeader>
							<CardContent>
								{!operations?.length ? (
									<p className="text-xs text-muted-foreground">No operations requested yet.</p>
								) : (
									<div className="space-y-2">
										{operations.map((op) => (
											<div key={op.id} className="p-3 rounded-lg border border-border flex flex-wrap items-center justify-between gap-2 text-xs">
												<div>
													<span className="font-semibold uppercase text-foreground">{op.operationType.replace("_", " ")}</span>
													<span className="text-muted-foreground ml-2">({op.executionMode})</span>
													{op.resultMessage && <p className="text-muted-foreground mt-0.5">{op.resultMessage}</p>}
													{op.failureReason && <p className="text-destructive mt-0.5">{op.failureReason}</p>}
												</div>
												<div className="flex items-center gap-2">
													<span className="text-muted-foreground">{new Date(op.createdAt).toLocaleString()}</span>
													<Badge variant={op.status === "completed" ? "default" : op.status === "failed" ? "destructive" : "secondary"}>
														{op.status}
													</Badge>
												</div>
											</div>
										))}
									</div>
								)}
							</CardContent>
						</Card>
					</TabsContent>

					{/* ─── Console / SSH Guide ─── */}
					<TabsContent value="console">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<Terminal className="size-4 text-primary" /> SSH Console Connection Guide
								</CardTitle>
								<CardDescription>
									Web-based VNC console is not enabled for manually provisioned Spaceship servers. Connect directly via encrypted SSH:
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4 text-xs">
								<div className="p-3.5 rounded-lg bg-muted border border-border font-mono">
									{sshCommand}
								</div>
								<div className="space-y-2 text-muted-foreground">
									<p className="font-semibold text-foreground">Recommended First-Login Security Hardening:</p>
									<ol className="list-decimal list-inside space-y-1">
										<li>Change the initial root password immediately using <code className="text-foreground">passwd</code>.</li>
										<li>Add your SSH public key under the <strong>SSH Keys</strong> tab and append it to <code className="text-foreground">~/.ssh/authorized_keys</code>.</li>
										<li>Disable password-only SSH login in <code className="text-foreground">/etc/ssh/sshd_config</code> once key access is verified.</li>
										<li>Keep <code className="text-foreground">ufw</code> / firewall rules active for only required ports (22, 80, 443).</li>
									</ol>
								</div>
							</CardContent>
						</Card>
					</TabsContent>

					{/* ─── SSH Keys ─── */}
					<TabsContent value="ssh-keys" className="space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<KeyRound className="size-4 text-primary" /> Add SSH Public Key
								</CardTitle>
								<CardDescription>
									Generate locally with <code className="text-foreground">ssh-keygen -t ed25519</code> and paste your <code className="text-foreground">.pub</code> key. Never paste private keys.
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-3">
								<div className="space-y-1.5">
									<Label>Key Name</Label>
									<Input placeholder="My MacBook Pro" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
								</div>
								<div className="space-y-1.5">
									<Label>Public Key (.pub)</Label>
									<Textarea
										rows={3}
										placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI..."
										value={keyPublic}
										onChange={(e) => setKeyPublic(e.target.value)}
									/>
								</div>
								<Button onClick={handleAddSshKey} isLoading={addKeyMutation.isPending}>
									Save Public Key
								</Button>
							</CardContent>
						</Card>

						<Card>
							<CardHeader>
								<CardTitle className="text-base">Registered Public Keys</CardTitle>
							</CardHeader>
							<CardContent>
								{!sshKeys?.length ? (
									<p className="text-xs text-muted-foreground">No SSH keys registered yet.</p>
								) : (
									<div className="space-y-2">
										{sshKeys.map((k) => (
											<div key={k.id} className="p-3 rounded-lg border border-border flex items-center justify-between gap-2 text-xs">
												<div>
													<p className="font-semibold text-foreground">{k.name} ({k.keyType})</p>
													<p className="font-mono text-muted-foreground">{k.fingerprint}</p>
												</div>
												<Button
													size="icon"
													variant="ghost"
													onClick={() =>
														deleteKeyMutation.mutate(
															{ sshKeyId: k.id },
															{ onSuccess: () => refetchKeys() },
														)
													}
												>
													<Trash2 className="size-4 text-destructive" />
												</Button>
											</div>
										))}
									</div>
								)}
							</CardContent>
						</Card>
					</TabsContent>

					{/* ─── Backups ─── */}
					<TabsContent value="backups" className="space-y-4">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<Database className="size-4 text-primary" /> Backups & Restore
								</CardTitle>
								<CardDescription>
									{vps.backupsEnabled
										? "Encrypted off-server backups managed via HatDot operations."
										: "Backups are not enabled on this package."}
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-4">
								{vps.backupsEnabled && (
									<div className="flex flex-col sm:flex-row gap-2">
										<Input
											placeholder="Backup label (optional)"
											value={backupName}
											onChange={(e) => setBackupName(e.target.value)}
										/>
										<Button
											onClick={() =>
												requestBackupMutation.mutate(
													{ vpsInstanceId, name: backupName || undefined },
													{
														onSuccess: () => {
															toast.success("Manual backup requested.");
															setBackupName("");
															refetchBackups();
															refetchOps();
														},
														onError: (e) => toast.error(e.message),
													},
												)
											}
											isLoading={requestBackupMutation.isPending}
										>
											Create Backup
										</Button>
									</div>
								)}

								{!backups?.length ? (
									<p className="text-xs text-muted-foreground">No backups recorded for this VPS yet.</p>
								) : (
									<div className="space-y-2">
										{backups.map((b) => (
											<div key={b.id} className="p-3 rounded-lg border border-border flex flex-wrap items-center justify-between gap-2 text-xs">
												<div>
													<p className="font-semibold text-foreground">{b.name}</p>
													<p className="text-muted-foreground">
														{b.sizeMb ? `${b.sizeMb} MB` : "Pending size"} • Retention: {b.retentionDays}d •{" "}
														{b.encrypted ? "Encrypted" : "Unencrypted"} • {new Date(b.createdAt).toLocaleString()}
													</p>
												</div>
												<div className="flex items-center gap-2">
													<Badge variant={b.status === "completed" ? "default" : "secondary"}>{b.status}</Badge>
													{b.status === "completed" && (
														<Button size="sm" variant="outline" onClick={() => setRestoreBackup(b)}>
															Restore
														</Button>
													)}
												</div>
											</div>
										))}
									</div>
								)}
							</CardContent>
						</Card>
					</TabsContent>

					{/* ─── Monitoring ─── */}
					<TabsContent value="monitoring">
						<Card>
							<CardHeader>
								<CardTitle className="text-base flex items-center gap-2">
									<Activity className="size-4 text-primary" /> Resource Monitoring
								</CardTitle>
								<CardDescription>
									Status: <strong className="text-foreground capitalize">{metricsData?.monitoringStatus || "unavailable"}</strong>
									{metricsData?.lastHealthCheckAt && ` • Last check: ${new Date(metricsData.lastHealthCheckAt).toLocaleString()}`}
								</CardDescription>
							</CardHeader>
							<CardContent>
								{!metricsData?.available || !latestMetric ? (
									<AlertBlock type="info">
										<span>
											Live telemetry is currently unavailable because no authenticated monitoring agent is reporting for this VPS. HatDot never displays simulated metrics.
										</span>
									</AlertBlock>
								) : (
									<div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
										<div className="p-3 rounded-lg border border-border bg-muted/40">
											<span className="text-muted-foreground">CPU Usage</span>
											<p className="text-lg font-bold text-foreground">{latestMetric.cpuPercent}%</p>
										</div>
										<div className="p-3 rounded-lg border border-border bg-muted/40">
											<span className="text-muted-foreground">Memory</span>
											<p className="text-lg font-bold text-foreground">
												{latestMetric.ramUsedMb} / {latestMetric.ramTotalMb} MB
											</p>
										</div>
										<div className="p-3 rounded-lg border border-border bg-muted/40">
											<span className="text-muted-foreground">Disk</span>
											<p className="text-lg font-bold text-foreground">
												{latestMetric.diskUsedGb} / {latestMetric.diskTotalGb} GB
											</p>
										</div>
										<div className="p-3 rounded-lg border border-border bg-muted/40">
											<span className="text-muted-foreground">Power State</span>
											<p className="text-lg font-bold text-foreground capitalize">{latestMetric.powerState}</p>
										</div>
									</div>
								)}
							</CardContent>
						</Card>
					</TabsContent>
				</Tabs>
			</div>

			{/* One-Time Credential Reveal Modal */}
			<Dialog open={revealModalOpen} onOpenChange={(o) => { if (!o) { setRevealedPassword(null); setRevealModalOpen(false); } }}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2">
							<ShieldAlert className="size-5 text-amber-500" />
							One-Time Root Credential Reveal
						</DialogTitle>
						<DialogDescription>
							This password is decrypted once and cannot be viewed again with the same token. Change your root password immediately after signing in.
						</DialogDescription>
					</DialogHeader>
					{revealedPassword ? (
						<div className="space-y-3 py-2">
							<div className="p-3 rounded-lg bg-muted border border-border flex items-center justify-between gap-2 font-mono text-sm">
								<span className="break-all select-all">{revealedPassword}</span>
								<Button size="icon" variant="ghost" onClick={() => copyText("Root Password", revealedPassword)}>
									<Copy className="size-4" />
								</Button>
							</div>
							<AlertBlock type="warning">
								<span>
									Security Warning: Run <code>passwd</code> after your first SSH login and configure SSH key authentication.
								</span>
							</AlertBlock>
						</div>
					) : (
						<div className="py-4 text-sm text-muted-foreground">Decrypting credentials securely...</div>
					)}
					<DialogFooter>
						<Button onClick={() => { setRevealedPassword(null); setRevealModalOpen(false); }}>Done</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Shutdown Confirmation Modal */}
			<Dialog open={shutdownOpen} onOpenChange={setShutdownOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Confirm VPS Shutdown</DialogTitle>
						<DialogDescription>
							Shutting down your VPS powers off the operating system. Please note that an offline VPS continues to reserve dedicated IP/storage/compute and still incurs regular billing charges.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setShutdownOpen(false)}>Cancel</Button>
						<Button variant="destructive" onClick={() => handlePowerAction("shutdown")} isLoading={requestOpMutation.isPending}>
							Confirm Shutdown
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Reinstall OS 2-Step Destructive Modal */}
			<Dialog open={reinstallOpen} onOpenChange={setReinstallOpen}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle className="text-destructive flex items-center gap-2">
							<AlertTriangle className="size-5" /> Reinstall Operating System
						</DialogTitle>
						<DialogDescription>
							Reinstalling your OS will permanently erase all data on your VPS disk.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-4 py-2">
						<div className="space-y-2">
							<Label>Approved Operating System Image</Label>
							<Select value={reinstallOs} onValueChange={setReinstallOs}>
								<SelectTrigger><SelectValue placeholder="Select OS" /></SelectTrigger>
								<SelectContent>
									{vps.supportedOperatingSystems?.map((os: any) => (
										<SelectItem key={os.osKey} value={os.osKey}>
											{os.name} {os.version} ({os.architecture})
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex items-start gap-2">
							<Checkbox id="backup-check" checked={backupChecked} onCheckedChange={(v) => setBackupChecked(Boolean(v))} />
							<label htmlFor="backup-check" className="text-xs text-muted-foreground cursor-pointer">
								I have verified my backups or downloaded important data.
							</label>
						</div>
						<div className="flex items-start gap-2">
							<Checkbox id="loss-ack1" checked={confirmDataLoss} onCheckedChange={(v) => setConfirmDataLoss(Boolean(v))} />
							<label htmlFor="loss-ack1" className="text-xs text-foreground font-medium cursor-pointer">
								I understand that all existing files, databases, and configurations on this VPS will be permanently erased.
							</label>
						</div>
						<div className="flex items-start gap-2">
							<Checkbox id="loss-ack2" checked={confirmSecondaryAck} onCheckedChange={(v) => setConfirmSecondaryAck(Boolean(v))} />
							<label htmlFor="loss-ack2" className="text-xs text-destructive font-semibold cursor-pointer">
								Final confirmation: Proceed with destructive OS reinstallation for {vps.internalId}.
							</label>
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setReinstallOpen(false)}>Cancel</Button>
						<Button
							variant="destructive"
							disabled={!confirmDataLoss || !confirmSecondaryAck || !reinstallOs}
							onClick={handleReinstall}
							isLoading={requestOpMutation.isPending}
						>
							Queue Destructive Reinstall
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Restore Backup Confirmation Modal */}
			<Dialog open={!!restoreBackup} onOpenChange={(o) => !o && setRestoreBackup(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Restore Backup: {restoreBackup?.name}</DialogTitle>
						<DialogDescription>
							Restoring a backup will overwrite current data on {vps.internalId}.
						</DialogDescription>
					</DialogHeader>
					<div className="flex items-start gap-2 py-2">
						<Checkbox
							id="confirm-restore"
							checked={confirmRestoreOverwrite}
							onCheckedChange={(v) => setConfirmRestoreOverwrite(Boolean(v))}
						/>
						<label htmlFor="confirm-restore" className="text-xs text-foreground cursor-pointer">
							I confirm that restoring this backup will overwrite current VPS data.
						</label>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setRestoreBackup(null)}>Cancel</Button>
						<Button
							variant="destructive"
							disabled={!confirmRestoreOverwrite}
							onClick={handleRestore}
							isLoading={requestRestoreMutation.isPending}
						>
							Confirm Restore
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

CustomerVpsDetailPage.getLayout = (page: ReactElement) => (
	<DashboardLayout metaName="VPS Details">{page}</DashboardLayout>
);

