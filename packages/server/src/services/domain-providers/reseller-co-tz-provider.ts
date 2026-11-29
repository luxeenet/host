import {
	rctCheckAvailability,
	rctCreateDnsRecord,
	rctDeleteDnsRecord,
	rctGetDnsRecords,
	rctGetDomain,
	rctGetLock,
	rctGetNameservers,
	rctGetPrivacy,
	rctGetWhois,
	rctListDomains,
	rctProvisionDns,
	rctRegisterDomain,
	rctRenewDomain,
	rctRequestEppCode,
	rctSetEppCode,
	rctSetLock,
	rctSetPrivacy,
	rctSyncDomain,
	rctTransferDomain,
	rctUpdateNameservers,
	rctUpdateWhois,
	ResellerCoTzApiError,
	testResellerCoTzConnection,
	type ResellerCoTzContactPayload,
	type ResellerCoTzDomainRecord,
} from "./reseller-co-tz-client";
import { getResellerCoTzResolvedCredentials } from "./reseller-co-tz-settings";
import type {
	DomainRegistrarCapabilities,
	DomainRegistrarProvider,
	RegistrarAvailabilityQuote,
	RegistrarContactInput,
	RegistrarDnsRecord,
	RegistrarDomainInfo,
	RegistrarOrderResult,
} from "./types";

function toResellerContact(c: RegistrarContactInput): ResellerCoTzContactPayload {
	const fullName = `${c.firstName} ${c.lastName}`.trim() || "Domain Owner";
	return {
		name: fullName.slice(0, 120),
		organization: (c.organizationName?.trim() || fullName).slice(0, 120),
		address1: c.address1.trim().slice(0, 255),
		city: c.city.trim().slice(0, 120),
		state: (c.stateProvince?.trim() || c.city.trim()).slice(0, 120),
		postcode: (c.postalCode?.trim() || "00000").slice(0, 30),
		country: c.country.trim().toUpperCase().slice(0, 2),
		phone: c.phone.trim().slice(0, 40),
		email: c.email.trim().slice(0, 255),
	};
}

function mapDomainRecord(
	d: ResellerCoTzDomainRecord,
	nameservers: string[] = [],
): RegistrarDomainInfo {
	const statusMap: Record<string, RegistrarDomainInfo["status"]> = {
		active: "active",
		expired: "expired",
		pending: "registering",
		pending_transfer: "transferring",
		cancelled: "suspended",
	};
	return {
		domainName: d.domain_name,
		providerDomainId: String(d.id),
		status: statusMap[d.status] ?? "active",
		autoRenew: false,
		privacyEnabled: Boolean(d.privacy_status),
		transferLocked: Boolean(d.lock_status),
		nameserverProvider: "custom",
		nameservers,
		registrationDate: d.registration_date ? new Date(d.registration_date) : null,
		expirationDate: d.expiry_date ? new Date(d.expiry_date) : null,
		renewalPrice: d.renewal_price ?? null,
		inRedemption: Boolean(d.in_redemption),
		redemptionPrice: d.redemption_price ?? null,
	};
}

export class ResellerCoTzProvider implements DomainRegistrarProvider {
	readonly id = "reseller_co_tz" as const;
	readonly displayName = "Reseller.co.tz";
	readonly supportedTldsHint = [
		"co.tz",
		"tz",
		"or.tz",
		"ac.tz",
		"go.tz",
		"ne.tz",
		"me.tz",
		"sc.tz",
		"tv.tz",
		"africa",
		"co.ke",
		"co.za",
		"com",
		"net",
		"org",
	];

	readonly capabilities: DomainRegistrarCapabilities = {
		supportsAvailabilityCheck: true,
		supportsRegistration: true,
		supportsRenewal: true,
		supportsTransfer: true,
		supportsSync: true,
		supportsNameservers: true,
		supportsChildNameservers: true,
		supportsDns: true,
		supportsDnsProvisioningToggle: true,
		supportsWhoisRead: true,
		supportsWhoisUpdate: true,
		supportsTransferLock: true,
		supportsPrivacy: true,
		supportsEppCodeRead: true,
		supportsEppCodeSet: true,
		supportsAutoRenewToggle: false,
	};

	getCapabilitiesForDomain(domainName: string): DomainRegistrarCapabilities {
		const isTz = domainName.toLowerCase().trim().endsWith(".tz");
		return {
			...this.capabilities,
			// Reseller.co.tz docs explicitly state .tz extensions do not offer WHOIS privacy
			supportsPrivacy: !isTz,
		};
	}

	async testConnection() {
		return testResellerCoTzConnection();
	}

	async checkAvailabilityAndQuote(
		domainName: string,
		years: number,
	): Promise<RegistrarAvailabilityQuote> {
		const res = await rctCheckAvailability(domainName);
		const unitReg =
			res.premium && res.price.premium_sellable && res.price.premium_registration
				? res.price.premium_registration
				: res.price.registration;
		const registerPrice = unitReg > 0 ? unitReg * Math.max(1, years) : null;
		const renewPrice = res.price.renewal > 0 ? res.price.renewal : null;
		const transferPrice = res.price.transfer > 0 ? res.price.transfer : null;

		return {
			domain: res.domain_name || domainName,
			available: Boolean(res.available && res.bookable && !res.reserved),
			bookable: Boolean(res.bookable),
			reserved: Boolean(res.reserved),
			isPremium: Boolean(res.premium),
			resultCode: res.reserved
				? "reserved"
				: res.available
					? "available"
					: "taken",
			wholesaleCurrency: "TZS",
			registerPrice,
			renewPrice,
			transferPrice,
		};
	}

	async registerDomain(params: {
		domainName: string;
		years: number;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
		nameservers?: string[];
		idempotencyKey: string;
	}): Promise<RegistrarOrderResult> {
		const creds = await getResellerCoTzResolvedCredentials();
		const nameservers =
			params.nameservers && params.nameservers.length >= 2
				? params.nameservers
				: creds.defaultNameservers;

		try {
			const res = await rctRegisterDomain({
				domain_name: params.domainName,
				period: params.years,
				nameservers,
				registrant: toResellerContact(params.contact),
				same_contact: true,
				provision_dns: true,
			});

			return {
				status: res.domain.status === "active" ? "active" : "pending",
				providerDomainId: String(res.domain.id),
				amountCharged: res.amount_charged ?? null,
				rawSafeMetadata: {
					registryStatus: res.domain.registry_status,
					expiryDate: res.domain.expiry_date,
				},
			};
		} catch (err) {
			// Timeout/5xx safety: Reseller.co.tz /domains/register is non-idempotent!
			// Check whether the domain was actually created before reporting failure.
			if (
				err instanceof ResellerCoTzApiError &&
				(err.isTimeout || err.status >= 500)
			) {
				try {
					const existing = await rctGetDomain(params.domainName);
					if (existing && existing.domain_name) {
						return {
							status: existing.status === "active" ? "active" : "pending",
							providerDomainId: String(existing.id),
							rawSafeMetadata: {
								recoveredAfterTimeout: true,
								registryStatus: existing.registry_status,
							},
						};
					}
				} catch {
					// Domain not found at registrar after timeout; safe to mark failed for admin inspection
				}
			}
			throw err;
		}
	}

	async renewDomain(params: {
		domainName: string;
		years: number;
	}): Promise<RegistrarOrderResult> {
		// Read domain first to verify state & exact renewal price as recommended by docs
		const before = await rctGetDomain(params.domainName);
		try {
			const after = await rctRenewDomain(params.domainName, params.years);
			return {
				status: "active",
				providerDomainId: String(after.id),
				rawSafeMetadata: {
					previousExpiry: before.expiry_date,
					newExpiry: after.expiry_date,
				},
			};
		} catch (err) {
			if (
				err instanceof ResellerCoTzApiError &&
				(err.isTimeout || err.status >= 500)
			) {
				try {
					const check = await rctSyncDomain(params.domainName);
					if (check.expiry_date && check.expiry_date !== before.expiry_date) {
						return {
							status: "active",
							providerDomainId: String(check.id),
							rawSafeMetadata: {
								recoveredAfterTimeout: true,
								newExpiry: check.expiry_date,
							},
						};
					}
				} catch {
					// Not renewed
				}
			}
			throw err;
		}
	}

	async transferDomain(params: {
		domainName: string;
		authCode: string;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
	}): Promise<RegistrarOrderResult> {
		const contactPayload = toResellerContact(params.contact);
		const res = await rctTransferDomain(params.domainName, {
			auth_code: params.authCode,
			registrant: contactPayload,
			admin: contactPayload,
		});
		return {
			status: res.status === "active" ? "active" : "pending",
			providerDomainId: String(res.id),
			rawSafeMetadata: {
				registryStatus: res.registry_status,
			},
		};
	}

	async getDomainInfo(domainName: string): Promise<RegistrarDomainInfo> {
		const [domain, nameservers] = await Promise.all([
			rctGetDomain(domainName),
			rctGetNameservers(domainName).catch(() => []),
		]);
		return mapDomainRecord(domain, nameservers);
	}

	async syncDomain(domainName: string): Promise<RegistrarDomainInfo> {
		const domain = await rctSyncDomain(domainName);
		const nameservers = await rctGetNameservers(domainName).catch(() => []);
		return mapDomainRecord(domain, nameservers);
	}

	async listOwnedDomains(): Promise<RegistrarDomainInfo[]> {
		const res = await rctListDomains({ perPage: 100 });
		return (res.domains ?? []).map((d) => mapDomainRecord(d));
	}

	async updateNameservers(
		domainName: string,
		payload: { provider: "basic" | "custom"; hosts?: string[] },
	): Promise<void> {
		if (payload.provider === "basic") {
			await rctProvisionDns(domainName);
			return;
		}
		if (!payload.hosts || payload.hosts.length < 2) {
			throw new Error("At least 2 nameservers are required.");
		}
		await rctUpdateNameservers(domainName, payload.hosts, false);
	}

	async updatePrivacy(domainName: string, enabled: boolean): Promise<void> {
		await rctSetPrivacy(domainName, enabled);
	}

	async updateTransferLock(domainName: string, isLocked: boolean): Promise<void> {
		await rctSetLock(domainName, isLocked);
	}

	async getEppCode(domainName: string) {
		const authCode = await rctRequestEppCode(domainName);
		return { authCode };
	}

	async setEppCode(domainName: string, eppCode: string): Promise<void> {
		await rctSetEppCode(domainName, eppCode);
	}

	async getWhois(domainName: string): Promise<{
		registrant: Record<string, unknown>;
		admin: Record<string, unknown>;
	}> {
		const res = await rctGetWhois(domainName);
		return {
			registrant: { ...res.registrant },
			admin: { ...res.admin },
		};
	}

	async updateWhois(domainName: string, contact: RegistrarContactInput) {
		const payload = toResellerContact(contact);
		await rctUpdateWhois(domainName, {
			registrant: payload,
			same_contact: true,
		});
	}

	async provisionDns(domainName: string): Promise<void> {
		await rctProvisionDns(domainName);
	}

	async listDnsRecords(domainName: string) {
		const res = await rctGetDnsRecords(domainName);
		const dnsActive = res.dns_service?.status === "active";
		const items: RegistrarDnsRecord[] = (res.records ?? []).map((r) => ({
			id: r.id !== undefined ? String(r.id) : r.line !== undefined ? String(r.line) : undefined,
			line: r.line,
			type: r.type,
			name: r.name,
			value: r.value,
			ttl: r.ttl ?? 14400,
			priority: r.priority,
			weight: r.weight,
			port: r.port,
			flag: r.flag,
			tag: r.tag,
		}));
		return { dnsActive, items };
	}

	async saveDnsRecord(domainName: string, record: RegistrarDnsRecord): Promise<void> {
		await rctCreateDnsRecord(domainName, {
			type: record.type,
			name: record.name,
			value: record.value,
			ttl: record.ttl || 14400,
			priority: record.priority,
			weight: record.weight,
			port: record.port,
			flag: record.flag,
			tag: record.tag,
			replace_existing: true,
		});
	}

	async deleteDnsRecord(domainName: string, record: RegistrarDnsRecord): Promise<void> {
		const key = record.line ?? record.id;
		if (!key) {
			throw new Error("DNS record line/id is required for deletion.");
		}
		await rctDeleteDnsRecord(domainName, key);
	}

	async readSafeFlags(domainName: string) {
		const [locked, privacy] = await Promise.all([
			rctGetLock(domainName).catch(() => null),
			rctGetPrivacy(domainName).catch(() => null),
		]);
		return { locked, privacy };
	}
}
