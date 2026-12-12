import { afterEach, expect, it, vi } from "vitest";
import {
	clipboardHasImageSync,
	readClipboardImageBinary,
	resetClipboardPresenceCache,
} from "../../extension-src/pi-style/shared/clipboard-presence.js";
import { CLIPBOARD_TIMEOUT_MS } from "../../extension-src/pi-style/shared/pending-images.js";

const { hasImage, getImageBinary, createRequire } = vi.hoisted(() => {
	const hasImage = vi.fn();
	const getImageBinary = vi.fn();
	return { hasImage, getImageBinary, createRequire: vi.fn(() => () => ({ hasImage, getImageBinary })) };
});
vi.mock("@earendil-works/pi-tui", () => ({ getNativeClipboard: undefined }));
vi.mock("node:module", () => ({ createRequire }));
afterEach(() => {
	resetClipboardPresenceCache();
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("keeps optional legacy presence and PNG bytes on older hosts", async () => {
	hasImage.mockReturnValue(true);
	getImageBinary.mockResolvedValue([1, 2, 3]);
	expect(clipboardHasImageSync()).toBe(true);
	expect(await readClipboardImageBinary()).toEqual({ bytes: new Uint8Array([1, 2, 3]) });
	expect(createRequire).toHaveBeenCalled();
});

it("bounds legacy async reads and tolerates a failed presence probe", async () => {
	vi.useFakeTimers();
	hasImage.mockReturnValue(true);
	getImageBinary.mockImplementation(() => new Promise(() => {}));
	const read = readClipboardImageBinary();
	await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS);
	expect(await read).toBeNull();
	hasImage.mockImplementation(() => {
		throw new Error("unavailable");
	});
	expect(clipboardHasImageSync()).toBeNull();
	expect(await readClipboardImageBinary()).toBeNull();
});
