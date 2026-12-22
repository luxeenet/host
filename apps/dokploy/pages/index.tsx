import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import {
	ArrowRight,
	Check,
	CheckCircle,
	CreditCard,
	Globe,
	HardDrive,
	Lock,
	Menu,
	Server,
	Shield,
	ShieldCheck,
	Sparkles,
	X,
	Zap,
} from "lucide-react";
import type { GetServerSidePropsContext } from "next";
import { validateRequest } from "@dokploy/server/lib/auth";
import { brand, formatCurrency } from "@paas/branding";
import { api } from "@/utils/api";
import { Logo } from "@/components/shared/logo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@/components/ui/accordion";
import { ModeToggle } from "@/components/ui/modeToggle";
import { LandingDomainSearchSection } from "@/components/landing/domain-search-section";
import { LandingVpsPlansSection } from "@/components/landing/vps-plans-section";
import { cn } from "@/lib/utils";

export default function LandingPage() {
	const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

	const { data: dbPlans } = api.plan.list.useQuery();

	const handleChoosePlan = (plan: { id: string; slug: string }) => {
		if (typeof window !== "undefined") {
			localStorage.setItem("hatdot_selected_plan", plan.id);
			localStorage.setItem("hatdot_selected_plan_slug", plan.slug);
		}
	};

	const getResourceValue = (
		resources:
			| { resourceKey: string; value: number; unit?: string | null }[]
			| undefined,
		key: string,
	) => {
		if (!resources) return null;
		const r = resources.find((item) => item.resourceKey === key);
		if (!r) return null;
		return r.value === -1 ? "Unlimited" : `${r.value}${r.unit ? ` ${r.unit}` : ""}`;
	};

	return (
		<>
			<Head>
				<title>{brand.APP_NAME} — VPS Hosting, Domains &amp; Web Hosting</title>
				<meta
					name="description"
					content={`Reliable VPS servers, domain name registration (.co.tz, .tz, .com, .io), and web hosting packages with local mobile money and card payments on ${brand.APP_NAME}.`}
				/>
				<meta
					name="keywords"
					content="hatdot, hatdot cloud, vps hosting, domain registration, .co.tz domains, .tz domains, web hosting, tanzania hosting, luxeenet"
				/>
				<meta
					name="robots"
					content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1"
				/>
				<meta
					name="googlebot"
					content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1"
				/>
				<meta
					name="bingbot"
					content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1"
				/>
				<link rel="canonical" href="https://hatdot.cloud/" />

				{/* Open Graph / Facebook / LinkedIn */}
				<meta property="og:site_name" content={brand.APP_NAME} />
				<meta property="og:title" content={`${brand.APP_NAME} — VPS Hosting, Domains & Web Hosting`} />
				<meta
					property="og:description"
					content={`Register domains, order dedicated VPS servers with full root access, and choose reliable web hosting packages on ${brand.APP_NAME}.`}
				/>
				<meta property="og:type" content="website" />
				<meta property="og:url" content="https://hatdot.cloud/" />
				<meta property="og:image" content="https://hatdot.cloud/og.png" />
				<meta property="og:image:width" content="1200" />
				<meta property="og:image:height" content="630" />
				<meta property="og:locale" content="en_US" />

				{/* Twitter Card */}
				<meta name="twitter:card" content="summary_large_image" />
				<meta name="twitter:title" content={`${brand.APP_NAME} — VPS Hosting, Domains & Web Hosting`} />
				<meta
					name="twitter:description"
					content={`Register domains, order dedicated VPS servers with full root access, and choose reliable web hosting packages on ${brand.APP_NAME}.`}
				/>
				<meta name="twitter:image" content="https://hatdot.cloud/og.png" />

				{/* Schema.org Structured Data */}
				<script
					type="application/ld+json"
					dangerouslySetInnerHTML={{
						__html: JSON.stringify({
							"@context": "https://schema.org",
							"@graph": [
								{
									"@type": "Organization",
									"name": "HatDot",
									"url": "https://hatdot.cloud/",
									"logo": "https://hatdot.cloud/logo-icon.png",
									"email": brand.SUPPORT_EMAIL,
								},
								{
									"@type": "WebSite",
									"name": "HatDot",
									"alternateName": ["HatDot Cloud", "hatdot"],
									"url": "https://hatdot.cloud/",
								},
								{
									"@type": "SoftwareApplication",
									"name": "HatDot Cloud Platform",
									"applicationCategory": "BusinessApplication",
									"operatingSystem": "Web",
									"url": "https://hatdot.cloud/",
								},
							],
						}),
					}}
				/>
			</Head>

			<div className="min-h-screen bg-background text-foreground flex flex-col">
				{/* ─── TOP ANNOUNCEMENT BANNER ───────────────────────────────── */}
				<div className="bg-primary text-primary-foreground text-xs font-medium py-2 px-4 text-center">
					<span>
						Register <strong className="font-semibold">.co.tz</strong>, <strong className="font-semibold">.tz</strong>, and <strong className="font-semibold">.com</strong> domains or launch a dedicated VPS with Mobile Money &amp; Card checkout.{" "}
					</span>
					<a href="#domains" className="underline font-semibold ml-1 hover:opacity-90">
						Search Domains →
					</a>
				</div>

				{/* ─── NAVBAR ────────────────────────────────────────────────── */}
				<header className="sticky top-0 z-50 border-b border-border/60 bg-background/85 backdrop-blur-md">
					<div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
						<Link href="/" className="flex items-center gap-2.5">
							<Logo className="size-7" />
							<span className="font-bold text-lg tracking-tight">{brand.APP_NAME}</span>
						</Link>

						<nav className="hidden md:flex items-center gap-6 text-sm text-muted-foreground font-medium">
							<a href="#domains" className="hover:text-foreground transition-colors">Domains</a>
							<a href="#vps" className="hover:text-foreground transition-colors">VPS Hosting</a>
							<a href="#pricing" className="hover:text-foreground transition-colors">Web Hosting</a>
							<a href="#features" className="hover:text-foreground transition-colors">Why {brand.APP_NAME}</a>
							<a href="#faq" className="hover:text-foreground transition-colors">FAQ</a>
						</nav>

						<div className="hidden md:flex items-center gap-2.5">
							<ModeToggle />
							<Button variant="ghost" asChild>
								<Link href="/login">Sign In</Link>
							</Button>
							<Button asChild>
								<Link href="/signup">
									Get Started
									<ArrowRight className="size-4 ml-1.5" />
								</Link>
							</Button>
						</div>

						<div className="flex md:hidden items-center gap-2">
							<ModeToggle />
							<Button
								variant="ghost"
								size="icon"
								onClick={() => setMobileMenuOpen((v) => !v)}
								aria-label="Toggle Menu"
							>
								{mobileMenuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
							</Button>
						</div>
					</div>

					{mobileMenuOpen && (
						<div className="md:hidden border-t border-border bg-background px-4 py-4 space-y-3 text-sm">
							<a href="#domains" onClick={() => setMobileMenuOpen(false)} className="block py-1.5 font-medium">Domains</a>
							<a href="#vps" onClick={() => setMobileMenuOpen(false)} className="block py-1.5 font-medium">VPS Hosting</a>
							<a href="#pricing" onClick={() => setMobileMenuOpen(false)} className="block py-1.5 font-medium">Web Hosting</a>
							<a href="#features" onClick={() => setMobileMenuOpen(false)} className="block py-1.5 font-medium">Why {brand.APP_NAME}</a>
							<a href="#faq" onClick={() => setMobileMenuOpen(false)} className="block py-1.5 font-medium">FAQ</a>
							<div className="pt-2 flex flex-col gap-2">
								<Button variant="outline" asChild className="w-full">
									<Link href="/login">Sign In</Link>
								</Button>
								<Button asChild className="w-full">
									<Link href="/signup">Get Started</Link>
								</Button>
							</div>
						</div>
					)}
				</header>

				{/* ─── 1. HERO SECTION ───────────────────────────────────────── */}
				<section className="relative py-10 sm:py-14 overflow-hidden bg-gradient-to-b from-primary/[0.04] via-background to-background">
					<div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 text-center space-y-5">
						<Badge variant="outline" className="px-3.5 py-1 text-xs font-semibold border-primary/30 bg-primary/5 text-primary">
							<Sparkles className="size-3.5 mr-1.5" />
							VPS Servers • Domain Names • Web Hosting
						</Badge>

						<h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-foreground max-w-3xl mx-auto leading-[1.12]">
							Powerful VPS, Domains &amp; Web Hosting Built for Growth
						</h1>

						<p className="mx-auto max-w-2xl text-sm sm:text-base text-muted-foreground leading-relaxed">
							Find and register your domain name, launch dedicated Virtual Private Servers with full root access,
							and scale your online presence with transparent pricing and instant Mobile Money or Card checkout.
						</p>

						<div className="flex flex-wrap items-center justify-center gap-3 pt-1">
							<Button size="lg" asChild className="h-11 px-6 font-semibold shadow-md">
								<a href="#domains">
									<Globe className="size-4 mr-2" />
									Search Domains
								</a>
							</Button>
							<Button size="lg" variant="outline" asChild className="h-11 px-6 font-semibold">
								<a href="#vps">
									<Server className="size-4 mr-2" />
									Explore VPS Plans
								</a>
							</Button>
						</div>

						<div className="pt-2 flex flex-wrap items-center justify-center gap-5 text-xs text-muted-foreground">
							<span className="flex items-center gap-1.5">
								<CheckCircle className="size-4 text-emerald-500" /> Full Root VPS Access
							</span>
							<span className="flex items-center gap-1.5">
								<CheckCircle className="size-4 text-emerald-500" /> Free DNS &amp; Domain Lock
							</span>
							<span className="flex items-center gap-1.5">
								<CheckCircle className="size-4 text-emerald-500" /> M-Pesa, Tigo Pesa, Airtel &amp; Cards
							</span>
						</div>
					</div>
				</section>

				{/* ─── 1B. DOMAIN SEARCH & AVAILABILITY (UPPER PLACEMENT) ────── */}
				<LandingDomainSearchSection />

				{/* ─── 2. VPS HOSTING PLANS ──────────────────────────────────── */}
				<LandingVpsPlansSection />

				{/* ─── 3. WEB HOSTING PACKAGES ───────────────────────────────── */}
				<section id="pricing" className="py-12 sm:py-16 border-t border-border/60">
					<div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
						<div className="text-center max-w-3xl mx-auto mb-8 space-y-2">
							<span className="text-xs font-bold uppercase tracking-widest text-primary">
								Web Hosting Packages
							</span>
							<h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
								Simple, Transparent Hosting Plans
							</h2>
							<p className="text-muted-foreground text-sm sm:text-base leading-relaxed">
								Pick the web hosting package that fits your website or business, with clear pricing and zero hidden fees.
							</p>
						</div>

						<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
							{dbPlans && dbPlans.length > 0 ? (
								dbPlans.map((plan: any, index: number) => {
									const isFeatured = index === 1 || plan.slug === "developer" || plan.slug === "pro";
									const isFree = Number(plan.price) === 0;
									const domainQuota = getResourceValue(plan.resources, "domains") || "1";
									const ramQuota = getResourceValue(plan.resources, "ram") || "1 GB";
									const storageQuota = getResourceValue(plan.resources, "storage") || "10 GB";

									return (
										<div
											key={plan.id}
											className={cn(
												"rounded-2xl border bg-card p-6 flex flex-col justify-between shadow-sm relative",
												isFeatured ? "border-primary ring-1 ring-primary" : "border-border",
											)}
										>
											{isFeatured && (
												<Badge className="absolute -top-3 left-6 text-[10px] font-bold uppercase tracking-wider">
													Most Popular
												</Badge>
											)}
											<div className="space-y-4">
												<div className="flex items-center justify-between">
													<h3 className="font-bold text-lg text-foreground">{plan.name}</h3>
													<Badge variant="outline" className="text-xs">
														{isFree ? "Free" : plan.billingCycle === "yearly" ? "Annual" : "Monthly"}
													</Badge>
												</div>

												<div className="text-3xl font-extrabold text-foreground">
													{isFree ? (
														<>
															Free{" "}
															<span className="text-xs text-muted-foreground font-normal">
																forever
															</span>
														</>
													) : (
														<>
															{formatCurrency(Number(plan.price), plan.currency)}{" "}
															<span className="text-xs text-muted-foreground font-normal">
																/{plan.billingCycle === "yearly" ? "year" : "month"}
															</span>
														</>
													)}
												</div>

												<p className="text-xs text-muted-foreground min-h-[36px]">
													{plan.description ||
														"Reliable web hosting package with SSL and dedicated support."}
												</p>

												<Separator />

												<ul className="space-y-2 text-xs text-muted-foreground">
													<li className="flex items-center gap-2">
														<Check className="size-3.5 text-emerald-500 shrink-0" />
														<span>{domainQuota} Custom Domains</span>
													</li>
													<li className="flex items-center gap-2">
														<Check className="size-3.5 text-emerald-500 shrink-0" />
														<span>{ramQuota} Dedicated Memory</span>
													</li>
													<li className="flex items-center gap-2">
														<Check className="size-3.5 text-emerald-500 shrink-0" />
														<span>{storageQuota} NVMe SSD Storage</span>
													</li>
													<li className="flex items-center gap-2">
														<Check className="size-3.5 text-emerald-500 shrink-0" />
														<span>Free SSL Certificate &amp; DDoS Protection</span>
													</li>
												</ul>
											</div>

											<Button
												variant={isFeatured ? "default" : "outline"}
												asChild
												className={cn("w-full mt-6 font-semibold", isFeatured && "shadow-md")}
												onClick={() => handleChoosePlan(plan)}
											>
												<Link href={`/signup?plan=${encodeURIComponent(plan.id)}`}>
													{isFree ? "Get Started Free" : `Select ${plan.name} →`}
												</Link>
											</Button>
										</div>
									);
								})
							) : (
								<div className="col-span-full text-center py-8 text-sm text-muted-foreground">
									Create an account to view available web hosting packages.
								</div>
							)}
						</div>
					</div>
				</section>

				{/* ─── 4. WHY HATDOT FEATURES ────────────────────────────────── */}
				<section id="features" className="py-12 sm:py-16 border-t border-border/60 bg-muted/20">
					<div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
						<div className="text-center max-w-3xl mx-auto mb-8 space-y-2">
							<span className="text-xs font-bold uppercase tracking-widest text-primary">
								Why {brand.APP_NAME}
							</span>
							<h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
								Everything You Need to Get Online
							</h2>
							<p className="text-muted-foreground text-sm sm:text-base leading-relaxed">
								Built for businesses, creators, and teams looking for dependable VPS infrastructure, domains, and web hosting.
							</p>
						</div>

						<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
							{[
								{
									icon: Server,
									title: "Dedicated VPS Infrastructure",
									desc: "Full root SSH access, dedicated vCPU and NVMe SSD storage, and public IPv4/IPv6 addresses.",
								},
								{
									icon: Globe,
									title: "Instant Domain Search & DNS",
									desc: "Search and register .co.tz, .tz, .com, .net, .org, and .io domains with full DNS & nameserver control.",
								},
								{
									icon: ShieldCheck,
									title: "Enterprise Security & SSL",
									desc: "Automatic HTTPS certificates, domain transfer lock, and DDoS mitigation included.",
								},
								{
									icon: CreditCard,
									title: "Local & Global Payments",
									desc: "Pay seamlessly using Vodacom M-Pesa, Tigo Pesa, Airtel Money, Halopesa, or international cards.",
								},
								{
									icon: HardDrive,
									title: "High-Speed NVMe Storage",
									desc: "Fast enterprise NVMe SSD storage across all VPS tiers for responsive websites and workloads.",
								},
								{
									icon: Zap,
									title: "99.9% Uptime & 24/7 Support",
									desc: "Monitored infrastructure and responsive technical support whenever your business needs assistance.",
								},
							].map((item) => {
								const Icon = item.icon;
								return (
									<div
										key={item.title}
										className="rounded-2xl border border-border bg-card p-6 space-y-3 shadow-sm"
									>
										<div className="size-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
											<Icon className="size-5" />
										</div>
										<h3 className="font-bold text-base text-foreground">{item.title}</h3>
										<p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
											{item.desc}
										</p>
									</div>
								);
							})}
						</div>
					</div>
				</section>

				{/* ─── 5. FREQUENTLY ASKED QUESTIONS ─────────────────────────── */}
				<section id="faq" className="py-12 sm:py-16 border-t border-border/60">
					<div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
						<div className="text-center mb-8 space-y-2">
							<span className="text-xs font-bold uppercase tracking-widest text-primary">
								Got Questions?
							</span>
							<h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
								Frequently Asked Questions
							</h2>
							<p className="text-muted-foreground text-sm sm:text-base leading-relaxed">
								Answers to common questions about our VPS servers, domain registration, and web hosting plans.
							</p>
						</div>

						<Accordion type="single" collapsible className="w-full space-y-3">
							<AccordionItem value="item-1" className="border rounded-2xl px-5 bg-card">
								<AccordionTrigger className="text-left font-semibold text-base py-4 hover:no-underline">
									What services does {brand.APP_NAME} provide?
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground text-sm leading-relaxed pb-4">
									{brand.APP_NAME} provides Virtual Private Servers (VPS) with full root access, domain name registration and DNS management (.co.tz, .tz, .com, .net, .org, and more), and managed web hosting packages.
								</AccordionContent>
							</AccordionItem>

							<AccordionItem value="item-2" className="border rounded-2xl px-5 bg-card">
								<AccordionTrigger className="text-left font-semibold text-base py-4 hover:no-underline">
									Do I get full root access with my VPS?
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground text-sm leading-relaxed pb-4">
									Yes! Every VPS server includes a dedicated public IPv4 address, your chosen Linux operating system, and full root SSH access delivered securely in your dashboard.
								</AccordionContent>
							</AccordionItem>

							<AccordionItem value="item-3" className="border rounded-2xl px-5 bg-card">
								<AccordionTrigger className="text-left font-semibold text-base py-4 hover:no-underline">
									Can I register .co.tz and .tz domains?
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground text-sm leading-relaxed pb-4">
									Yes! You can search availability and register Tanzanian domains (.co.tz, .tz, .ac.tz, .or.tz) as well as international domains (.com, .net, .org, .io) directly from {brand.APP_NAME}.
								</AccordionContent>
							</AccordionItem>

							<AccordionItem value="item-4" className="border rounded-2xl px-5 bg-card">
								<AccordionTrigger className="text-left font-semibold text-base py-4 hover:no-underline">
									What payment methods do you accept?
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground text-sm leading-relaxed pb-4">
									We support local mobile money payments (Vodacom M-Pesa, Tigo Pesa, Airtel Money, Halopesa) as well as international credit and debit cards (Visa, Mastercard).
								</AccordionContent>
							</AccordionItem>

							<AccordionItem value="item-5" className="border rounded-2xl px-5 bg-card">
								<AccordionTrigger className="text-left font-semibold text-base py-4 hover:no-underline">
									Can I manage DNS records and nameservers?
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground text-sm leading-relaxed pb-4">
									Yes! Every domain registered on {brand.APP_NAME} includes free DNS record management (A, AAAA, CNAME, MX, TXT), custom nameservers, transfer lock, and renewal management.
								</AccordionContent>
							</AccordionItem>
						</Accordion>
					</div>
				</section>

				{/* ─── 6. FINAL CTA BANNER ─────────────────────────────────────── */}
				<section className="py-12 sm:py-16 border-t border-border/60 relative overflow-hidden bg-gradient-to-b from-card to-background">
					<div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 text-center space-y-4">
						<div className="inline-flex size-12 rounded-2xl bg-primary/10 text-primary items-center justify-center mx-auto shadow-inner">
							<Lock className="size-6" />
						</div>
						<h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
							Ready to Launch Your Domain or VPS?
						</h2>
						<p className="mx-auto max-w-2xl text-sm sm:text-base text-muted-foreground leading-relaxed">
							Create your {brand.APP_NAME} account in seconds and manage your domains, VPS servers, and web hosting from one unified dashboard.
						</p>
						<div className="pt-1 flex flex-col sm:flex-row items-center justify-center gap-3">
							<Button size="lg" asChild className="h-11 px-7 text-sm sm:text-base font-semibold shadow-xl">
								<Link href="/signup">
									Create Free Account <ArrowRight className="size-4 ml-1.5" />
								</Link>
							</Button>
							<Button size="lg" variant="outline" asChild className="h-11 px-7 text-sm sm:text-base font-medium">
								<Link href="/login">Sign in to Console</Link>
							</Button>
						</div>
					</div>
				</section>

				{/* ─── 7. FOOTER ──────────────────────────────────────────────── */}
				<footer className="border-t border-border bg-card/40 py-10 px-4 sm:px-6 lg:px-8 text-xs text-muted-foreground">
					<div className="mx-auto max-w-7xl grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-6 mb-8">
						<div className="col-span-2 space-y-3">
							<Link href="/" className="flex items-center gap-2">
								<Logo className="size-6" />
								<span className="font-bold text-foreground text-base">{brand.APP_NAME}</span>
							</Link>
							<p className="text-xs max-w-sm leading-relaxed text-muted-foreground">
								Reliable VPS hosting, domain registration, and web hosting infrastructure powered by {brand.COMPANY_NAME}.
							</p>
							<p className="text-[11px] text-muted-foreground">
								Support: <a href={`mailto:${brand.SUPPORT_EMAIL}`} className="hover:text-foreground underline">{brand.SUPPORT_EMAIL}</a>
							</p>
						</div>

						<div className="space-y-2.5">
							<p className="font-bold text-foreground text-xs uppercase tracking-wider">Services</p>
							<ul className="space-y-1.5">
								<li><a href="#domains" className="hover:text-foreground transition-colors">Domain Registration</a></li>
								<li><a href="#vps" className="hover:text-foreground transition-colors">VPS Hosting</a></li>
								<li><a href="#pricing" className="hover:text-foreground transition-colors">Web Hosting</a></li>
							</ul>
						</div>

						<div className="space-y-2.5">
							<p className="font-bold text-foreground text-xs uppercase tracking-wider">Platform</p>
							<ul className="space-y-1.5">
								<li><a href="#features" className="hover:text-foreground transition-colors">Why {brand.APP_NAME}</a></li>
								<li><a href="#faq" className="hover:text-foreground transition-colors">FAQ</a></li>
								<li><Link href="/signup" className="hover:text-foreground transition-colors">Get Started</Link></li>
							</ul>
						</div>

						<div className="space-y-2.5">
							<p className="font-bold text-foreground text-xs uppercase tracking-wider">Account</p>
							<ul className="space-y-1.5">
								<li><Link href="/login" className="hover:text-foreground transition-colors">Sign In</Link></li>
								<li><Link href="/signup" className="hover:text-foreground transition-colors">Create Account</Link></li>
								<li><Link href="/terms" className="hover:text-foreground transition-colors">Terms of Service</Link></li>
								<li><Link href="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link></li>
							</ul>
						</div>
					</div>

					<div className="mx-auto max-w-7xl pt-8 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-4">
						<p>© {new Date().getFullYear()} {brand.COMPANY_NAME}. All rights reserved.</p>
						<p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
							<span className="size-1.5 rounded-full bg-emerald-500" />
							All systems operational
						</p>
					</div>
				</footer>
			</div>
		</>
	);
}

export async function getServerSideProps(context: GetServerSidePropsContext) {
	try {
		const { user } = await validateRequest(context.req);
		if (user) {
			return {
				redirect: {
					permanent: false,
					destination: "/dashboard/home",
				},
			};
		}
	} catch {}

	return {
		props: {},
	};
}
