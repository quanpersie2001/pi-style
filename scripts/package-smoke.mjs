import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";

// Test the actual tarball without the checkout's source fallback or SDK peers.
const root = await mkdtemp(join(tmpdir(), "pi-style-pack-"));
try {
	const cwd = join(root, "project");
	const agentDir = join(root, "agent");
	const pkg = join(root, "package");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	await Promise.all([mkdir(cwd), mkdir(agentDir)]);
	const packed = execFileSync(
		process.execPath,
		[process.env.npm_execpath, "pack", "--ignore-scripts", "--json", "--pack-destination", root],
		{ encoding: "utf8" },
	);
	const [{ filename }] = JSON.parse(packed);
	execFileSync("tar", ["-xzf", join(root, filename), "-C", root]);
	await mkdir(join(root, "node_modules"));
	await symlink(
		join(process.cwd(), "node_modules/proper-lockfile"),
		join(root, "node_modules/proper-lockfile"),
		"junction",
	);
	await access(join(pkg, "dist/extensions/image-preview-worker.mjs"));
	await access(join(pkg, "extension-src/pi-style/features/editor/index.ts")); // Legacy pi-teams color probe.
	const local = createRequire(import.meta.url);
	const factory = local.resolve(join(pkg, "dist/extensions/pi-style.cjs"));
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager: SettingsManager.create(cwd, agentDir),
		additionalExtensionPaths: [pkg],
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.equal(extensions.length, 1);
	const [extension] = extensions;
	const first = local.cache[factory];
	assert(first, "the manifest must use the prebuilt factory, not the TypeScript graph");
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	assert.equal(loader.getExtensions().extensions.length, 1);
	assert.notEqual(local.cache[factory], first, "reload must not reuse stale extension code");
	assert(extension.commands.has("pi-style"));
	assert(extension.handlers.has("input"));
	assert(extension.entryRenderers.has("pi-style-image-preview"));
	console.log("pi-style: packed extension registered through Pi's native loader");
} finally {
	await rm(root, { recursive: true, force: true });
}
