import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { targetSpecs } from "../../extension-src/pi-style/pi/compatibility-probe.js";
import { getCompatibilityRecords } from "../../extension-src/pi-style/pi/compatibility-registry.js";
import { createPiStyleSessionCoordinator } from "../../extension-src/pi-style/pi/session-coordinator.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";
import { createFakeTheme } from "../helpers/fake-theme.js";

function injectedSettings(config: unknown) {
	let document = JSON.stringify({ piStyle: { schemaVersion: 1, ...(config as Record<string, unknown>) } });
	return {
		port: {
			read: async (path: string) => (path === "global" ? document : "{}"),
			writeAtomic: async (_path: string, content: string) => {
				document = content;
			},
		},
		paths: () => ({ globalPath: "global", projectPath: "project" }),
	};
}

describe("pi-style auto theme", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		// The coordinator installs Tier C patches when the host is certified;
		// restore every wrapper so the shared prototype registry stays clean.
		for (const spec of targetSpecs) {
			for (const record of getCompatibilityRecords(spec.target)) record.disposer();
		}
	});

	const startCoordinator = async (host: FakePiHost, config: unknown, reason = "startup") => {
		const settings = injectedSettings(config);
		const coordinator = createPiStyleSessionCoordinator(host.extensionApi, {
			filePort: settings.port,
			paths: settings.paths,
		});
		await coordinator.start({ reason }, host.extensionContext);
		return coordinator;
	};

	it.each(["reload", "new", "resume", "fork"] as const)(
		"leaves %s themes to later handlers and the native post-bind reset without scheduled writes",
		async (reason) => {
			const dark = createFakeTheme({ name: "dark" });
			const titanium = createFakeTheme({ name: "titanium" });
			const userTheme = createFakeTheme({ name: "user-choice" });
			const host = new FakePiHost({ themeName: "dark", themes: { dark, titanium } });
			const initialTheme = host.theme;
			const setTheme = vi.spyOn(host.extensionContext.ui, "setTheme");
			const settings = injectedSettings({});
			const coordinator = createPiStyleSessionCoordinator(host.extensionApi, {
				filePort: settings.port,
				paths: settings.paths,
			});
			host.extensionApi.on("session_start", (event, ctx) => coordinator.start(event, ctx));
			host.extensionApi.on("session_start", async () => {
				await new Promise((resolve) => setTimeout(resolve, 25));
				host.theme = userTheme;
			});
			const rebind = host.emit("session_start", { type: "session_start", reason });
			await vi.advanceTimersByTimeAsync(0);
			expect(host.theme).toBe(initialTheme);
			expect(setTheme).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(25);
			await rebind;
			expect(host.theme).toBe(userTheme);
			// Native Pi applies the saved theme only after all handlers settle.
			host.theme = dark;
			await vi.advanceTimersByTimeAsync(1000);
			expect(host.theme).toBe(dark);
			host.theme = userTheme;
			await vi.advanceTimersByTimeAsync(1000);
			expect(host.theme).toBe(userTheme);
			expect(setTheme).not.toHaveBeenCalled();
			coordinator.shutdown("quit");
		},
	);

	it("does not carry startup theme ownership into a later TUI rebind", async () => {
		const dark = createFakeTheme({ name: "dark" });
		const titanium = createFakeTheme({ name: "titanium" });
		const host = new FakePiHost({ themeName: "dark", themes: { dark, titanium } });
		const coordinator = await startCoordinator(host, {});
		expect(host.setThemeCalls).toEqual(["titanium"]);
		coordinator.shutdown("resume");
		await coordinator.start({ reason: "resume" }, host.extensionContext);
		host.theme = dark;
		await vi.advanceTimersByTimeAsync(1000);
		expect(host.theme).toBe(dark);
		expect(host.setThemeCalls).toEqual(["titanium"]);
		coordinator.shutdown("quit");
	});

	it("auto-applies titanium only at initial TUI startup when the active theme differs", async () => {
		const host = new FakePiHost({
			themeName: "dark",
			themes: { dark: createFakeTheme({ name: "dark" }), titanium: createFakeTheme({ name: "titanium" }) },
		});
		const setTheme = vi.spyOn(host.extensionContext.ui, "setTheme");
		const coordinator = await startCoordinator(host, {});
		expect(setTheme).toHaveBeenCalledWith(host.theme);
		expect(typeof setTheme.mock.calls[0]?.[0]).toBe("object");
		expect(host.setThemeCalls).toEqual(["titanium"]);
		expect(host.theme.name).toBe("titanium");
		vi.advanceTimersByTime(1000);
		expect(setTheme).toHaveBeenCalledTimes(1);
		coordinator.shutdown();
	});

	it("skips the switch when titanium is already the active theme", async () => {
		const host = new FakePiHost({
			themeName: "titanium",
			themes: { titanium: createFakeTheme({ name: "titanium" }) },
		});
		const coordinator = await startCoordinator(host, {});
		vi.advanceTimersByTime(0);
		expect(host.setThemeCalls).toEqual([]);
		expect(host.theme.name).toBe("titanium");
		coordinator.shutdown();
	});

	it("respects theme.autoApply off", async () => {
		const host = new FakePiHost({
			themeName: "dark",
			themes: { dark: createFakeTheme({ name: "dark" }), titanium: createFakeTheme({ name: "titanium" }) },
		});
		const coordinator = await startCoordinator(host, { theme: { autoApply: "off" } });
		vi.advanceTimersByTime(0);
		expect(host.setThemeCalls).toEqual([]);
		expect(host.theme.name).toBe("dark");
		coordinator.shutdown();
	});

	it("never passes an unresolvable theme name to Pi's setTheme", async () => {
		// No titanium in the registry: the coordinator must not call setTheme,
		// because Pi's setTheme falls back to the dark theme on load error.
		const host = new FakePiHost({
			themeName: "dark",
			themes: { dark: createFakeTheme({ name: "dark" }) },
		});
		const coordinator = await startCoordinator(host, {});
		vi.advanceTimersByTime(0);
		expect(host.setThemeCalls).toEqual([]);
		expect(host.theme.name).toBe("dark");
		coordinator.shutdown();
	});

	it("ignores Pi settings-level light/dark pairs rather than saving or guessing", async () => {
		const host = new FakePiHost({
			themeName: "dark",
			themes: {
				dark: createFakeTheme({ name: "dark" }),
				"titanium-light": createFakeTheme({ name: "titanium-light" }),
				titanium: createFakeTheme({ name: "titanium" }),
			},
		});
		const coordinator = await startCoordinator(host, { theme: { autoApply: "titanium-light/titanium" } });
		vi.advanceTimersByTime(0);
		expect(host.setThemeCalls).toEqual([]);
		expect(host.theme.name).toBe("dark");
		coordinator.shutdown("quit");
	});

	it("keeps non-TUI sessions untouched", async () => {
		const host = new FakePiHost({
			mode: "rpc",
			themeName: "dark",
			themes: { dark: createFakeTheme({ name: "dark" }), titanium: createFakeTheme({ name: "titanium" }) },
		});
		const coordinator = await startCoordinator(host, {});
		vi.advanceTimersByTime(0);
		expect(host.setThemeCalls).toEqual([]);
		expect(host.theme.name).toBe("dark");
		coordinator.shutdown();
	});
});
