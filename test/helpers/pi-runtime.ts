import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Package root for suites that explicitly exercise modular and bundled Pi artifacts. */
export const piRuntimeRoot = process.env.PI_STYLE_TEST_RUNTIME_ROOT
	? pathToFileURL(`${resolve(process.env.PI_STYLE_TEST_RUNTIME_ROOT)}/`)
	: new URL("../../node_modules/@earendil-works/pi-coding-agent/", import.meta.url);

export const piRuntimeVersion: string = JSON.parse(
	readFileSync(new URL("package.json", piRuntimeRoot), "utf8"),
).version;
