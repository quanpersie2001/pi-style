import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import { readScopedConfig, writeScopedConfig } from "../../extension-src/pi-style/app/config-storage.js";
import { resetMessagesRenderConfig } from "../../extension-src/pi-style/features/messages/render-config.js";
import { createPiConfigFilePort } from "../../extension-src/pi-style/pi/config-host.js";
import piStyleExtension from "../../extension-src/pi-style/pi/index.js";
import {
	CLIPBOARD_TIMEOUT_MS,
	readClipboardArtifact,
	resetPendingImageRegistry,
} from "../../extension-src/pi-style/shared/pending-images.js";
import { FakePiHost } from "../helpers/fake-pi-host.js";

const directories: string[] = [];
const artifacts: string[] = [];
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "pi-style-platform-"));
	directories.push(root);
	const cwd = join(root, "project with spaces");
	const agentDir = join(root, "agent with spaces");
	await Promise.all([mkdir(cwd), mkdir(agentDir)]);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	return { cwd, agentDir };
}

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	resetPendingImageRegistry();
	resetMessagesRenderConfig();
	await Promise.all([
		...artifacts.splice(0).map((path) => rm(path, { force: true })),
		...directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
	]);
});

it("loads the source entry through Pi's public native resource loader without a session", async () => {
	const { cwd, agentDir } = await fixture();
	const entry = fileURLToPath(new URL("../../extension-src/pi-style/pi/index.ts", import.meta.url));
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager: SettingsManager.create(cwd, agentDir),
		additionalExtensionPaths: [entry],
		noExtensions: true, // Only the explicit source entry, never discovered extensions.
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	const result = loader.getExtensions();
	expect(result.errors).toEqual([]);
	expect(result.extensions).toHaveLength(1);
	const extension = result.extensions[0];
	expect(extension?.commands.has("pi-style")).toBe(true);
	expect(extension?.handlers.has("input")).toBe(true);
	expect(extension?.handlers.has("session_start")).toBe(true);
	expect(extension?.entryRenderers?.has("pi-style-image-preview")).toBe(true);
}, 20_000);

it("persists under the native synchronous lock and preserves native settings across replacement", async () => {
	const { cwd, agentDir } = await fixture();
	const path = join(agentDir, "settings.json");
	const native = SettingsManager.create(cwd, agentDir);
	native.setDefaultModel("platform-before");
	await native.flush();
	expect(native.drainErrors()).toEqual([]);
	let lockedReads = 0;
	const port = createPiConfigFilePort({
		readFileSync: ((...args: Parameters<typeof readFileSync>) => {
			expect(lockfile.checkSync(path, { realpath: false })).toBe(true);
			lockedReads++;
			return readFileSync(...args);
		}) as typeof readFileSync,
	});
	await writeScopedConfig(port, path, { enabled: false });
	await writeScopedConfig(port, path, { debug: true });
	expect(lockedReads).toBe(2);
	expect(lockfile.checkSync(path, { realpath: false })).toBe(false);
	await native.reload();
	native.setDefaultModel("platform-after");
	await native.flush();
	expect(native.drainErrors()).toEqual([]);
	expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
		defaultModel: "platform-after",
		piStyle: { enabled: false, debug: true },
	});
	expect((await readScopedConfig(port, path)).readOnly).toBe(false);
	expect(await readdir(agentDir)).toEqual(["settings.json"]);

	// A real held native-compatible lock must fail boundedly, not rewrite unlocked.
	const before = await readFile(path, "utf8");
	const release = lockfile.lockSync(path, { realpath: false });
	try {
		await expect(writeScopedConfig(port, path, { enabled: true })).rejects.toMatchObject({ code: "ELOCKED" });
		expect(await readFile(path, "utf8")).toBe(before);
	} finally {
		release();
	}
	await writeScopedConfig(port, path, { enabled: true });
	expect((await readScopedConfig(port, path)).value).toMatchObject({ enabled: true, debug: true });
});

it("attaches a real temp artifact via the registered input API and preserves missing paths", async () => {
	await fixture();
	// Native artifact recognition requires the file directly in os.tmpdir().
	const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
	artifacts.push(path);
	const bytes = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
		"base64",
	);
	await writeFile(path, bytes);
	const host = new FakePiHost();
	piStyleExtension(host.extensionApi);
	const input = host.handlers.get("input")?.[0];
	if (!input) throw new Error("Missing registered input handler");
	expect(
		await input({ type: "input", text: `attach (${path})`, source: "interactive" }, host.extensionContext),
	).toEqual({
		action: "transform",
		text: "attach ([image])",
		images: [{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" }],
	});
	await rm(path);
	expect(await input({ type: "input", text: path, source: "interactive" }, host.extensionContext)).toBeUndefined();
});

it("rejects real directory/empty artifacts and bounds a stalled reader without clipboard access", async () => {
	const { agentDir } = await fixture();
	const empty = join(agentDir, "empty.png");
	await writeFile(empty, "");
	expect(await readClipboardArtifact(agentDir)).toBeUndefined();
	expect(await readClipboardArtifact(empty)).toBeUndefined();

	// A deterministic injected stall proves the deadline, not OS I/O cancellation.
	vi.useFakeTimers();
	const read = readClipboardArtifact(empty, { readFile: () => new Promise(() => {}) });
	await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS);
	expect(await read).toBeUndefined();
	expect(vi.getTimerCount()).toBe(0);
});
