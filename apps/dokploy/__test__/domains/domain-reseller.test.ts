import {
	computeRetailDomainPrice,
	extractTld,
	normalizeDomainName,
	normalizeSpaceshipPhone,
	sanitizeOrderForCustomer,
} from "@dokploy/server";
import { decryptValue, encryptValue } from "@dokploy/server/lib/encryption";
import { describe, expect, it } from "vitest";
import { appRouter } from "@/server/api/root";

describe("HatDot Domain Reseller", () => {
	it("normalizes domain names and extracts TLDs", () => {
		expect(normalizeDomainName("  HTTPS://MyBrand.COM/path ")).toBe("mybrand.com");
		expect(extractTld("mybrand.com")).toBe("com");
		expect(extractTld("mybrand.co.uk")).toBe("co.uk");
	});

	it("formats phone numbers to Spaceship strict ^\\+\\d{1,3}\\.\\d{4,}$ format", () => {
		expect(normalizeSpaceshipPhone("+255 712 345 678")).toBe("+255.712345678");
		expect(normalizeSpaceshipPhone("0712345678")).toBe("+255.712345678");
		expect(normalizeSpaceshipPhone("+1 415 555 0199")).toBe("+1.4155550199");
		expect(normalizeSpaceshipPhone("+255.712345678")).toBe("+255.712345678");
		expect(() => normalizeSpaceshipPhone("123")).toThrow();
	});

	it("computes retail domain prices with markup and TZS rounding", () => {
		const tzs = computeRetailDomainPrice({
			wholesaleUsd: 10,
			markupPercent: 20,
			fixedMarkupUsd: 2,
			usdToTzsRate: 2700,
			currency: "TZS",
		});
		// (10 * 1.2 + 2) = 14 USD * 2700 = 37800 TZS
		expect(tzs.retailUsd).toBe(14);
		expect(tzs.retailAmount).toBe(37800);
		expect(tzs.currency).toBe("TZS");

		const usd = computeRetailDomainPrice({
			wholesaleUsd: 10,
			markupPercent: 15,
			fixedMarkupUsd: 1.5,
			usdToTzsRate: 2700,
			currency: "USD",
		});
		expect(usd.retailAmount).toBe(13);
		expect(usd.currency).toBe("USD");
	});

	it("strips wholesale costs and encrypted EPP auth codes from customer order DTOs", () => {
		const sanitized = sanitizeOrderForCustomer({
			id: "ord_1",
			orderNumber: "DOM-123",
			domainName: "example.com",
			wholesaleAmountUsd: "9.98",
			encryptedAuthCode: "enc:v1:secret",
			retailAmount: "38000.00",
			currency: "TZS",
		});

		expect("wholesaleAmountUsd" in sanitized).toBe(false);
		expect("encryptedAuthCode" in sanitized).toBe(false);
		expect(sanitized.retailAmount).toBe("38000.00");
	});

	it("encrypts and decrypts Spaceship credentials / EPP auth codes with AES-256-GCM", () => {
		process.env.BETTER_AUTH_SECRET = "test-secret-for-domain-reseller-aes-256-gcm";
		const secret = "EPP-AUTH-9988-XYZ";
		const enc = encryptValue(secret);
		expect(enc).not.toContain(secret);
		expect(enc.startsWith("enc:v1:")).toBe(true);
		expect(decryptValue(enc)).toBe(secret);
	});

	it("blocks non-platform-admin users from domainResellerAdmin endpoints", async () => {
		const caller = appRouter.createCaller({
			session: {
				id: "sess_1",
				userId: "user_1",
				activeOrganizationId: "org_1",
				expiresAt: new Date(Date.now() + 60000),
				createdAt: new Date(),
				updatedAt: new Date(),
				token: "tok",
				ipAddress: null,
				userAgent: null,
			},
			user: {
				id: "user_1",
				email: "customer@example.com",
				name: "Customer",
				role: "member",
				isPlatformAdmin: false,
			},
			req: {} as never,
			res: {} as never,
			db: {} as never,
		} as never);

		await expect(
			caller.domainResellerAdmin.getSpaceshipConfigStatus(),
		).rejects.toThrow();
	});
});

