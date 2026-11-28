import { assert, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { installStartup, type StartupHost } from "../../extension-src/pi-style/features/startup/index.js";
import {
	installStatusLine,
	type StatusLineWidgetHost,
} from "../../extension-src/pi-style/features/status-line/index.js";

type Component = { render(width: number): string[]; invalidate(): void; dispose?(): void };
const config = normalizeConfig({ startup: { mode: "compact" } });

function fixture() {
	let footer: Component | undefined;
	let header: Component | undefined;
	const unsubscribe = vi.fn();
	const host: StatusLineWidgetHost & StartupHost = {
		mode: "tui",
		hasUI: true,
		setWidget: () => {},
		setFooter: vi.fn((factory) => {
			// Pi 1.7: dispose outgoing -> invoke factory -> assign incoming.
			footer?.dispose?.();
			footer = factory?.(
				{},
				{},
				{
					getGitBranch: () => null,
					getExtensionStatuses: () => new Map(),
					onBranchChange: () => unsubscribe,
				},
			);
		}),
		setHeader: vi.fn((factory) => {
			header?.dispose?.();
			header = factory?.({}, {});
		}),
	};
	return { host, unsubscribe, footer: () => footer, header: () => header };
}

for (const surface of ["footer", "header"] as const) {
	describe(`Pi disposal ordering: ${surface}`, () => {
		function install(fake: ReturnType<typeof fixture>, generation = 1) {
			const installation =
				surface === "footer"
					? installStatusLine({ host: fake.host, config, initialSnapshot: {}, generation })
					: installStartup({ host: fake.host, config, snapshot: { reason: "startup" }, generation });
			assert(installation);
			return installation;
		}
		function replace(fake: ReturnType<typeof fixture>, factory: () => Component) {
			if (surface === "footer") fake.host.setFooter(factory);
			else fake.host.setHeader?.(factory);
		}

		it("preserves a later extension's component during configure and cleanup", () => {
			const fake = fixture();
			const own = install(fake);
			const later = { render: () => ["later"], invalidate: () => {} };
			replace(fake, () => later);
			own.configure(normalizeConfig({ enabled: false, startup: { mode: "off" } }));
			own.dispose();
			expect(fake[surface]()).toBe(later);
			if (surface === "footer") expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
		});

		it("restores native on own cleanup, including repeated cleanup", () => {
			const fake = fixture();
			const own = install(fake);
			expect(fake[surface]()).toBeDefined();
			own.dispose();
			own.dispose();
			expect(fake[surface]()).toBeUndefined();
		});

		it("does not let outgoing installation cleanup erase a reinstall", () => {
			const fake = fixture();
			const first = install(fake);
			const second = install(fake, 2);
			const current = fake[surface]();
			first.dispose();
			expect(fake[surface]()).toBe(current);
			second.dispose();
			expect(fake[surface]()).toBeUndefined();
		});

		it("revokes ownership even when the replacement factory throws", () => {
			const fake = fixture();
			const own = install(fake);
			expect(() =>
				replace(fake, () => {
					throw new Error("replacement failed");
				}),
			).toThrow("replacement failed");
			const setter = surface === "footer" ? fake.host.setFooter : fake.host.setHeader;
			assert(setter);
			const calls = vi.mocked(setter).mock.calls.length;
			own.dispose();
			expect(vi.mocked(setter).mock.calls).toHaveLength(calls);
		});
	});
}

it("reclaims footer ownership after placement reconfiguration and disable/re-enable", () => {
	const fake = fixture();
	const own = installStatusLine({ host: fake.host, config, initialSnapshot: {}, generation: 1 });
	const first = fake.footer();
	own.configure(normalizeConfig({ placement: "above" }));
	expect(fake.footer()).toBeDefined();
	expect(fake.footer()).not.toBe(first);
	own.configure(normalizeConfig({ enabled: false }));
	expect(fake.footer()).toBeUndefined();
	own.configure(config);
	expect(fake.footer()).toBeDefined();
	own.dispose();
	expect(fake.footer()).toBeUndefined();
});

it("startup mode off restores native while ordinary dismissal preserves compact header", () => {
	const fake = fixture();
	const own = installStartup({ host: fake.host, config, snapshot: { reason: "startup" }, generation: 1 });
	assert(own);
	const current = fake.header();
	own.dismiss();
	expect(fake.header()).toBe(current);
	own.configure(normalizeConfig({ startup: { mode: "off" } }));
	expect(fake.header()).toBeUndefined();
	own.dispose();
});
