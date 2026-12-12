import { tmpdir } from "node:os";
import {
	CombinedAutocompleteProvider,
	Container,
	CURSOR_MARKER,
	Editor,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { StyledEditor } from "../../extension-src/pi-style/features/editor/index.js";
import { stripAnsi, visibleWidth } from "../../extension-src/pi-style/shared/ansi.js";

const frames = [
	{ style: "compact", frame: "line", lead: 3, inner: 76 },
	{ style: "boxed", frame: "auto", lead: 4, inner: 74 },
	{ style: "dock", frame: "rounded", lead: 4, inner: 74 },
	{ style: "native", frame: "native", lead: 0, inner: 80 },
] as const;
const color = (text: string) => text;
const theme = {
	borderColor: color,
	selectList: { selectedPrefix: color, selectedText: color, description: color, scrollInfo: color, noMatch: color },
};
const tui = { requestRender() {}, terminal: { rows: 24 } } as never;

function createEditor(
	frame: (typeof frames)[number],
	clipboardImagePaste?: ConstructorParameters<typeof StyledEditor>[3]["clipboardImagePaste"],
) {
	const editor = new StyledEditor(tui, theme, { matches: () => false } as never, {
		config: normalizeConfig({ editor: frame }),
		snapshot: {},
		theme,
		onSnapshot() {},
		...(clipboardImagePaste ? { clipboardImagePaste } : {}),
	});
	editor.focused = true;
	return editor;
}

// Exercise Pi's container dispatch and local-coordinate retargeting, not a
// replacement mouse handler or synthetic autocomplete state.
function mount(editor: Editor, width = 80) {
	const container = new Container();
	container.addChild(editor);
	const render = () => container.render(width);
	const mouse = (x: number, y: number, type: TuiMouseEvent["type"] = "click") => {
		const height = render().length;
		return container.handleMouse({
			type,
			button: "left",
			x,
			y,
			screenX: x,
			screenY: y,
			width,
			height,
			shift: false,
			alt: false,
			ctrl: false,
		});
	};
	return { render, mouse };
}

function autocomplete(editor: StyledEditor) {
	const provider = new CombinedAutocompleteProvider(
		[
			{ name: "demo", description: "First command" },
			{ name: "different", description: "Second command" },
		],
		process.cwd(),
	);
	editor.setAutocompleteProvider({
		getSuggestions: () => provider.getSuggestions(["/"], 0, 1, { force: false }),
		applyCompletion: (...args) => provider.applyCompletion(...args),
	});
}

describe("editor decorated geometry", () => {
	it.each(frames)("keeps the raw artifact after mouse cursor movement for $style/$frame", async (frame) => {
		let finish!: (marker: string) => void;
		const pending = new Promise<string>((done) => {
			finish = done;
		});
		const editor = createEditor(frame, {
			enabled: () => true,
			clipboardHasImage: () => null,
			markerFromClipboard: () => "[Image #1] ",
			markerFromArtifact: () => pending,
			isMarkerIndexRegistered: () => true,
			discardMarkerIndex() {},
		});
		const path = `${tmpdir()}/pi-clipboard-00000000-0000-4000-8000-000000000000.png`;
		const view = mount(editor);
		editor.insertTextAtCursor(path);
		view.mouse(frame.lead, 1);
		expect(editor.getCursor().col).toBe(0);
		finish("[Image #1] ");
		await pending;
		expect(editor.getText()).toBe(path);
		expect(editor.getCursor().col).toBe(0);
	});
	it.each(frames)("maps prompt, Unicode graphemes and wrapped rows for $style/$frame", (frame) => {
		const editor = createEditor(frame);
		const view = mount(editor);
		editor.setText("界e\u0301🙂xyz");
		expect(view.mouse(frame.lead, 1)?.focus).toBe(true);
		expect(editor.getCursor()).toEqual({ line: 0, col: 0 });
		view.mouse(frame.lead + 1, 1); // second cell of the wide character
		expect(editor.getCursor().col).toBe(0);
		view.mouse(frame.lead + 2, 1);
		expect(editor.getCursor().col).toBe(1);
		view.mouse(frame.lead + 3, 1);
		expect(editor.getCursor().col).toBe(3);
		view.mouse(0, 1); // prompt/side border clamps to the first character
		expect(editor.getCursor().col).toBe(0);
		editor.setText("x".repeat(100));
		view.mouse(frame.lead, 2);
		expect(editor.getCursor()).toEqual({ line: 0, col: frame.inner - 1 });
		const before = editor.getCursor();
		expect(view.mouse(frame.lead + 4, 1, "press")).toBeUndefined();
		expect(view.mouse(frame.lead + 4, 1, "drag")).toBeUndefined();
		expect(view.mouse(frame.lead + 4, 1, "release")).toBeUndefined();
		expect(editor.getCursor()).toEqual(before);
	});

	it.each(frames)(
		"retains wrapped input and hardware cursor with real autocomplete for $style/$frame",
		async (frame) => {
			const editor = createEditor(frame);
			const view = mount(editor);
			autocomplete(editor);
			const text = `/d${"x".repeat(frame.inner - 4)}`;
			editor.setText(text);
			editor.handleInput("\t");
			await vi.waitFor(() => expect(editor.isShowingAutocomplete()).toBe(true));
			let lines = view.render();
			expect(lines.join("\n")).toContain("First command");
			expect(lines.join("\n")).toContain(CURSOR_MARKER);
			const cursorRow = lines.find((line) => line.includes(CURSOR_MARKER)) ?? "";
			expect(visibleWidth(cursorRow.slice(0, cursorRow.indexOf(CURSOR_MARKER)))).toBe(frame.lead + text.length);
			expect(lines.every((line) => visibleWidth(line) <= 80)).toBe(true);
			// Grow beyond the inner layout while retaining a real picker.
			editor.handleInput("xxxxx");
			await vi.waitFor(() => expect(editor.isShowingAutocomplete()).toBe(true));
			lines = view.render();
			expect(lines[2]).toContain(CURSOR_MARKER);
			expect(lines.join("\n")).toContain("First command");
			view.mouse(frame.lead, 2);
			expect(editor.getCursor().col).toBe(frame.inner - 1);
		},
	);

	it.each(frames)("dispatches dropdown press/click to the native completion list for $style/$frame", async (frame) => {
		const editor = createEditor(frame);
		const view = mount(editor);
		autocomplete(editor);
		editor.handleInput("/");
		await vi.waitFor(() => expect(editor.isShowingAutocomplete()).toBe(true));
		const row = view.render().findIndex((line) => stripAnsi(line).includes("Second command"));
		expect(row).toBeGreaterThan(1);
		expect(view.mouse(5, row, "press")?.handled).toBe(true);
		expect(view.mouse(5, row)?.handled).toBe(true);
		expect(editor.getText()).toBe("/different ");
		expect(editor.isShowingAutocomplete()).toBe(false);
	});

	it("uses visible columns for a leading tab before concealed bash bangs", () => {
		const editor = createEditor(frames[2]);
		const view = mount(editor);
		// Public setText normalizes tabs into four spaces in Pi 1.10.
		editor.setText("\t!!echo");
		expect(editor.getText()).toBe("    !!echo");
		for (const column of [1, 2]) {
			view.mouse(frames[2].lead + column, 1);
			expect(editor.getCursor().col).toBe(column);
		}
		// Multi-character native input can retain a literal tab. Its native
		// visible width is three cells; none should jump across the hidden !!.
		for (const column of [1, 2, 3]) {
			editor.setText("");
			editor.handleInput(" \t!!echo");
			expect(editor.getText()).toBe(" \t!!echo");
			view.mouse(frames[2].lead + column, 1);
			expect(editor.getCursor().col).toBe(1);
		}
	});

	it("maps hidden bash runs after whitespace, without hiding content in a scrolled viewport", () => {
		const editor = createEditor(frames[2]);
		const view = mount(editor);
		editor.setText("  !!echo hi");
		expect(stripAnsi(view.render()[1] ?? "")).toContain("$   echo hi");
		view.mouse(6, 1);
		expect(editor.getCursor().col).toBe(4);
		view.mouse(4, 1);
		expect(editor.getCursor().col).toBe(0);
		editor.setText(`!first\n${Array.from({ length: 12 }, (_, i) => `line${i}`).join("\n")}`);
		const row = stripAnsi(view.render()[1] ?? "");
		expect(row).toContain("line5");
		view.mouse(4, 1);
		expect(editor.getCursor()).toEqual({ line: 6, col: 0 });
	});

	it("leaves native rendering and mouse behavior identical to Pi, including narrow fallback", () => {
		for (const width of [19, 80]) {
			const styled = createEditor(width === 19 ? frames[2] : frames[3]);
			const native = new Editor(tui, theme);
			native.focused = true;
			styled.setText("!界e\u0301🙂abcdef".repeat(8));
			native.setText(styled.getText());
			const a = mount(styled, width);
			const b = mount(native, width);
			expect(a.render()).toEqual(b.render());
			a.mouse(4, 2);
			b.mouse(4, 2);
			expect(styled.getCursor()).toEqual(native.getCursor());
		}
	});
});
