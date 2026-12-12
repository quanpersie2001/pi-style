// StyledEditor clipboard-image paste contracts (ADR 0009): instant markers at
// keystroke time, atomic whole-marker backspace, and the artifact fallback.
//
// The real surface (features/messages) is exercised separately; here a fake
// surface drives the editor paths: owning the paste keystroke when the
// clipboard holds an image, passing through when it doesn't, deleting a
// registered marker as one unit, and falling back to native behavior on
// every failure.

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../extension-src/pi-style/domain/config-normalization.js";
import { StyledEditor } from "../../extension-src/pi-style/features/editor/index.js";
import { createClipboardImagePasteSurface } from "../../extension-src/pi-style/features/messages/image-input.js";
import { resetPendingImageRegistry } from "../../extension-src/pi-style/shared/pending-images.js";

function fakeTui() {
	return { requestRender() {}, terminal: { rows: 24 } } as never;
}
function fakeTheme() {
	return { borderColor: (t: string) => t } as never;
}

const PASTE_KEY = "\x06"; // arbitrary byte the fake matcher maps to the paste binding
const BACKSPACE = "\x7f";
const LEFT = "\x1b[D";

function fakeKeys() {
	return {
		matches(data: string, keybinding: string) {
			return keybinding === "app.clipboard.pasteImage" && data === PASTE_KEY;
		},
	} as never;
}

type SurfaceOverrides = {
	enabled?: () => boolean;
	clipboardHasImage?: () => boolean | null;
	markerFromClipboard?: () => string;
	markerFromArtifact?: (path: string) => Promise<string>;
	isMarkerIndexRegistered?: (index: number) => boolean;
	discardMarkerIndex?: (index: number) => void;
};

function fakeSurface(overrides: SurfaceOverrides = {}) {
	const calls = { markerFromClipboard: 0, discard: [] as number[], registered: [] as number[] };
	const surface = {
		enabled: overrides.enabled ?? (() => true),
		clipboardHasImage: overrides.clipboardHasImage ?? (() => true),
		markerFromClipboard:
			overrides.markerFromClipboard ??
			(() => {
				calls.markerFromClipboard++;
				return "[Image #1] ";
			}),
		markerFromArtifact: overrides.markerFromArtifact ?? ((p: string) => Promise.resolve(p)),
		isMarkerIndexRegistered: overrides.isMarkerIndexRegistered ?? ((index: number) => index === 1),
		discardMarkerIndex:
			overrides.discardMarkerIndex ??
			((index: number) => {
				calls.discard.push(index);
			}),
	};
	const inner = surface.isMarkerIndexRegistered;
	surface.isMarkerIndexRegistered = (index: number) => {
		calls.registered.push(index);
		return inner(index);
	};
	return { surface, calls };
}

function editor(surface?: unknown) {
	return new StyledEditor(fakeTui(), fakeTheme(), fakeKeys(), {
		config: normalizeConfig({}),
		snapshot: { model: "m", thinkingLevel: "off", cwd: "/work" },
		theme: fakeTheme(),
		onSnapshot: () => {},
		...(surface ? { clipboardImagePaste: surface } : {}),
	});
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function artifactPaste() {
	let resolve!: (marker: string) => void;
	const pending = new Promise<string>((done) => {
		resolve = done;
	});
	const { surface, calls } = fakeSurface({ markerFromArtifact: () => pending });
	const e = editor(surface);
	const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
	return { e, path, resolve, surface, calls };
}

afterEach(() => {
	resetPendingImageRegistry();
});

describe("paste keystroke ownership (instant marker)", () => {
	it("owns the paste keystroke and inserts the marker synchronously when the clipboard has an image", () => {
		const { surface, calls } = fakeSurface();
		const e = editor(surface);
		e.handleInput(PASTE_KEY);
		expect(e.getText()).toBe("[Image #1] "); // instant — no await, no flash
		expect(calls.markerFromClipboard).toBe(1);
	});

	it("passes text pastes through untouched (no image in clipboard)", () => {
		const { surface, calls } = fakeSurface({ clipboardHasImage: () => false });
		const e = editor(surface);
		e.handleInput(PASTE_KEY);
		expect(calls.markerFromClipboard).toBe(0);
		expect(e.getText()).toBe("");
	});

	it("passes through when the presence probe is unavailable (null)", () => {
		const { surface, calls } = fakeSurface({ clipboardHasImage: () => null });
		const e = editor(surface);
		e.handleInput(PASTE_KEY);
		expect(calls.markerFromClipboard).toBe(0);
	});

	it("passes through when disabled", () => {
		const { surface, calls } = fakeSurface({ enabled: () => false });
		const e = editor(surface);
		e.handleInput(PASTE_KEY);
		expect(calls.markerFromClipboard).toBe(0);
	});

	it("regular typing still works with the surface wired", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.handleInput("h");
		e.handleInput("i");
		expect(e.getText()).toBe("hi");
	});
});

describe("atomic marker backspace", () => {
	it("deletes the whole marker when backspacing right after it", () => {
		const { surface, calls } = fakeSurface();
		const e = editor(surface);
		e.insertTextAtCursor("[Image #1] ");
		expect(e.getText()).toBe("[Image #1] ");
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("");
		expect(calls.discard).toEqual([1]);
	});

	it("deletes the marker mid-text and keeps the cursor at the deletion point", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.setText("A[Image #1] B");
		// Cursor starts at end (after "B"); one left → right after the marker's
		// trailing space. Backspace there deletes the whole marker atomically.
		e.handleInput(LEFT);
		const before = e.getCursor();
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("AB");
		const after = e.getCursor();
		expect(after.line).toBe(before.line);
		expect(after.col).toBe(before.col - "[Image #1] ".length);
	});

	it("normal backspace still deletes single characters outside markers", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.insertTextAtCursor("hello");
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("hell");
	});

	it("markers without a registry entry backspace character-by-character (history/paste text)", () => {
		const { surface } = fakeSurface({ isMarkerIndexRegistered: () => false });
		const e = editor(surface);
		e.insertTextAtCursor("[Image #1] ");
		e.handleInput(BACKSPACE); // deletes just the trailing space
		expect(e.getText()).toBe("[Image #1]");
	});

	it("backspaces marker-looking text character-by-character when the surface is disabled", () => {
		const { surface, calls } = fakeSurface({ enabled: () => false });
		const e = editor(surface);
		e.insertTextAtCursor("[Image #1] ");
		e.handleInput(BACKSPACE); // native path: deletes just the trailing space
		expect(e.getText()).toBe("[Image #1]");
		expect(calls.discard).toEqual([]);
		expect(calls.registered).toEqual([]); // the gate short-circuits before registry checks
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("[Image #1");
	});

	it("editor state stays consistent for typing after an atomic marker backspace", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.setText("A[Image #1] ");
		e.handleInput(BACKSPACE); // deletes the whole marker; cursor after "A"
		expect(e.getText()).toBe("A");
		expect(e.getCursor()).toEqual({ line: 0, col: 1 });
		e.handleInput("b");
		e.handleInput("c");
		expect(e.getText()).toBe("Abc");
		expect(e.getCursor()).toEqual({ line: 0, col: 3 });
	});

	it("fires onChange exactly once with the post-deletion text during the atomic backspace", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.setText("A[Image #1] B");
		e.handleInput(LEFT);
		const seen: string[] = [];
		(e as unknown as { onChange?: (text: string) => void }).onChange = (text) => seen.push(text);
		e.handleInput(BACKSPACE);
		expect(seen).toEqual(["AB"]);
	});

	it("undo regression: an atomic marker backspace does not corrupt earlier paste-marker atomicity", () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		// Register a real `[paste #1]` entry through the native large-paste path
		// (>10 lines -> marker + registry entry).
		const pasted = Array.from({ length: 11 }, (_, i) => `line ${i}`).join("\n");
		e.handleInput(`\x1b[200~${pasted}\x1b[201~`);
		expect(e.getText()).toBe("[paste #1 +11 lines]");
		// Marker insertion after the paste, then atomic image-marker backspace.
		e.insertTextAtCursor("[Image #1] ");
		expect(e.getText()).toBe("[paste #1 +11 lines][Image #1] ");
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("[paste #1 +11 lines]");
		// Undo (ctrl+-) restores the pre-marker snapshot: no dangling image marker
		// is resurrected (the old setText surgery pushed its own undo snapshot, so
		// undo restored the already-discarded `[Image #1] ` as inert text). The
		// pastes registry survives either way (UndoStack clones on push), so the
		// restored `[paste #1 ...]` marker must still delete as ONE atomic unit.
		e.handleInput("\x1f");
		expect(e.getText()).toBe("[paste #1 +11 lines]");
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("");
	});
});

describe("artifact fallback (insertTextAtCursor)", () => {
	it("inserts plain text verbatim without a surface", () => {
		const e = editor();
		e.insertTextAtCursor("hello world");
		expect(e.getText()).toBe("hello world");
	});

	it("inserts non-path text verbatim even with a surface wired", async () => {
		const { surface } = fakeSurface();
		const e = editor(surface);
		e.insertTextAtCursor("just text");
		await tick();
		expect(e.getText()).toBe("just text");
	});

	it("routes a single clipboard artifact path through markerFromArtifact", async () => {
		const real = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		const { surface } = fakeSurface({ markerFromArtifact: async () => "[Image #1] " });
		const e = editor(surface);
		e.insertTextAtCursor(real);
		await tick();
		expect(e.getText()).toBe("[Image #1] ");
	});

	it("falls back to the original path when the artifact read fails", async () => {
		const real = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		const { surface } = fakeSurface({ markerFromArtifact: async (p) => p });
		const e = editor(surface);
		e.insertTextAtCursor(real);
		await tick();
		expect(e.getText()).toBe(real);
	});

	it("falls back to the original path when the surface throws", async () => {
		const real = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		const { surface } = fakeSurface({
			markerFromArtifact: async () => {
				throw new Error("boom");
			},
		});
		const e = editor(surface);
		e.insertTextAtCursor(real);
		await tick();
		expect(e.getText()).toBe(real);
	});

	it("end-to-end: keystroke → instant marker → submit resolution", async () => {
		const surface = createClipboardImagePasteSurface({
			hasImage: () => true,
			readBinary: async () => ({ bytes: Buffer.from("png!") }),
		});
		const e = editor(surface);
		e.handleInput(PASTE_KEY);
		expect(e.getText()).toBe("[Image #1] ");
		const { resolvePendingImageMarkers } = await import(
			"../../extension-src/pi-style/features/messages/image-input.js"
		);
		const resolved = await resolvePendingImageMarkers(`${e.getText()}describe this`);
		expect(resolved?.images).toEqual([
			{ type: "image", data: Buffer.from("png!").toString("base64"), mimeType: "image/png" },
		]);
	});
});

describe("asynchronous artifact draft ownership", () => {
	it("inserts the path synchronously and immediate submit captures it, never a late marker", async () => {
		const { e, path, resolve, calls } = artifactPaste();
		const submitted: string[] = [];
		e.onSubmit = (text) => submitted.push(text);
		e.insertTextAtCursor(path);
		expect(e.getText()).toBe(path);
		e.handleInput("\r");
		expect(submitted).toEqual([path]);
		e.handleInput("next draft");
		resolve("[Image #1] ");
		await tick();
		expect(e.getText()).toBe("next draft");
		expect(calls.discard).toEqual([1]);
	});

	it.each([
		"clear",
		"same text",
		"replace",
		"dispose",
		"edit",
		"undo",
		"history",
		"cursor roundtrip",
		"programmatic insert",
		"disabled",
	])("keeps the current draft untouched after %s while the read is pending", async (action) => {
		const { e, path, resolve, surface, calls } = artifactPaste();
		e.addToHistory("old prompt");
		e.insertTextAtCursor(path);
		switch (action) {
			case "clear":
				e.setText("");
				break;
			case "same text":
				e.setText(path);
				break;
			case "replace":
				e.setText("replacement");
				break;
			case "dispose":
				e.dispose();
				break;
			case "edit":
				e.handleInput("x");
				break;
			case "undo":
				e.handleInput("\x1f");
				break;
			case "history":
				e.handleInput("\x01");
				e.handleInput("\x1b[A");
				break;
			case "cursor roundtrip":
				e.handleInput(LEFT);
				e.handleInput("\x1b[C");
				break;
			case "programmatic insert":
				e.insertTextAtCursor("x");
				break;
			case "disabled":
				surface.enabled = () => false;
				break;
		}
		const text = e.getText();
		const cursor = e.getCursor();
		const change = vi.fn();
		e.onChange = change;
		resolve("[Image #1] ");
		await tick();
		expect(e.getText()).toBe(text);
		expect(e.getCursor()).toEqual(cursor);
		expect(change).not.toHaveBeenCalled();
		expect(calls.discard).toEqual([1]);
	});

	it("converts only the latest untouched artifact when multiple reads finish out of order", async () => {
		let finishFirst!: (marker: string) => void;
		let finishSecond!: (marker: string) => void;
		const first = new Promise<string>((done) => {
			finishFirst = done;
		});
		const second = new Promise<string>((done) => {
			finishSecond = done;
		});
		const paths = [1, 2].map(() => join(tmpdir(), `pi-clipboard-${randomUUID()}.png`));
		const { surface, calls } = fakeSurface({ markerFromArtifact: (path) => (path === paths[0] ? first : second) });
		const e = editor(surface);
		e.insertTextAtCursor(`${paths[0]}`);
		e.insertTextAtCursor(" ");
		e.insertTextAtCursor(`${paths[1]}`);
		finishSecond("[Image #2] ");
		await tick();
		finishFirst("[Image #1] ");
		await tick();
		expect(e.getText()).toBe(`${paths[0]} [Image #2] `);
		expect(calls.discard).toEqual([1]);
	});

	it("splices only the original insertion range and emits the corrected native cursor", async () => {
		const { e, path, resolve } = artifactPaste();
		e.setText("before after");
		for (let i = 0; i < 5; i++) e.handleInput(LEFT);
		const change = vi.fn();
		e.onChange = change;
		e.insertTextAtCursor(path);
		expect(e.getText()).toBe(`before ${path}after`);
		resolve("[Image #1] ");
		await tick();
		expect(e.getText()).toBe("before [Image #1] after");
		expect(e.getCursor()).toEqual({ line: 0, col: "before [Image #1] ".length });
		expect(change.mock.calls.map(([text]) => text)).toEqual([`before ${path}after`, "before [Image #1] after"]);
	});

	it("does not convert a changed insertion range even when the revision and cursor are unchanged", async () => {
		const { e, path, resolve } = artifactPaste();
		e.insertTextAtCursor(path);
		// Defensive invariant check against a host mutation outside public APIs.
		const internal = e as unknown as { state: { lines: string[] } };
		internal.state.lines[0] = path.replace(".png", ".jpg");
		resolve("[Image #1] ");
		await tick();
		expect(e.getText()).toBe(path.replace(".png", ".jpg"));
	});

	it("preserves the native large-paste registry and atomic undo across successful conversion", async () => {
		const { e, path, resolve } = artifactPaste();
		const large = Array.from({ length: 11 }, (_, i) => `line ${i}`).join("\n");
		e.handleInput(`\x1b[200~${large}\x1b[201~`);
		e.insertTextAtCursor(path);
		resolve("[Image #1] ");
		await tick();
		expect(e.getText()).toBe("[paste #1 +11 lines][Image #1] ");
		expect(e.getExpandedText()).toBe(`${large}[Image #1] `);
		e.handleInput("\x1f");
		expect(e.getText()).toBe("[paste #1 +11 lines]");
		expect(e.getExpandedText()).toBe(large);
		e.handleInput(BACKSPACE);
		expect(e.getText()).toBe("");
	});
});

describe("native clipboard dispatch precedence", () => {
	it("lets extension shortcuts consume paste before probing the clipboard", () => {
		let probes = 0;
		const { surface, calls } = fakeSurface({
			clipboardHasImage: () => {
				probes++;
				return true;
			},
		});
		const e = editor(surface);
		let shortcuts = 0;
		e.onExtensionShortcut = () => {
			shortcuts++;
			return true;
		};
		e.handleInput(PASTE_KEY);
		expect(shortcuts).toBe(1);
		expect(probes).toBe(0);
		expect(calls.markerFromClipboard).toBe(0);
		expect(e.getText()).toBe("");
	});

	it("restores the native paste handler after intercepted and fallback pastes", () => {
		let hasImage = true;
		const { surface } = fakeSurface({ clipboardHasImage: () => hasImage });
		const e = editor(surface);
		let nativeCalls = 0;
		const native = () => {
			nativeCalls++;
		};
		e.onPasteImage = native;
		e.handleInput(PASTE_KEY);
		expect(nativeCalls).toBe(0);
		expect(e.onPasteImage).toBe(native);
		hasImage = false;
		e.handleInput(PASTE_KEY);
		expect(nativeCalls).toBe(1);
		expect(e.onPasteImage).toBe(native);
	});
});

// Pi 1.5 introduced native autocomplete page-key precedence.
it.skipIf(!CustomEditor.prototype.handleInput.toString().includes("tui.select.pageDown"))(
	"preserves native autocomplete page-key precedence over image paste",
	() => {
		let probes = 0;
		const { surface, calls } = fakeSurface({
			clipboardHasImage: () => {
				probes++;
				return true;
			},
		});
		const e = new StyledEditor(
			fakeTui(),
			fakeTheme(),
			{
				matches: (data: string, binding: string) =>
					data === PASTE_KEY && ["app.clipboard.pasteImage", "tui.select.pageDown"].includes(binding),
			} as never,
			{
				config: normalizeConfig({}),
				snapshot: {},
				theme: fakeTheme(),
				onSnapshot() {},
				clipboardImagePaste: surface,
			},
		);
		(e as unknown as { isShowingAutocomplete(): boolean }).isShowingAutocomplete = () => true;
		e.handleInput(PASTE_KEY);
		expect(probes).toBe(0);
		expect(calls.markerFromClipboard).toBe(0);
	},
);
