import type { MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import type { Component, MarkdownTheme } from "@earendil-works/pi-tui";
import { Markdown } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	__resetMessageDecorationTestState,
	decorateMessageRender,
} from "../../extension-src/pi-style/features/messages/index.js";
import {
	renderSpecialMessageBlock,
	setSpecialBlockTheme,
} from "../../extension-src/pi-style/features/messages/special-blocks.js";
import { stripAnsi } from "../../extension-src/pi-style/shared/ansi.js";
import { piRuntimeVersion } from "../helpers/pi-runtime.js";

// Unlike bare imports, this follows PI_STYLE_TEST_RUNTIME_ROOT even before the
// project's dependencies are upgraded. The production wrapper gets this class too.
vi.mock("@earendil-works/pi-tui", async () => {
	const { piRuntimeRoot } = await import("../helpers/pi-runtime.js");
	return import(new URL("../pi-tui/dist/index.js", piRuntimeRoot).href);
});

const identity = (text: string) => text;
const quote = (text: string) => `\x1b[32m${text}\x1b[39m`;
const defaultColor = (text: string) => `\x1b[31m${text}\x1b[39m`;
const markdownTheme: MarkdownTheme = {
	heading: identity,
	link: identity,
	linkUrl: identity,
	code: identity,
	codeBlock: identity,
	codeBlockBorder: identity,
	quote,
	quoteBorder: identity,
	hr: identity,
	listBullet: (text) => `\x1b[33m${text}\x1b[39m`,
	bold: identity,
	italic: identity,
	strikethrough: identity,
	underline: identity,
};
const theme = { fg: (color: string, text: string) => (color === "customMessageText" ? defaultColor(text) : text) };
const fixedQuoteStyle = !/^1\.[0-7]\./u.test(piRuntimeVersion);
const fixtures = [
	{
		name: "list marker resets",
		source: "> - quoted item",
		styled: `\x1b[33m- \x1b[39m${fixedQuoteStyle ? "\x1b[32m" : ""}quoted item`,
		plain: "- quoted item",
	},
	{
		name: "HTML blocks and hidden comments",
		source: "> <div>quoted html</div>\n> <!-- hidden -->",
		styled: `${fixedQuoteStyle ? "\x1b[32m" : "\x1b[31m"}<div>quoted html</div>`,
		plain: "<div>quoted html</div>",
	},
	{
		name: "display LaTeX",
		source: "> $$\n> x^2\n> $$",
		styled: `${fixedQuoteStyle ? "\x1b[32m" : "\x1b[31m"}x²`,
		plain: "x²",
	},
];

afterEach(() => {
	__resetMessageDecorationTestState();
	setSpecialBlockTheme(undefined);
	vi.restoreAllMocks();
});

it.each(fixtures)("keeps native $name styling beneath the assistant prefix", ({ source, styled }) => {
	const markdown = new Markdown(source, 0, 0, markdownTheme, { color: defaultColor });
	const original = vi.fn((width: number) => markdown.render(width));
	const instance = { isStreaming: false };
	for (const width of [70, 44]) {
		const nativeLines = markdown.render(width - 2);
		const output = decorateMessageRender(original, instance, [width]) as string[];
		expect(original).toHaveBeenLastCalledWith(width - 2);
		expect(output.join("\n")).toContain(styled);
		expect(output).toEqual(nativeLines.map((line) => `│ ${line}`));
		expect(decorateMessageRender(original, instance, [width])).toEqual(output);
	}
});

describe.each([
	["native-compaction-message", "Compaction"],
	["native-branch-message", "Branch"],
	["native-skill-message", "fixture · skill instructions"],
	["native-custom-message", "Custom"],
] as const)("%s delegates Markdown to the selected Pi runtime", (subtype, label) => {
	it.each(fixtures)("preserves upstream $name, transforms, and caching", ({ source, styled, plain }) => {
		setSpecialBlockTheme(theme);
		const transform = vi.fn((_text: string, _context: MarkdownTransformContext) => source);
		const children: Component[] = [];
		const instance = {
			message: { summary: "input", tokensBefore: 100, customType: "fixture", content: "input" },
			skillBlock: { name: "fixture", content: "input" },
			expanded: true,
			markdownTheme,
			markdownTransformers: [transform],
			messageId: "entry-id",
			timestamp: "2026-11-10T00:00:00Z",
			clear: () => {
				children.length = 0;
			},
			addChild: (child: Component) => children.push(child),
			removeChild: () => {},
		};
		const original = vi.fn();
		const render = vi.spyOn(Markdown.prototype, "render");
		renderSpecialMessageBlock(subtype, original, instance, []);
		expect(original).not.toHaveBeenCalled();
		expect(children).toHaveLength(1);
		for (const width of [70, 44]) {
			const output = children[0].render(width);
			const nativeLines = render.mock.results.at(-1)?.value as string[];
			const nativeInstance = render.mock.contexts.at(-1);
			expect(nativeInstance).toBeInstanceOf(Markdown);
			expect(nativeInstance).toBe(render.mock.contexts[0]);
			// Check ANSI, not just visible text: 1.8 restores quote color after a
			// list marker and avoids default message color inside HTML/math quotes.
			expect(nativeLines.join("\n")).toContain(styled);
			expect(nativeLines.join("\n")).not.toContain("hidden");
			for (const line of nativeLines) {
				expect(output.join("\n")).toContain(line.trimEnd());
			}
			expect(stripAnsi(output.join("\n"))).toContain(plain);
			expect(stripAnsi(output.join("\n"))).toContain(label);
			expect(children[0].render(width)).toEqual(output);
			const context = transform.mock.calls.at(-1)?.[1];
			expect(context).toEqual({
				messageType: subtype === "native-skill-message" || subtype === "native-custom-message" ? "custom" : "summary",
				isStreaming: false,
				messageId: "entry-id",
				timestamp: "2026-11-10T00:00:00Z",
				availableWidth: expect.any(Number),
			});
			expect(context?.availableWidth).toBeLessThan(width);
			expect(context?.availableWidth).toBeGreaterThan(0);
		}
		// Same-width renders reuse the native Markdown/box cache; a new width
		// forwards the new content width without rebuilding the Markdown instance.
		expect(transform).toHaveBeenCalledTimes(2);
		expect(transform.mock.calls.map(([text]) => text)).toEqual(["input", "input"]);
	});
});
