import { useState } from "react";
import { useRouter } from "next/router";
import {
	ArrowRight,
	CheckCircle2,
	Globe,
	Loader2,
	Lock,
	Search,
	ShieldCheck,
	Sparkles,
	XCircle,
} from "lucide-react";
import { formatCurrency } from "@paas/branding";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { api } from "@/utils/api";

const POPULAR_EXTS = [".co.tz", ".tz", ".com", ".io", ".net", ".org"];

export function LandingDomainSearchSection() {
	const router = useRouter();
	const [query, setQuery] = useState("");
	const [submittedQuery, setSubmittedQuery] = useState("");
	const [years, setYears] = useState(1);

	const searchQuery = api.domainReseller.searchDomain.useQuery(
		{ query: submittedQuery, years },
		{ enabled: submittedQuery.trim().length >= 2, retry: false },
	);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const cleaned = query.trim();
		if (cleaned.length < 2) return;
		setSubmittedQuery(cleaned);
	};

	const handleQuickExtension = (ext: string) => {
		const base = (query.trim() || "mybrand").split(".")[0] || "mybrand";
		const next = `${base}${ext}`;
		setQuery(next);
		setSubmittedQuery(next);
	};

	const handleContinueWithDomain = (
		domain: string,
		orderType: "register" | "transfer",
	) => {
		if (typeof window !== "undefined") {
			localStorage.setItem("hatdot_selected_domain", domain);
			localStorage.setItem("hatdot_selected_domain_type", orderType);
			localStorage.setItem("hatdot_selected_domain_years", String(years));
		}
		void router.push(
			`/signup?domain=${encodeURIComponent(domain)}&type=${orderType}&years=${years}`,
		);
	};

	return (
		<section id="domains" className="py-14 sm:py-20 border-t border-border/60 bg-background">
			<div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
				<div className="text-center max-w-3xl mx-auto mb-8 space-y-2.5">
					<span className="text-xs font-bold uppercase tracking-widest text-primary">
						Domain Registration
					</span>
					<h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-foreground">
						Find Your Perfect Domain Name
					</h2>
					<p className="text-muted-foreground text-base sm:text-lg leading-relaxed">
						Check instant availability across <span className="font-semibold text-foreground">.co.tz</span>,{" "}
						<span className="font-semibold text-foreground">.tz</span>,{" "}
						<span className="font-semibold text-foreground">.com</span>,{" "}
						<span className="font-semibold text-foreground">.io</span>, and more with transparent local pricing and full DNS management.
					</p>
				</div>

				<div className="rounded-2xl border border-border bg-card p-5 sm:p-8 shadow-sm space-y-6">
					<form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
						<div className="relative flex-1">
							<Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
							<Input
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder="Search domain or brand name (e.g. mycompany.co.tz or luxeenet.com)"
								className="pl-10 h-12 text-base"
							/>
						</div>
						<Select value={String(years)} onValueChange={(v) => setYears(Number(v))}>
							<SelectTrigger className="w-full sm:w-36 h-12">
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
						<Button
							type="submit"
							size="lg"
							className="h-12 px-7 font-semibold"
							disabled={searchQuery.isFetching || query.trim().length < 2}
						>
							{searchQuery.isFetching ? (
								<Loader2 className="mr-2 size-4 animate-spin" />
							) : (
								<Search className="mr-2 size-4" />
							)}
							Search Availability
						</Button>
					</form>

					<div className="flex flex-wrap items-center justify-between gap-3 text-xs">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-muted-foreground font-medium">Popular extensions:</span>
							{POPULAR_EXTS.map((ext) => (
								<button
									key={ext}
									type="button"
									onClick={() => handleQuickExtension(ext)}
									className="px-2.5 py-1 rounded-full border border-border bg-background hover:border-primary/50 hover:text-primary transition-colors font-medium"
								>
									{ext}
								</button>
							))}
						</div>
						<div className="flex items-center gap-4 text-muted-foreground">
							<span className="inline-flex items-center gap-1">
								<ShieldCheck className="size-3.5 text-primary" /> Free DNS Management
							</span>
							<span className="inline-flex items-center gap-1">
								<Lock className="size-3.5 text-primary" /> Transfer Lock
							</span>
						</div>
					</div>

					{/* Results */}
					{searchQuery.isError && (
						<div className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive flex items-center gap-2">
							<XCircle className="size-4 shrink-0" />
							{searchQuery.error.message}
						</div>
					)}

					{searchQuery.data && searchQuery.data.length > 0 && (
						<div className="divide-y divide-border rounded-xl border border-border bg-background/60">
							{searchQuery.data.map((item) => (
								<div
									key={item.domain}
									className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
								>
									<div className="flex items-center gap-3">
										{item.available ? (
											<CheckCircle2 className="size-5 text-emerald-500 shrink-0" />
										) : (
											<XCircle className="size-5 text-muted-foreground shrink-0" />
										)}
										<div>
											<div className="flex items-center gap-2 flex-wrap">
												<span className="font-semibold text-base text-foreground">
													{item.domain}
												</span>
												{item.available ? (
													<Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30">
														Available
													</Badge>
												) : (
													<Badge variant="secondary">Taken</Badge>
												)}
												{item.isPremium && (
													<Badge variant="outline" className="border-amber-500/40 text-amber-500">
														<Sparkles className="size-3 mr-1" />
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
												<div className="font-bold text-base text-foreground">
													{formatCurrency(item.retailAmount, item.currency)}
												</div>
												<div className="text-xs text-muted-foreground">
													{item.years} {item.years === 1 ? "year" : "years"}
												</div>
											</div>
										)}

										{item.available && item.retailAmount > 0 ? (
											<Button
												onClick={() => handleContinueWithDomain(item.domain, "register")}
											>
												Register Now
												<ArrowRight className="ml-1.5 size-4" />
											</Button>
										) : item.transferRetailAmount ? (
											<Button
												variant="outline"
												onClick={() => handleContinueWithDomain(item.domain, "transfer")}
											>
												Transfer Domain
												<ArrowRight className="ml-1.5 size-4" />
											</Button>
										) : (
											<Button variant="ghost" disabled>
												Unavailable
											</Button>
										)}
									</div>
								</div>
							))}
						</div>
					)}

					{!submittedQuery && (
						<div className="flex items-center justify-center gap-2 text-xs text-muted-foreground pt-1">
							<Globe className="size-3.5" />
							Enter a domain name above to view live availability and instant pricing.
						</div>
					)}
				</div>
			</div>
		</section>
	);
}

