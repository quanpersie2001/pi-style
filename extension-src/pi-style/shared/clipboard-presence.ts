// Modern hosts own async clipboard paste; only older hosts use the optional
// synchronous presence probe for instant markers.

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import * as tui from "@earendil-works/pi-tui";
import { clipboardTimeout, MAX_ATTACHABLE_BYTES } from "./pending-images.js";

const modernClipboard = (
	tui as { getNativeClipboard?: () => { getImage(): Promise<Uint8Array | null | undefined> } | undefined }
).getNativeClipboard;

interface ClipboardPresenceModule {
	hasImage(): boolean;
	getImageBinary?(): Promise<Array<number> | Uint8Array>;
}

let cachedModule: ClipboardPresenceModule | null | undefined;

/** Resolution roots, ordered: the running pi process's own module graph first
 *  (process.argv[1] is pi's cli — its install carries @mariozechner/clipboard
 *  as an optionalDependency, possibly nested and NOT visible from the
 *  extension project's node_modules), then the extension's own graph.
 *  argv[1] may be a symlink (bin/pi) — realpath it first so the require root
 *  lands inside the real install. */
function clipboardResolutionRoots(): string[] {
	const roots: string[] = [];
	const argvMain = process.argv[1];
	if (typeof argvMain === "string" && isAbsolute(argvMain)) {
		try {
			roots.push(join(dirname(realpathSync(argvMain)), "clipboard-resolver.cjs"));
		} catch {
			roots.push(join(dirname(argvMain), "clipboard-resolver.cjs"));
		}
	}
	roots.push(import.meta.url);
	return roots;
}

function loadClipboardModule(): ClipboardPresenceModule | null {
	if (cachedModule !== undefined) return cachedModule;
	if (process.env.TERMUX_VERSION) {
		cachedModule = null;
		return cachedModule;
	}
	for (const root of clipboardResolutionRoots()) {
		try {
			const require = createRequire(root);
			const resolved = require("@mariozechner/clipboard") as ClipboardPresenceModule;
			if (resolved && typeof resolved.hasImage === "function") {
				cachedModule = resolved;
				return cachedModule;
			}
		} catch {
			// Try the next resolution root.
		}
	}
	cachedModule = null;
	return cachedModule;
}

/**
 * True when the system clipboard currently holds an image; null when the
 * native clipboard module is unavailable (caller must not use the result to
 * gate instant feedback — fall back to the async path instead).
 */
export function clipboardHasImageSync(): boolean | null {
	// No sync presence API on modern hosts: let native paste handle it.
	if (modernClipboard) return null;
	const clipboard = loadClipboardModule();
	if (!clipboard || typeof clipboard.hasImage !== "function") return null;
	try {
		return clipboard.hasImage() === true;
	} catch {
		return null;
	}
}

/**
 * Read original clipboard bytes through the public native API when available,
 * otherwise the optional legacy module (PNG). Null when unavailable or the
 * clipboard holds no image — callers fall back to artifact-time handling.
 * `skipPresenceProbe`: for callers that already confirmed presence via
 * hasImage() (the owned-paste path probes at keystroke time) — skips the
 * redundant second legacy native probe. Modern APIs have no presence probe.
 */
export async function readClipboardImageBinary(options: { skipPresenceProbe?: boolean } = {}): Promise<{
	bytes: Uint8Array;
	mimeType?: string;
} | null> {
	if (modernClipboard) {
		try {
			const bytes = await clipboardTimeout(Promise.resolve(modernClipboard()?.getImage()), undefined);
			if (!bytes?.length || bytes.length > MAX_ATTACHABLE_BYTES) return null;
			// Native helpers may return PNG, JPEG, GIF or WebP; preserve the bytes.
			const signature = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 12));
			const mimeType =
				signature[0] === 0x89 && signature.toString("ascii", 1, 4) === "PNG"
					? "image/png"
					: signature[0] === 0xff && signature[1] === 0xd8
						? "image/jpeg"
						: signature.toString("ascii", 0, 3) === "GIF"
							? "image/gif"
							: signature.toString("ascii", 0, 4) === "RIFF" && signature.toString("ascii", 8, 12) === "WEBP"
								? "image/webp"
								: undefined;
			return mimeType ? { bytes, mimeType } : null;
		} catch {
			return null;
		}
	}
	const clipboard = loadClipboardModule();
	if (!clipboard || typeof clipboard.hasImage !== "function" || typeof clipboard.getImageBinary !== "function") {
		return null;
	}
	try {
		if (!options.skipPresenceProbe && !clipboard.hasImage()) return null;
		const imageData = await clipboardTimeout(clipboard.getImageBinary(), undefined);
		if (!imageData || imageData.length === 0 || imageData.length > MAX_ATTACHABLE_BYTES) return null;
		const bytes = imageData instanceof Uint8Array ? imageData : Uint8Array.from(imageData);
		return bytes.length > 0 ? { bytes } : null;
	} catch {
		return null;
	}
}

/** Test seam: forget the cached module resolution. */
export function resetClipboardPresenceCache(): void {
	cachedModule = undefined;
}
