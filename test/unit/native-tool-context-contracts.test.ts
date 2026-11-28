import type { ExtensionAPI, MessageRenderer, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTeammateMessageRenderers } from "../../extension-src/pi-style/features/messages/teammates.js";
import { EMPTY_BATCH_COMPONENT, resetBatchRegistry } from "../../extension-src/pi-style/features/tools/boxed/batch.js";
import { renderGitDiffResult } from "../../extension-src/pi-style/features/tools/boxed/git.js";
import { renderBoxedToolCall, renderBoxedToolResult } from "../../extension-src/pi-style/features/tools/boxed/index.js";
import {
	recordExecutionEnded,
	recordExecutionStarted,
	setToolsRenderConfig,
	stopAllElapsedTickers,
} from "../../extension-src/pi-style/features/tools/boxed/session-config.js";
import {
	type BoxedToolContext,
	resultElapsedMs,
	stateElapsedMs,
	toolExpandHint,
} from "../../extension-src/pi-style/features/tools/boxed/shared.js";
import { createToolDecorationOwner } from "../../extension-src/pi-style/features/tools/index.js";
import {
	createPublicToolRenderers,
	detachedToolRenderers,
} from "../../extension-src/pi-style/features/tools/public-renderers.js";
import { registerTeammateToolRenderers } from "../../extension-src/pi-style/pi/teammate-tool-renderers.js";
import { stripAnsi, visibleWidth } from "../../extension-src/pi-style/shared/ansi.js";
import { AdaptiveDiffComponent, buildSplitRows } from "../../extension-src/pi-style/shared/split-diff.js";
import { createFakeTheme } from "../helpers/fake-theme.js";

const theme = createFakeTheme();
const context = (patch: Partial<BoxedToolContext> = {}): BoxedToolContext => ({
	args: { command: "printf hello" },
	toolCallId: "t2",
	state: {},
	cwd: "/tmp",
	invalidate() {},
	executionStarted: true,
	argsComplete: true,
	isPartial: false,
	expanded: false,
	showImages: false,
	isError: false,
	lastComponent: undefined,
	...patch,
});
const result = { content: [{ type: "text" as const, text: "hello" }], details: undefined };
const options = { expanded: false, isPartial: false };
const plain = (component: { render(width: number): string[] } | undefined, width = 100) => {
	if (!component) throw new Error("missing component");
	return component.render(width).map(stripAnsi);
};
function required<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("missing renderer");
	return value;
}
const box = () => ({ paddingX: 1, paddingY: 1, setBgFn: vi.fn() });

afterEach(() => {
	resetBatchRegistry();
	stopAllElapsedTickers();
	vi.restoreAllMocks();
	setToolsRenderConfig({ maxCollapsedLines: 10 });
});

describe("native timing and hints", () => {
	it.each([0, 4230])(
		"uses persisted duration %s without a local start, including on repeated resumed renders",
		(durationMs) => {
			const ctx = context({ executionStarted: false, durationMs });
			for (let pass = 0; pass < 2; pass++) {
				const output = plain(renderBoxedToolResult("bash", result, options, theme, ctx)).join("\n");
				expect(output).toContain(`${(durationMs / 1000).toFixed(2)}s`);
				expect(stateElapsedMs(ctx)).toBe(durationMs);
			}
		},
	);
	it("keeps live and legacy local clocks, ignoring invalid durations", () => {
		const state = {};
		recordExecutionStarted(state, true);
		expect(stateElapsedMs(context({ state, durationMs: 999999, isPartial: true }))).toBeLessThan(999999);
		for (const durationMs of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(stateElapsedMs(context({ state, durationMs }))).toBeGreaterThanOrEqual(0);
		}
		expect(stateElapsedMs(context({ executionStarted: false }))).toBeUndefined();
	});
	it("prefers the host-local hint, supports keyText-only hosts, and only falls back on old hosts", () => {
		const keyHint = vi.fn((_key: string, description: string) => `alt+x ${description}`);
		expect(toolExpandHint({ keyHint })).toBe("alt+x for more");
		expect(keyHint).toHaveBeenCalledWith("app.tools.expand", "for more");
		expect(toolExpandHint({ keyText: () => "alt+y" }, "more")).toBe("alt+y more");
		expect(toolExpandHint({ keyText: () => "" })).toBe("");
		expect(toolExpandHint({})).toBe("Ctrl+O for more");
	});
	it("uses remapped hints in boxed write and fallback results", () => {
		setToolsRenderConfig({ maxCollapsedLines: 1 });
		const ctx = context({ args: { path: "a.ts", content: "a\nb\nc" }, keyText: () => "alt+x" });
		const call = renderBoxedToolCall("write", ctx.args, theme, ctx);
		renderBoxedToolResult("write", result, options, theme, ctx);
		expect(plain(call).join("\n")).toContain("alt+x");
		const output = { content: [{ type: "text", text: Array.from({ length: 15 }, () => "line").join("\n") }] };
		expect(plain(renderBoxedToolResult("unknown", output, options, theme, ctx)).join("\n")).toContain("alt+x");
	});

	it("uses host keys for detached and teammate message expansion hints", () => {
		setToolsRenderConfig({ maxCollapsedLines: 1 });
		const ctx = context({ keyHint: (_key, description) => `alt+d ${description}` });
		const renderer = required(detachedToolRenderers("read"));
		const output = { content: [{ type: "text" as const, text: "one\ntwo\nthree" }] };
		expect(plain(renderer.renderResult?.(output, options, theme, ctx as never)).join("\n")).toContain("alt+d");
		const renderers = new Map<string, MessageRenderer>();
		registerTeammateMessageRenderers({
			registerMessageRenderer: (name: string, callback: MessageRenderer) => {
				renderers.set(name, callback);
			},
		} as unknown as ExtensionAPI);
		const message = { customType: "teammate-message", content: "Message from @lead: hello", details: { from: "lead" } };
		const component = required(renderers.get("teammate-message"))(
			message as never,
			{ expanded: false, keyText: () => "alt+m" } as never,
			theme,
		);
		expect(plain(component).join("\n")).toContain("alt+m to expand");
	});
});

describe("self-shell padding", () => {
	it.each([0, 1, 2, 8, 20, 80])("bounds detached call/result lines at width %s", (width) => {
		const renderer = required(detachedToolRenderers("read"));
		const ctx = context({ outputPad: 3 });
		for (const component of [
			renderer.renderCall?.(ctx.args, theme, ctx as never),
			renderer.renderResult?.(result, options, theme, ctx as never),
		]) {
			for (const line of component?.render(width) ?? []) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});
	it("pads detached output exactly once, not in the default-shell public adapter", () => {
		const renderer = required(detachedToolRenderers("read"));
		const zero = plain(renderer.renderCall?.(context().args, theme, context({ outputPad: 0 }) as never), 76);
		const padded = plain(renderer.renderCall?.(context().args, theme, context({ outputPad: 2 }) as never), 80);
		expect(padded).toEqual(zero.map((line) => `  ${line}  `));
		const native = vi.fn(() => ({ render: () => ["native"], invalidate() {} }));
		const route = createPublicToolRenderers();
		const selected = route.resolver("read", () => ({ renderCall: native }));
		expect(plain(selected?.renderCall?.({}, theme, context({ outputPad: 2 }) as never))).toEqual(["native"]);
	});
	it("forwards native context and applies teammate self-shell padding once", () => {
		let resolver: (name: string, next: () => ToolRenderers | undefined) => ToolRenderers | undefined = () => undefined;
		registerTeammateToolRenderers({
			registerToolRenderer: (value: typeof resolver) => {
				resolver = value;
			},
		} as unknown as ExtensionAPI);
		const renderer = required(resolver("send_message", () => undefined));
		const ctx = context({
			args: { target: "lead", message: "hello" },
			outputPad: 2,
			keyText: () => "alt+z",
			durationMs: 0,
		});
		const lines = plain(renderer.renderCall?.(ctx.args, theme, ctx as never));
		expect(lines[0]).toMatch(/^ {2}.*alt\+z.* {2}$/);
		expect(lines[0]).not.toMatch(/^ {4}/);
	});
});

describe("private layout fail-closed", () => {
	it.each([
		{},
		{ contentBox: {} },
		{ contentBox: { paddingX: 1, paddingY: 1 } },
		{ contentBox: box(), getRenderShell: () => "unknown" },
		{
			contentBox: box(),
			getRenderShell() {
				throw new Error("unsupported shell");
			},
		},
	])("preserves callbacks without a supported container: %j", (instance) => {
		const owner = createToolDecorationOwner({ style: "compact-box" });
		const callback = vi.fn(() => ({ render: () => ["native"], invalidate() {} }));
		expect(owner.decorateToolRendererSelection("tool-call-renderer", () => callback, instance, [])).toBe(callback);
		expect(owner.decorateToolRendererSelection("tool-result-renderer", () => undefined, instance, [])).toBeUndefined();
		owner.dispose();
	});
	it("never reads accessor containers or overwrites another self-shell renderer", () => {
		const owner = createToolDecorationOwner({ style: "compact-box" });
		const getter = vi.fn(() => box());
		const instance = Object.defineProperty({}, "contentBox", { get: getter });
		const callback = () => undefined;
		expect(owner.decorateToolRendererSelection("tool-call-renderer", () => callback, instance, [])).toBe(callback);
		expect(getter).not.toHaveBeenCalled();
		expect(
			owner.decorateToolRendererSelection(
				"tool-call-renderer",
				() => callback,
				{ contentBox: box(), getRenderShell: () => "self" },
				[],
			),
		).toBe(callback);
		owner.dispose();
	});
	it("keeps certified quiet-tool batching and hides empty members on a supported layout", () => {
		const owner = createToolDecorationOwner({ style: "compact-box" });
		const first = { toolName: "read", contentBox: box() };
		const second = { toolName: "read", contentBox: box(), hideComponent: false };
		const invoke = (instance: object, id: string) => {
			const callback = owner.decorateToolRendererSelection(
				"tool-call-renderer",
				() => () => undefined,
				instance,
				[],
			) as (...args: unknown[]) => unknown;
			const ctx = context({ args: { path: `${id}.ts` }, toolCallId: id });
			return callback(ctx.args, theme, ctx);
		};
		invoke(first, "first");
		expect(invoke(second, "second")).toBe(EMPTY_BATCH_COMPONENT);
		expect(second.hideComponent).toBe(true);
		expect(first.contentBox.paddingX).toBe(0);
		owner.dispose();
		expect(first.contentBox.paddingY).toBe(1);
	});
});

describe("reviewed persisted timing precedence", () => {
	function timedContext(patch: Partial<BoxedToolContext> = {}) {
		const now = vi.spyOn(performance, "now").mockReturnValue(100);
		const ctx = context(patch);
		recordExecutionStarted(ctx.state, true);
		now.mockReturnValue(600);
		recordExecutionEnded(ctx.state);
		return ctx;
	}

	it.each([
		{ durationMs: 0, legacy: 2500, expected: 0 },
		{ durationMs: 4200, legacy: 2500, expected: 4200 },
		{ durationMs: undefined, legacy: 2500, expected: 2500 },
		{ durationMs: -1, legacy: 2500, expected: 2500 },
		{ durationMs: Number.NaN, legacy: 2500, expected: 2500 },
		{ durationMs: Number.POSITIVE_INFINITY, legacy: 0, expected: 0 },
		{ durationMs: undefined, legacy: Number.NaN, expected: 500 },
		{ durationMs: undefined, legacy: Number.POSITIVE_INFINITY, expected: 500 },
		{ durationMs: undefined, legacy: undefined, expected: 500 },
	])("selects persisted timing ahead of the render clock: %j", ({ durationMs, legacy, expected }) => {
		const ctx = timedContext({ durationMs });
		expect(resultElapsedMs({ details: { __elapsedMs: legacy } }, ctx)).toBe(expected);
		// State-only consumers keep their native-or-local behavior.
		expect(stateElapsedMs(ctx)).toBe(durationMs === 0 || durationMs === 4200 ? durationMs : 500);
	});

	it("ignores both persisted duration sources on a live render", () => {
		const ctx = timedContext({ durationMs: 4200, isPartial: true });
		expect(resultElapsedMs({ details: { __elapsedMs: 2500 } }, ctx)).toBe(500);
		expect(stateElapsedMs(ctx)).toBe(500);
	});

	it.each(["edit", "quick_edit", "substitute_edit", "target_edit"])(
		"renders %s with native > legacy > local precedence",
		(name) => {
			const output = name === "edit" ? "edited" : "── diff ──\n:1\n- old\n+ new";
			const timedResult = {
				content: [{ type: "text", text: output }],
				details: { diff: "- 1 old\n+ 1 new", __elapsedMs: 2500 },
			};
			const ctx = timedContext({ args: { path: "a.txt" } });
			expect(plain(renderBoxedToolResult(name, timedResult, options, theme, ctx)).join("\n")).toContain("2.5s");
			const native = { ...ctx, durationMs: 0 };
			expect(plain(renderBoxedToolResult(name, timedResult, options, theme, native)).join("\n")).toContain("0ms");
			const invalid = { ...ctx, durationMs: Number.NaN };
			expect(plain(renderBoxedToolResult(name, timedResult, options, theme, invalid)).join("\n")).toContain("2.5s");
		},
	);
});

describe("reviewed diff omission hints", () => {
	const diff = Array.from({ length: 50 }, (_, i) => `- ${i + 1} old\n+ ${i + 1} new`).join("\n");
	const quickDiff = `── diff ──\n:1\n${Array.from({ length: 50 }, () => "- old\n+ new").join("\n")}`;
	function renderDiff(name: string, ctx: BoxedToolContext) {
		if (name === "git")
			return renderGitDiffResult(
				theme,
				{ kind: "diff", show: false, files: [{ path: "a.txt", additions: 50, removals: 50, body: diff }] },
				options,
				ctx,
			);
		return renderBoxedToolResult(
			name,
			{ content: [{ type: "text", text: quickDiff }], details: { diff } },
			options,
			theme,
			ctx,
		);
	}

	it.each(["edit", "quick_edit", "substitute_edit", "target_edit", "git"])(
		"remaps %s inner and outer hints without stale cached labels",
		(name) => {
			let key = "alt+x";
			const ctx = context({
				args: { path: "a.txt" },
				durationMs: 0,
				keyHint: (_key, description) => `${key} ${description}`,
			});
			const first = renderDiff(name, ctx);
			const text = plain(first, 140).join("\n");
			expect(text).toContain("omitted · alt+x to show full diff");
			expect(text).toContain("alt+x more");
			expect(text).not.toContain("Ctrl+O");
			expect(renderDiff(name, ctx)).toBe(first);
			key = "alt+y";
			const remapped = renderDiff(name, ctx);
			expect(remapped).not.toBe(first);
			expect(plain(remapped, 140).join("\n")).toContain("omitted · alt+y to show full diff");
			expect(plain(remapped, 140).join("\n")).not.toContain("alt+x");
			for (const width of [24, 40, 80, 140]) {
				for (const line of remapped.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		},
	);

	it.each(["edit", "quick_edit", "git"])("includes the actual inner hint in the %s memo key", (name) => {
		let key = "alt+a";
		const ctx = context({
			args: { path: "a.txt" },
			durationMs: 0,
			keyHint: (_key, description) =>
				description === "to show full diff" ? `${key} ${description}` : "fixed outer hint",
		});
		const first = renderDiff(name, ctx);
		key = "alt+b";
		const remapped = renderDiff(name, ctx);
		expect(remapped).not.toBe(first);
		expect(plain(remapped, 140).join("\n")).toContain("alt+b to show full diff");
	});

	it("retains old-host fallback but does not replace an explicitly unbound key", () => {
		const fallback = renderDiff("edit", context({ args: { path: "a.txt" } }));
		expect(plain(fallback, 140).join("\n")).toContain("Ctrl+O to show full diff");
		const unbound = renderDiff("edit", context({ args: { path: "a.txt" }, keyText: () => "" }));
		expect(plain(unbound, 140).join("\n")).not.toContain("Ctrl+O");
	});

	it.each([20, 80, 140])("keeps custom shared diff hints width-bounded at %s", (width) => {
		const component = new AdaptiveDiffComponent(theme, buildSplitRows(diff), 36, undefined, {
			expandHint: "alt+custom to show full diff",
		});
		for (const line of component.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		const omission = plain(component, 140).find((line) => line.includes("omitted"));
		expect(omission).toContain("alt+custom to show full diff");
	});
});
