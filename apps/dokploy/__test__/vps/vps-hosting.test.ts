import { describe, expect, it, vi } from "vitest";
import {
	calculateBillingPeriodEnd,
	calculateVpsOrderAmounts,
	encryptVpsPassword,
	decryptVpsPassword,
	generateSecureRootPassword,
	hashRevealToken,
	isChecklistComplete,
	isValidIpv4,
	isValidIpv6,
	sanitizeAuditMetadata,
	validateOrderTransition,
	validateSshPublicKey,
} from "@dokploy/server";
import { appRouter } from "@/server/api/root";

describe("HatDot VPS Hosting — Security, Provisioning, Billing & Authorization", () => {
	describe("1. Credential Security & SSH Key Validation", () => {
		it("generates high-entropy CSPRNG root passwords", () => {
			const pw1 = generateSecureRootPassword(22);
			const pw2 = generateSecureRootPassword(22);
			expect(pw1).toHaveLength(22);
			expect(pw1).not.toBe(pw2);
			expect(/[A-Z]/.test(pw1)).toBe(true);
			expect(/[a-z]/.test(pw1)).toBe(true);
			expect(/[0-9]/.test(pw1)).toBe(true);
		});

		it("encrypts and decrypts VPS root passwords with AES-256-GCM envelope", () => {
			const plain = "Sup3rS3cret!VpsRoot#2026";
			const cipher = encryptVpsPassword(plain);
			expect(cipher.startsWith("enc:vps:v1:")).toBe(true);
			expect(cipher).not.toContain(plain);
			expect(decryptVpsPassword(cipher)).toBe(plain);
		});

		it("hashes one-time reveal tokens with SHA-256", () => {
			const raw = "abcdef1234567890abcdef1234567890";
			const h1 = hashRevealToken(raw);
			const h2 = hashRevealToken(raw);
			expect(h1).toBe(h2);
			expect(h1).toHaveLength(64);
			expect(h1).not.toBe(raw);
		});

		it("accepts valid ssh-ed25519 public keys and rejects private keys", () => {
			// Valid 32-byte ed25519 base64 payload
			const fakeEd25519Body = Buffer.alloc(51, 7).toString("base64");
			const valid = validateSshPublicKey(`ssh-ed25519 ${fakeEd25519Body} user@hatdot`);
			expect(valid.keyType).toBe("ssh-ed25519");
			expect(valid.fingerprint.startsWith("SHA256:")).toBe(true);

			expect(() =>
				validateSshPublicKey("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"),
			).toThrow(/Private SSH keys are strictly prohibited/i);

			expect(() =>
				validateSshPublicKey("-----BEGIN RSA PRIVATE KEY-----\nabc"),
			).toThrow(/Private SSH keys are strictly prohibited/i);
		});

		it("redacts sensitive fields from audit log metadata", () => {
			const sanitized = sanitizeAuditMetadata({
				vpsId: "HD-VPS-0001",
				rootPassword: "plaintext-password",
				revealToken: "secret-token",
				nested: { privateKey: "priv", safe: "ok" },
			});
			expect(sanitized).toEqual({
				vpsId: "HD-VPS-0001",
				rootPassword: "[REDACTED]",
				revealToken: "[REDACTED]",
				nested: { privateKey: "[REDACTED]", safe: "ok" },
			});
		});
	});

	describe("2. Infrastructure Validation & Order State Machine", () => {
		it("validates IPv4 and IPv6 addresses accurately", () => {
			expect(isValidIpv4("185.100.20.45")).toBe(true);
			expect(isValidIpv4("999.100.20.45")).toBe(false);
			expect(isValidIpv4("not-an-ip")).toBe(false);
			expect(isValidIpv6("2001:db8::1")).toBe(true);
			expect(isValidIpv6("invalid-v6")).toBe(false);
		});

		it("requires all 10 security checklist items to pass before handover", () => {
			const full = {
				vpsAccessible: true,
				correctOsInstalled: true,
				securityUpdatesApplied: true,
				rootAuthConfigured: true,
				firewallConfigured: true,
				sshAccessWorks: true,
				specsVerified: true,
				backupPolicyConfigured: true,
				initialCredentialsReady: true,
				readyForHandover: true,
			};
			expect(isChecklistComplete(full)).toBe(true);
			expect(isChecklistComplete({ ...full, firewallConfigured: false })).toBe(false);
			expect(isChecklistComplete(null)).toBe(false);
		});

		it("enforces valid VPS order state transitions", () => {
			expect(validateOrderTransition("pending_payment", "pending_provisioning")).toBe(true);
			expect(validateOrderTransition("pending_provisioning", "active")).toBe(true);
			expect(validateOrderTransition("refunded", "active")).toBe(false);
			expect(validateOrderTransition("cancelled", "active")).toBe(false);
		});
	});

	describe("3. Billing Calculations", () => {
		it("calculates server-side order totals with setup fee and backup add-on", () => {
			const mockPlan: any = {
				name: "VPS Basic",
				monthlyPrice: "45000",
				quarterlyPrice: "125000",
				semiannualPrice: "240000",
				annualPrice: "450000",
				setupFee: "5000",
				backupsIncluded: false,
				backupAddonPriceMonthly: "10000",
			};

			const quarterlyWithBackups = calculateVpsOrderAmounts(mockPlan, "quarterly", true);
			expect(quarterlyWithBackups.subtotalAmount).toBe(125000);
			expect(quarterlyWithBackups.setupFeeAmount).toBe(5000);
			expect(quarterlyWithBackups.backupAddonAmount).toBe(30000); // 10000 * 3 months
			expect(quarterlyWithBackups.totalAmount).toBe(160000);
		});

		it("computes billing period end dates accurately", () => {
			const start = new Date("2026-01-15T00:00:00.000Z");
			const annualEnd = calculateBillingPeriodEnd(start, "annual");
			expect(annualEnd.getUTCFullYear()).toBe(2027);
			expect(annualEnd.getUTCMonth()).toBe(0);
		});
	});

	describe("4. Role-Based Authorization & Privilege Escalation Protection", () => {
		it("blocks unauthenticated callers from customer VPS endpoints", async () => {
			const caller = appRouter.createCaller({
				session: null,
				user: null,
				db: {} as any,
				req: {} as any,
				res: {} as any,
			});

			await expect(caller.vps.listInstances()).rejects.toThrow(/UNAUTHORIZED/i);
			await expect(caller.vps.listOrders()).rejects.toThrow(/UNAUTHORIZED/i);
		});

		it("blocks non-admin customers from all vpsAdmin endpoints", async () => {
			const caller = appRouter.createCaller({
				session: { activeOrganizationId: "org-cust-1" } as any,
				user: {
					id: "user-cust-1",
					email: "cust@example.com",
					role: "owner",
					ownerId: "user-cust-1",
					isPlatformAdmin: false,
				} as any,
				db: {} as any,
				req: {} as any,
				res: {} as any,
			});

			await expect(caller.vpsAdmin.getOverview()).rejects.toThrow(
				/Platform administrator access required/i,
			);
			await expect(caller.vpsAdmin.listInventory()).rejects.toThrow(
				/Platform administrator access required/i,
			);
			await expect(caller.vpsAdmin.listAuditLogs()).rejects.toThrow(
				/Platform administrator access required/i,
			);
		});
	});
});

