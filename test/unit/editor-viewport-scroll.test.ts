import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { StyledEditor } from "../../extension-src/pi-style/features/editor/index.js";
import { stripAnsi, visibleWidth } from "../../extension-src/pi-style/shared/ansi.js";

const frames = [
	{ style: "compact", frame: "line" },
	{ style: "boxed", frame: "auto" },
	{ style: "boxed", frame: "halfblock" },
	{ style: "dock", frame: "rounded" },
	{ style: "dock", frame: "outline" },
	{ style: "native", frame: "native" },
] as const;

function createEditor(frame: (typeof frames)[number]) {
	const color = (text: string) => `\x1b[34m${text}\x1b[0m`;
	const theme = {
		borderColor: color,
		selectList: {
			selectedPrefix: color,
			selectedText: color,
			description: color,
			scrollInfo: color,
			noMatch: color,
		},
	};
	return new StyledEditor(
		{ requestRender() {}, terminal: { rows: 24 } } as never,
		theme as never,
		{ matches: () => false } as never,
		{
			config: normalizeConfig({ editor: { ...frame, showMetadata: true } }),
			snapshot: { context: { percent: 42 } },
			theme: theme as never,
			onSnapshot() {},
		},
	);
}

function scrollUp(editor: StyledEditor, count: number) {
	for (let index = 0; index < count; index++) editor.handleInput("\x1b[A");
}

describe("T5 native viewport scroll information", () => {
	it.each(frames)("preserves both scroll counts and metadata for $style/$frame", (frame) => {
		const editor = createEditor(frame);
		editor.setWorkingStatusIndicator({
			renderInBorder: () => "⠹ Working",
			renderSpinnerInBorder: () => "⠹",
		} as unknown as Parameters<StyledEditor["setWorkingStatusIndicator"]>[0]);
		editor.setText(Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n"));
		let lines = editor.render(80).map(stripAnsi);
		expect(lines[0]).toContain("↑ 13 more");
		expect(lines.join("\n")).not.toContain("↓");
		scrollUp(editor, 10);
		lines = editor.render(80).map(stripAnsi);
		expect(lines[0]).toContain("↑ 9 more");
		expect(lines[0]).toContain("⠹ Working");
		expect(lines.join("\n")).toContain("↓ 4 more");
		const bottom = lines.find((line) => line.includes("↓")) ?? "";
		expect(visibleWidth(bottom)).toBe(80);
		if (frame.frame === "rounded") expect(bottom).toMatch(/^╰.*╯$/);
		if (frame.frame === "outline") expect(bottom).toMatch(/^└.*┘$/);
		if (frame.style !== "native") expect(lines.at(-1)?.trim()).toMatch(/ctx 42%/);
		scrollUp(editor, 9);
		lines = editor.render(80).map(stripAnsi);
		expect(lines[0]).not.toContain("↑");
		expect(lines.join("\n")).toContain("↓ 13 more");
		for (let index = 0; index < 19; index++) editor.handleInput("\x1b[B");
		lines = editor.render(80).map(stripAnsi);
		expect(lines.join("\n")).not.toContain("↓");
		expect(lines[0]).toContain("↑ 13 more");
	});

	it.each(frames)("bounds narrow scroll borders for $style/$frame", (frame) => {
		const editor = createEditor(frame);
		editor.setText(Array.from({ length: 20 }, () => "line").join("\n"));
		editor.render(80);
		scrollUp(editor, 19);
		for (const width of [0, 1, 4, 19, 20, 39, 40, 60, 80]) {
			const lines = editor.render(width);
			expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
			if (width >= 20) expect(stripAnsi(lines.join("\n"))).toContain("↓ 13 more");
		}
	});

	it("keeps a single bottom count with real autocomplete inside the rounded frame", async () => {
		const editor = createEditor({ style: "dock", frame: "rounded" });
		editor.setAutocompleteProvider(
			new CombinedAutocompleteProvider([{ name: "demo", description: "Demo command" }], process.cwd()),
		);
		editor.setText(Array.from({ length: 20 }, () => "line").join("\n"));
		editor.render(80);
		scrollUp(editor, 19);
		editor.handleInput("\x01");
		editor.handleInput("/");
		await vi.waitFor(() => expect(stripAnsi(editor.render(80).join("\n"))).toContain("Demo command"));
		for (const width of [20, 40, 80]) {
			const lines = editor.render(width);
			const plain = lines.map(stripAnsi);
			expect(plain.at(-1)).toContain("↓ 13 more");
			expect(plain.filter((line) => line.includes("↓"))).toHaveLength(1);
			expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
		}
	});
});
