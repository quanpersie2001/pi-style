import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executePiStyleCommand } from "../../extension-src/pi-style/app/command-service.js";
import { writeScopedConfig } from "../../extension-src/pi-style/app/config-storage.js";
import { createPiStyleApp } from "../../extension-src/pi-style/app/index.js";
import { validateConfigLayer } from "../../extension-src/pi-style/domain/config-normalization.js";
import { createPiConfigFilePort } from "../../extension-src/pi-style/pi/config-host.js";

const directories: string[] = [];
afterEach(async () => {
	await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function directory() {
	const dir = await mkdtemp(join(tmpdir(), "pi-style-t1-"));
	directories.push(dir);
	return dir;
}

describe("T1 configuration safety", () => {
	it("attempts queued writes after failure without losing either caller's result", async () => {
		let document = "{}";
		const writeAtomic = vi.fn(async (_path: string, content: string) => {
			if (writeAtomic.mock.calls.length === 1) throw new Error("first write failed");
			document = content;
		});
		const port = { read: async () => document, writeAtomic };
		const results = await Promise.allSettled([
			writeScopedConfig(port, "t1-queue", { enabled: false }),
			writeScopedConfig(port, "t1-queue", { debug: true }),
		]);
		expect(results[0]).toMatchObject({ status: "rejected", reason: new Error("first write failed") });
		expect(results[1]).toEqual({ status: "fulfilled", value: undefined });
		expect(writeAtomic).toHaveBeenCalledTimes(2);
		expect(JSON.parse(document).piStyle).toEqual({ debug: true });
	});

	it("merges prototype-named persisted keys as own data without prototype traversal", async () => {
		let document = '{"piStyle":{"theme":{"colors":{"keep":"yes"}}}}';
		const port = {
			read: async () => document,
			writeAtomic: async (_path: string, content: string) => {
				document = content;
			},
		};
		const patch = JSON.parse('{"theme":{"colors":{"__proto__":{"t1polluted":true}}}}');
		await writeScopedConfig(port, "t1-prototype-merge", patch);
		const colors = JSON.parse(document).piStyle.theme.colors;
		expect(Object.hasOwn(colors, "__proto__")).toBe(true);
		expect(colors.keep).toBe("yes");
		expect(Object.getOwnPropertyDescriptor(colors, "__proto__")?.value).toEqual({ t1polluted: true });
		expect(Object.hasOwn(Object.prototype, "t1polluted")).toBe(false);
	});

	it("holds the native cross-process lock before reading and preserves native changes", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		const releasePath = join(dir, "release");
		await writeFile(path, JSON.stringify({ native: "old", piStyle: { enabled: true } }));
		const entry = process.env.PI_STYLE_TEST_NATIVE_ENTRY ?? import.meta.resolve("@earendil-works/pi-coding-agent");
		const storageModule = new URL("./core/settings-manager.js", entry).href;
		const child = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`
			import { FileSettingsStorage } from ${JSON.stringify(storageModule)};
			import { existsSync } from 'node:fs';
			new FileSettingsStorage(${JSON.stringify(dir)}, ${JSON.stringify(dir)}).withLock('global', current => {
				console.log('locked');
				const deadline = Date.now() + 5000;
				while (!existsSync(${JSON.stringify(releasePath)})) {
					if (Date.now() > deadline) throw new Error('release timed out');
				}
				return JSON.stringify({ ...JSON.parse(current), native: 'new', unrelated: { keep: true } });
			});
		`,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		let stderr = "";
		child.stderr.on("data", (data) => {
			stderr += data;
		});
		const exited = new Promise<void>((resolve, reject) => {
			child.on("error", reject);
			child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(stderr || `child exit ${code}`))));
		});
		try {
			await Promise.race([
				new Promise<void>((resolve) => child.stdout.once("data", () => resolve())),
				exited.then(() => {
					throw new Error("child exited before lock signal");
				}),
			]);
			const read = vi.fn(readFileSync);
			const port = createPiConfigFilePort({ readFileSync: read });
			const pending = writeScopedConfig(port, path, { debug: true });
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(read).not.toHaveBeenCalled();
			await writeFile(releasePath, "release");
			await Promise.all([exited, pending]);
			expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
				native: "new",
				unrelated: { keep: true },
				piStyle: { enabled: true, debug: true },
			});
		} finally {
			child.kill();
			await exited.catch(() => undefined);
		}
	}, 10000);

	it("releases the lock before a same-process native writer scheduled during IO runs", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		await writeFile(path, JSON.stringify({ unrelated: "keep", piStyle: { enabled: true } }));
		const entry = process.env.PI_STYLE_TEST_NATIVE_ENTRY ?? import.meta.resolve("@earendil-works/pi-coding-agent");
		const storageModule = new URL("./core/settings-manager.js", entry).href;
		const { FileSettingsStorage } = await import(/* @vite-ignore */ storageModule);
		const native = new FileSettingsStorage(dir, dir);
		let nativeError: unknown;
		let nativeDone = false;
		const scheduleNativeWrite = () =>
			queueMicrotask(() => {
				try {
					native.withLock("global", (current: string) => JSON.stringify({ ...JSON.parse(current), native: "updated" }));
				} catch (error) {
					nativeError = error;
				} finally {
					nativeDone = true;
				}
			});
		// The async hook reproduces the old implementation: it yields with the lock
		// held, so native's synchronous retry blocks the very IO that must release it.
		const asyncRead = vi.fn((...args: Parameters<typeof readFile>) => {
			scheduleNativeWrite();
			return readFile(...args);
		});
		const syncRead = vi.fn((...args: Parameters<typeof readFileSync>) => {
			scheduleNativeWrite();
			return readFileSync(...args);
		});
		const port = createPiConfigFilePort({ readFile: asyncRead, readFileSync: syncRead });
		await writeScopedConfig(port, path, { debug: true });
		expect(nativeDone).toBe(true);
		expect(nativeError).toBeUndefined();
		expect(syncRead).toHaveBeenCalledOnce();
		expect(asyncRead).not.toHaveBeenCalled();
		expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
			unrelated: "keep",
			native: "updated",
			piStyle: { enabled: true, debug: true },
		});
	});

	it.skipIf(process.platform === "win32")("preserves linked settings and their target on writes", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		const target = join(dir, "managed.json");
		await writeFile(target, '{"other":true}');
		await symlink(target, path);
		const port = createPiConfigFilePort();
		await expect(writeScopedConfig(port, path, { enabled: false })).rejects.toThrow("non-regular settings");
		await expect(port.writeAtomic(path, "{}")).rejects.toThrow("non-regular settings");
		expect(await readlink(path)).toBe(target);
		expect(await readFile(target, "utf8")).toBe('{"other":true}');
	});

	it("does not overwrite or unlink a pre-existing temporary file", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		let collision = "";
		const port = createPiConfigFilePort({
			writeFileSync: (file, data, options) => {
				collision = String(file);
				writeFileSync(file, "already present");
				writeFileSync(file, data, options);
			},
		});
		await expect(writeScopedConfig(port, path, { enabled: false })).rejects.toMatchObject({ code: "EEXIST" });
		expect(await readFile(collision, "utf8")).toBe("already present");
	});

	it("releases the transaction lock and removes temporary files after a synchronous rename failure", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		await writeFile(path, JSON.stringify({ unrelated: "keep" }));
		let fail = true;
		const port = createPiConfigFilePort({
			renameSync: (source, destination) => {
				if (fail) {
					fail = false;
					throw Object.assign(new Error("sync rename failed"), { code: "EEXIST" });
				}
				renameSync(source, destination);
			},
		});
		const results = await Promise.allSettled([
			writeScopedConfig(port, path, { enabled: false }),
			writeScopedConfig(port, path, { debug: true }),
		]);
		expect(results[0]).toMatchObject({ status: "rejected", reason: new Error("sync rename failed") });
		expect(results[1]).toEqual({ status: "fulfilled", value: undefined });
		expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ unrelated: "keep", piStyle: { debug: true } });
		expect(await (await import("node:fs/promises")).readdir(dir)).toEqual(["settings.json"]);
	});

	it("fails closed when the native lock cannot be acquired", async () => {
		const dir = await directory();
		const path = join(dir, "settings.json");
		await writeFile(path, "{}");
		await mkdir(`${path}.lock`);
		const read = vi.fn(readFileSync);
		const write = vi.fn(writeFileSync);
		const port = createPiConfigFilePort({ readFileSync: read, writeFileSync: write });
		await expect(writeScopedConfig(port, path, { enabled: false })).rejects.toMatchObject({ code: "ELOCKED" });
		expect(read).not.toHaveBeenCalled();
		expect(write).not.toHaveBeenCalled();
		expect(await readFile(path, "utf8")).toBe("{}");
	});

	it("diagnoses inherited field names instead of invoking Object.prototype members", () => {
		for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
			const result = validateConfigLayer(JSON.parse(`{"${key}":"bad"}`));
			expect(result.accepted).toEqual({});
			expect(result.diagnostics).toMatchObject([{ path: key, code: "CFG-VALUE" }]);
		}
	});

	it("rejects prototype path traversal before mutation and accepts only numeric preview widths", async () => {
		const app = createPiStyleApp();
		const notify = vi.fn();
		const host = { ui: { select: async () => undefined, notify }, cwd: "/tmp", isProjectTrusted: () => true };
		const writeAtomic = vi.fn(async () => {});
		const storage = {
			port: { read: async () => "{}", writeAtomic },
			paths: { globalPath: "t1-global", projectPath: "t1-project" },
		};
		const prototypes = [Object.prototype, Function.prototype, Array.prototype];
		const before = prototypes.map((prototype) => Object.getOwnPropertyDescriptors(prototype));
		for (const path of [
			"__proto__.t1polluted",
			"constructor.prototype.t1polluted",
			"messages.__proto__.t1polluted",
			"messages.constructor.prototype.t1polluted",
		]) {
			await executePiStyleCommand(`set ${path} true`, host, app, storage);
			await executePiStyleCommand(`persist global set ${path} true`, host, app, storage);
		}
		for (const [index, prototype] of prototypes.entries()) {
			const after = Object.getOwnPropertyDescriptors(prototype);
			const original = before[index];
			if (!original) throw new Error("missing prototype snapshot");
			expect(Reflect.ownKeys(after)).toEqual(Reflect.ownKeys(original));
			for (const key of Reflect.ownKeys(after)) {
				for (const field of ["value", "get", "set", "writable", "enumerable", "configurable"] as const) {
					expect(Object.is(after[key as string]?.[field], original[key as string]?.[field])).toBe(true);
				}
			}
		}
		expect(writeAtomic).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledTimes(8);
		await executePiStyleCommand("set messages.previewMaxWidth 42", host, app, storage);
		expect(app.config.messages.previewMaxWidth).toBe(42);
		await executePiStyleCommand("persist global set messages.previewMaxWidth 48", host, app, storage);
		expect(app.config.messages.previewMaxWidth).toBe(48);
		expect(writeAtomic).toHaveBeenCalledTimes(1);
		for (const value of ["true", "false"]) {
			await executePiStyleCommand(`set messages.previewMaxWidth ${value}`, host, app, storage);
			await executePiStyleCommand(`persist global set messages.previewMaxWidth ${value}`, host, app, storage);
		}
		expect(app.config.messages.previewMaxWidth).toBe(48);
		expect(writeAtomic).toHaveBeenCalledTimes(1);
	});
});
