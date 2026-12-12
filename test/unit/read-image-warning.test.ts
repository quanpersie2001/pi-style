import { afterEach, expect, it } from "vitest";
import { resetBatchRegistry } from "../../extension-src/pi-style/features/tools/boxed/batch.js";
import { readTool } from "../../extension-src/pi-style/features/tools/boxed/read.js";
import { stripAnsi } from "../../extension-src/pi-style/shared/ansi.js";
import { createFakeTheme } from "../helpers/fake-theme.js";

afterEach(() => resetBatchRegistry());

it.each([false, true].flatMap((expanded) => [false, true].map((batched) => ({ expanded, batched }))))(
	"shows unsupported-image warning once: %j",
	({ expanded, batched }) => {
		const theme = createFakeTheme();
		const contexts = Array.from({ length: batched ? 2 : 1 }, (_, i) => ({
			args: { path: `image-${i}.png` },
			toolCallId: `read-${i}`,
			state: {},
			cwd: "/tmp",
			invalidate() {},
			executionStarted: false,
			argsComplete: true,
			isPartial: false,
			expanded,
			showImages: false,
			isError: false,
		}));
		const calls = contexts.map((context) => readTool.call(context.args, theme, context));
		const results = contexts.map((context, i) =>
			readTool.result(
				{
					content: [{ type: "text", text: Array.from({ length: 500 }, () => "image placeholder").join("\n") }],
					...(i === 0 ? { details: { imageUnsupportedByModel: "model-X" } } : {}),
				},
				{ expanded, isPartial: false },
				theme,
				context,
			),
		);
		const render = () =>
			[...calls, ...results]
				.flatMap((c) => c.render(120))
				.map(stripAnsi)
				.join("\n");
		for (let repaint = 0; repaint < 2; repaint++) {
			expect(render().match(/\[model-X does not support images; it saw a placeholder instead\]/g)).toHaveLength(1);
			for (const component of results) component.invalidate();
		}
	},
);
