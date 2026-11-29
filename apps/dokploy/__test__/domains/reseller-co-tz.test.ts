import {
	computeRetailDomainPrice,
	DomainProviderResolver,
	ResellerCoTzApiError,
	ResellerCoTzProvider,
	sanitizeOrderForCustomer,
} from "@dokploy/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "@/server/api/root";

describe("HatDot Reseller.co.tz & Multi-Registrar Integration", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
		delete process.env.RESELLER_CO_TZ_API_KEY;
		delete process.env.RESELLER_CO_TZ_ENABLED;
	});

	it("routes .tz extensions to Reseller.co.tz and global TLDs to Spaceship by default", async () => {
		expect(DomainProviderResolver.getProviderById("reseller_co_tz").id).toBe(
			"reseller_co_tz",
		);
		expect(DomainProviderResolver.getProviderById("spaceship").id).toBe(
			"spaceship",
		);

		const tzCaps = new ResellerCoTzProvider().getCapabilitiesForDomain(
			"luxeenet.co.tz",
		);
		expect(tzCaps.supportsPrivacy).toBe(false);
		expect(tzCaps.supportsDnsProvisioningToggle).toBe(true);

		const comCaps = new ResellerCoTzProvider().getCapabilitiesForDomain(
			"luxeenet.com",
		);
		expect(comCaps.supportsPrivacy).toBe(true);
	});

	it("computes TZS retail prices accurately when wholesale currency is already TZS", () => {
		const quote = computeRetailDomainPrice({
			wholesaleAmount: 20000,
			wholesaleCurrency: "TZS",
			markupPercent: 25,
			fixedMarkupUsd: 2,
			usdToTzsRate: 2700,
			currency: "TZS",
		});
		// 20000 * 1.25 + (2 * 2700) = 25000 + 5400 = 30400 TZS
		expect(quote.retailAmount).toBe(30400);
		expect(quote.currency).toBe("TZS");
	});

	it("sends X-API-KEY header and handles availability checks & 403 IP whitelist errors", async () => {
		process.env.RESELLER_CO_TZ_ENABLED = "true";
		process.env.RESELLER_CO_TZ_API_KEY = "rct_test_secret_key_123";

		let capturedHeaders: Record<string, string> = {};
		globalThis.fetch = vi.fn(async (_url, init) => {
			capturedHeaders = (init?.headers || {}) as Record<string, string>;
			return new Response(
				JSON.stringify({
					success: true,
					message: "OK",
					data: {
						domain_name: "hatdot.co.tz",
						available: true,
						bookable: true,
						reserved: false,
						premium: false,
						price: {
							registration: 20000,
							renewal: 20000,
							transfer: 20000,
							premium_registration: null,
							premium_sellable: false,
						},
					},
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}) as typeof fetch;

		const provider = new ResellerCoTzProvider();
		const quote = await provider.checkAvailabilityAndQuote("hatdot.co.tz", 1);

		expect(capturedHeaders["X-API-KEY"]).toBe("rct_test_secret_key_123");
		expect(quote.available).toBe(true);
		expect(quote.wholesaleCurrency).toBe("TZS");
		expect(quote.registerPrice).toBe(20000);

		// Simulate 403 IP whitelist rejection
		globalThis.fetch = vi.fn(async () => {
			return new Response(
				JSON.stringify({ success: false, message: "IP not whitelisted" }),
				{ status: 403 },
			);
		}) as typeof fetch;

		await expect(
			provider.checkAvailabilityAndQuote("hatdot.co.tz", 1),
		).rejects.toBeInstanceOf(ResellerCoTzApiError);
	});

	it("recovers safely on registration timeout by checking GET /domains/{domain} instead of duplicating", async () => {
		process.env.RESELLER_CO_TZ_ENABLED = "true";
		process.env.RESELLER_CO_TZ_API_KEY = "rct_test_secret_key_123";

		let callIndex = 0;
		globalThis.fetch = vi.fn(async (url) => {
			callIndex++;
			if (String(url).endsWith("/domains/register")) {
				const err = new Error("Aborted");
				err.name = "AbortError";
				throw err;
			}
			// Subsequent GET /domains/hatdot.co.tz confirms domain was created
			return new Response(
				JSON.stringify({
					success: true,
					data: {
						domain: {
							id: 777,
							domain_name: "hatdot.co.tz",
							status: "active",
							registry_status: "active",
						},
					},
				}),
				{ status: 200 },
			);
		}) as typeof fetch;

		const provider = new ResellerCoTzProvider();
		const res = await provider.registerDomain({
			domainName: "hatdot.co.tz",
			years: 1,
			autoRenew: false,
			privacyHigh: false,
			idempotencyKey: "dom_idem_1",
			contact: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.co.tz",
				address1: "123 Registry Rd",
				city: "Dar es Salaam",
				country: "TZ",
				phone: "+255.754123456",
			},
		});

		expect(callIndex).toBe(2);
		expect(res.status).toBe("active");
		expect(res.providerDomainId).toBe("777");
		expect(res.rawSafeMetadata?.recoveredAfterTimeout).toBe(true);
	});

	it("supports renewal, transfer, nameservers, and DNS management via Reseller.co.tz", async () => {
		process.env.RESELLER_CO_TZ_ENABLED = "true";
		process.env.RESELLER_CO_TZ_API_KEY = "rct_test_secret_key_123";

		globalThis.fetch = vi.fn(async (url, init) => {
			const u = String(url);
			if (u.includes("/renew")) {
				return new Response(
					JSON.stringify({
						success: true,
						data: { domain: { id: 10, domain_name: "hatdot.co.tz", status: "active", expiry_date: "2028-01-01" } },
					}),
					{ status: 200 },
				);
			}
			if (u.includes("/transfer")) {
				return new Response(
					JSON.stringify({
						success: true,
						data: { domain: { id: 10, domain_name: "hatdot.co.tz", status: "pending_transfer" } },
					}),
					{ status: 200 },
				);
			}
			if (u.includes("/nameservers") && init?.method === "POST") {
				return new Response(
					JSON.stringify({
						success: true,
						data: { nameservers: ["ns1.hatdot.com", "ns2.hatdot.com"] },
					}),
					{ status: 200 },
				);
			}
			if (u.endsWith("/dns")) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							dns_service: { id: 1, status: "active", zone: "hatdot.co.tz" },
							records: [{ line: 5, type: "A", name: "@", value: "1.2.3.4", ttl: 14400 }],
						},
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					success: true,
					data: {
						domain: { id: 10, domain_name: "hatdot.co.tz", status: "active", expiry_date: "2027-01-01" },
						records: [],
					},
				}),
				{ status: 200 },
			);
		}) as typeof fetch;

		const provider = new ResellerCoTzProvider();
		const renew = await provider.renewDomain({ domainName: "hatdot.co.tz", years: 1 });
		expect(renew.status).toBe("active");

		const transfer = await provider.transferDomain({
			domainName: "hatdot.co.tz",
			authCode: "EPP-SECRET-123",
			autoRenew: false,
			privacyHigh: false,
			contact: {
				firstName: "Jane",
				lastName: "Doe",
				email: "jane@example.co.tz",
				address1: "123 Registry Rd",
				city: "Dar es Salaam",
				country: "TZ",
				phone: "+255.754123456",
			},
		});
		expect(transfer.status).toBe("pending");

		await provider.updateNameservers("hatdot.co.tz", {
			provider: "custom",
			hosts: ["ns1.hatdot.com", "ns2.hatdot.com"],
		});

		const dns = await provider.listDnsRecords("hatdot.co.tz");
		expect(dns.dnsActive).toBe(true);
		expect(dns.items[0]?.value).toBe("1.2.3.4");
	});

	it("protects registrar internals and admin endpoints from customer access", async () => {
		const sanitized = sanitizeOrderForCustomer({
			id: "ord_1",
			provider: "reseller_co_tz",
			wholesaleAmount: "20000",
			wholesaleCurrency: "TZS",
			wholesaleAmountUsd: "7.41",
			encryptedAuthCode: "enc:v1:abc",
			retailAmount: "30400",
		});
		expect("provider" in sanitized).toBe(false);
		expect("wholesaleAmount" in sanitized).toBe(false);
		expect("encryptedAuthCode" in sanitized).toBe(false);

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
			caller.domainResellerAdmin.getResellerCoTzConfigStatus(),
		).rejects.toThrow();
		await expect(
			caller.domainResellerAdmin.runSyncAndReconciliation(),
		).rejects.toThrow();
	});
});

