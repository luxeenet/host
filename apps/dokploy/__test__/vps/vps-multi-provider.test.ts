import { getProviderCapabilities, getVpsProvider } from "@dokploy/server";
import { describe, expect, it } from "vitest";
import { appRouter } from "@/server/api/root";

describe("HatDot Multi-Provider VPS Architecture", () => {
	it("routes provider types to the correct adapter", () => {
		expect(getVpsProvider("manual").id).toBe("manual");
		expect(getVpsProvider("spaceship").id).toBe("manual");
		expect(getVpsProvider("hetzner").id).toBe("hetzner");
		expect(getVpsProvider("contabo").id).toBe("contabo");
		expect(getVpsProvider(undefined).id).toBe("manual");
	});

	it("reports accurate provider capabilities for UI & operation routing", () => {
		const manualCaps = getProviderCapabilities("manual");
		expect(manualCaps.autoProvision).toBe(false);
		expect(manualCaps.rebootInstance).toBe(false);
		expect(manualCaps.getMetrics).toBe(false);

		const hetznerCaps = getProviderCapabilities("hetzner");
		expect(hetznerCaps.autoProvision).toBe(true);
		expect(hetznerCaps.rebootInstance).toBe(true);
		expect(hetznerCaps.getMetrics).toBe(true);
		expect(hetznerCaps.resetPassword).toBe(true);

		const contaboCaps = getProviderCapabilities("contabo");
		expect(contaboCaps.autoProvision).toBe(true);
		expect(contaboCaps.rebootInstance).toBe(true);
		expect(contaboCaps.getMetrics).toBe(false);
		expect(contaboCaps.resetPassword).toBe(false);
	});

	it("returns admin_assisted for manual/Spaceship adapter operations", async () => {
		const manual = getVpsProvider("spaceship");
		const res = await manual.rebootInstance("srv_1");
		expect(res.supported).toBe(false);
		expect(res.status).toBe("admin_assisted");

		const metrics = await manual.getMetrics("srv_1");
		expect(metrics.supported).toBe(false);
	});

	it("blocks non-platform-admin users from vpsAdmin provider endpoints", async () => {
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

		await expect(caller.vpsAdmin.getProviderStatuses()).rejects.toThrow();
		await expect(caller.vpsAdmin.reconcileProviders()).rejects.toThrow();
	});
});

