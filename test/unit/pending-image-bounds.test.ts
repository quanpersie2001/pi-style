import { constants } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClipboardImagePasteSurface } from "../../extension-src/pi-style/features/messages/image-input.js";
import {
	allocatePendingImage,
	CLIPBOARD_TIMEOUT_MS,
	fillPendingImageBytes,
	fillPendingImageFromPath,
	isPendingImageFilled,
	MAX_ATTACHABLE_BYTES,
	readClipboardArtifact,
	resetPendingImageRegistry,
	resolvePendingImagesForSubmit,
} from "../../extension-src/pi-style/shared/pending-images.js";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("node:fs/promises", () => ({ open, lstat: async () => ({ isFile: () => true }) }));

afterEach(() => {
	resetPendingImageRegistry();
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("pending clipboard bounds", () => {
	it.each([null, { bytes: new Uint8Array([1]) }])("ignores an old native read after reset (%j)", async (result) => {
		let finish!: (value: { bytes: Uint8Array } | null) => void;
		const surface = createClipboardImagePasteSurface({
			readBinary: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		});
		const stale = surface.markerFromClipboard();
		resetPendingImageRegistry();
		const current = allocatePendingImage();
		expect(current.marker).not.toBe(stale);
		finish(result);
		await Promise.resolve();
		await Promise.resolve();
		expect(isPendingImageFilled(current.index)).toBe(false);
		fillPendingImageBytes(current.index, "bmV3", "image/png");
		expect((await resolvePendingImagesForSubmit(current.marker))?.images[0]?.data).toBe("bmV3");
	});

	it("a submit racing reset cannot consume entries from the new session", async () => {
		const old = allocatePendingImage();
		const submit = resolvePendingImagesForSubmit(old.marker);
		resetPendingImageRegistry();
		const current = allocatePendingImage();
		fillPendingImageBytes(current.index, "bmV3", "image/png");
		expect(await submit).toBeUndefined();
		expect((await resolvePendingImagesForSubmit(current.marker))?.images).toHaveLength(1);
	});

	it("bounds submit and file-reader waits and ignores a late fill", async () => {
		vi.useFakeTimers();
		const pending = allocatePendingImage();
		const fill = fillPendingImageFromPath(pending.index, "/tmp/a.png", { readFile: () => new Promise(() => {}) });
		const submit = resolvePendingImagesForSubmit(pending.marker);
		await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS);
		await fill;
		expect(await submit).toBeUndefined();
		fillPendingImageBytes(pending.index, "bGF0ZQ==", "image/png");
		expect(isPendingImageFilled(pending.index)).toBe(false);
	});

	it("bounds an injected native read that never returns", async () => {
		vi.useFakeTimers();
		const surface = createClipboardImagePasteSurface({ readBinary: () => new Promise(() => {}) });
		const submit = resolvePendingImagesForSubmit(surface.markerFromClipboard());
		await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS);
		expect(await submit).toBeUndefined();
	});

	it("enforces the decoded 20 MiB limit on direct base64 fills", () => {
		const pending = allocatePendingImage();
		fillPendingImageBytes(pending.index, Buffer.alloc(MAX_ATTACHABLE_BYTES + 1).toString("base64"), "image/png");
		expect(isPendingImageFilled(pending.index)).toBe(false);
		const exact = allocatePendingImage();
		fillPendingImageBytes(exact.index, Buffer.alloc(MAX_ATTACHABLE_BYTES).toString("base64"), "image/png");
		expect(isPendingImageFilled(exact.index)).toBe(true);
	});

	it("caps file allocation at descriptor size plus one and rejects growth", async () => {
		const close = vi.fn(async () => {});
		const read = vi.fn(async (buffer: Uint8Array, _offset: number, length: number) => {
			expect(buffer.byteLength).toBe(4);
			expect(length).toBe(4);
			return { bytesRead: 4 };
		});
		open.mockResolvedValue({ stat: async () => ({ size: 3, isFile: () => true }), read, close });
		expect(await readClipboardArtifact("/tmp/growing.png")).toBeUndefined();
		expect(open).toHaveBeenCalledWith(
			"/tmp/growing.png",
			process.platform === "win32"
				? constants.O_RDONLY
				: constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
		);
		expect(close).toHaveBeenCalledOnce();
	});

	it("rejects a truncated artifact instead of attaching partial bytes", async () => {
		const close = vi.fn(async () => {});
		const read = vi.fn().mockResolvedValueOnce({ bytesRead: 2 }).mockResolvedValueOnce({ bytesRead: 0 });
		open.mockResolvedValue({ stat: async () => ({ size: 3, isFile: () => true }), read, close });
		expect(await readClipboardArtifact("/tmp/truncated.png")).toBeUndefined();
		expect(close).toHaveBeenCalledOnce();
	});

	it("does not read oversized or nonregular files", async () => {
		const read = vi.fn();
		const close = vi.fn(async () => {});
		for (const info of [
			{ size: MAX_ATTACHABLE_BYTES + 1, isFile: () => true },
			{ size: 1, isFile: () => false },
		]) {
			open.mockResolvedValue({ stat: async () => info, read, close });
			expect(await readClipboardArtifact("/tmp/large.png")).toBeUndefined();
		}
		expect(read).not.toHaveBeenCalled();
		expect(close).toHaveBeenCalledTimes(2);
	});
});
