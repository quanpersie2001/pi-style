import { strictEqual } from "node:assert";
import { cpus } from "node:os";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { bench, describe } from "vitest";
import { safeTruncateToWidth, safeVisibleWidth } from "../../extension-src/pi-style/shared/render-budget.js";
import { piRuntimeVersion } from "../helpers/pi-runtime.js";

// Local, non-CI comparison before removing optimizations shared with older hosts.
console.info(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, pi: piRuntimeVersion }));
for (const [name, line] of [
	["ascii", (i: number) => `line ${i}: ${"body ".repeat(20)}`],
	["sgr", (i: number) => `\x1b[32mline ${i}: ${"body ".repeat(20)}\x1b[0m`],
	["unicode-frame", (i: number) => `│ dòng ${i}: ${"текст 漢字 ".repeat(12)}│`],
] as const) {
	const lines = Array.from({ length: 2_000 }, (_, i) => line(i));
	for (const text of lines) strictEqual(safeVisibleWidth(text), visibleWidth(text));
	describe(`${name}: width, 2000 lines`, () => {
		bench("native", () => {
			for (const text of lines) visibleWidth(text);
		});
		bench("pi-style", () => {
			for (const text of lines) safeVisibleWidth(text);
		});
	});
	// ANSI reset placement can differ; both paths are already contract-tested.
	describe(`${name}: truncate, 2000 lines`, () => {
		bench("native", () => {
			for (const text of lines) truncateToWidth(text, 80);
		});
		bench("pi-style", () => {
			for (const text of lines) safeTruncateToWidth(text, 80);
		});
	});
}
