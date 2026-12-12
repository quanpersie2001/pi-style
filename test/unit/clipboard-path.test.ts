import { expect, it } from "vitest";
import {
	extractClipboardImageTokens,
	isSingleClipboardImagePath,
} from "../../extension-src/pi-style/shared/clipboard-path.js";

const uuid = "12345678-1234-1234-1234-123456789abc";
it.each([
	["/tmp/", `/tmp/pi-clipboard-${uuid}.png`],
	["C:\\Users\\Test User\\Temp", `C:\\Users\\Test User\\Temp\\pi-clipboard-${uuid}.png`],
	["C:\\Users\\Test User\\Temp\\", `c:/users/test user/temp/pi-clipboard-${uuid}.PNG`],
	["\\\\server\\share\\Temp", `\\\\server\\share\\Temp\\pi-clipboard-${uuid}.png`],
])("recognizes only native artifact tokens under %s", (root, path) => {
	expect(isSingleClipboardImagePath(path, root)).toBe(true);
	expect(extractClipboardImageTokens(`look (${path}), please`, root)).toEqual([path]);
	expect(extractClipboardImageTokens(`${path}/child`, root)).toEqual([]);
	expect(extractClipboardImageTokens(`${path}x`, root)).toEqual([]);
	expect(extractClipboardImageTokens(`prefix${path}`, root)).toEqual([]);
	expect(extractClipboardImageTokens(`/other${path}`, root)).toEqual([]);
});
