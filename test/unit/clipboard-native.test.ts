import { afterEach, expect, it, vi } from "vitest";
import {
	clipboardHasImageSync,
	readClipboardImageBinary,
} from "../../extension-src/pi-style/shared/clipboard-presence.js";
import { CLIPBOARD_TIMEOUT_MS, MAX_ATTACHABLE_BYTES } from "../../extension-src/pi-style/shared/pending-images.js";

const { getImage, legacyRequire } = vi.hoisted(() => ({ getImage: vi.fn(), legacyRequire: vi.fn() }));
vi.mock("@earendil-works/pi-tui", () => ({ getNativeClipboard: () => ({ getImage }) }));
vi.mock("node:module", () => ({ createRequire: legacyRequire }));
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("does not use legacy discovery or claim synchronous presence on a modern host", () => {
	expect(clipboardHasImageSync()).toBeNull();
	expect(legacyRequire).not.toHaveBeenCalled();
});

it.each([
	["image/png", [0x89, 0x50, 0x4e, 0x47]],
	["image/jpeg", [0xff, 0xd8, 0xff]],
	["image/gif", [0x47, 0x49, 0x46]],
	["image/webp", [...Buffer.from("RIFF0000WEBP")]],
])("preserves native %s bytes without transcoding", async (mimeType, data) => {
	const bytes = Uint8Array.from(data);
	getImage.mockResolvedValue(bytes);
	const result = await readClipboardImageBinary();
	expect(result).toEqual({ bytes, mimeType });
	expect(result?.bytes).toBe(bytes);
	expect(legacyRequire).not.toHaveBeenCalled();
});

it("bounds native waits and rejects oversized bytes", async () => {
	vi.useFakeTimers();
	getImage.mockImplementation(() => new Promise(() => {}));
	const read = readClipboardImageBinary();
	await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS);
	expect(await read).toBeNull();
	getImage.mockResolvedValue(new Uint8Array(MAX_ATTACHABLE_BYTES + 1));
	expect(await readClipboardImageBinary()).toBeNull();
});

it("degrades unavailable, empty, unknown and failed native reads safely", async () => {
	for (const result of [undefined, null, new Uint8Array(), new Uint8Array([1])]) {
		getImage.mockResolvedValue(result);
		expect(await readClipboardImageBinary()).toBeNull();
	}
	getImage.mockRejectedValue(new Error("unavailable"));
	expect(await readClipboardImageBinary()).toBeNull();
});
