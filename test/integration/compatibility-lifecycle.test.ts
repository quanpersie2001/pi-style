import { CompactionSummaryMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { targetSpecs } from "../../extension-src/pi-style/pi/compatibility-probe.js";
import { getCompatibilityRecords } from "../../extension-src/pi-style/pi/compatibility-registry.js";
import { createPiStyleSessionCoordinator } from "../../extension-src/pi-style/pi/session-coordinator.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";

const descriptors = () => targetSpecs.map((spec) => Object.getOwnPropertyDescriptor(spec.target, spec.method));
function coordinator(config: unknown = {}, flags: Record<string, boolean> = {}) {
	const host = new FakePiHost({
		flags: {
			"pi-style-core-patches": true,
			"pi-style-message-assistant": true,
			"pi-style-message-special-blocks": true,
			"pi-style-tools": true,
			...flags,
		},
	});
	const session = createPiStyleSessionCoordinator(host.extensionApi, {
		filePort: {
			read: async () => JSON.stringify({ piStyle: { schemaVersion: 1, ...(config as object) } }),
			writeAtomic: async () => {},
		},
		paths: () => ({ globalPath: "global", projectPath: "project" }),
	});
	return { host, session, start: () => session.start({ reason: "startup" }, host.extensionContext) };
}
afterEach(() => {
	for (const spec of targetSpecs) for (const record of getCompatibilityRecords(spec.target)) record.disposer();
});

describe("compatibility handoff lifecycle", () => {
	it.each([
		[{ enabled: false }, {}],
		[{ compatibility: { allowCorePatches: false } }, {}],
		[{}, { "pi-style-core-patches": false }],
	])("retires retained owners before disabled successor gates (%j)", async (config, flags) => {
		const baseline = descriptors();
		const previous = coordinator();
		await previous.start();
		previous.session.shutdown("resume");
		// The switch gap still has styling for render-before-bind.
		expect(descriptors()).not.toEqual(baseline);
		const successor = coordinator(config, flags);
		await successor.start();
		expect(descriptors()).toEqual(baseline);
		successor.session.shutdown("quit");
	});

	it.each(["reload", "quit"] as const)("restores immediately on %s without a successor", async (reason) => {
		const baseline = descriptors();
		const current = coordinator();
		await current.start();
		current.session.shutdown(reason);
		expect(descriptors()).toEqual(baseline);
	});

	it("uses native cached rows during enabled reload, then styles new rows after start", async () => {
		initTheme("dark", false);
		const baseline = descriptors();
		const current = coordinator();
		await current.start();
		current.session.shutdown("reload");
		expect(descriptors()).toEqual(baseline);
		const message = { role: "compactionSummary" as const, summary: "reload summary", tokensBefore: 1234, timestamp: 1 };
		// Pi rebuilds this component before the successor's session_start.
		const cached = new CompactionSummaryMessageComponent(message);
		const nativeRows = cached.render(80);
		await current.session.start({ reason: "reload" }, current.host.extensionContext);
		expect(cached.render(80)).toEqual(nativeRows);
		const fresh = new CompactionSummaryMessageComponent(message);
		expect(fresh.render(80)).not.toEqual(nativeRows);
		current.session.shutdown("quit");
	});

	it("does not overwrite a later prototype owner on removal", async () => {
		const current = coordinator();
		const spec = targetSpecs[0];
		if (!spec) throw new Error("missing compatibility surface");
		const baseline = Object.getOwnPropertyDescriptor(spec.target, spec.method);
		if (!baseline) throw new Error("missing native descriptor");
		await current.start();
		const later = () => [];
		Object.defineProperty(spec.target, spec.method, { ...baseline, value: later });
		try {
			current.session.shutdown("reload");
			expect(Reflect.get(spec.target, spec.method)).toBe(later);
		} finally {
			Object.defineProperty(spec.target, spec.method, baseline);
		}
	});

	it("reapplies hidden-label state after live reconciliation and honors all enablement", async () => {
		const current = coordinator();
		await current.start();
		expect(current.host.hiddenThinkingLabel).toBe("");
		current.session.app.applySession({ enabled: false });
		expect(current.host.hiddenThinkingLabel).toBeUndefined();
		current.session.app.applySession({ enabled: true });
		expect(current.host.hiddenThinkingLabel).toBe("");
		current.session.app.applySession({ messages: { enabled: false } });
		expect(current.host.hiddenThinkingLabel).toBeUndefined();
		current.session.app.applySession({ messages: { enabled: true } });
		expect(current.host.hiddenThinkingLabel).toBe("");
		current.session.shutdown("quit");
	});

	it("exposes live teammate predicates rather than registration availability", async () => {
		const current = coordinator();
		expect(current.session.teammateMessagesEnabled()).toBe(false);
		await current.start();
		expect(current.session.teammateMessagesEnabled()).toBe(true);
		expect(current.session.teammateToolsEnabled()).toBe(true);
		current.session.app.applySession({ messages: { enabled: false }, tools: { enabled: false } });
		expect(current.session.teammateMessagesEnabled()).toBe(false);
		expect(current.session.teammateToolsEnabled()).toBe(false);
		current.session.shutdown("quit");
	});
});
