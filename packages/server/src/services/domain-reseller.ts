/**
 * HatDot Unified Domain Registrar Service
 *
 * Provider-independent domain registration, renewal, transfer, pricing,
 * payment verification, idempotent fulfillment, and background synchronization
 * across Spaceship and Reseller.co.tz.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { brand } from "@paas/branding";
import { db } from "../db";
import {
	customerDomains,
	domainAuditLogs,
	domainContacts,
	domainOrders,
	domainPricingRules,
} from "../db/schema/domain-reseller";
import { user as userTable } from "../db/schema/user";
import { decryptValue, encryptValue } from "../lib/encryption";
import { sendEmail } from "../verification/send-verification-email";
import { SonicPesaService } from "./sonicpesa";
import {
	DomainProviderResolver,
	extractDomainTld,
} from "./domain-providers/resolver";
import type {
	DomainRegistrarId,
	RegistrarContactInput,
} from "./domain-providers/types";
import {
	checkDomainsAvailability,
	createSpaceshipContact,
	getDomainPricing,
	getSpaceshipDomainInfo,
} from "./spaceship-client";

const POPULAR_SEARCH_TLDS = [
	"co.tz",
	"tz",
	"com",
	"io",
	"net",
	"org",
	"co",
	"dev",
	"app",
	"xyz",
];

const DEFAULT_PRICING_RULE = {
	tld: "*",
	provider: "spaceship" as DomainRegistrarId,
	markupPercent: 20,
	fixedMarkupUsd: 2.0,
	usdToTzsRate: 2700,
	currency: "TZS",
	isEnabled: true,
};

export interface DomainSearchResultItem {
	domain: string;
	tld: string;
	available: boolean;
	result: string;
	isPremium: boolean;
	retailAmount: number;
	currency: string;
	renewRetailAmount: number | null;
	transferRetailAmount: number | null;
	years: number;
}

export function normalizeDomainName(input: string): string {
	return input
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "")
		.replace(/\.+$/, "");
}

export function extractTld(domainName: string): string {
	return extractDomainTld(domainName);
}

/**
 * Formats phone numbers to Spaceship's strict `^\+\d{1,3}\.\d{4,}$` pattern.
 */
export function normalizeSpaceshipPhone(
	rawPhone: string,
	defaultCountryCode = "255",
): string {
	const trimmed = rawPhone.trim();
	const dotMatch = /^\+(\d{1,3})\.(\d{4,})$/.exec(trimmed);
	if (dotMatch) {
		return `+${dotMatch[1]}.${dotMatch[2]}`;
	}

	const digitsOnly = trimmed.replace(/\D/g, "");
	if (digitsOnly.length < 7) {
		throw new Error("Phone number is too short for domain WHOIS contact.");
	}

	if (trimmed.startsWith("+")) {
		for (const cc of ["255", "254", "256", "250", "44", "1"]) {
			if (digitsOnly.startsWith(cc) && digitsOnly.length - cc.length >= 4) {
				return `+${cc}.${digitsOnly.slice(cc.length)}`;
			}
		}
		const cc = digitsOnly.slice(0, 3);
		const rest = digitsOnly.slice(3);
		if (rest.length < 4) {
			throw new Error("Phone number must include at least 4 subscriber digits.");
		}
		return `+${cc}.${rest}`;
	}

	const local = digitsOnly.startsWith("0") ? digitsOnly.slice(1) : digitsOnly;
	if (local.length < 4) {
		throw new Error("Phone number must include at least 4 subscriber digits.");
	}
	return `+${defaultCountryCode}.${local}`;
}

export function computeRetailDomainPrice(params: {
	wholesaleUsd?: number;
	wholesaleAmount?: number;
	wholesaleCurrency?: "USD" | "TZS";
	markupPercent: number;
	fixedMarkupUsd: number;
	usdToTzsRate: number;
	currency?: string;
}): {
	retailAmount: number;
	retailUsd: number;
	currency: string;
} {
	const targetCurrency = (params.currency || "TZS").toUpperCase();
	const sourceCurrency = params.wholesaleCurrency || "USD";
	const rawWholesale = Math.max(
		0,
		Number(params.wholesaleAmount ?? params.wholesaleUsd) || 0,
	);
	const rate = Math.max(1, params.usdToTzsRate || 2700);
	const markupMultiplier = 1 + Math.max(0, params.markupPercent) / 100;

	if (sourceCurrency === "TZS") {
		const fixedTzs = Math.max(0, params.fixedMarkupUsd) * rate;
		const retailTzsRaw = rawWholesale * markupMultiplier + fixedTzs;
		if (targetCurrency === "USD") {
			const usd = Math.ceil((retailTzsRaw / rate) * 100) / 100;
			return { retailAmount: usd, retailUsd: usd, currency: "USD" };
		}
		const roundedTzs = Math.ceil(retailTzsRaw / 100) * 100;
		return {
			retailAmount: roundedTzs,
			retailUsd: Math.ceil((roundedTzs / rate) * 100) / 100,
			currency: targetCurrency,
		};
	}

	const retailUsd =
		rawWholesale * markupMultiplier + Math.max(0, params.fixedMarkupUsd);

	if (targetCurrency === "USD") {
		return {
			retailAmount: Math.ceil(retailUsd * 100) / 100,
			retailUsd: Math.ceil(retailUsd * 100) / 100,
			currency: "USD",
		};
	}

	const rawTzs = retailUsd * rate;
	const roundedTzs = Math.ceil(rawTzs / 100) * 100;
	return {
		retailAmount: roundedTzs,
		retailUsd: Math.ceil(retailUsd * 100) / 100,
		currency: targetCurrency,
	};
}

export async function getEffectivePricingRule(tld: string) {
	const cleanTld = tld.trim().toLowerCase().replace(/^\.+/, "");
	const specific = cleanTld
		? await db.query.domainPricingRules.findFirst({
				where: eq(domainPricingRules.tld, cleanTld),
			})
		: null;

	const fallback =
		specific ??
		(await db.query.domainPricingRules.findFirst({
			where: eq(domainPricingRules.tld, "*"),
		}));

	if (!fallback) {
		return DEFAULT_PRICING_RULE;
	}

	return {
		tld: fallback.tld,
		provider: (fallback.provider as DomainRegistrarId) || "spaceship",
		markupPercent: Number(fallback.markupPercent),
		fixedMarkupUsd: Number(fallback.fixedMarkupUsd),
		usdToTzsRate: Number(fallback.usdToTzsRate),
		currency: fallback.currency || "TZS",
		isEnabled: fallback.isEnabled,
	};
}

export async function writeDomainAuditLog(params: {
	actorId?: string | null;
	actorEmail?: string | null;
	organizationId?: string | null;
	domainName?: string | null;
	orderId?: string | null;
	action: string;
	outcome?: "success" | "failure";
	summary: string;
	metadata?: Record<string, unknown>;
}) {
	try {
		await db.insert(domainAuditLogs).values({
			id: nanoid(),
			actorId: params.actorId ?? null,
			actorEmail: params.actorEmail ?? null,
			organizationId: params.organizationId ?? null,
			domainName: params.domainName ?? null,
			orderId: params.orderId ?? null,
			action: params.action,
			outcome: params.outcome ?? "success",
			summary: params.summary,
			metadata: params.metadata ?? null,
		});
	} catch (err) {
		console.error("[domain-audit] Failed to write audit log:", err);
	}
}

export async function searchDomainAvailabilityAndPrice(
	rawQuery: string,
	years = 1,
): Promise<DomainSearchResultItem[]> {
	const normalized = normalizeDomainName(rawQuery);
	if (!normalized || normalized.length < 2) {
		throw new Error("Please enter a valid domain name or keyword.");
	}

	const hasDot = normalized.includes(".");
	const baseLabel = hasDot ? normalized.split(".")[0] || normalized : normalized;
	const cleanLabel = baseLabel.replace(/[^a-z0-9-]/g, "");
	if (!cleanLabel) {
		throw new Error("Domain name contains invalid characters.");
	}

	const candidates = new Set<string>();
	if (hasDot) {
		candidates.add(normalized);
	}
	for (const tld of POPULAR_SEARCH_TLDS) {
		candidates.add(`${cleanLabel}.${tld}`);
	}

	const domainList = Array.from(candidates).slice(0, 10);

	// Group candidates by resolved provider so Spaceship can batch-check its TLDs
	// while Reseller.co.tz checks .tz / routed TLDs directly.
	const providerAssignments = await Promise.all(
		domainList.map(async (domain) => {
			const { provider, tld } =
				await DomainProviderResolver.resolveProviderForDomain(domain);
			return { domain, provider, tld };
		}),
	);

	const spaceshipBatchDomains = providerAssignments
		.filter((a) => a.provider.id === "spaceship")
		.map((a) => a.domain);

	const spaceshipAvailMap = new Map<string, string>();
	if (spaceshipBatchDomains.length > 0) {
		try {
			const batch = await checkDomainsAvailability(spaceshipBatchDomains);
			for (const item of batch.domains ?? []) {
				spaceshipAvailMap.set(item.domain, item.result);
			}
		} catch {
			// Handled per-domain below if Spaceship is not configured yet
		}
	}

	const results = await Promise.all(
		providerAssignments.map(
			async ({ domain, provider, tld }): Promise<DomainSearchResultItem> => {
				const rule = await getEffectivePricingRule(tld);
				if (!rule.isEnabled) {
					return {
						domain,
						tld,
						available: false,
						result: "disabled",
						isPremium: false,
						retailAmount: 0,
						currency: rule.currency,
						renewRetailAmount: null,
						transferRetailAmount: null,
						years,
					};
				}

				if (provider.id === "spaceship") {
					const availResult = spaceshipAvailMap.get(domain) ?? "unexpectedError";
					let retailAmount = 0;
					let renewRetailAmount: number | null = null;
					let transferRetailAmount: number | null = null;
					let isPremium = false;

					if (availResult === "available" || domain === normalized || availResult === "taken") {
						try {
							const quote = await provider.checkAvailabilityAndQuote(domain, years);
							isPremium = quote.isPremium;
							if (quote.registerPrice !== null) {
								retailAmount = computeRetailDomainPrice({
									wholesaleAmount: quote.registerPrice,
									wholesaleCurrency: "USD",
									...rule,
								}).retailAmount;
							}
							if (quote.renewPrice !== null) {
								renewRetailAmount = computeRetailDomainPrice({
									wholesaleAmount: quote.renewPrice,
									wholesaleCurrency: "USD",
									...rule,
								}).retailAmount;
							}
							if (quote.transferPrice !== null) {
								transferRetailAmount = computeRetailDomainPrice({
									wholesaleAmount: quote.transferPrice,
									wholesaleCurrency: "USD",
									...rule,
								}).retailAmount;
							}
						} catch {
							// Pricing lookup optional
						}
					}

					return {
						domain,
						tld,
						available: availResult === "available",
						result: availResult,
						isPremium,
						retailAmount,
						currency: rule.currency,
						renewRetailAmount,
						transferRetailAmount,
						years,
					};
				}

				// Reseller.co.tz or other registrar
				try {
					const quote = await provider.checkAvailabilityAndQuote(domain, years);
					const retailAmount =
						quote.registerPrice !== null
							? computeRetailDomainPrice({
									wholesaleAmount: quote.registerPrice,
									wholesaleCurrency: quote.wholesaleCurrency,
									...rule,
								}).retailAmount
							: 0;
					const renewRetailAmount =
						quote.renewPrice !== null
							? computeRetailDomainPrice({
									wholesaleAmount: quote.renewPrice,
									wholesaleCurrency: quote.wholesaleCurrency,
									...rule,
								}).retailAmount
							: null;
					const transferRetailAmount =
						quote.transferPrice !== null
							? computeRetailDomainPrice({
									wholesaleAmount: quote.transferPrice,
									wholesaleCurrency: quote.wholesaleCurrency,
									...rule,
								}).retailAmount
							: null;

					return {
						domain: quote.domain,
						tld,
						available: quote.available,
						result: quote.resultCode,
						isPremium: quote.isPremium,
						retailAmount,
						currency: rule.currency,
						renewRetailAmount,
						transferRetailAmount,
						years,
					};
				} catch {
					return {
						domain,
						tld,
						available: false,
						result: "unavailable",
						isPremium: false,
						retailAmount: 0,
						currency: rule.currency,
						renewRetailAmount: null,
						transferRetailAmount: null,
						years,
					};
				}
			},
		),
	);

	return results.sort((a, b) => {
		if (a.domain === normalized) return -1;
		if (b.domain === normalized) return 1;
		if (a.available !== b.available) return a.available ? -1 : 1;
		return 0;
	});
}

export async function createAndSyncDomainContact(params: {
	organizationId: string;
	userId: string;
	firstName: string;
	lastName: string;
	organizationName?: string;
	email: string;
	address1: string;
	address2?: string;
	city: string;
	country: string;
	stateProvince?: string;
	postalCode?: string;
	phone: string;
}) {
	const formattedPhone = normalizeSpaceshipPhone(params.phone);
	const countryCode = params.country.trim().toUpperCase();
	if (countryCode.length !== 2) {
		throw new Error("Country must be a 2-letter ISO code (e.g. TZ, US, KE).");
	}

	// Best-effort sync to Spaceship contact directory (Reseller.co.tz accepts inline contacts on register/transfer)
	let spaceshipContactId: string | null = null;
	try {
		const res = await createSpaceshipContact({
			firstName: params.firstName.trim(),
			lastName: params.lastName.trim(),
			organization: params.organizationName?.trim() || undefined,
			email: params.email.trim(),
			address1: params.address1.trim(),
			address2: params.address2?.trim() || undefined,
			city: params.city.trim(),
			country: countryCode,
			stateProvince: params.stateProvince?.trim() || undefined,
			postalCode: params.postalCode?.trim() || undefined,
			phone: formattedPhone,
		});
		spaceshipContactId = res.contactId;
	} catch {
		// Still save local WHOIS contact so Reseller.co.tz customers are never blocked if Spaceship is disabled
	}

	const [created] = await db
		.insert(domainContacts)
		.values({
			id: nanoid(),
			organizationId: params.organizationId,
			userId: params.userId,
			spaceshipContactId,
			firstName: params.firstName.trim(),
			lastName: params.lastName.trim(),
			organizationName: params.organizationName?.trim() || null,
			email: params.email.trim(),
			address1: params.address1.trim(),
			address2: params.address2?.trim() || null,
			city: params.city.trim(),
			country: countryCode,
			stateProvince: params.stateProvince?.trim() || null,
			postalCode: params.postalCode?.trim() || null,
			phone: formattedPhone,
		})
		.returning();

	return created!;
}

export async function createDomainOrder(params: {
	organizationId: string;
	userId: string;
	actorEmail?: string | null;
	contactId?: string;
	domainName: string;
	orderType: "register" | "renew" | "transfer";
	years: number;
	autoRenew: boolean;
	privacyHigh: boolean;
	authCode?: string;
}) {
	const domainName = normalizeDomainName(params.domainName);
	const years = Math.min(10, Math.max(1, Math.floor(params.years || 1)));
	const tld = extractTld(domainName);
	if (!tld) {
		throw new Error("Invalid domain name.");
	}

	const rule = await getEffectivePricingRule(tld);
	if (!rule.isEnabled) {
		throw new Error(`.${tld} domain orders are currently disabled.`);
	}

	// Never silently switch providers on renewal of an existing domain!
	let provider = (await DomainProviderResolver.resolveProviderForDomain(domainName)).provider;
	if (params.orderType === "renew") {
		const existingDomain = await db.query.customerDomains.findFirst({
			where: and(
				eq(customerDomains.domainName, domainName),
				eq(customerDomains.organizationId, params.organizationId),
			),
		});
		if (!existingDomain) {
			throw new Error("Domain not found in your organization for renewal.");
		}
		provider = DomainProviderResolver.getProviderById(existingDomain.provider);
	}

	if (params.orderType !== "renew") {
		if (!params.contactId) {
			throw new Error("A WHOIS contact profile is required.");
		}
		const contact = await db.query.domainContacts.findFirst({
			where: and(
				eq(domainContacts.id, params.contactId),
				eq(domainContacts.organizationId, params.organizationId),
			),
		});
		if (!contact) {
			throw new Error("WHOIS contact profile not found for your organization.");
		}
	}

	// Always compute price server-side from live registrar quote
	const quote = await provider.checkAvailabilityAndQuote(domainName, years);
	if (params.orderType === "register" && !quote.available) {
		throw new Error(
			`${domainName} is not available for registration (${quote.resultCode}).`,
		);
	}

	const wholesaleAmount =
		params.orderType === "renew"
			? quote.renewPrice !== null
				? quote.renewPrice * years
				: null
			: params.orderType === "transfer"
				? quote.transferPrice
				: quote.registerPrice;

	if (wholesaleAmount === null || wholesaleAmount <= 0) {
		throw new Error(
			`Pricing is unavailable for ${domainName} (${params.orderType}, ${years} yr).`,
		);
	}

	const { retailAmount, retailUsd, currency } = computeRetailDomainPrice({
		wholesaleAmount,
		wholesaleCurrency: quote.wholesaleCurrency,
		markupPercent: rule.markupPercent,
		fixedMarkupUsd: rule.fixedMarkupUsd,
		usdToTzsRate: rule.usdToTzsRate,
		currency: rule.currency,
	});

	const wholesaleUsdApprox =
		quote.wholesaleCurrency === "USD"
			? wholesaleAmount
			: wholesaleAmount / Math.max(1, rule.usdToTzsRate);

	const orderNumber = `DOM-${Date.now().toString(36).toUpperCase()}-${nanoid(5).toUpperCase()}`;
	const encryptedAuthCode =
		params.orderType === "transfer" && params.authCode?.trim()
			? encryptValue(params.authCode.trim())
			: null;

	const [order] = await db
		.insert(domainOrders)
		.values({
			id: nanoid(),
			orderNumber,
			organizationId: params.organizationId,
			userId: params.userId,
			contactId: params.contactId ?? null,
			domainName,
			orderType: params.orderType,
			provider: provider.id,
			years,
			autoRenew: params.autoRenew,
			privacyHigh: params.privacyHigh,
			encryptedAuthCode,
			status: "pending_payment",
			wholesaleAmountUsd: wholesaleUsdApprox.toFixed(2),
			wholesaleAmount: wholesaleAmount.toFixed(2),
			wholesaleCurrency: quote.wholesaleCurrency,
			retailAmount: retailAmount.toFixed(2),
			currency,
			idempotencyKey: `dom_${nanoid(16)}`,
		})
		.returning();

	await writeDomainAuditLog({
		actorId: params.userId,
		actorEmail: params.actorEmail,
		organizationId: params.organizationId,
		domainName,
		orderId: order!.id,
		action: `domain_order.${params.orderType}_created`,
		summary: `Created ${params.orderType} order ${orderNumber} for ${domainName} (${years} yr) at ${currency} ${retailAmount}`,
		metadata: { provider: provider.id, retailUsd },
	});

	return sanitizeOrderForCustomer(order!);
}

export function sanitizeOrderForCustomer<
	T extends {
		wholesaleAmountUsd?: unknown;
		wholesaleAmount?: unknown;
		wholesaleCurrency?: unknown;
		encryptedAuthCode?: unknown;
		provider?: unknown;
		[key: string]: unknown;
	},
>(
	order: T,
): Omit<
	T,
	| "wholesaleAmountUsd"
	| "wholesaleAmount"
	| "wholesaleCurrency"
	| "encryptedAuthCode"
	| "provider"
> {
	const {
		wholesaleAmountUsd: _wUsd,
		wholesaleAmount: _wAmt,
		wholesaleCurrency: _wCur,
		encryptedAuthCode: _a,
		provider: _p,
		...safe
	} = order;
	return safe;
}

export async function initiateDomainOrderPayment(params: {
	orderId: string;
	organizationId: string;
	userId: string;
	payerPhone: string;
	buyerName: string;
	buyerEmail: string;
}) {
	const order = await db.query.domainOrders.findFirst({
		where: and(
			eq(domainOrders.id, params.orderId),
			eq(domainOrders.organizationId, params.organizationId),
		),
	});
	if (!order) {
		throw new Error("Domain order not found.");
	}
	if (["active", "registering", "paid"].includes(order.status)) {
		throw new Error("This domain order has already been paid.");
	}

	const amount = Math.round(Number(order.retailAmount));
	const reference = `HD-DOM-${order.orderNumber}-${Date.now().toString(36).toUpperCase()}`;

	const gatewayRes = await SonicPesaService.createOrder({
		amount,
		currency: order.currency,
		buyerPhone: params.payerPhone,
		buyerName: params.buyerName,
		buyerEmail: params.buyerEmail,
		metadata: {
			orderId: order.id,
			orderNumber: order.orderNumber,
			domainName: order.domainName,
			reference,
		},
	});

	if (gatewayRes.status === "error") {
		throw new Error(gatewayRes.message || "Failed to initiate SonicPesa payment.");
	}

	const paymentReference = gatewayRes.orderId || gatewayRes.reference || reference;

	await db
		.update(domainOrders)
		.set({
			status: "payment_processing",
			paymentProvider: "sonicpesa",
			paymentReference,
			payerPhone: params.payerPhone,
			updatedAt: new Date(),
		})
		.where(eq(domainOrders.id, order.id));

	return {
		orderId: order.id,
		orderNumber: order.orderNumber,
		paymentReference,
		amount,
		currency: order.currency,
		status: "payment_processing" as const,
	};
}

export async function verifyAndFulfillDomainOrderPayment(params: {
	orderId: string;
	organizationId: string;
	actorEmail?: string | null;
}) {
	const order = await db.query.domainOrders.findFirst({
		where: and(
			eq(domainOrders.id, params.orderId),
			eq(domainOrders.organizationId, params.organizationId),
		),
	});
	if (!order) {
		throw new Error("Domain order not found.");
	}
	if (order.status === "active" || order.status === "registering") {
		return {
			paid: true,
			status: order.status,
			order: sanitizeOrderForCustomer(order),
		};
	}
	if (!order.paymentReference) {
		return {
			paid: false,
			status: order.status,
			order: sanitizeOrderForCustomer(order),
		};
	}

	const check = await SonicPesaService.checkOrderStatus(order.paymentReference);
	const normalizedStatus = (check.paymentStatus || "").toUpperCase();

	if (normalizedStatus === "SUCCESS" || normalizedStatus === "COMPLETED") {
		const fulfilled = await fulfillDomainOrderOnPayment({
			orderId: order.id,
			providerTransactionId: check.transid || check.reference || order.paymentReference,
			actorEmail: params.actorEmail,
		});
		return {
			paid: true,
			status: fulfilled.status,
			order: sanitizeOrderForCustomer(fulfilled),
		};
	}

	if (normalizedStatus === "FAILED" || normalizedStatus === "CANCELLED") {
		await db
			.update(domainOrders)
			.set({
				status: "failed",
				failureReason: `Payment ${normalizedStatus.toLowerCase()}`,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, order.id));
	}

	return {
		paid: false,
		status: order.status,
		gatewayStatus: normalizedStatus,
		order: sanitizeOrderForCustomer(order),
	};
}

async function upsertCustomerDomainFromProvider(params: {
	domainName: string;
	providerId: DomainRegistrarId;
	organizationId: string;
	userId: string;
	orderId: string;
	providerDomainId?: string | null;
	statusOverride?: "registering" | "active" | "transferring";
}) {
	const provider = DomainProviderResolver.getProviderById(params.providerId);
	let info: Awaited<ReturnType<typeof provider.getDomainInfo>> | null = null;
	try {
		info = await provider.getDomainInfo(params.domainName);
	} catch {
		// Domain may still be provisioning asynchronously
	}

	const existing = await db.query.customerDomains.findFirst({
		where: eq(customerDomains.domainName, params.domainName),
	});

	const status = params.statusOverride ?? (info ? info.status : "registering");

	const values = {
		organizationId: params.organizationId,
		userId: params.userId,
		orderId: params.orderId || existing?.orderId || null,
		domainName: params.domainName,
		unicodeName: info?.unicodeName ?? existing?.unicodeName ?? null,
		provider: existing?.provider ?? params.providerId,
		providerDomainId:
			info?.providerDomainId ??
			params.providerDomainId ??
			existing?.providerDomainId ??
			null,
		status,
		autoRenew: info?.autoRenew ?? existing?.autoRenew ?? false,
		privacyLevel: info ? (info.privacyEnabled ? "high" : "public") : existing?.privacyLevel ?? "high",
		transferLocked: info?.transferLocked ?? existing?.transferLocked ?? true,
		nameserverProvider: info?.nameserverProvider ?? existing?.nameserverProvider ?? "basic",
		nameservers: info?.nameservers ?? existing?.nameservers ?? [],
		registrationDate: info?.registrationDate ?? existing?.registrationDate ?? null,
		expirationDate: info?.expirationDate ?? existing?.expirationDate ?? null,
		lastSyncedAt: new Date(),
		updatedAt: new Date(),
	};

	if (existing) {
		await db
			.update(customerDomains)
			.set(values)
			.where(eq(customerDomains.id, existing.id));
		return;
	}

	await db.insert(customerDomains).values({
		id: nanoid(),
		...values,
	});
}

/**
 * Idempotent fulfillment called after server-side payment verification
 * (SonicPesa webhook or verified polling) or Admin retry.
 * Uses an atomic DB claim to prevent duplicate registrations from concurrent webhooks.
 */
export async function fulfillDomainOrderOnPayment(params: {
	orderId: string;
	providerTransactionId?: string | null;
	actorEmail?: string | null;
}) {
	const existing = await db.query.domainOrders.findFirst({
		where: eq(domainOrders.id, params.orderId),
	});
	if (!existing) {
		throw new Error("Domain order not found.");
	}

	if (existing.status === "active" || existing.status === "registering") {
		return existing;
	}

	const [claimed] = await db
		.update(domainOrders)
		.set({
			status: "paid",
			paidAt: existing.paidAt ?? new Date(),
			providerTransactionId:
				params.providerTransactionId ?? existing.providerTransactionId,
			failureReason: null,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(domainOrders.id, existing.id),
				inArray(domainOrders.status, [
					"pending_payment",
					"payment_processing",
					"paid",
					"failed",
				]),
			),
		)
		.returning();

	if (!claimed) {
		return existing;
	}

	const provider = DomainProviderResolver.getProviderById(claimed.provider);

	try {
		let contactInput: RegistrarContactInput = {
			firstName: "Domain",
			lastName: "Admin",
			email: params.actorEmail || "domains@hatdot.com",
			address1: "Dar es Salaam",
			city: "Dar es Salaam",
			country: "TZ",
			phone: "+255.700000000",
		};

		if (claimed.contactId) {
			const contact = await db.query.domainContacts.findFirst({
				where: eq(domainContacts.id, claimed.contactId),
			});
			if (contact) {
				contactInput = {
					firstName: contact.firstName,
					lastName: contact.lastName,
					organizationName: contact.organizationName,
					email: contact.email,
					address1: contact.address1,
					address2: contact.address2,
					city: contact.city,
					country: contact.country,
					stateProvince: contact.stateProvince,
					postalCode: contact.postalCode,
					phone: contact.phone,
					spaceshipContactId: contact.spaceshipContactId,
				};
			}
		} else if (claimed.orderType !== "renew") {
			throw new Error("Missing WHOIS contact for domain order.");
		}

		await db
			.update(domainOrders)
			.set({ status: "registering", updatedAt: new Date() })
			.where(eq(domainOrders.id, claimed.id));

		const opResult =
			claimed.orderType === "register"
				? await provider.registerDomain({
						domainName: claimed.domainName,
						years: claimed.years,
						autoRenew: claimed.autoRenew,
						privacyHigh: claimed.privacyHigh,
						contact: contactInput,
						idempotencyKey: claimed.idempotencyKey,
					})
				: claimed.orderType === "renew"
					? await provider.renewDomain({
							domainName: claimed.domainName,
							years: claimed.years,
							idempotencyKey: claimed.idempotencyKey,
						})
					: await provider.transferDomain({
							domainName: claimed.domainName,
							authCode: claimed.encryptedAuthCode
								? decryptValue(claimed.encryptedAuthCode)
								: "",
							autoRenew: claimed.autoRenew,
							privacyHigh: claimed.privacyHigh,
							contact: contactInput,
							idempotencyKey: claimed.idempotencyKey,
						});

		if (opResult.status === "failed") {
			const [failedOrder] = await db
				.update(domainOrders)
				.set({
					status: "failed",
					failureReason: opResult.failureReason || "Registrar operation failed.",
					spaceshipAsyncOperationId: opResult.asyncOperationId ?? null,
					updatedAt: new Date(),
				})
				.where(eq(domainOrders.id, claimed.id))
				.returning();

			await writeDomainAuditLog({
				actorId: claimed.userId,
				actorEmail: params.actorEmail,
				organizationId: claimed.organizationId,
				domainName: claimed.domainName,
				orderId: claimed.id,
				action: `domain_order.${claimed.orderType}_failed`,
				outcome: "failure",
				summary: `Fulfillment failed for ${claimed.domainName}: ${opResult.failureReason}`,
				metadata: { provider: provider.id },
			});
			return failedOrder!;
		}

		const finalStatus = opResult.status === "active" ? "active" : "registering";

		await upsertCustomerDomainFromProvider({
			domainName: claimed.domainName,
			providerId: provider.id,
			organizationId: claimed.organizationId,
			userId: claimed.userId,
			orderId: claimed.id,
			providerDomainId: opResult.providerDomainId,
			statusOverride:
				finalStatus === "active"
					? "active"
					: claimed.orderType === "transfer"
						? "transferring"
						: "registering",
		});

		const [updatedOrder] = await db
			.update(domainOrders)
			.set({
				status: finalStatus,
				providerOrderId: opResult.providerDomainId ?? null,
				spaceshipAsyncOperationId: opResult.asyncOperationId ?? null,
				completedAt: finalStatus === "active" ? new Date() : null,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, claimed.id))
			.returning();

		await writeDomainAuditLog({
			actorId: claimed.userId,
			actorEmail: params.actorEmail,
			organizationId: claimed.organizationId,
			domainName: claimed.domainName,
			orderId: claimed.id,
			action: `domain_order.${claimed.orderType}_${finalStatus}`,
			summary: `Order ${claimed.orderNumber} for ${claimed.domainName} transitioned to ${finalStatus}`,
			metadata: { provider: provider.id },
		});

		try {
			const owner = await db.query.user.findFirst({
				where: eq(userTable.id, claimed.userId),
			});
			if (owner?.email) {
				await sendEmail({
					email: owner.email,
					subject: `${brand.APP_NAME} Domain Order Confirmed: ${claimed.domainName}`,
					text: `Your ${claimed.orderType} order (${claimed.orderNumber}) for ${claimed.domainName} has been paid and submitted (${finalStatus}). Manage DNS & nameservers in your ${brand.APP_NAME} dashboard.`,
				});
			}
		} catch (emailErr) {
			console.warn("[domain-reseller] Confirmation email failed:", emailErr);
		}

		return updatedOrder!;
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Domain fulfillment error";
		const [failed] = await db
			.update(domainOrders)
			.set({
				status: "failed",
				failureReason: message,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, claimed.id))
			.returning();

		await writeDomainAuditLog({
			actorId: claimed.userId,
			actorEmail: params.actorEmail,
			organizationId: claimed.organizationId,
			domainName: claimed.domainName,
			orderId: claimed.id,
			action: `domain_order.${claimed.orderType}_error`,
			outcome: "failure",
			summary: message,
			metadata: { provider: provider.id },
		});

		return failed!;
	}
}

export async function syncCustomerDomainStatus(
	domainName: string,
	organizationId: string,
) {
	const normalized = normalizeDomainName(domainName);
	const domain = await db.query.customerDomains.findFirst({
		where: and(
			eq(customerDomains.domainName, normalized),
			eq(customerDomains.organizationId, organizationId),
		),
	});
	if (!domain) {
		throw new Error("Domain not found in your organization.");
	}

	const provider = DomainProviderResolver.getProviderById(domain.provider);
	const synced = await provider.syncDomain(normalized);

	await db
		.update(customerDomains)
		.set({
			status: synced.status,
			providerDomainId: synced.providerDomainId ?? domain.providerDomainId,
			autoRenew: synced.autoRenew,
			privacyLevel: synced.privacyEnabled ? "high" : "public",
			transferLocked: synced.transferLocked,
			nameserverProvider: synced.nameserverProvider,
			nameservers: synced.nameservers,
			registrationDate: synced.registrationDate ?? domain.registrationDate,
			expirationDate: synced.expirationDate ?? domain.expirationDate,
			lastSyncedAt: new Date(),
			updatedAt: new Date(),
		})
		.where(eq(customerDomains.id, domain.id));

	if (domain.orderId && synced.status === "active") {
		await db
			.update(domainOrders)
			.set({
				status: "active",
				completedAt: new Date(),
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(domainOrders.id, domain.orderId),
					eq(domainOrders.status, "registering"),
				),
			);
	}

	return db.query.customerDomains.findFirst({
		where: eq(customerDomains.id, domain.id),
	});
}

/**
 * Background synchronization & reconciliation job across all registrars.
 * Safe and idempotent across workers.
 */
export async function runDomainSyncAndReconciliation() {
	const allDomains = await db.query.customerDomains.findMany({
		limit: 200,
	});

	let syncedCount = 0;
	let failedSyncCount = 0;
	const expiringSoon: Array<{ domainName: string; expirationDate: string; daysRemaining: number }> = [];

	const now = Date.now();
	for (const d of allDomains) {
		const needsSync =
			d.status === "registering" ||
			d.status === "transferring" ||
			!d.lastSyncedAt ||
			now - new Date(d.lastSyncedAt).getTime() > 12 * 60 * 60 * 1000;

		if (needsSync) {
			try {
				await syncCustomerDomainStatus(d.domainName, d.organizationId);
				syncedCount++;
			} catch {
				failedSyncCount++;
			}
		}

		if (d.expirationDate) {
			const daysRemaining = Math.ceil(
				(new Date(d.expirationDate).getTime() - now) / (1000 * 60 * 60 * 24),
			);
			if (daysRemaining <= 30) {
				expiringSoon.push({
					domainName: d.domainName,
					expirationDate: new Date(d.expirationDate).toISOString(),
					daysRemaining,
				});
			}
		}
	}

	// Registrar reconciliation for Reseller.co.tz (compare owned portfolio vs HatDot DB)
	const untrackedAtResellerCoTz: string[] = [];
	try {
		const rctProvider = DomainProviderResolver.getProviderById("reseller_co_tz");
		if (rctProvider.listOwnedDomains) {
			const remote = await rctProvider.listOwnedDomains();
			const localSet = new Set(
				allDomains
					.filter((d) => d.provider === "reseller_co_tz")
					.map((d) => d.domainName.toLowerCase()),
			);
			for (const r of remote) {
				if (!localSet.has(r.domainName.toLowerCase())) {
					untrackedAtResellerCoTz.push(r.domainName);
				}
			}
		}
	} catch {
		// Reseller.co.tz might not be configured yet
	}

	return {
		checkedAt: new Date().toISOString(),
		totalTracked: allDomains.length,
		syncedCount,
		failedSyncCount,
		expiringSoon,
		untrackedAtResellerCoTz,
	};
}

export async function listDomainPricingRulesAdmin() {
	return db.query.domainPricingRules.findMany({
		orderBy: [desc(domainPricingRules.updatedAt)],
	});
}

// Keep unused spaceship import warning clean if needed
export { getDomainPricing, getSpaceshipDomainInfo };
