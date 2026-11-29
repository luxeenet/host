import { eq } from "drizzle-orm";
import { db } from "../../db";
import { domainPricingRules } from "../../db/schema/domain-reseller";
import { ResellerCoTzProvider } from "./reseller-co-tz-provider";
import { getDefaultDomainProviderSetting } from "./reseller-co-tz-settings";
import { SpaceshipProvider } from "./spaceship-provider";
import type { DomainRegistrarId, DomainRegistrarProvider } from "./types";

const spaceshipProvider = new SpaceshipProvider();
const resellerCoTzProvider = new ResellerCoTzProvider();

const TZ_MULTI_TLDS = ["co.tz", "or.tz", "ac.tz", "go.tz", "ne.tz", "me.tz", "sc.tz", "tv.tz", "tz"];

export function extractDomainTld(domainName: string): string {
	const normalized = domainName
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "")
		.replace(/\.+$/, "");
	const parts = normalized.split(".");
	if (parts.length < 2) return "";
	if (
		parts.length >= 3 &&
		["co", "com", "org", "or", "ac", "go", "ne", "me", "sc", "tv", "net"].includes(
			parts[parts.length - 2] ?? "",
		)
	) {
		return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
	}
	return parts[parts.length - 1] ?? "";
}

export class DomainProviderResolver {
	static getProviderById(providerId?: string | null): DomainRegistrarProvider {
		if (providerId === "reseller_co_tz") {
			return resellerCoTzProvider;
		}
		return spaceshipProvider;
	}

	/**
	 * Resolves which registrar should handle a NEW domain search/order for a given domain/TLD.
	 * Priority:
	 * 1. Explicit `domain_pricing_rule` row for the exact TLD
	 * 2. `.tz` default routing to `reseller_co_tz` if no explicit rule overrides it
	 * 3. Wildcard `*` rule in `domain_pricing_rule`
	 * 4. Platform default (`domain_default_provider`)
	 */
	static async resolveProviderForDomain(
		domainName: string,
	): Promise<{ provider: DomainRegistrarProvider; tld: string }> {
		const tld = extractDomainTld(domainName);
		if (tld) {
			const specific = await db.query.domainPricingRules.findFirst({
				where: eq(domainPricingRules.tld, tld),
			});
			if (specific?.provider) {
				return {
					provider: DomainProviderResolver.getProviderById(specific.provider),
					tld,
				};
			}
		}

		// Built-in sensible default: .tz extensions route to Reseller.co.tz
		if (TZ_MULTI_TLDS.includes(tld)) {
			return { provider: resellerCoTzProvider, tld };
		}

		const wildcard = await db.query.domainPricingRules.findFirst({
			where: eq(domainPricingRules.tld, "*"),
		});
		if (wildcard?.provider) {
			return {
				provider: DomainProviderResolver.getProviderById(wildcard.provider),
				tld,
			};
		}

		const fallbackId: DomainRegistrarId = await getDefaultDomainProviderSetting();
		return {
			provider: DomainProviderResolver.getProviderById(fallbackId),
			tld,
		};
	}
}

