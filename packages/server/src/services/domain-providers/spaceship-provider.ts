import {
	checkDomainAvailability,
	createSpaceshipContact,
	deleteSpaceshipDnsRecords,
	getDomainPricing,
	getSpaceshipAsyncOperation,
	getSpaceshipDomainInfo,
	getSpaceshipTransferAuthCode,
	listSpaceshipDnsRecords,
	registerSpaceshipDomain,
	renewSpaceshipDomain,
	saveSpaceshipDnsRecords,
	testSpaceshipApiConnection,
	transferSpaceshipDomain,
	updateSpaceshipAutorenew,
	updateSpaceshipNameservers,
	updateSpaceshipPrivacy,
	updateSpaceshipTransferLock,
	type SpaceshipDnsRecordItem,
} from "../spaceship-client";
import type {
	DomainRegistrarCapabilities,
	DomainRegistrarProvider,
	RegistrarAvailabilityQuote,
	RegistrarContactInput,
	RegistrarDnsRecord,
	RegistrarDomainInfo,
	RegistrarOrderResult,
} from "./types";

function extractSpaceshipPriceForYears(
	entries:
		| Array<{
				period: { value: number; unit: string };
				priceInDefaultCurrency: { finalPrice: { amount: string } };
		  }>
		| undefined,
	years: number,
): number | null {
	if (!entries || entries.length === 0) return null;
	const exact = entries.find(
		(e) =>
			e.period?.unit?.toLowerCase().startsWith("year") &&
			e.period.value === years,
	);
	if (exact) {
		const n = Number(exact.priceInDefaultCurrency?.finalPrice?.amount);
		return Number.isFinite(n) ? n : null;
	}
	const oneYear = entries.find(
		(e) =>
			e.period?.unit?.toLowerCase().startsWith("year") &&
			e.period.value === 1,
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

function normalizePhoneForSpaceship(rawPhone: string): string {
	const trimmed = rawPhone.trim();
	const dotMatch = /^\+(\d{1,3})\.(\d{4,})$/.exec(trimmed);
	if (dotMatch) return `+${dotMatch[1]}.${dotMatch[2]}`;
	const digits = trimmed.replace(/\D/g, "");
	if (digits.length < 7) throw new Error("Phone number is too short.");
	if (trimmed.startsWith("+")) {
		for (const cc of ["255", "254", "256", "250", "44", "1"]) {
			if (digits.startsWith(cc) && digits.length - cc.length >= 4) {
				return `+${cc}.${digits.slice(cc.length)}`;
			}
		}
		return `+${digits.slice(0, 3)}.${digits.slice(3)}`;
	}
	const local = digits.startsWith("0") ? digits.slice(1) : digits;
	return `+255.${local}`;
}

export class SpaceshipProvider implements DomainRegistrarProvider {
	readonly id = "spaceship" as const;
	readonly displayName = "Spaceship";
	readonly supportedTldsHint = ["com", "net", "org", "io", "co", "dev", "app", "xyz", "ai"];

	readonly capabilities: DomainRegistrarCapabilities = {
		supportsAvailabilityCheck: true,
		supportsRegistration: true,
		supportsRenewal: true,
		supportsTransfer: true,
		supportsSync: true,
		supportsNameservers: true,
		supportsChildNameservers: false,
		supportsDns: true,
		supportsDnsProvisioningToggle: false,
		supportsWhoisRead: false,
		supportsWhoisUpdate: false,
		supportsTransferLock: true,
		supportsPrivacy: true,
		supportsEppCodeRead: true,
		supportsEppCodeSet: false,
		supportsAutoRenewToggle: true,
	};

	getCapabilitiesForDomain(_domainName: string): DomainRegistrarCapabilities {
		return this.capabilities;
	}

	async testConnection() {
		return testSpaceshipApiConnection();
	}

	async checkAvailabilityAndQuote(
		domainName: string,
		years: number,
	): Promise<RegistrarAvailabilityQuote> {
		const avail = await checkDomainAvailability(domainName);
		let isPremium = false;
		let registerPrice: number | null = null;
		let renewPrice: number | null = null;
		let transferPrice: number | null = null;

		try {
			const pricing = await getDomainPricing(domainName);
			isPremium = pricing.priceClass === "premium";
			registerPrice = extractSpaceshipPriceForYears(pricing.prices?.register, years);
			renewPrice = extractSpaceshipPriceForYears(pricing.prices?.renew, 1);
			transferPrice = extractSpaceshipPriceForYears(pricing.prices?.transfer, 1);
		} catch {
			// TLD pricing unavailable
		}

		return {
			domain: avail.domain,
			available: avail.result === "available",
			bookable: avail.result === "available",
			reserved: false,
			isPremium,
			resultCode: avail.result,
			wholesaleCurrency: "USD",
			registerPrice,
			renewPrice,
			transferPrice,
		};
	}

	private async ensureContactId(contact: RegistrarContactInput): Promise<string> {
		if (contact.spaceshipContactId) return contact.spaceshipContactId;
		const { contactId } = await createSpaceshipContact({
			firstName: contact.firstName,
			lastName: contact.lastName,
			organization: contact.organizationName || undefined,
			email: contact.email,
			address1: contact.address1,
			address2: contact.address2 || undefined,
			city: contact.city,
			country: contact.country.toUpperCase(),
			stateProvince: contact.stateProvince || undefined,
			postalCode: contact.postalCode || undefined,
			phone: normalizePhoneForSpaceship(contact.phone),
		});
		return contactId;
	}

	private async pollAsyncOp(asyncOperationId: string | null): Promise<RegistrarOrderResult> {
		if (!asyncOperationId) {
			return { status: "active", asyncOperationId: null };
		}
		for (let i = 0; i < 4; i++) {
			await new Promise((r) => setTimeout(r, 1500));
			const op = await getSpaceshipAsyncOperation(asyncOperationId);
			if (op.status === "success") {
				return { status: "active", asyncOperationId };
			}
			if (op.status === "failed") {
				return {
					status: "failed",
					asyncOperationId,
					failureReason: op.details ? JSON.stringify(op.details) : "Spaceship operation failed.",
				};
			}
		}
		return { status: "pending", asyncOperationId };
	}

	async registerDomain(params: {
		domainName: string;
		years: number;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
	}): Promise<RegistrarOrderResult> {
		const contactId = await this.ensureContactId(params.contact);
		const { asyncOperationId } = await registerSpaceshipDomain(params.domainName, {
			autoRenew: params.autoRenew,
			years: params.years,
			privacyProtection: {
				level: params.privacyHigh ? "high" : "public",
				userConsent: true,
			},
			contacts: {
				registrant: contactId,
				admin: contactId,
				tech: contactId,
				billing: contactId,
			},
		});
		return this.pollAsyncOp(asyncOperationId);
	}

	async renewDomain(params: {
		domainName: string;
		years: number;
	}): Promise<RegistrarOrderResult> {
		const info = await getSpaceshipDomainInfo(params.domainName);
		if (!info.expirationDate) {
			throw new Error("Unable to determine current expiration date for renewal.");
		}
		const { asyncOperationId } = await renewSpaceshipDomain(params.domainName, {
			years: params.years,
			currentExpirationDate: info.expirationDate,
		});
		return this.pollAsyncOp(asyncOperationId);
	}

	async transferDomain(params: {
		domainName: string;
		authCode: string;
		autoRenew: boolean;
		privacyHigh: boolean;
		contact: RegistrarContactInput;
	}): Promise<RegistrarOrderResult> {
		const contactId = await this.ensureContactId(params.contact);
		const { asyncOperationId } = await transferSpaceshipDomain(params.domainName, {
			autoRenew: params.autoRenew,
			privacyProtection: {
				level: params.privacyHigh ? "high" : "public",
				userConsent: true,
			},
			contacts: {
				registrant: contactId,
				admin: contactId,
				tech: contactId,
				billing: contactId,
			},
			authCode: params.authCode,
		});
		return this.pollAsyncOp(asyncOperationId);
	}

	async getDomainInfo(domainName: string): Promise<RegistrarDomainInfo> {
		const info = await getSpaceshipDomainInfo(domainName);
		return {
			domainName: info.name,
			unicodeName: info.unicodeName ?? null,
			status: "active",
			autoRenew: Boolean(info.autoRenew),
			privacyEnabled: info.privacyProtection?.level === "high",
			transferLocked:
				info.eppStatuses?.some((s) =>
					s.toLowerCase().includes("clienttransferprohibited"),
				) ?? true,
			nameserverProvider: info.nameservers?.provider ?? "basic",
			nameservers: info.nameservers?.hosts ?? [],
			registrationDate: info.registrationDate ? new Date(info.registrationDate) : null,
			expirationDate: info.expirationDate ? new Date(info.expirationDate) : null,
		};
	}

	async syncDomain(domainName: string): Promise<RegistrarDomainInfo> {
		return this.getDomainInfo(domainName);
	}

	async updateNameservers(
		domainName: string,
		payload: { provider: "basic" | "custom"; hosts?: string[] },
	): Promise<void> {
		await updateSpaceshipNameservers(domainName, payload);
	}

	async updateAutorenew(domainName: string, isEnabled: boolean): Promise<void> {
		await updateSpaceshipAutorenew(domainName, isEnabled);
	}

	async updatePrivacy(domainName: string, enabled: boolean): Promise<void> {
		await updateSpaceshipPrivacy(domainName, enabled ? "high" : "public");
	}

	async updateTransferLock(domainName: string, isLocked: boolean): Promise<void> {
		await updateSpaceshipTransferLock(domainName, isLocked);
	}

	async getEppCode(domainName: string) {
		return getSpaceshipTransferAuthCode(domainName);
	}

	async listDnsRecords(domainName: string) {
		const res = await listSpaceshipDnsRecords(domainName, 100, 0);
		const items: RegistrarDnsRecord[] = (res.items ?? []).map((r, idx) => ({
			id: String(idx),
			type: r.type,
			name: r.name,
			ttl: r.ttl ?? 3600,
			priority: r.preference ?? r.priority,
			weight: r.weight,
			port: r.port,
			flag: r.flag,
			tag: r.tag,
			value:
				r.address ||
				r.cname ||
				r.exchange ||
				r.nameserver ||
				r.value ||
				r.aliasName ||
				r.pointer ||
				"",
		}));
		return { dnsActive: true, items };
	}

	async saveDnsRecord(domainName: string, record: RegistrarDnsRecord): Promise<void> {
		const item: SpaceshipDnsRecordItem = {
			type: record.type as SpaceshipDnsRecordItem["type"],
			name: record.name,
			ttl: record.ttl || 3600,
		};
		if (record.type === "A" || record.type === "AAAA") item.address = record.value;
		else if (record.type === "CNAME") item.cname = record.value;
		else if (record.type === "MX") {
			item.exchange = record.value;
			item.preference = record.priority ?? 10;
		} else if (record.type === "NS") item.nameserver = record.value;
		else if (record.type === "TXT") item.value = record.value;
		else item.value = record.value;

		await saveSpaceshipDnsRecords(domainName, [item], true);
	}

	async deleteDnsRecord(domainName: string, record: RegistrarDnsRecord): Promise<void> {
		const item: Record<string, unknown> = {
			type: record.type,
			name: record.name,
		};
		if (record.type === "A" || record.type === "AAAA") item.address = record.value;
		else if (record.type === "CNAME") item.cname = record.value;
		else if (record.type === "MX") {
			item.exchange = record.value;
			item.preference = record.priority ?? 10;
		} else if (record.type === "NS") item.nameserver = record.value;
		else item.value = record.value;

		await deleteSpaceshipDnsRecords(domainName, [item]);
	}
}

