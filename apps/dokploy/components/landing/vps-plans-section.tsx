import { useState } from "react";
import { useRouter } from "next/router";
import {
	ArrowRight,
	Check,
	Cpu,
	HardDrive,
	Network,
	Server,
	ShieldCheck,
} from "lucide-react";
import { formatCurrency } from "@paas/branding";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "@/utils/api";

type Cycle = "monthly" | "quarterly" | "annual";

export function LandingVpsPlansSection() {
	const router = useRouter();
	const [cycle, setCycle] = useState<Cycle>("monthly");
	const { data: vpsPlans, isLoading } = api.vps.listPlans.useQuery();

	const getCyclePrice = (plan: {
		monthlyPrice: string;
		quarterlyPrice?: string | null;
		annualPrice?: string | null;
	}) => {
		if (cycle === "quarterly" && plan.quarterlyPrice) {
			return { amount: Number(plan.quarterlyPrice), label: "/quarter" };
		}
		if (cycle === "annual" && plan.annualPrice) {
			return { amount: Number(plan.annualPrice), label: "/year" };
		}
		return { amount: Number(plan.monthlyPrice), label: "/month" };
	};

	const handleSelectVpsPlan = (plan: { id: string; slug: string }) => {
		if (typeof window !== "undefined") {
			localStorage.setItem("hatdot_selected_vps_plan", plan.id);
			localStorage.setItem("hatdot_selected_vps_slug", plan.slug);
			localStorage.setItem("hatdot_selected_vps_cycle", cycle);
		}
		void router.push(
			`/signup?vpsPlan=${encodeURIComponent(plan.slug)}&cycle=${cycle}`,
		);
	};

	return (
		<section id="vps" className="py-20 sm:py-28 border-t border-border/60">
			<div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
				<div className="text-center max-w-3xl mx-auto mb-12 space-y-4">
					<span className="text-xs font-bold uppercase tracking-widest text-primary">
						Dedicated Virtual Private Servers
					</span>
					<h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-foreground">
						High-Performance VPS Hosting
					</h2>
					<p className="text-muted-foreground text-base sm:text-lg leading-relaxed">
						Full root access, dedicated vCPU & NVMe SSD storage, public IPv4/IPv6, and instant mobile money checkout.
					</p>

					{/* Billing Cycle Toggle */}
					<div className="inline-flex items-center rounded-xl border border-border bg-muted/50 p-1 mt-2">
						{(
							[
								{ id: "monthly", label: "Monthly" },
								{ id: "quarterly", label: "Quarterly" },
								{ id: "annual", label: "Annual" },
							] as const
						).map((opt) => (
							<button
								key={opt.id}
								type="button"
								onClick={() => setCycle(opt.id)}
								className={cn(
									"px-4 py-1.5 rounded-lg text-xs font-semibold transition-all",
									cycle === opt.id
										? "bg-background text-foreground shadow-sm"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{opt.label}
							</button>
						))}
					</div>
				</div>

				{isLoading ? (
					<div className="grid grid-cols-1 md:grid-cols-3 gap-6">
						{[1, 2, 3].map((i) => (
							<div
								key={i}
								className="rounded-2xl border border-border bg-card p-7 h-80 animate-pulse"
							/>
						))}
					</div>
				) : !vpsPlans || vpsPlans.length === 0 ? (
					<div className="rounded-2xl border border-border bg-card p-10 text-center space-y-3 max-w-xl mx-auto">
						<Server className="size-10 text-primary mx-auto opacity-80" />
						<h3 className="text-lg font-bold text-foreground">
							Custom VPS Configurations Available
						</h3>
						<p className="text-sm text-muted-foreground">
							Create an account to view available server packages or request a custom dedicated VPS.
						</p>
						<Button onClick={() => void router.push("/signup")}>
							Get Started <ArrowRight className="ml-2 size-4" />
						</Button>
					</div>
				) : (
					<div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
						{vpsPlans.map((plan) => {
							const priceInfo = getCyclePrice(plan);
							const ramGb =
								plan.ramMb >= 1024
									? `${(plan.ramMb / 1024).toFixed(plan.ramMb % 1024 === 0 ? 0 : 1)} GB`
									: `${plan.ramMb} MB`;

							return (
								<div
									key={plan.id}
									className={cn(
										"rounded-2xl border bg-card p-7 flex flex-col justify-between transition-all",
										plan.isFeatured
											? "border-2 border-primary shadow-xl shadow-primary/10 relative"
											: "border-border shadow-sm hover:border-primary/40",
									)}
								>
									{plan.isFeatured && (
										<div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
											<span className="rounded-full bg-primary px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-primary-foreground">
												Popular VPS
											</span>
										</div>
									)}

									<div>
										<div className="flex items-center justify-between gap-2">
											<h3 className="text-lg font-bold text-foreground">{plan.name}</h3>
											{plan.availableLocations?.[0] && (
												<Badge variant="outline" className="text-[10px]">
													{plan.availableLocations[0]}
												</Badge>
											)}
										</div>
										<p className="text-xs text-muted-foreground mt-1 min-h-[2rem]">
											{plan.description || "Dedicated root-access virtual private server."}
										</p>

										<div className="mt-5 flex items-baseline gap-1">
											<span className="text-3xl font-extrabold text-foreground">
												{formatCurrency(priceInfo.amount, plan.currency)}
											</span>
											<span className="text-xs text-muted-foreground">
												{priceInfo.label}
											</span>
										</div>

										<ul className="mt-6 space-y-2.5 text-sm text-muted-foreground">
											<li className="flex items-center gap-2">
												<Cpu className="size-4 text-primary shrink-0" />
												<span>{plan.cpuCores} vCPU Cores</span>
											</li>
											<li className="flex items-center gap-2">
												<Server className="size-4 text-primary shrink-0" />
												<span>{ramGb} ECC RAM</span>
											</li>
											<li className="flex items-center gap-2">
												<HardDrive className="size-4 text-primary shrink-0" />
												<span>
													{plan.storageGb} GB {plan.storageType}
												</span>
											</li>
											<li className="flex items-center gap-2">
												<Network className="size-4 text-primary shrink-0" />
												<span>{plan.bandwidthGb} GB Bandwidth</span>
											</li>
											<li className="flex items-center gap-2">
												<ShieldCheck className="size-4 text-emerald-500 shrink-0" />
												<span>Full Root Access & IPv4/IPv6</span>
											</li>
											{plan.includedFeatures?.slice(0, 2).map((feat) => (
												<li key={feat} className="flex items-center gap-2">
													<Check className="size-4 text-emerald-500 shrink-0" />
													<span>{feat}</span>
												</li>
											))}
										</ul>
									</div>

									<Button
										variant={plan.isFeatured ? "default" : "outline"}
										className="w-full mt-6 font-semibold"
										onClick={() => handleSelectVpsPlan(plan)}
									>
										Choose {plan.name}
										<ArrowRight className="ml-2 size-4" />
									</Button>
								</div>
							);
						})}
					</div>
				)}
			</div>
		</section>
	);
}

