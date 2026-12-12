// Pending clipboard-image registry (ADR 0009): markers ↔ image bytes.
//
// Shared state between the editor feature (allocates/discards markers at
// keystroke time — instant feedback, image bytes arrive later) and the
// messages feature (fills entries from artifacts, resolves markers at
// submit). Lives in shared/ so both features can use it without
// cross-feature imports.
//
// Lifecycle: entries are created by allocatePendingImage() when a paste
// keystroke inserts an `[Image #N] ` marker; filled asynchronously by
// fillPendingImageFromPath() once the bytes exist (editor artifact read or
// fallback); consumed one-shot by resolvePendingImagesForSubmit() (markers
// present in the submitted text attach, removed markers discard); discarded
// by discardPendingImage() when the user backspaces a whole marker or a
// rollback removes it. Session boundaries clear entries, never reusing IDs.

import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { clipboardImageMarker } from "./clipboard-path.js";

/** Mirrors image-paste's guard; larger files never register. */
export const MAX_ATTACHABLE_BYTES = 20 * 1024 * 1024;

export const CLIPBOARD_TIMEOUT_MS = 3_000;

/** Bound waits even when a native call or injected reader never settles. */
export async function clipboardTimeout<T>(operation: Promise<T>, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			operation,
			new Promise<T>((resolve) => {
				timer = setTimeout(() => resolve(fallback), CLIPBOARD_TIMEOUT_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Read only a fixed, bounded buffer; a growing file cannot trigger readFile allocation. */
async function readBoundedFile(path: string): Promise<Uint8Array> {
	// POSIX: reject final symlinks atomically and never block opening a FIFO.
	// Windows lacks O_NOFOLLOW; check the entry and compare the opened file's identity.
	const entry = process.platform === "win32" ? await lstat(path) : undefined;
	if (entry && !entry.isFile()) return new Uint8Array();
	const flags = entry ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
	const file = await open(path, flags);
	try {
		const info = await file.stat();
		if (entry && (entry.dev !== info.dev || entry.ino !== info.ino)) return new Uint8Array();
		if (!info.isFile() || info.size <= 0 || info.size > MAX_ATTACHABLE_BYTES) return new Uint8Array();
		const bytes = Buffer.alloc(info.size + 1);
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
			if (bytesRead === 0) break;
			offset += bytesRead;
		}
		return offset !== info.size ? new Uint8Array() : bytes.subarray(0, offset);
	} finally {
		await file.close();
	}
}

export async function readClipboardArtifact(
	path: string,
	deps: {
		readFile?: (path: string) => Promise<Uint8Array>;
		statSize?: (path: string) => Promise<number | undefined>;
	} = {},
): Promise<Uint8Array | undefined> {
	return clipboardTimeout(
		(async () => {
			try {
				if (deps.statSize) {
					const size = await deps.statSize(path);
					if (size === undefined || size <= 0 || size > MAX_ATTACHABLE_BYTES) return undefined;
				}
				const bytes = await (deps.readFile ?? readBoundedFile)(path);
				return bytes.length > 0 && bytes.length <= MAX_ATTACHABLE_BYTES ? bytes : undefined;
			} catch {
				return undefined;
			}
		})(),
		undefined,
	);
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
});

interface PendingEntry {
	/** Resolves once fill completes (success or failure); submit awaits it. */
	readonly fill: Promise<void>;
	data?: string;
	mimeType?: string;
	settled: boolean;
}

const pendingImages = new Map<number, PendingEntry>();
let nextPendingIndex = 1;

/** Reset the registry (IDs remain process-unique) (session start/shutdown). */
export function resetPendingImageRegistry(): void {
	for (const entry of pendingImages.values()) settle(entry);
	pendingImages.clear();
	// IDs never repeat: stale clipboard callbacks must not target a new session.
}

/** Allocate the next marker index (marker text: `[Image #N] `). */
export function allocatePendingImage(): { index: number; marker: string } {
	const index = nextPendingIndex++;
	let resolveFill: () => void = () => {};
	const entry: PendingEntry = {
		fill: new Promise<void>((resolve) => {
			resolveFill = resolve;
		}),
		settled: false,
	};
	pendingImages.set(index, entry);
	(entry as { resolveFill?: () => void }).resolveFill = resolveFill;
	return { index, marker: `${clipboardImageMarker(index)} ` };
}

/** Fill an allocated entry from a bounded clipboard artifact read + base64.
 *  Guards: missing/empty/oversized/unknown-extension → entry stays unfilled
 *  (marker resolves to plain text at submit — nothing is lost). */
export async function fillPendingImageFromPath(
	index: number,
	path: string,
	deps: {
		readFile?: (path: string) => Promise<Uint8Array>;
		statSize?: (path: string) => Promise<number | undefined>;
	} = {},
): Promise<void> {
	const entry = pendingImages.get(index);
	if (!entry || entry.settled) return;
	const extension = path.split(".").pop()?.toLowerCase() ?? "";
	const mimeType = MIME_BY_EXTENSION[extension];
	if (!mimeType) {
		settle(entry);
		return;
	}
	try {
		const bytes = await readClipboardArtifact(path, deps);
		if (!bytes || entry.settled || pendingImages.get(index) !== entry) {
			settle(entry);
			return;
		}
		// Zero-copy view (offset+length explicit so Uint8Array views over a larger
		// backing buffer encode exactly their own range — Buffer.from(bytes)
		// would copy the whole clipboard screenshot again).
		entry.data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
		entry.mimeType = mimeType;
	} catch {
		// Unreadable artifact: marker stays plain text.
	}
	settle(entry);
}

/** Fill an allocated entry directly from in-memory bytes. */
export function fillPendingImageBytes(index: number, data: string, mimeType: string): void {
	const entry = pendingImages.get(index);
	if (!entry || entry.settled) return;
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	if (data.length > 0 && Math.floor((data.length * 3) / 4) - padding <= MAX_ATTACHABLE_BYTES) {
		entry.data = data;
		entry.mimeType = mimeType;
	}
	settle(entry);
}

/** Discard a pending entry (whole-marker backspace, rollback, user removal). */
export function discardPendingImage(index: number): void {
	const entry = pendingImages.get(index);
	if (!entry) return;
	settle(entry);
	pendingImages.delete(index);
}

/** Marker text for an allocated index (editor rollback surgery). */
export function pendingImageMarker(index: number): string | undefined {
	return pendingImages.has(index) ? `${clipboardImageMarker(index)} ` : undefined;
}

/** True when `index` has an allocated (not yet consumed/discarded) entry. */
export function isPendingMarkerIndex(index: number): boolean {
	return pendingImages.has(index);
}

/** Discard by marker index (atomic backspace / rollback). */
export function discardPendingMarkerIndex(index: number): void {
	discardPendingImage(index);
}

/** True when the entry for `index` was successfully filled with bytes. */
export function isPendingImageFilled(index: number): boolean {
	const entry = pendingImages.get(index);
	return entry !== undefined && entry.data !== undefined && entry.mimeType !== undefined;
}

function settle(entry: PendingEntry): void {
	entry.settled = true;
	(entry as { resolveFill?: () => void }).resolveFill?.();
}

export interface PendingImageAttachment {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: string;
}

/**
 * Resolve `[Image #N]` markers in a submitted text against the registry:
 * awaits pending fills (a fast submit racing a slow artifact read), attaches
 * filled images in ascending index order, keeps the text verbatim, and
 * consumes the registry one-shot per submit — markers removed from the text
 * discard their images (image-paste semantics: the pending queue never
 * outlives the submit after the paste).
 */
export async function resolvePendingImagesForSubmit(
	text: string,
): Promise<{ images: PendingImageAttachment[] } | undefined> {
	if (pendingImages.size === 0) return undefined;
	const markerRe = /\[Image #([0-9]+)\]/g;
	const found: number[] = [];
	for (const match of text.matchAll(markerRe)) {
		const index = Number(match[1]);
		if (Number.isInteger(index) && pendingImages.has(index)) found.push(index);
	}
	const matched = new Set(found);
	// Wait for in-flight fills so a submit right after a paste still attaches.
	const snapshot = new Map(pendingImages);
	await clipboardTimeout(
		Promise.all([...snapshot.entries()].filter(([index]) => matched.has(index)).map(([, entry]) => entry.fill)),
		[],
	);
	const images: PendingImageAttachment[] = [];
	for (const index of [...matched].sort((a, b) => a - b)) {
		const entry = snapshot.get(index);
		if (pendingImages.get(index) === entry && entry?.data && entry.mimeType) {
			images.push({ type: "image", data: entry.data, mimeType: entry.mimeType });
		}
	}
	// One-shot consume: every pending entry is spent by this submit — matched
	// (attached or discarded) and unmatched (their markers were removed).
	for (const [index, entry] of snapshot) {
		if (pendingImages.get(index) === entry) discardPendingImage(index);
	}
	return images.length > 0 ? { images } : undefined;
}
