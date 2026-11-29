/**
 * HatDot Domain Reseller Service
 *
 * Orchestrates domain search & availability, server-side retail pricing with
 * configurable TLD markups, WHOIS contact syncing, SonicPesa payment initiation,
 * idempotent Spaceship order fulfillment, and customer domain lifecycle management.
 */
import { and, desc, eq } from "drizzle-orm";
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
	checkDomainsAvailability,
	createSpaceshipContact,
	getDomainPricing,
	getSpaceshipAsyncOperation,
	getSpaceshipDomainInfo,
	registerSpaceshipDomain,
	renewSpaceshipDomain,
	SpaceshipApiError,
	transferSpaceshipDomain,
	type DomainAvailabilityResult,
} from "./spaceship-client";

const POPULAR_SEARCH_TLDS = ["com", "io", "net", "org", "co", "dev", "app", "xyz"];

const DEFAULT_PRICING_RULE = {
	tld: "*",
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
	result: DomainAvailabilityResult;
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
	const normalized = normalizeDomainName(domainName);
	const parts = normalized.split(".");
	if (parts.length < 2) return "";
	if (parts.length >= 3 && ["co", "com", "org", "net", "ac"].includes(parts[parts.length - 2] ?? "")) {
		return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
	}
	return parts[parts.length - 1] ?? "";
}

/**
 * Formats phone numbers to Spaceship's strict `^\+\d{1,3}\.\d{4,}$` pattern.
 * Example: "+255 712 345 678" -> "+255.712345678", "0712345678" -> "+255.712345678".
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
		// Split 1-3 digit country code heuristically (prefer 3, then 2, then 1 if total >= 8)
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
	wholesaleUsd: number;
	markupPercent: number;
	fixedMarkupUsd: number;
	usdToTzsRate: number;
	currency?: string;
}): {
	retailAmount: number;
	retailUsd: number;
	currency: string;
} {
	const currency = (params.currency || "TZS").toUpperCase();
	const safeWholesale = Math.max(0, Number(params.wholesaleUsd) || 0);
	const retailUsd =
		safeWholesale * (1 + Math.max(0, params.markupPercent) / 100) +
		Math.max(0, params.fixedMarkupUsd);

	if (currency === "USD") {
		return {
			retailAmount: Math.ceil(retailUsd * 100) / 100,
			retailUsd: Math.ceil(retailUsd * 100) / 100,
			currency: "USD",
		};
	}

	// Round up to nearest 100 TZS for clean retail display & mobile money checkout
	const rawTzs = retailUsd * Math.max(1, params.usdToTzsRate);
	const roundedTzs = Math.ceil(rawTzs / 100) * 100;
	return {
		retailAmount: roundedTzs,
		retailUsd: Math.ceil(retailUsd * 100) / 100,
		currency,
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

function extractWholesalePriceForYears(
	entries: Array<{
		period: { value: number; unit: string };
		priceInDefaultCurrency: { finalPrice: { amount: string; currency: string } };
	}> | undefined,
	years: number,
): number | null {
	if (!entries || entries.length === 0) return null;
	const exact = entries.find(
		(e) => e.period?.unit?.toLowerCase().startsWith("year") && e.period.value === years,
	);
	if (exact) {
		const n = Number(exact.priceInDefaultCurrency?.finalPrice?.amount);
		return Number.isFinite(n) ? n : null;
	}
	const oneYear = entries.find(
		(e) => e.period?.unit?.toLowerCase().startsWith("year") && e.period.value === 1,
	);
	if (oneYear) {
		const n = Number(oneYear.priceInDefaultCurrency?.finalPrice?.amount);
		return Number.isFinite(n) ? n * years : null;
	}
	const first = entries[0];
	if (first) {
		const n = Number(first.priceInDefaultCurrency?.finalPrice?.amount);
		return Number.isFinite(n) ? n * years : null;
	}
	return null;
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
	const availability = await checkDomainsAvailability(domainList);
	const items = availability.domains ?? [];

	const results = await Promise.all(
		items.map(async (item): Promise<DomainSearchResultItem> => {
			const tld = extractTld(item.domain);
			const rule = await getEffectivePricingRule(tld);
			let retailAmount = 0;
			let renewRetailAmount: number | null = null;
			let transferRetailAmount: number | null = null;
			let isPremium = false;

			if (
				item.result === "available" ||
				item.domain === normalized ||
				item.result === "taken"
			) {
				try {
					const pricing = await getDomainPricing(item.domain);
					isPremium = pricing.priceClass === "premium";

					const regUsd = extractWholesalePriceForYears(pricing.prices?.register, years);
					const renewUsd = extractWholesalePriceForYears(pricing.prices?.renew, 1);
					const transferUsd = extractWholesalePriceForYears(pricing.prices?.transfer, 1);

					if (regUsd !== null) {
						retailAmount = computeRetailDomainPrice({
							wholesaleUsd: regUsd,
							...rule,
						}).retailAmount;
					}
					if (renewUsd !== null) {
						renewRetailAmount = computeRetailDomainPrice({
							wholesaleUsd: renewUsd,
							...rule,
						}).retailAmount;
					}
					if (transferUsd !== null) {
						transferRetailAmount = computeRetailDomainPrice({
							wholesaleUsd: transferUsd,
							...rule,
						}).retailAmount;
					}
				} catch {
					// If pricing lookup fails for an unsupported TLD, still return availability
				}
			}

			return {
				domain: item.domain,
				tld,
				available: item.result === "available",
				result: item.result,
				isPremium,
				retailAmount,
				currency: rule.currency,
				renewRetailAmount,
				transferRetailAmount,
				years,
			};
		}),
	);

	// Exact search query first, then available domains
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

	const { contactId: spaceshipContactId } = await createSpaceshipContact({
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

	// Verify contact ownership if provided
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

	if (params.orderType === "register") {
		const avail = await checkDomainsAvailability([domainName]);
		const first = avail.domains?.[0];
		if (!first || first.result !== "available") {
			throw new Error(
				`${domainName} is not available for registration (${first?.result ?? "unknown"}).`,
			);
		}
	}

	// Always compute price server-side from live Spaceship pricing
	const pricing = await getDomainPricing(domainName);
	const priceList =
		params.orderType === "renew"
			? pricing.prices?.renew
			: params.orderType === "transfer"
				? pricing.prices?.transfer
				: pricing.prices?.register;

	const wholesaleUsd = extractWholesalePriceForYears(priceList, years);
	if (wholesaleUsd === null || wholesaleUsd <= 0) {
		throw new Error(
			`Pricing is unavailable for ${domainName} (${params.orderType}, ${years} yr).`,
		);
	}

	const { retailAmount, currency } = computeRetailDomainPrice({
		wholesaleUsd,
		markupPercent: rule.markupPercent,
		fixedMarkupUsd: rule.fixedMarkupUsd,
		usdToTzsRate: rule.usdToTzsRate,
		currency: rule.currency,
	});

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
			years,
			autoRenew: params.autoRenew,
			privacyHigh: params.privacyHigh,
			encryptedAuthCode,
			status: "pending_payment",
			wholesaleAmountUsd: wholesaleUsd.toFixed(2),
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
	});

	return sanitizeOrderForCustomer(order!);
}

export function sanitizeOrderForCustomer<
	T extends {
		wholesaleAmountUsd?: unknown;
		encryptedAuthCode?: unknown;
		[key: string]: unknown;
	},
>(order: T): Omit<T, "wholesaleAmountUsd" | "encryptedAuthCode"> {
	const {
		wholesaleAmountUsd: _w,
		encryptedAuthCode: _a,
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

async function upsertCustomerDomainFromSpaceship(params: {
	domainName: string;
	organizationId: string;
	userId: string;
	orderId: string;
	statusOverride?: "registering" | "active" | "transferring";
}) {
	let info: Awaited<ReturnType<typeof getSpaceshipDomainInfo>> | null = null;
	try {
		info = await getSpaceshipDomainInfo(params.domainName);
	} catch {
		// Domain may still be provisioning asynchronously
	}

	const existing = await db.query.customerDomains.findFirst({
		where: eq(customerDomains.domainName, params.domainName),
	});

	const status =
		params.statusOverride ??
		(info ? "active" : "registering");

	const values = {
		organizationId: params.organizationId,
		userId: params.userId,
		orderId: params.orderId,
		domainName: params.domainName,
		unicodeName: info?.unicodeName ?? null,
		status,
		autoRenew: info?.autoRenew ?? false,
		privacyLevel: info?.privacyProtection?.level ?? "high",
		transferLocked:
			info?.eppStatuses?.some((s) =>
				s.toLowerCase().includes("clienttransferprohibited"),
			) ?? true,
		nameserverProvider: info?.nameservers?.provider ?? "basic",
		nameservers: info?.nameservers?.hosts ?? [],
		registrationDate: info?.registrationDate
			? new Date(info.registrationDate)
			: null,
		expirationDate: info?.expirationDate
			? new Date(info.expirationDate)
			: null,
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
 */
export async function fulfillDomainOrderOnPayment(params: {
	orderId: string;
	providerTransactionId?: string | null;
	actorEmail?: string | null;
}) {
	const order = await db.query.domainOrders.findFirst({
		where: eq(domainOrders.id, params.orderId),
	});
	if (!order) {
		throw new Error("Domain order not found.");
	}

	// Idempotency guard: never double-call Spaceship purchase endpoints
	if (order.status === "active" || order.status === "registering") {
		return order;
	}

	await db
		.update(domainOrders)
		.set({
			status: "paid",
			paidAt: order.paidAt ?? new Date(),
			providerTransactionId:
				params.providerTransactionId ?? order.providerTransactionId,
			failureReason: null,
			updatedAt: new Date(),
		})
		.where(eq(domainOrders.id, order.id));

	try {
		let spaceshipContactId = "";
		if (order.orderType !== "renew") {
			if (!order.contactId) {
				throw new Error("Missing WHOIS contact for domain order.");
			}
			const contact = await db.query.domainContacts.findFirst({
				where: eq(domainContacts.id, order.contactId),
			});
			if (!contact) {
				throw new Error("WHOIS contact record not found.");
			}
			if (contact.spaceshipContactId) {
				spaceshipContactId = contact.spaceshipContactId;
			} else {
				const synced = await createSpaceshipContact({
					firstName: contact.firstName,
					lastName: contact.lastName,
					organization: contact.organizationName || undefined,
					email: contact.email,
					address1: contact.address1,
					address2: contact.address2 || undefined,
					city: contact.city,
					country: contact.country,
					stateProvince: contact.stateProvince || undefined,
					postalCode: contact.postalCode || undefined,
					phone: normalizeSpaceshipPhone(contact.phone),
				});
				spaceshipContactId = synced.contactId;
				await db
					.update(domainContacts)
					.set({ spaceshipContactId, updatedAt: new Date() })
					.where(eq(domainContacts.id, contact.id));
			}
		}

		let asyncOperationId: string | null = null;
		const privacyLevel = order.privacyHigh ? "high" : "public";

		if (order.orderType === "register") {
			const res = await registerSpaceshipDomain(order.domainName, {
				autoRenew: order.autoRenew,
				years: order.years,
				privacyProtection: { level: privacyLevel, userConsent: true },
				contacts: {
					registrant: spaceshipContactId,
					admin: spaceshipContactId,
					tech: spaceshipContactId,
					billing: spaceshipContactId,
				},
			});
			asyncOperationId = res.asyncOperationId;
		} else if (order.orderType === "renew") {
			const existingDomain = await getSpaceshipDomainInfo(order.domainName);
			if (!existingDomain.expirationDate) {
				throw new Error("Unable to determine current expiration date for renewal.");
			}
			const res = await renewSpaceshipDomain(order.domainName, {
				years: order.years,
				currentExpirationDate: existingDomain.expirationDate,
			});
			asyncOperationId = res.asyncOperationId;
		} else if (order.orderType === "transfer") {
			const plainAuthCode = order.encryptedAuthCode
				? decryptValue(order.encryptedAuthCode)
				: undefined;
			const res = await transferSpaceshipDomain(order.domainName, {
				autoRenew: order.autoRenew,
				privacyProtection: { level: privacyLevel, userConsent: true },
				contacts: {
					registrant: spaceshipContactId,
					admin: spaceshipContactId,
					tech: spaceshipContactId,
					billing: spaceshipContactId,
				},
				authCode: plainAuthCode,
			});
			asyncOperationId = res.asyncOperationId;
		}

		await db
			.update(domainOrders)
			.set({
				status: "registering",
				spaceshipAsyncOperationId: asyncOperationId,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, order.id));

		let finalStatus: "registering" | "active" | "failed" = "registering";
		let failureReason: string | null = null;

		if (asyncOperationId) {
			for (let attempt = 0; attempt < 4; attempt++) {
				await new Promise((r) => setTimeout(r, 1500));
				const op = await getSpaceshipAsyncOperation(asyncOperationId);
				if (op.status === "success") {
					finalStatus = "active";
					break;
				}
				if (op.status === "failed") {
					finalStatus = "failed";
					failureReason = op.details
						? JSON.stringify(op.details)
						: "Spaceship async operation failed.";
					break;
				}
			}
		} else {
			finalStatus = "active";
		}

		if (finalStatus === "failed") {
			const [failedOrder] = await db
				.update(domainOrders)
				.set({
					status: "failed",
					failureReason,
					updatedAt: new Date(),
				})
				.where(eq(domainOrders.id, order.id))
				.returning();

			await writeDomainAuditLog({
				actorId: order.userId,
				actorEmail: params.actorEmail,
				organizationId: order.organizationId,
				domainName: order.domainName,
				orderId: order.id,
				action: `domain_order.${order.orderType}_failed`,
				outcome: "failure",
				summary: `Fulfillment failed for ${order.domainName}: ${failureReason}`,
			});
			return failedOrder!;
		}

		await upsertCustomerDomainFromSpaceship({
			domainName: order.domainName,
			organizationId: order.organizationId,
			userId: order.userId,
			orderId: order.id,
			statusOverride:
				finalStatus === "active"
					? "active"
					: order.orderType === "transfer"
						? "transferring"
						: "registering",
		});

		const [updatedOrder] = await db
			.update(domainOrders)
			.set({
				status: finalStatus,
				completedAt: finalStatus === "active" ? new Date() : null,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, order.id))
			.returning();

		await writeDomainAuditLog({
			actorId: order.userId,
			actorEmail: params.actorEmail,
			organizationId: order.organizationId,
			domainName: order.domainName,
			orderId: order.id,
			action: `domain_order.${order.orderType}_${finalStatus}`,
			summary: `Order ${order.orderNumber} for ${order.domainName} transitioned to ${finalStatus}`,
		});

		// Send confirmation email (best-effort)
		try {
			const owner = await db.query.user.findFirst({
				where: eq(userTable.id, order.userId),
			});
			if (owner?.email) {
				await sendEmail({
					email: owner.email,
					subject: `${brand.APP_NAME} Domain Order Confirmed: ${order.domainName}`,
					text: `Your ${order.orderType} order (${order.orderNumber}) for ${order.domainName} has been paid and submitted (${finalStatus}). Manage DNS & nameservers in your ${brand.APP_NAME} dashboard.`,
				});
			}
		} catch (emailErr) {
			console.warn("[domain-reseller] Confirmation email failed:", emailErr);
		}

		return updatedOrder!;
	} catch (err) {
		const message =
			err instanceof SpaceshipApiError || err instanceof Error
				? err.message
				: "Domain fulfillment error";
		const [failed] = await db
			.update(domainOrders)
			.set({
				status: "failed",
				failureReason: message,
				updatedAt: new Date(),
			})
			.where(eq(domainOrders.id, order.id))
			.returning();

		await writeDomainAuditLog({
			actorId: order.userId,
			actorEmail: params.actorEmail,
			organizationId: order.organizationId,
			domainName: order.domainName,
			orderId: order.id,
			action: `domain_order.${order.orderType}_error`,
			outcome: "failure",
			summary: message,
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

	// If linked order is still registering, check its async operation
	if (domain.orderId) {
		const order = await db.query.domainOrders.findFirst({
			where: eq(domainOrders.id, domain.orderId),
		});
		if (
			order &&
			order.status === "registering" &&
			order.spaceshipAsyncOperationId
		) {
			const op = await getSpaceshipAsyncOperation(order.spaceshipAsyncOperationId);
			if (op.status === "success") {
				await db
					.update(domainOrders)
					.set({
						status: "active",
						completedAt: new Date(),
						updatedAt: new Date(),
					})
					.where(eq(domainOrders.id, order.id));
			} else if (op.status === "failed") {
				await db
					.update(domainOrders)
					.set({
						status: "failed",
						failureReason: op.details ? JSON.stringify(op.details) : "Failed",
						updatedAt: new Date(),
					})
					.where(eq(domainOrders.id, order.id));
			}
		}
	}

	await upsertCustomerDomainFromSpaceship({
		domainName: normalized,
		organizationId,
		userId: domain.userId,
		orderId: domain.orderId ?? "",
	});

	return db.query.customerDomains.findFirst({
		where: eq(customerDomains.id, domain.id),
	});
}

export async function listDomainPricingRulesAdmin() {
	return db.query.domainPricingRules.findMany({
		orderBy: [desc(domainPricingRules.updatedAt)],
	});
}

