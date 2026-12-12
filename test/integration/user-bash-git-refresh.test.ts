import { type ExtensionUIContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPiStyleRuntime } from "../../extension-src/pi-style/app/runtime.js";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { bashRevisionFromSession, usageFromSession } from "../../extension-src/pi-style/pi/session-usage.js";

afterEach(() => vi.useRealTimers());

describe("direct bash completion Git refresh", () => {
	it("waits for finalized history, coalesces redraws, and releases pending work on disposal", async () => {
		vi.useFakeTimers();
		const session = SessionManager.inMemory();
		const widgets = new Map<string, { render(width: number): string[] }>();
		const run = vi.fn(async () => ({ stdout: "## main\n", stderr: "", code: 0 }));
		const ui = {
			setWidget(
				key: string,
				factory: ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined,
			) {
				widgets.delete(key);
				if (factory)
					widgets.set(key, factory({ requestRender() {}, invalidate() {} }, { fg: (_: string, text: string) => text }));
			},
			setFooter() {},
		} as unknown as ExtensionUIContext;
		const runtime = createPiStyleRuntime({
			mode: "tui",
			hasUI: true,
			cwd: "/repo",
			ui,
			config: normalizeConfig({ editor: { enabled: false }, startup: { mode: "off" } }),
			gitRunner: { run },
			sessionUsage: {
				getLeafId: () => session.getLeafId(),
				getUsage: () => usageFromSession(session),
				getBashRevision: () => bashRevisionFromSession(session),
			},
		});
		const redraw = () => {
			for (const widget of widgets.values()) widget.render(100);
		};
		try {
			await vi.advanceTimersByTimeAsync(0);
			expect(run).toHaveBeenCalledTimes(1);
			// A command may run for arbitrarily longer than the old 250ms guess.
			redraw();
			await vi.advanceTimersByTimeAsync(5_000);
			expect(run).toHaveBeenCalledTimes(1);
			session.appendMessage({
				role: "bashExecution",
				command: "sleep 5; touch x",
				output: "",
				exitCode: 0,
				cancelled: false,
				truncated: false,
				timestamp: 1,
			});
			// A later entry must not hide a deferred !! result flushed at agent_end.
			session.appendCustomEntry("after-bash");
			for (let i = 0; i < 20; i++) redraw();
			await vi.advanceTimersByTimeAsync(249);
			expect(run).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(run).toHaveBeenCalledTimes(2);
			session.appendCustomEntry("unrelated");
			redraw();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(run).toHaveBeenCalledTimes(2);
			session.appendMessage({
				role: "bashExecution",
				command: "touch y",
				output: "",
				exitCode: 0,
				cancelled: false,
				truncated: false,
				timestamp: 2,
			});
			redraw();
			await vi.advanceTimersByTimeAsync(0);
			runtime.dispose();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(run).toHaveBeenCalledTimes(2);
		} finally {
			runtime.dispose();
		}
	});
});
