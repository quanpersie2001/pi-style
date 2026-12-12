import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import type { ConfigFilePort, ConfigStoragePaths } from "../app/config-storage.js";

const locks = new Map<string, Promise<void>>();

// Atomic rename replaces a symlink itself, not the file Pi read through it.
function assertReplaceable(path: string): void {
	const entry = lstatSync(path, { throwIfNoEntry: false });
	if (entry && !entry.isFile()) throw new Error(`refusing to replace non-regular settings: ${path}`);
}

function serialize(path: string, operation: () => Promise<void>): Promise<void> {
	const previous = locks.get(path) ?? Promise.resolve();
	const current = previous.catch(() => undefined).then(operation);
	locks.set(path, current);
	return current.finally(() => {
		if (locks.get(path) === current) locks.delete(path);
	});
}

export interface ConfigHostFs {
	readonly mkdirSync?: typeof mkdirSync;
	readonly readFileSync?: typeof readFileSync;
	readonly renameSync?: typeof renameSync;
	readonly unlinkSync?: typeof unlinkSync;
	readonly writeFileSync?: typeof writeFileSync;
	readonly mkdir?: typeof mkdir;
	readonly readFile?: typeof readFile;
	readonly rename?: typeof rename;
	readonly unlink?: typeof unlink;
	readonly writeFile?: typeof writeFile;
}

export function createPiConfigFilePort(fs: ConfigHostFs = {}): ConfigFilePort {
	const fsMkdirSync = fs.mkdirSync ?? mkdirSync;
	const fsReadFileSync = fs.readFileSync ?? readFileSync;
	const fsRenameSync = fs.renameSync ?? renameSync;
	const fsUnlinkSync = fs.unlinkSync ?? unlinkSync;
	const fsWriteFileSync = fs.writeFileSync ?? writeFileSync;
	const fsMkdir = fs.mkdir ?? mkdir;
	const fsReadFile = fs.readFile ?? readFile;
	const fsRename = fs.rename ?? rename;
	const fsUnlink = fs.unlink ?? unlink;
	const fsWriteFile = fs.writeFile ?? writeFile;
	return {
		transact: async (path, update) => {
			fsMkdirSync(dirname(path), { recursive: true });
			let release: (() => void) | undefined;
			for (let attempt = 0; ; attempt++) {
				try {
					// Match native FileSettingsStorage's lock identity.
					release = lockfile.lockSync(path, { realpath: false });
					break;
				} catch (error) {
					if (
						attempt === 10 ||
						typeof error !== "object" ||
						error === null ||
						!("code" in error) ||
						error.code !== "ELOCKED"
					)
						throw error;
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			}
			// Never yield while locked: native same-process writers use lockSync.
			try {
				assertReplaceable(path);
				let raw: string | undefined;
				try {
					raw = fsReadFileSync(path, "utf8");
				} catch (error) {
					if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT")
						throw new Error(`refusing to rewrite unreadable settings: ${path}`);
				}
				const content = update(raw);
				const temporary = `${path}.pi-style-${randomUUID()}.tmp`;
				let written = false;
				try {
					fsWriteFileSync(temporary, content, { mode: 0o600, flag: "wx" });
					written = true;
					fsRenameSync(temporary, path);
				} catch (error) {
					if (!written && (error as NodeJS.ErrnoException)?.code === "EEXIST") throw error;
					try {
						fsUnlinkSync(temporary);
					} catch {
						/* Preserve the original write error. */
					}
					throw error;
				}
			} finally {
				release();
			}
		},
		read: (path) => fsReadFile(path, "utf8"),
		writeAtomic: async (path, content) =>
			serialize(path, async () => {
				await fsMkdir(dirname(path), { recursive: true });
				assertReplaceable(path);
				const temporary = `${path}.pi-style-${randomUUID()}.tmp`;
				let written = false;
				try {
					await fsWriteFile(temporary, content, { mode: 0o600, flag: "wx" });
					written = true;
					await fsRename(temporary, path);
				} catch (error) {
					if (!written && (error as NodeJS.ErrnoException)?.code === "EEXIST") throw error;
					await fsUnlink(temporary).catch(() => undefined);
					throw error;
				}
			}),
	};
}

export function defaultStoragePaths(cwd: string, overrides: Partial<ConfigStoragePaths> = {}): ConfigStoragePaths {
	return {
		globalPath: overrides.globalPath ?? join(getAgentDir(), "settings.json"),
		projectPath: overrides.projectPath ?? join(cwd, CONFIG_DIR_NAME, "settings.json"),
	};
}
