import type { Usage } from "@earendil-works/pi-ai";
import { type ExtensionUIContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { createPiStyleApp } from "../../extension-src/pi-style/app/index.js";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { PRIMARY_WIDGET_KEY, SECONDARY_WIDGET_KEY } from "../../extension-src/pi-style/features/status-line/index.js";
import { getUsageFromSessionCacheStats, usageFromSession } from "../../extension-src/pi-style/pi/session-usage.js";

const usage: Usage = {
	input: 10,
	output: 5,
	cacheRead: 2,
	cacheWrite: 1,
	totalTokens: 18,
	cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.02, total: 0.33 },
};
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const config = normalizeConfig({ editor: { enabled: false }, startup: { mode: "off" } });

function fixture(options: { enabled?: boolean; status?: boolean; mode?: "tui" | "print"; hasUI?: boolean } = {}) {
	type Component = { render(width: number): string[]; invalidate(): void; dispose?(): void };
	const widgets = new Map<string, Component>();
	const tui = { requestRender: vi.fn(), invalidate() {} };
	const theme = { fg: (_token: string, text: string) => text };
	const ui = {
		setWidget(key: string, factory: ((tui: unknown, theme: unknown) => Component) | undefined) {
			widgets.get(key)?.dispose?.();
			widgets.delete(key);
			if (factory) widgets.set(key, factory(tui, theme));
		},
		setFooter() {},
	} as unknown as ExtensionUIContext;
	const session = SessionManager.inMemory();
	const entries = vi.spyOn(session, "getEntries");
	const getUsage = vi.fn(() => usageFromSession(session));
	const app = createPiStyleApp({
		...config,
		enabled: options.enabled ?? true,
		statusLine: { ...config.statusLine, enabled: options.status ?? true },
	});
	const start = () =>
		app.sessionStart({
			mode: options.mode ?? "tui",
			hasUI: options.hasUI ?? true,
			ui,
			sessionUsage: { getLeafId: () => session.getLeafId(), getUsage },
		});
	start();
	return {
		app,
		session,
		entries,
		getUsage,
		widgets,
		tui,
		start,
		redraw: () => [...widgets.values()].flatMap((component) => component.render(120)),
	};
}

describe("native redraw usage refresh", () => {
	it("refreshes finalized idle subagent usage outside render, once for both status rows", async () => {
		const host = fixture();
		try {
			expect(host.widgets.has(PRIMARY_WIDGET_KEY)).toBe(true);
			expect(host.widgets.has(SECONDARY_WIDGET_KEY)).toBe(true);
			host.redraw();
			await flush();
			host.getUsage.mockClear();
			host.entries.mockClear();
			// Pi 1.8 appendUsage emits a native entry_appended redraw, including while idle.
			host.session.appendUsage("subagent", "test", "model", usage);
			for (let i = 0; i < 10; i++) host.redraw();
			expect(host.entries).not.toHaveBeenCalled();
			expect(host.app.runtime.current?.snapshot.usage).toBeUndefined();
			await flush();
			expect(host.getUsage).toHaveBeenCalledTimes(1);
			expect(host.app.runtime.current?.snapshot.usage).toMatchObject({ inputTokens: 10, outputTokens: 5, cost: 0.33 });
			expect(host.redraw().join(" ")).toContain("0.33");
			const requests = host.tui.requestRender.mock.calls.length;
			for (let i = 0; i < 200; i++) host.redraw();
			await flush();
			expect(host.getUsage).toHaveBeenCalledTimes(1);
			expect(host.tui.requestRender).toHaveBeenCalledTimes(requests);
			expect(getUsageFromSessionCacheStats(host.session).scannedEntries).toBe(1);
		} finally {
			host.app.sessionShutdown();
		}
	});

	it("does not double count boundary usage and standalone subagent usage", async () => {
		const host = fixture();
		try {
			host.session.appendMessage({
				role: "assistant",
				content: [],
				api: "openai-completions",
				provider: "test",
				model: "model",
				usage,
				stopReason: "stop",
				timestamp: 0,
			});
			host.app.update({ usage: usageFromSession(host.session) });
			host.session.appendUsage("subagent", "test", "model", usage);
			host.redraw();
			await flush();
			expect(host.app.runtime.current?.snapshot.usage?.inputTokens).toBe(20);
			expect(getUsageFromSessionCacheStats(host.session).scannedEntries).toBe(2);
			const revision = host.app.runtime.current?.snapshot.revision;
			host.session.appendCustomEntry("unrelated");
			host.redraw();
			await flush();
			expect(host.app.runtime.current?.snapshot.revision).toBe(revision);
		} finally {
			host.app.sessionShutdown();
		}
	});

	it.each(["dispose", "replace", "disable"])("revokes pending writes on %s", async (action) => {
		const host = fixture();
		const old = host.app.runtime.current;
		if (!old) throw new Error("runtime unavailable");
		try {
			host.session.appendUsage("subagent", "test", "model", usage);
			host.redraw();
			if (action === "replace") host.start();
			else if (action === "disable") host.app.applySession({ enabled: false });
			else host.app.sessionShutdown();
			await flush();
			expect(host.getUsage).not.toHaveBeenCalled();
			expect(old.snapshot.usage).toBeUndefined();
			expect(host.app.runtime.current?.snapshot.usage).toBeUndefined();
		} finally {
			host.app.sessionShutdown();
		}
	});

	it.each([{ enabled: false }, { status: false }, { mode: "print" as const }, { hasUI: false }])(
		"does no aggregation when inactive: %j",
		async (options) => {
			const host = fixture(options);
			try {
				host.session.appendUsage("subagent", "test", "model", usage);
				host.redraw();
				await flush();
				expect(host.getUsage).not.toHaveBeenCalled();
			} finally {
				host.app.sessionShutdown();
			}
		},
	);
});
