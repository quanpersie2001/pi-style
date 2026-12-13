import { copyFile } from "node:fs/promises";
import { defineConfig } from "tsup";

// Only Pi's small entry module goes through Jiti. Node parses the parent once,
// with host imports supplied by Pi, not resolved against a second SDK install.
export default defineConfig({
	entry: { "pi-style": "extension-src/pi-style/pi/index.ts" },
	format: ["iife"],
	globalName: "extension",
	platform: "node",
	target: "node22",
	outDir: "dist/extensions",
	outExtension: () => ({ js: ".cjs" }),
	banner: { js: "module.exports = function instantiate(require, meta) {" },
	footer: { js: "return extension.default; };" },
	define: { "import.meta": "meta" },
	clean: true,
	esbuildOptions(options) {
		options.packages = "external";
		// The on-demand image processor also imports the host through this factory.
		options.supported = { ...options.supported, "dynamic-import": false };
	},
	onSuccess: async () => {
		await copyFile("extension-src/pi-style/pi/image-preview-worker.mjs", "dist/extensions/image-preview-worker.mjs");
	},
});
