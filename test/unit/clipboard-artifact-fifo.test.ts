import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readClipboardArtifact } from "../../extension-src/pi-style/shared/pending-images.js";

it.skipIf(process.platform === "win32")("rejects real FIFOs without writers or blocked workers", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-clipboard-fifo-"));
	const fifo = join(root, "pi-clipboard-12345678-1234-1234-1234-123456789abc.png");
	const regular = join(root, "regular.png");
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reads: Promise<unknown> | undefined;
	let settled = false;
	try {
		execFileSync("mkfifo", [fifo]);
		await writeFile(regular, "original image bytes");
		// More opens than the default worker pool: a blocking-open regression
		// would also prevent the subsequent regular file read from completing.
		reads = Promise.all([
			...Array.from({ length: 8 }, () => readClipboardArtifact(fifo)),
			readClipboardArtifact(regular),
		]).then((results) => {
			settled = true;
			return results;
		});
		const results = await Promise.race([
			reads,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("FIFO opens blocked clipboard workers")), 1_000);
			}),
		]);
		expect(results).toEqual([...Array.from({ length: 8 }, () => undefined), Buffer.from("original image bytes")]);
	} finally {
		clearTimeout(timer);
		if (reads && !settled) {
			// Rescue only a failing regression: a synchronous nonblocking writer
			// releases blocked opens without needing a free libuv worker.
			const rescue = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
			try {
				await reads;
			} finally {
				closeSync(rescue);
			}
		}
		await rm(root, { recursive: true, force: true });
	}
});

it("still reads a regular artifact with the platform open flags", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-clipboard-regular-"));
	try {
		const path = join(root, "regular.png");
		await writeFile(path, "original image bytes");
		expect(await readClipboardArtifact(path)).toEqual(Buffer.from("original image bytes"));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it.skipIf(process.platform === "win32")("does not attach the target of a clipboard artifact symlink", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-clipboard-link-"));
	try {
		const path = join(root, "link.png");
		const target = join(root, "other.txt");
		await writeFile(target, "not an artifact");
		await symlink(target, path);
		expect(await readClipboardArtifact(path)).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
