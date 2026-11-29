import { type ReactElement, useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { toast } from "sonner";
import {
	ArrowRight,
	CheckCircle2,
	Globe,
	Loader2,
	Lock,
	RefreshCw,
	Search,
	ShieldCheck,
	Smartphone,
	UserPlus,
	XCircle,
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
import { Switch } from "@/components/ui/switch";
import { api } from "@/utils/api";

export default function BuyDomainPage() {
	const router = useRouter();
	const [query, setQuery] = useState("");
	const [submittedQuery, setSubmittedQuery] = useState("");
	const [years, setYears] = useState(1);

	useEffect(() => {
		if (!router.isReady) return;
		const qDomain = typeof router.query.domain === "string" ? router.query.domain : "";
		const qYears = typeof router.query.years === "string" ? Number(router.query.years) : 0;
		const storedDomain =
			typeof window !== "undefined" ? localStorage.getItem("hatdot_selected_domain") || "" : "";
		const storedYears =
			typeof window !== "undefined"
				? Number(localStorage.getItem("hatdot_selected_domain_years") || "0")
				: 0;
		const target = qDomain || storedDomain;
		if (target) {
			setQuery(target);
			setSubmittedQuery(target);
			const y = qYears || storedYears;
			if (y >= 1 && y <= 10) setYears(y);
			if (typeof window !== "undefined") {
				localStorage.removeItem("hatdot_selected_domain");
				localStorage.removeItem("hatdot_selected_domain_years");
				localStorage.removeItem("hatdot_selected_domain_type");
			}
		}
	}, [router.isReady, router.query.domain, router.query.years]);

	const [checkoutDomain, setCheckoutDomain] = useState<{
		domain: string;
		orderType: "register" | "transfer";
		retailAmount: number;
		currency: string;
	} | null>(null);

	const [selectedContactId, setSelectedContactId] = useState("");
	const [showNewContactForm, setShowNewContactForm] = useState(false);
	const [autoRenew, setAutoRenew] = useState(false);
	const [privacyHigh, setPrivacyHigh] = useState(true);
	const [authCode, setAuthCode] = useState("");

	// New contact form state
	const [firstName, setFirstName] = useState("");
	const [lastName, setLastName] = useState("");
	const [organizationName, setOrganizationName] = useState("");
	const [email, setEmail] = useState("");
	const [phone, setPhone] = useState("");
	const [address1, setAddress1] = useState("");
	const [city, setCity] = useState("");
	const [country, setCountry] = useState("TZ");
	const [postalCode, setPostalCode] = useState("");

	// Payment state
	const [createdOrderId, setCreatedOrderId] = useState<string | null>(null);
	const [payerPhone, setPayerPhone] = useState("");
	const [paymentInitiated, setPaymentInitiated] = useState(false);

	const searchQuery = api.domainReseller.searchDomain.useQuery(
		{ query: submittedQuery, years },
		{ enabled: submittedQuery.trim().length >= 2, retry: false },
	);

	const contactsQuery = api.domainReseller.listContacts.useQuery();

	const createContact = api.domainReseller.createContact.useMutation({
		onSuccess: (c) => {
			toast.success("WHOIS contact saved and synced.");
			setSelectedContactId(c.id);
			setShowNewContactForm(false);
			void contactsQuery.refetch();
		},
		onError: (e) => toast.error(e.message),
	});

	const createOrder = api.domainReseller.createOrder.useMutation({
		onSuccess: (order) => {
			setCreatedOrderId(order.id);
			toast.success(`Order ${order.orderNumber} created. Complete payment below.`);
		},
		onError: (e) => toast.error(e.message),
	});

	const initiatePayment = api.domainReseller.initiateOrderPayment.useMutation({
		onSuccess: () => {
			setPaymentInitiated(true);
			toast.success("Mobile money prompt sent to your phone. Approve and click Verify.");
		},
		onError: (e) => toast.error(e.message),
	});

	const verifyPayment = api.domainReseller.verifyOrderPayment.useMutation({
		onSuccess: (res) => {
			if (res.paid) {
				toast.success("Payment verified! Your domain is being provisioned.");
				setCheckoutDomain(null);
				setCreatedOrderId(null);
				setPaymentInitiated(false);
				void router.push("/dashboard/domains/manage");
			} else {
				toast.info(`Payment status: ${res.gatewayStatus || res.status}. Try again in a moment.`);
			}
		},
		onError: (e) => toast.error(e.message),
	});

	const handleSearch = (e: React.FormEvent) => {
		e.preventDefault();
		if (query.trim().length < 2) {
			toast.error("Enter at least 2 characters to search domains.");
			return;
		}
		setSubmittedQuery(query.trim());
	};

	const openCheckout = (
		domain: string,
		orderType: "register" | "transfer",
		retailAmount: number,
		currency: string,
	) => {
		setCheckoutDomain({ domain, orderType, retailAmount, currency });
		setCreatedOrderId(null);
		setPaymentInitiated(false);
		setAuthCode("");
		if (contactsQuery.data && contactsQuery.data.length > 0 && !selectedContactId) {
			setSelectedContactId(contactsQuery.data[0]!.id);
		} else if (!contactsQuery.data || contactsQuery.data.length === 0) {
			setShowNewContactForm(true);
		}
	};

	return (
		<>
			<Head>
				<title>Buy a Domain — {brand.APP_NAME}</title>
			</Head>
			<BreadcrumbSidebar
				list={[
					{ name: "Domains", href: "/dashboard/domains" },
					{ name: "Buy Domain" },
				]}
			/>

			<div className="flex flex-col gap-6 p-4 md:p-8 max-w-6xl mx-auto w-full">
				<div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
					<div>
						<h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
							<Globe className="size-6 text-primary" />
							Register or Transfer a Domain
						</h1>
						<p className="text-sm text-muted-foreground mt-1">
							Search instant domain availability, transparent local pricing, free WHOIS privacy, and full DNS control.
						</p>
					</div>
					<Button variant="outline" asChild>
						<Link href="/dashboard/domains/manage">
							My Domains & Orders
							<ArrowRight className="ml-2 size-4" />
						</Link>
					</Button>
				</div>

				{/* Search Bar */}
				<Card>
					<CardContent className="pt-6">
						<form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-3">
							<div className="relative flex-1">
								<Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
								<Input
									placeholder="Search a domain or brand name (e.g. mybrand.com or luxeenet)"
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									className="pl-9 h-11"
								/>
							</div>
							<Select
								value={String(years)}
								onValueChange={(v) => setYears(Number(v))}
							>
								<SelectTrigger className="w-full sm:w-32 h-11">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{[1, 2, 3, 5].map((y) => (
										<SelectItem key={y} value={String(y)}>
											{y} {y === 1 ? "Year" : "Years"}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<Button type="submit" className="h-11 px-6" disabled={searchQuery.isFetching}>
								{searchQuery.isFetching ? (
									<Loader2 className="mr-2 size-4 animate-spin" />
								) : (
									<Search className="mr-2 size-4" />
								)}
								Search Domains
							</Button>
						</form>
					</CardContent>
				</Card>

				{/* Search Results */}
				{searchQuery.isError && (
					<Card className="border-destructive/50">
						<CardContent className="pt-6 text-sm text-destructive flex items-center gap-2">
							<XCircle className="size-4 shrink-0" />
							{searchQuery.error.message}
						</CardContent>
					</Card>
				)}

				{searchQuery.data && searchQuery.data.length > 0 && (
					<Card>
						<CardHeader>
							<CardTitle className="text-lg">Availability Results</CardTitle>
							<CardDescription>
								Prices shown for {years} {years === 1 ? "year" : "years"} including free WHOIS privacy protection.
							</CardDescription>
						</CardHeader>
						<CardContent className="divide-y divide-border">
							{searchQuery.data.map((item) => (
								<div
									key={item.domain}
									className="py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
								>
									<div className="flex items-center gap-3">
										{item.available ? (
											<CheckCircle2 className="size-5 text-emerald-500 shrink-0" />
										) : (
											<XCircle className="size-5 text-muted-foreground shrink-0" />
										)}
										<div>
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-semibold text-base">{item.domain}</span>
												{item.available ? (
													<Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30">
														Available
													</Badge>
												) : (
													<Badge variant="secondary">Taken</Badge>
												)}
												{item.isPremium && (
													<Badge variant="outline" className="border-amber-500/40 text-amber-500">
														Premium
													</Badge>
												)}
											</div>
											{item.renewRetailAmount !== null && (
												<p className="text-xs text-muted-foreground mt-0.5">
													Renews at {formatCurrency(item.renewRetailAmount, item.currency)}/yr
												</p>
											)}
										</div>
									</div>

									<div className="flex items-center gap-3 justify-end">
										{item.retailAmount > 0 && (
											<div className="text-right">
												<div className="font-bold text-base">
													{formatCurrency(item.retailAmount, item.currency)}
												</div>
												<div className="text-xs text-muted-foreground">
													for {item.years} {item.years === 1 ? "yr" : "yrs"}
												</div>
											</div>
										)}

										{item.available && item.retailAmount > 0 ? (
											<Button
												onClick={() =>
													openCheckout(
														item.domain,
														"register",
														item.retailAmount,
														item.currency,
													)
												}
											>
												Buy Domain
											</Button>
										) : item.transferRetailAmount ? (
											<Button
												variant="outline"
												onClick={() =>
													openCheckout(
														item.domain,
														"transfer",
														item.transferRetailAmount ?? item.retailAmount,
														item.currency,
													)
												}
											>
												Transfer In
											</Button>
										) : null}
									</div>
								</div>
							))}
						</CardContent>
					</Card>
				)}

				{/* Feature Highlights */}
				<div className="grid grid-cols-1 md:grid-cols-3 gap-4">
					<Card>
						<CardHeader className="pb-2">
							<CardTitle className="text-sm font-medium flex items-center gap-2">
								<ShieldCheck className="size-4 text-primary" />
								WHOIS Privacy Included
							</CardTitle>
						</CardHeader>
						<CardContent className="text-xs text-muted-foreground">
							Keep your personal email, phone, and address hidden from public WHOIS lookups at no extra cost.
						</CardContent>
					</Card>
					<Card>
						<CardHeader className="pb-2">
							<CardTitle className="text-sm font-medium flex items-center gap-2">
								<Lock className="size-4 text-primary" />
								Transfer Lock & EPP
							</CardTitle>
						</CardHeader>
						<CardContent className="text-xs text-muted-foreground">
							Protect your domains from unauthorized transfers with one-click registrar lock and instant EPP codes.
						</CardContent>
					</Card>
					<Card>
						<CardHeader className="pb-2">
							<CardTitle className="text-sm font-medium flex items-center gap-2">
								<Globe className="size-4 text-primary" />
								Full DNS Record Editor
							</CardTitle>
						</CardHeader>
						<CardContent className="text-xs text-muted-foreground">
							Manage A, AAAA, CNAME, MX, TXT, and custom nameservers directly from your HatDot dashboard.
						</CardContent>
					</Card>
				</div>
			</div>

			{/* Checkout Dialog */}
			<Dialog
				open={Boolean(checkoutDomain)}
				onOpenChange={(open) => {
					if (!open) setCheckoutDomain(null);
				}}
			>
				<DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>
							{checkoutDomain?.orderType === "transfer" ? "Transfer" : "Register"}{" "}
							{checkoutDomain?.domain}
						</DialogTitle>
						<DialogDescription>
							Total:{" "}
							<span className="font-semibold text-foreground">
								{checkoutDomain
									? formatCurrency(checkoutDomain.retailAmount, checkoutDomain.currency)
									: ""}
							</span>{" "}
							({years} {years === 1 ? "year" : "years"})
						</DialogDescription>
					</DialogHeader>

					{!createdOrderId ? (
						<div className="space-y-4">
							<div className="flex items-center justify-between">
								<Label className="text-sm font-medium">WHOIS Contact Profile</Label>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setShowNewContactForm((v) => !v)}
								>
									<UserPlus className="mr-1.5 size-3.5" />
									{showNewContactForm ? "Use Existing" : "New Contact"}
								</Button>
							</div>

							{!showNewContactForm && contactsQuery.data && contactsQuery.data.length > 0 ? (
								<Select value={selectedContactId} onValueChange={setSelectedContactId}>
									<SelectTrigger>
										<SelectValue placeholder="Select a WHOIS contact" />
									</SelectTrigger>
									<SelectContent>
										{contactsQuery.data.map((c) => (
											<SelectItem key={c.id} value={c.id}>
												{c.firstName} {c.lastName} ({c.email})
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : (
								<div className="grid grid-cols-2 gap-3 rounded-lg border p-3 bg-muted/30">
									<div>
										<Label className="text-xs">First Name</Label>
										<Input value={firstName} onChange={(e) => setFirstName(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">Last Name</Label>
										<Input value={lastName} onChange={(e) => setLastName(e.target.value)} />
									</div>
									<div className="col-span-2">
										<Label className="text-xs">Organization (optional)</Label>
										<Input
											value={organizationName}
											onChange={(e) => setOrganizationName(e.target.value)}
										/>
									</div>
									<div>
										<Label className="text-xs">Email</Label>
										<Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">Phone (e.g. +255712345678)</Label>
										<Input value={phone} onChange={(e) => setPhone(e.target.value)} />
									</div>
									<div className="col-span-2">
										<Label className="text-xs">Street Address</Label>
										<Input value={address1} onChange={(e) => setAddress1(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">City</Label>
										<Input value={city} onChange={(e) => setCity(e.target.value)} />
									</div>
									<div>
										<Label className="text-xs">Country (2-letter ISO, e.g. TZ)</Label>
										<Input
											maxLength={2}
											value={country}
											onChange={(e) => setCountry(e.target.value.toUpperCase())}
										/>
									</div>
									<div className="col-span-2 flex justify-end">
										<Button
											type="button"
											size="sm"
											disabled={createContact.isPending}
											onClick={() =>
												createContact.mutate({
													firstName,
													lastName,
													organizationName: organizationName || undefined,
													email,
													phone,
													address1,
													city,
													country,
													postalCode: postalCode || undefined,
												})
											}
										>
											{createContact.isPending && (
												<Loader2 className="mr-2 size-3.5 animate-spin" />
											)}
											Save WHOIS Contact
										</Button>
									</div>
								</div>
							)}

							{checkoutDomain?.orderType === "transfer" && (
								<div>
									<Label className="text-xs">EPP / Transfer Auth Code</Label>
									<Input
										placeholder="Enter authorization code from current registrar"
										value={authCode}
										onChange={(e) => setAuthCode(e.target.value)}
									/>
								</div>
							)}

							<div className="space-y-3 rounded-lg border p-3">
								<div className="flex items-center justify-between">
									<div>
										<div className="text-sm font-medium">WHOIS Privacy Protection</div>
										<div className="text-xs text-muted-foreground">
											Hide personal contact details in public WHOIS
										</div>
									</div>
									<Switch checked={privacyHigh} onCheckedChange={setPrivacyHigh} />
								</div>
								<div className="flex items-center justify-between">
									<div>
										<div className="text-sm font-medium">Auto-Renew</div>
										<div className="text-xs text-muted-foreground">
											Automatically renew before expiration
										</div>
									</div>
									<Switch checked={autoRenew} onCheckedChange={setAutoRenew} />
								</div>
							</div>

							<DialogFooter>
								<Button
									className="w-full"
									disabled={!selectedContactId || createOrder.isPending}
									onClick={() => {
										if (!checkoutDomain) return;
										createOrder.mutate({
											domainName: checkoutDomain.domain,
											orderType: checkoutDomain.orderType,
											years,
											contactId: selectedContactId,
											autoRenew,
											privacyHigh,
											authCode: authCode || undefined,
										});
									}}
								>
									{createOrder.isPending && (
										<Loader2 className="mr-2 size-4 animate-spin" />
									)}
									Continue to Payment
								</Button>
							</DialogFooter>
						</div>
					) : (
						<div className="space-y-4">
							<div className="rounded-lg border p-4 bg-muted/30 space-y-2">
								<div className="flex items-center gap-2 font-medium text-sm">
									<Smartphone className="size-4 text-primary" />
									Mobile Money Checkout (SonicPesa)
								</div>
								<p className="text-xs text-muted-foreground">
									Enter your M-Pesa, Tigo Pesa, Airtel Money, or Halopesa number to receive a USSD payment prompt.
								</p>
								<Input
									placeholder="e.g. 0712345678 or 255712345678"
									value={payerPhone}
									onChange={(e) => setPayerPhone(e.target.value)}
								/>
							</div>

							<DialogFooter className="flex-col sm:flex-row gap-2">
								<Button
									variant="outline"
									className="w-full sm:w-auto"
									disabled={initiatePayment.isPending || !payerPhone.trim()}
									onClick={() =>
										initiatePayment.mutate({
											orderId: createdOrderId,
											payerPhone: payerPhone.trim(),
										})
									}
								>
									{initiatePayment.isPending && (
										<Loader2 className="mr-2 size-4 animate-spin" />
									)}
									{paymentInitiated ? "Resend Prompt" : "Send Payment Prompt"}
								</Button>

								<Button
									className="w-full sm:w-auto"
									disabled={verifyPayment.isPending}
									onClick={() => verifyPayment.mutate({ orderId: createdOrderId })}
								>
									{verifyPayment.isPending ? (
										<Loader2 className="mr-2 size-4 animate-spin" />
									) : (
										<RefreshCw className="mr-2 size-4" />
									)}
									Verify Payment & Provision
								</Button>
							</DialogFooter>
						</div>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}

BuyDomainPage.getLayout = (page: ReactElement) => (
	<DashboardLayout>{page}</DashboardLayout>
);

