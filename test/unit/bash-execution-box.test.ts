import { BashExecutionComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	renderBashExecutionBox,
	setBashExecutionTheme,
} from "../../extension-src/pi-style/features/tools/bash-execution.js";
import {
	getToolsRenderConfig,
	setToolsRenderConfig,
} from "../../extension-src/pi-style/features/tools/boxed/session-config.js";
import {
	disposePiCompatibilityProbe,
	probePiCompatibility,
} from "../../extension-src/pi-style/pi/compatibility-probe.js";
import { createFakeTheme } from "../helpers/fake-theme.js";
import { piRuntimeRoot, piRuntimeVersion } from "../helpers/pi-runtime.js";

const ESC = "\x1b";
const plain = (line: string) => line.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");

function fakeUi() {
	return { setInterval() {}, clearInterval() {}, requestRender() {} };
}

function build() {
	return new BashExecutionComponent("echo hi", fakeUi());
}

let report: ReturnType<typeof probePiCompatibility> | undefined;

describe("boxed bash execution display", () => {
	afterEach(() => {
		if (report) {
			disposePiCompatibilityProbe(report);
			report = undefined;
		}
		setBashExecutionTheme(undefined);
	});

	it("renders the running card as a rounded box from the very first frame", () => {
		initTheme("dark", false);
		// Install the certified additive render patch, then construct a fresh
		// component: the box must be present on the FIRST render — no output has
		// been appended yet, so this proves the render patch (not updateDisplay)
		// owns the frame.
		report = probePiCompatibility("0.83.0");
		const bash = report.recordSnapshots.find((record) => record.subtype === "native-bash-execution");
		expect(bash?.shape).toBe("installed");
		setBashExecutionTheme(createFakeTheme() as never);

		const component = build();
		const lines = component.render(50).map(plain);
		expect(lines[0]).toBe("");
		expect(lines[1]?.startsWith("╭─ ● Bash ◌ ")).toBe(true);
		expect(lines[1]?.endsWith("╮")).toBe(true);
		expect(lines[2]).toBe(`│${" ".repeat(48)}│`);
		expect(lines[3]).toContain("│  $ echo hi");
		expect(lines.join("\n")).toContain("Running...");
		expect(lines[lines.length - 1]).toContain("◌ Running");
		expect(lines[lines.length - 1]?.startsWith("╰─ ")).toBe(true);
		expect(lines[lines.length - 1]?.endsWith("╯")).toBe(true);
		expect(lines.every((line) => line.length <= 50)).toBe(true);
	});

	it("streams output inside the box and closes with the terminal state", () => {
		initTheme("dark", false);
		report = probePiCompatibility("0.83.0");
		setBashExecutionTheme(createFakeTheme() as never);
		const component = build();
		component.appendOutput("zz");
		const streamed = component.render(50).map(plain).join("\n");
		expect(streamed).toContain("│  zz");
		expect(streamed).toContain("╭─ ● Bash ◌");

		component.setComplete(0, false);
		const done = component.render(50).map(plain);
		expect(done.join("\n")).toContain("● Bash ✓");
		expect(done[done.length - 1]?.startsWith("╰─ Exit 0 ")).toBe(true);
		expect(done[done.length - 1]?.endsWith("╯")).toBe(true);
		expect(done.join("\n")).not.toContain("● Bash ◌");
	});

	it("refreshes settled header glyphs for ASCII and explicit overrides", () => {
		initTheme("dark", false);
		report = probePiCompatibility("0.83.0");
		setBashExecutionTheme(createFakeTheme() as never);
		const original = { ...getToolsRenderConfig() };
		const component = build();
		component.setComplete(0, false);
		try {
			for (const marker of ["●", ">", "custom"]) {
				setToolsRenderConfig({ toolHeaderGlyph: marker });
				expect(component.render(80).map(plain).join("\n")).toContain(`${marker} Bash ✓`);
			}
		} finally {
			setToolsRenderConfig(original);
		}
	});

	it("marks failures and cancellations in the title and footer", () => {
		initTheme("dark", false);
		report = probePiCompatibility("0.83.0");
		setBashExecutionTheme(createFakeTheme() as never);
		const failed = build();
		failed.appendOutput("boom");
		failed.setComplete(2, false);
		const failedLines = failed.render(50).map(plain).join("\n");
		expect(failedLines).toContain("● Bash ✗");
		expect(failedLines).toContain("Exit 2");

		const cancelled = build();
		cancelled.setComplete(undefined, true);
		const cancelledLines = cancelled.render(50).map(plain).join("\n");
		expect(cancelledLines).toContain("● Bash ✗");
		expect(cancelledLines).toContain("Cancelled");
	});

	it("falls back to the native rendering when no theme is configured", () => {
		initTheme("dark", false);
		report = probePiCompatibility("0.83.0");
		setBashExecutionTheme(undefined);
		const component = build();
		const lines = component.render(50).map(plain);
		expect(lines[1]).toBe("─".repeat(50));
		expect(lines.join("\n")).not.toContain("╭");
		expect(lines.join("\n")).not.toContain("● Bash");
	});

	it("refreshes completed native content after padding, output, and invalidation changes", () => {
		initTheme("dark", false);
		setBashExecutionTheme(createFakeTheme());
		const component = build();
		component.appendOutput("before");
		component.setComplete(0, false);
		const render = (host: unknown) => renderBashExecutionBox(host, [80])?.map(plain);
		const before = render(component);
		component.setOutputPad(4);
		component.invalidate();
		const fresh = build();
		fresh.appendOutput("before");
		fresh.setComplete(0, false);
		fresh.setOutputPad(4);
		expect(render(component)).toEqual(render(fresh));
		expect(render(component)).not.toEqual(before);
		component.appendOutput("after");
		component.invalidate();
		expect(render(component)?.join("\n")).toContain("beforeafter");
	});

	it.each([1000, 10000])("formats %i elapsed milliseconds exactly once", (elapsed) => {
		initTheme("dark", false);
		setBashExecutionTheme(createFakeTheme());
		const now = vi.spyOn(Date, "now").mockReturnValue(100000);
		try {
			const component = build();
			renderBashExecutionBox(component, [80]);
			now.mockReturnValue(100000 + elapsed);
			expect(renderBashExecutionBox(component, [80])?.map(plain).join("\n")).toContain(
				`Running · ${(elapsed / 1000).toFixed(1)}s`,
			);
			component.setComplete(0, false);
		} finally {
			now.mockRestore();
		}
	});

	it("renderBashExecutionBox returns undefined without a theme or a content container", () => {
		setBashExecutionTheme(undefined);
		expect(renderBashExecutionBox({ contentContainer: { render() {} } }, [50])).toBeUndefined();
		setBashExecutionTheme(createFakeTheme() as never);
		expect(renderBashExecutionBox({}, [50])).toBeUndefined();
	});
});

describe("Pi 1.7+ native bash semantics", () => {
	const supported = ["1.7.0", "1.8.0", "1.9.1", "1.10.0"].includes(piRuntimeVersion);
	it.skipIf(!supported).each(["index.js", "bundle/index.js"])(
		"retains truncation errors and restored expansion in %s",
		async (artifact) => {
			const host = await import(new URL(`dist/${artifact}`, piRuntimeRoot).href);
			host.initTheme("dark", false);
			setBashExecutionTheme(createFakeTheme());
			const mode = Object.create(host.InteractiveMode.prototype);
			mode.ui = fakeUi();
			mode.outputPad = 1;
			mode.toolOutputExpanded = true;
			const { Container } = await import("@earendil-works/pi-tui");
			mode.chatContainer = new Container();
			host.InteractiveMode.prototype.addMessageToChat.call(mode, {
				role: "bashExecution",
				command: "many lines",
				output: Array.from({ length: 30 }, (_, i) => `line-${i}`).join("\n"),
				exitCode: 0,
				cancelled: false,
				truncated: true,
				fullOutputError: "disk full",
			});
			const component = mode.chatContainer.children[0];
			expect(component.fullOutputError).toBe("disk full");
			expect(component.expanded).toBe(true);
			expect(Object.hasOwn(host.BashExecutionComponent.prototype, "render")).toBe(false);
			const render = () => renderBashExecutionBox(component, [80])?.map(plain).join("\n");
			expect(render()).toContain("Could not save the full output: disk full");
			expect(render()).toContain("line-0");
			component.setExpanded(false);
			expect(render()).not.toContain("line-0");
			component.setExpanded(true);
			expect(render()).toContain("line-0");
			setBashExecutionTheme(undefined);
		},
	);

	it.skipIf(!supported).each(["index.js", "bundle/index.js"])(
		"uses the remapped app interrupt, not selection cancel, in %s",
		async (artifact) => {
			const host = await import(new URL(`dist/${artifact}`, piRuntimeRoot).href);
			host.initTheme("dark", false);
			let tui: typeof import("@earendil-works/pi-tui");
			if (artifact === "index.js") {
				tui = await import(new URL("../pi-tui/dist/index.js", piRuntimeRoot).href);
			} else {
				// Locate the bundle's exported runtime-local tui, not the modular singleton.
				const { readdirSync, readFileSync } = await import("node:fs");
				const chunks = new URL("dist/bundle/chunks/", piRuntimeRoot);
				const chunk = readdirSync(chunks).find(
					(name) =>
						name.endsWith(".js") && /export\{[^}]*\bsetKeybindings\b/.test(readFileSync(new URL(name, chunks), "utf8")),
				);
				if (!chunk) throw new Error("Bundled tui keybinding exports not found");
				tui = await import(new URL(chunk, chunks).href);
			}
			const previous = tui.getKeybindings();
			try {
				tui.setKeybindings(
					new tui.KeybindingsManager({
						"app.interrupt": { defaultKeys: ["ctrl+x"] },
						"tui.select.cancel": { defaultKeys: ["escape"] },
					}),
				);
				setBashExecutionTheme(createFakeTheme());
				const component = new host.BashExecutionComponent("echo hi", fakeUi());
				const output = renderBashExecutionBox(component, [80])?.map(plain).join("\n");
				expect(output).toContain("ctrl+x to cancel");
				expect(output).not.toContain("esc to cancel");
				component.setComplete(0, false);
			} finally {
				tui.setKeybindings(previous);
				setBashExecutionTheme(undefined);
			}
		},
	);
});
