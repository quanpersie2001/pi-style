import { afterEach, describe, expect, it, vi } from "vitest";
import { targetSpecs } from "../../extension-src/pi-style/pi/compatibility-probe.js";
import { getCompatibilityRecords } from "../../extension-src/pi-style/pi/compatibility-registry.js";
import { createPiStyleSessionCoordinator } from "../../extension-src/pi-style/pi/session-coordinator.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";
import { createFakeTheme } from "../helpers/fake-theme.js";

afterEach(() => {
	for (const spec of targetSpecs) {
		for (const record of getCompatibilityRecords(spec.target)) record.disposer();
	}
});

describe("global disable auto-theme gate", () => {
	it.each([false, true])("enabled=%s gates theme resolution and selection", async (enabled) => {
		const host = new FakePiHost({
			themeName: "dark",
			themes: { dark: createFakeTheme({ name: "dark" }), titanium: createFakeTheme({ name: "titanium" }) },
		});
		const resolve = vi.spyOn(host.extensionContext.ui, "getTheme");
		const coordinator = createPiStyleSessionCoordinator(host.extensionApi, {
			filePort: {
				read: async (path) => (path === "global" ? JSON.stringify({ piStyle: { schemaVersion: 1, enabled } }) : "{}"),
				writeAtomic: async () => {},
			},
			paths: () => ({ globalPath: "global", projectPath: "project" }),
		});
		try {
			await coordinator.start({ reason: "startup" }, host.extensionContext);
			expect(host.setThemeCalls).toEqual(enabled ? ["titanium"] : []);
			expect(host.theme.name).toBe(enabled ? "titanium" : "dark");
			if (!enabled) expect(resolve).not.toHaveBeenCalled();
		} finally {
			coordinator.shutdown();
			resolve.mockRestore();
		}
	});
});
