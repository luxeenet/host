import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { type ReactElement, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	Check,
	Cpu,
	Globe,
	HardDrive,
	Network,
	Server,
	ShieldCheck,
	Smartphone,
	Sparkles,
	Terminal,
	RefreshCw,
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
	CardFooter,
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
import { Separator } from "@/components/ui/separator";
import { api } from "@/utils/api";
import { cn } from "@/lib/utils";

type BillingCycle = "monthly" | "quarterly" | "semiannual" | "annual";

const CYCLE_LABELS: Record<BillingCycle, string> = {
	monthly: "Monthly",
	quarterly: "Quarterly (3 mo)",
	semiannual: "Semiannual (6 mo)",
	annual: "Annual (12 mo)",
};

export default function VpsCataloguePage() {
	const router = useRouter();
	const { data: plans, isLoading } = api.vps.listPlans.useQuery();
	const { data: termsData } = api.vps.getTerms.useQuery();

	const createOrderMutation = api.vps.createOrder.useMutation();
	const initiatePaymentMutation = api.vps.initiateOrderPayment.useMutation();
	const verifyPaymentMutation = api.vps.verifyOrderPayment.useMutation();

	const [billingCycle, setBillingCycle] = useState<BillingCycle>("monthly");
	const [selectedPlan, setSelectedPlan] = useState<any | null>(null);
	const [osKey, setOsKey] = useState("");
	const [location, setLocation] = useState("");
	const [hostname, setHostname] = useState("");
	const [includeBackups, setIncludeBackups] = useState(false);
	const [termsAccepted, setTermsAccepted] = useState(false);

	// Payment modal state
	const [createdOrder, setCreatedOrder] = useState<any | null>(null);
	const [provider, setProvider] = useState<
		"mpesa" | "tigopesa" | "airtel" | "halopesa" | "sonicpesa"
	>("mpesa");
	const [phone, setPhone] = useState("");
	const [paymentPromptSent, setPaymentPromptSent] = useState(false);
	const [verifying, setVerifying] = useState(false);

	const getCyclePrice = (plan: any, cycle: BillingCycle): number | null => {
		const raw =
			cycle === "annual"
				? plan.annualPrice
				: cycle === "semiannual"
					? plan.semiannualPrice
					: cycle === "quarterly"
						? plan.quarterlyPrice
						: plan.monthlyPrice;
		return raw !== null && raw !== undefined ? Number(raw) : null;
	};

	const openOrderModal = (plan: any) => {
		setSelectedPlan(plan);
		const defaultOs =
			plan.operatingSystems?.find((o: any) => o.isDefault) ||
			plan.operatingSystems?.[0];
		setOsKey(defaultOs?.osKey || "");
		setLocation(plan.availableLocations?.[0] || "Default");
		setHostname("");
		setIncludeBackups(Boolean(plan.backupsIncluded));
		setTermsAccepted(false);
		setCreatedOrder(null);
		setPaymentPromptSent(false);
	};

	const orderSummary = useMemo(() => {
		if (!selectedPlan) return null;
		const base = getCyclePrice(selectedPlan, billingCycle) ?? Number(selectedPlan.monthlyPrice);
		const setupFee = Number(selectedPlan.setupFee || 0);
		const months =
			billingCycle === "annual"
				? 12
				: billingCycle === "semiannual"
					? 6
					: billingCycle === "quarterly"
						? 3
						: 1;
		const backupAddon =
			includeBackups && !selectedPlan.backupsIncluded
				? Number(selectedPlan.backupAddonPriceMonthly || 0) * months
				: 0;
		return {
			base,
			setupFee,
			backupAddon,
			total: base + setupFee + backupAddon,
		};
	}, [selectedPlan, billingCycle, includeBackups]);

	const handleCreateOrder = async () => {
		if (!selectedPlan) return;
		if (!osKey) {
			toast.error("Please select an operating system.");
			return;
		}
		if (!termsAccepted) {
			toast.error("Please accept the VPS service terms.");
			return;
		}
		try {
			const order = await createOrderMutation.mutateAsync({
				planId: selectedPlan.id,
				osKey,
				location: location || undefined,
				hostname: hostname || undefined,
				billingCycle,
				includeBackups,
				termsAccepted: true,
			});
			setCreatedOrder(order);
			toast.success(`Order ${order.orderNumber} created. Complete payment to start provisioning.`);
		} catch (err: any) {
			toast.error(err?.message || "Failed to create VPS order.");
		}
	};

	const handleInitiatePayment = async () => {
		if (!createdOrder) return;
		if (!phone.trim() || phone.trim().length < 9) {
			toast.error("Please enter a valid mobile money phone number.");
			return;
		}
		try {
			await initiatePaymentMutation.mutateAsync({
				orderId: createdOrder.id,
				provider,
				phone: phone.trim(),
			});
			setPaymentPromptSent(true);
			toast.success("Payment prompt sent to your phone. Approve the USSD prompt, then click Verify Payment.");
		} catch (err: any) {
			toast.error(err?.message || "Failed to initiate payment.");
		}
	};

	const handleVerifyPayment = async () => {
		if (!createdOrder) return;
		setVerifying(true);
		try {
			const res = await verifyPaymentMutation.mutateAsync({
				orderId: createdOrder.id,
			});
			if (res.isPaid) {
				toast.success("Payment verified! Your VPS is now queued for provisioning.");
				setSelectedPlan(null);
				await router.push("/dashboard/vps/orders");
			} else {
				toast.info(
					(res as any).message ||
						`Current payment status: ${res.status}. Approve the prompt and try verifying again.`,
				);
			}
		} catch (err: any) {
			toast.error(err?.message || "Unable to verify payment.");
		} finally {
			setVerifying(false);
		}
	};

	return (
		<>
			<Head>
				<title>VPS Hosting — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[{ name: "VPS Hosting", href: "/dashboard/vps" }]}
			/>

			<div className="space-y-6 p-4 sm:p-6">
				{/* Header */}
				<div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
					<div className="space-y-1">
						<div className="flex items-center gap-2">
							<Badge variant="secondary" className="text-xs font-semibold">
								<Server className="size-3 mr-1" /> Dedicated Virtual Private Servers
							</Badge>
						</div>
						<h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
							HatDot VPS Hosting
						</h1>
						<p className="text-sm text-muted-foreground max-w-2xl">
							Full root SSH access, dedicated public IPv4, NVMe SSD storage, and security-verified provisioning.
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Link href="/dashboard/vps/instances">
							<Button variant="outline" size="sm">
								<Terminal className="size-4 mr-1.5" />
								My VPS
							</Button>
						</Link>
						<Link href="/dashboard/vps/orders">
							<Button variant="outline" size="sm">
								Track Orders
							</Button>
						</Link>
					</div>
				</div>

				{/* Billing Cycle Selector */}
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div className="inline-flex flex-wrap items-center rounded-lg bg-muted p-1 border border-border">
						{(Object.keys(CYCLE_LABELS) as BillingCycle[]).map((cycle) => (
							<button
								key={cycle}
								type="button"
								onClick={() => setBillingCycle(cycle)}
								className={cn(
									"px-3 py-1.5 text-xs font-medium rounded-md transition-all",
									billingCycle === cycle
										? "bg-background text-foreground shadow-sm"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{CYCLE_LABELS[cycle]}
							</button>
						))}
					</div>
					<div className="flex items-center gap-2 text-xs text-muted-foreground">
						<ShieldCheck className="size-4 text-emerald-500" />
						<span>Every VPS undergoes a 10-point security verification before handover</span>
					</div>
				</div>

				{/* Package Catalogue */}
				{isLoading ? (
					<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
						{[1, 2, 3].map((i) => (
							<div key={i} className="h-96 rounded-xl bg-muted animate-pulse border border-border" />
						))}
					</div>
				) : !plans || plans.length === 0 ? (
					<Card className="p-10 text-center">
						<Server className="size-10 text-muted-foreground mx-auto mb-3" />
						<h3 className="text-lg font-semibold text-foreground">No VPS Packages Published Yet</h3>
						<p className="text-sm text-muted-foreground mt-1">
							Administrators are configuring VPS packages. Please check back shortly.
						</p>
					</Card>
				) : (
					<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
						{plans.map((plan) => {
							const price = getCyclePrice(plan, billingCycle);
							const effectivePrice = price ?? Number(plan.monthlyPrice);
							const effectiveCycle = price !== null ? billingCycle : "monthly";

							return (
								<Card
									key={plan.id}
									className={cn(
										"flex flex-col justify-between relative transition-all",
										plan.isFeatured && "border-primary ring-1 ring-primary/30 shadow-md",
									)}
								>
									{plan.isFeatured && (
										<Badge className="absolute -top-2.5 right-4 text-[10px]">
											Recommended
										</Badge>
									)}
									<CardHeader>
										<div className="flex items-center justify-between gap-2">
											<CardTitle className="text-lg">{plan.name}</CardTitle>
											<Badge variant={plan.isAvailable ? "outline" : "secondary"}>
												{plan.isAvailable ? "Available" : "Out of Stock"}
											</Badge>
										</div>
										<CardDescription>{plan.description}</CardDescription>
										<div className="pt-2">
											<span className="text-3xl font-extrabold text-foreground">
												{formatCurrency(effectivePrice, plan.currency)}
											</span>
											<span className="text-xs text-muted-foreground ml-1">
												/ {effectiveCycle}
											</span>
											{Number(plan.setupFee) > 0 && (
												<p className="text-xs text-muted-foreground mt-1">
													+ {formatCurrency(Number(plan.setupFee), plan.currency)} one-time setup fee
												</p>
											)}
										</div>
									</CardHeader>

									<CardContent className="space-y-4 text-xs">
										<div className="grid grid-cols-2 gap-2">
											<div className="p-2.5 rounded-lg bg-muted/50 border border-border">
												<span className="text-muted-foreground flex items-center gap-1">
													<Cpu className="size-3.5 text-primary" /> CPU
												</span>
												<span className="font-semibold text-foreground text-sm mt-0.5 block">
													{plan.cpuCores} vCPU
												</span>
											</div>
											<div className="p-2.5 rounded-lg bg-muted/50 border border-border">
												<span className="text-muted-foreground flex items-center gap-1">
													<Server className="size-3.5 text-primary" /> RAM
												</span>
												<span className="font-semibold text-foreground text-sm mt-0.5 block">
													{plan.ramMb >= 1024 ? `${plan.ramMb / 1024} GB` : `${plan.ramMb} MB`}
												</span>
											</div>
											<div className="p-2.5 rounded-lg bg-muted/50 border border-border">
												<span className="text-muted-foreground flex items-center gap-1">
													<HardDrive className="size-3.5 text-primary" /> Storage
												</span>
												<span className="font-semibold text-foreground text-sm mt-0.5 block">
													{plan.storageGb} GB {plan.storageType}
												</span>
											</div>
											<div className="p-2.5 rounded-lg bg-muted/50 border border-border">
												<span className="text-muted-foreground flex items-center gap-1">
													<Network className="size-3.5 text-primary" /> Bandwidth
												</span>
												<span className="font-semibold text-foreground text-sm mt-0.5 block">
													{plan.bandwidthGb >= 1000
														? `${plan.bandwidthGb / 1000} TB`
														: `${plan.bandwidthGb} GB`}
												</span>
											</div>
										</div>

										<Separator />

										<div className="space-y-1.5">
											<div className="flex items-center gap-2 text-foreground">
												<Check className="size-3.5 text-emerald-500 shrink-0" />
												<span>{plan.ipv4Count} Dedicated Public IPv4 {plan.ipv6Supported ? "+ IPv6" : ""}</span>
											</div>
											<div className="flex items-center gap-2 text-foreground">
												<Check className="size-3.5 text-emerald-500 shrink-0" />
												<span>
													{plan.backupsIncluded
														? "Backups Included"
														: Number(plan.backupAddonPriceMonthly) > 0
															? `Optional Backups (+${formatCurrency(Number(plan.backupAddonPriceMonthly), plan.currency)}/mo)`
															: "Manual Backups"}
												</span>
											</div>
											<div className="flex items-center gap-2 text-foreground">
												<Globe className="size-3.5 text-primary shrink-0" />
												<span>
													OS: {plan.operatingSystems?.map((o: any) => `${o.name} ${o.version}`).join(", ") || "Linux"}
												</span>
											</div>
											{plan.includedFeatures?.map((feat: string, idx: number) => (
												<div key={idx} className="flex items-center gap-2 text-muted-foreground">
													<Check className="size-3.5 text-emerald-500 shrink-0" />
													<span>{feat}</span>
												</div>
											))}
										</div>
									</CardContent>

									<CardFooter>
										<Button
											className="w-full"
											disabled={!plan.isAvailable}
											onClick={() => openOrderModal(plan)}
										>
											{plan.isAvailable ? "Configure & Order VPS" : "Currently Unavailable"}
										</Button>
									</CardFooter>
								</Card>
							);
						})}
					</div>
				)}
			</div>

			{/* Order & Checkout Dialog */}
			<Dialog open={!!selectedPlan} onOpenChange={(open) => !open && setSelectedPlan(null)}>
				<DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>
							{createdOrder ? `Pay for Order ${createdOrder.orderNumber}` : `Order ${selectedPlan?.name}`}
						</DialogTitle>
						<DialogDescription>
							{createdOrder
								? "Complete payment via Mobile Money to queue manual provisioning."
								: "Configure your operating system, location, and billing period."}
						</DialogDescription>
					</DialogHeader>

					{!createdOrder && selectedPlan && orderSummary ? (
						<div className="space-y-4 py-2">
							<div className="space-y-2">
								<Label>Operating System</Label>
								<Select value={osKey} onValueChange={setOsKey}>
									<SelectTrigger>
										<SelectValue placeholder="Select OS" />
									</SelectTrigger>
									<SelectContent>
										{selectedPlan.operatingSystems?.map((os: any) => (
											<SelectItem key={os.osKey} value={os.osKey}>
												{os.name} {os.version} ({os.architecture})
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>

							<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
								<div className="space-y-2">
									<Label>Location</Label>
									<Select value={location} onValueChange={setLocation}>
										<SelectTrigger>
											<SelectValue placeholder="Select location" />
										</SelectTrigger>
										<SelectContent>
											{(selectedPlan.availableLocations?.length
												? selectedPlan.availableLocations
												: ["Default"]
											).map((loc: string) => (
												<SelectItem key={loc} value={loc}>
													{loc}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
								<div className="space-y-2">
									<Label>Hostname (Optional)</Label>
									<Input
										placeholder="e.g. app-node-01"
										value={hostname}
										onChange={(e) => setHostname(e.target.value)}
									/>
								</div>
							</div>

							{!selectedPlan.backupsIncluded && Number(selectedPlan.backupAddonPriceMonthly) > 0 && (
								<div className="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/30">
									<div>
										<p className="text-sm font-medium text-foreground">Enable Managed Backups</p>
										<p className="text-xs text-muted-foreground">
											+{formatCurrency(Number(selectedPlan.backupAddonPriceMonthly), selectedPlan.currency)}/mo
										</p>
									</div>
									<Checkbox
										checked={includeBackups}
										onCheckedChange={(v) => setIncludeBackups(Boolean(v))}
									/>
								</div>
							)}

							<div className="p-3.5 rounded-lg border border-border bg-muted/40 space-y-1.5 text-sm">
								<div className="flex justify-between">
									<span className="text-muted-foreground">Package ({CYCLE_LABELS[billingCycle]})</span>
									<span className="font-medium">{formatCurrency(orderSummary.base, selectedPlan.currency)}</span>
								</div>
								{orderSummary.setupFee > 0 && (
									<div className="flex justify-between">
										<span className="text-muted-foreground">Setup Fee</span>
										<span className="font-medium">{formatCurrency(orderSummary.setupFee, selectedPlan.currency)}</span>
									</div>
								)}
								{orderSummary.backupAddon > 0 && (
									<div className="flex justify-between">
										<span className="text-muted-foreground">Backup Add-on</span>
										<span className="font-medium">{formatCurrency(orderSummary.backupAddon, selectedPlan.currency)}</span>
									</div>
								)}
								<Separator className="my-1" />
								<div className="flex justify-between font-bold text-base">
									<span>Total Due</span>
									<span>{formatCurrency(orderSummary.total, selectedPlan.currency)}</span>
								</div>
							</div>

							<div className="flex items-start gap-2.5 pt-1">
								<Checkbox
									id="vps-terms"
									checked={termsAccepted}
									onCheckedChange={(v) => setTermsAccepted(Boolean(v))}
								/>
								<label htmlFor="vps-terms" className="text-xs text-muted-foreground leading-relaxed cursor-pointer">
									I accept the HatDot VPS Service Terms: {termsData?.terms}
								</label>
							</div>
						</div>
					) : createdOrder ? (
						<div className="space-y-4 py-2">
							<div className="p-3.5 rounded-lg border border-border bg-muted/40 flex justify-between items-center">
								<div>
									<p className="text-xs text-muted-foreground">Order Total</p>
									<p className="text-xl font-bold text-foreground">
										{formatCurrency(Number(createdOrder.totalAmount), createdOrder.currency)}
									</p>
								</div>
								<Badge variant="outline">{createdOrder.status}</Badge>
							</div>

							<div className="space-y-2">
								<Label>Mobile Money Provider</Label>
								<Select value={provider} onValueChange={(v: any) => setProvider(v)}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="mpesa">Vodacom M-Pesa</SelectItem>
										<SelectItem value="tigopesa">Tigo Pesa</SelectItem>
										<SelectItem value="airtel">Airtel Money</SelectItem>
										<SelectItem value="halopesa">Halopesa</SelectItem>
									</SelectContent>
								</Select>
							</div>

							<div className="space-y-2">
								<Label>Mobile Money Phone Number</Label>
								<div className="relative">
									<Smartphone className="size-4 text-muted-foreground absolute left-3 top-2.5" />
									<Input
										className="pl-9"
										placeholder="0712 345 678 or 255712345678"
										value={phone}
										onChange={(e) => setPhone(e.target.value)}
									/>
								</div>
							</div>

							{paymentPromptSent && (
								<div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-600 dark:text-emerald-400">
									USSD prompt sent! Enter your PIN on your phone, then click &ldquo;Verify Payment&rdquo; below.
								</div>
							)}
						</div>
					) : null}

					<DialogFooter className="gap-2">
						<Button variant="outline" onClick={() => setSelectedPlan(null)}>
							Close
						</Button>
						{!createdOrder ? (
							<Button
								onClick={handleCreateOrder}
								isLoading={createOrderMutation.isPending}
								disabled={!termsAccepted}
							>
								Confirm & Proceed to Payment
							</Button>
						) : (
							<>
								<Button
									variant="outline"
									onClick={handleInitiatePayment}
									isLoading={initiatePaymentMutation.isPending}
								>
									{paymentPromptSent ? "Resend Prompt" : "Send Payment Prompt"}
								</Button>
								<Button onClick={handleVerifyPayment} isLoading={verifying}>
									<RefreshCw className="size-4 mr-1.5" />
									Verify Payment
								</Button>
							</>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

VpsCataloguePage.getLayout = (page: ReactElement) => (
	<DashboardLayout metaName="VPS Hosting">{page}</DashboardLayout>
);

