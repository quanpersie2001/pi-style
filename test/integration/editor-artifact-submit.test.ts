import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { StyledEditor } from "../../extension-src/pi-style/features/editor/index.js";
import {
	createClipboardImagePasteSurface,
	IMAGE_TOKEN,
} from "../../extension-src/pi-style/features/messages/image-input.js";
import { resetMessagesRenderConfig } from "../../extension-src/pi-style/features/messages/render-config.js";
import piStyleExtension from "../../extension-src/pi-style/pi/index.js";
import { resetPendingImageRegistry } from "../../extension-src/pi-style/shared/pending-images.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";

afterEach(() => {
	resetPendingImageRegistry();
	resetMessagesRenderConfig();
});

describe("artifact paste submit ownership", () => {
	it.each(["type", "replace", "dispose"])(
		"attaches the synchronously submitted path without touching the next draft (%s)",
		async (next) => {
			const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
			const bytes = Buffer.from("clipboard artifact");
			await writeFile(path, bytes);
			const host = new FakePiHost();
			piStyleExtension(host.extensionApi);
			const input = host.handlers.get("input")?.[0];
			if (!input) throw new Error("Missing input handler");
			let finish!: () => void;
			const gate = new Promise<void>((done) => {
				finish = done;
			});
			let conversion!: Promise<string>;
			const real = createClipboardImagePasteSurface();
			const theme = { borderColor: (text: string) => text } as never;
			const editor = new StyledEditor(
				{ requestRender() {}, terminal: { rows: 24 } } as never,
				theme,
				{ matches: () => false } as never,
				{
					config: normalizeConfig({}),
					snapshot: {},
					theme,
					onSnapshot() {},
					clipboardImagePaste: {
						...real,
						markerFromArtifact: (artifact) => {
							conversion = (async () => {
								const marker = await real.markerFromArtifact(artifact);
								await gate;
								return marker;
							})();
							return conversion;
						},
					},
				},
			);
			try {
				const submitted: string[] = [];
				editor.onSubmit = (text) => submitted.push(text);
				editor.insertTextAtCursor(path);
				expect(editor.getText()).toBe(path);
				editor.handleInput("\r");
				expect(submitted).toEqual([path]);
				if (next === "type") editor.handleInput("unrelated prompt");
				if (next === "replace") editor.setText("replacement draft");
				if (next === "dispose") editor.dispose();
				const draft = editor.getText();
				const result = await input({ type: "input", text: submitted[0], source: "interactive" }, host.extensionContext);
				expect(result).toEqual({
					action: "transform",
					text: IMAGE_TOKEN,
					images: [{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" }],
				});
				finish();
				await conversion;
				expect(editor.getText()).toBe(draft);
				expect(
					await input({ type: "input", text: draft, source: "interactive" }, host.extensionContext),
				).toBeUndefined();
			} finally {
				finish();
				await conversion;
				editor.dispose();
				await rm(path, { force: true });
			}
		},
	);
});
