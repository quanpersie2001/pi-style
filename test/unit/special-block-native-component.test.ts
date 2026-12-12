import { CustomMessageComponent, getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import {
	renderSpecialMessageBlock,
	setSpecialBlockTheme,
} from "../../extension-src/pi-style/features/messages/special-blocks.js";
import { createFakeTheme } from "../helpers/fake-theme.js";

afterEach(() => setSpecialBlockTheme(undefined));

it("keeps custom component identity, mouse coordinates, and invalidation native", () => {
	initTheme("dark", false);
	setSpecialBlockTheme(createFakeTheme());
	const child = { render: () => ["click here"], invalidate: vi.fn(), handleMouse: vi.fn(() => ({ handled: true })) };
	const renderer = vi.fn(() => child);
	const component = new CustomMessageComponent(
		{ customType: "fixture", content: "fallback" } as never,
		renderer,
		getMarkdownTheme(),
	);
	renderer.mockClear();
	renderSpecialMessageBlock("native-custom-message", CustomMessageComponent.prototype.rebuild, component, []);
	expect(renderer).toHaveBeenCalledOnce();
	expect(component.children).toContain(child);
	expect(component.render(80).join("\n")).toBe("\nclick here");
	const event = { type: "click", button: "left", x: 2, y: 1, width: 80, height: 2 } as const;
	component.handleMouse(event);
	expect(child.handleMouse).toHaveBeenCalledWith({ ...event, y: 0, height: 1 });
	component.invalidate();
	expect(child.invalidate).toHaveBeenCalledOnce();
});

it.each([
	undefined,
	() => undefined,
	() => {
		throw new Error("renderer failed");
	},
])("retains boxed generic fallback for %s", (renderer) => {
	initTheme("dark", false);
	setSpecialBlockTheme(createFakeTheme());
	const component = new CustomMessageComponent(
		{ customType: "fixture", content: "fallback" } as never,
		renderer,
		getMarkdownTheme(),
	);
	renderSpecialMessageBlock("native-custom-message", CustomMessageComponent.prototype.rebuild, component, []);
	const output = component.render(80).join("\n");
	expect(output).toContain("Custom · fixture");
	expect(output).toContain("fallback");
	expect(output).toContain("╭");
});
