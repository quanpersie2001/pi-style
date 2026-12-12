import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { createCompatibilityCoordinator } from "../../extension-src/pi-style/pi/compatibility-coordinator.js";
import * as probe from "../../extension-src/pi-style/pi/compatibility-probe.js";

afterEach(() => vi.restoreAllMocks());

describe("per-surface compatibility diagnostics", () => {
	it("uses exact installed subtypes, exact failures and special-block authorization", () => {
		const fixture = probe.probePiCompatibility("1.10.0");
		probe.disposePiCompatibilityProbe(fixture);
		vi.spyOn(probe, "probePiCompatibility").mockReturnValue({
			...fixture,
			recordSnapshots: fixture.recordSnapshots.filter((record) => record.subtype === "native-assistant-message"),
			unsupported: [{ subtype: "tool-call-renderer", method: "getCallRenderer", reason: "install failed" }],
		});
		const config = normalizeConfig({});
		const coordinator = createCompatibilityCoordinator();
		coordinator.captureAuthorization(true, true, false, true, false);
		coordinator.install(config, true);
		const state = coordinator.state(config);
		expect(state.installed).toBe(true);
		expect(state.assistantMessage).toMatchObject({ installed: true, failed: false });
		expect(state.specialBlocks).toMatchObject({ authorized: false, installed: false, failed: false });
		expect(state.compactionTranscript).toMatchObject({ authorized: true, installed: false, failed: false });
		expect(state.tools).toMatchObject({ installed: false, failed: true });
	});

	it("does not call an empty/fallback report an installed surface", () => {
		const fixture = probe.probePiCompatibility("1.10.0");
		probe.disposePiCompatibilityProbe(fixture);
		vi.spyOn(probe, "probePiCompatibility").mockReturnValue({ ...fixture, recordSnapshots: [] });
		const config = normalizeConfig({});
		const coordinator = createCompatibilityCoordinator();
		coordinator.captureAuthorization(true, true, true, true, false);
		coordinator.install(config, true);
		expect(coordinator.state(config).installed).toBe(false);
	});
});
