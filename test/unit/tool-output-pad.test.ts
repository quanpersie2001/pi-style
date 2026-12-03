import type { Component, TuiMouseEvent } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { withToolOutputPad } from "../../extension-src/pi-style/features/tools/boxed/shared.js";

const event = (overrides: Partial<TuiMouseEvent> = {}): TuiMouseEvent => ({
	type: "click",
	button: "left",
	x: 3,
	y: 1,
	width: 10,
	height: 3,
	screenX: 20,
	screenY: 30,
	shift: false,
	alt: false,
	ctrl: false,
	...overrides,
});

function setup() {
	const result = { handled: true };
	const child: Component = {
		render: vi.fn((width: number) => ["x".repeat(width)]),
		invalidate: vi.fn(),
		handleMouse: vi.fn(function (this: Component) {
			expect(this).toBe(child);
			return result;
		}),
	};
	return { child, result, padded: withToolOutputPad(child, { outputPad: 2 }) };
}

describe("tool output padding mouse dispatch", () => {
	it("forwards child results and receiver with only the horizontal content coordinates transformed", () => {
		const { child, padded, result } = setup();
		expect(padded.render(10)).toEqual(["  xxxxxx  "]);
		const click = event();
		expect(padded.handleMouse?.(click)).toBe(result);
		expect(child.handleMouse).toHaveBeenCalledWith({ ...click, x: 1, width: 6 });
		expect(click.x).toBe(3);
		padded.invalidate();
		expect(child.invalidate).toHaveBeenCalledOnce();
	});

	it.each([{ x: -1 }, { x: 0 }, { x: 1 }, { x: 8 }, { x: 10 }, { y: -1 }, { y: 3 }, { width: 0 }, { width: -1 }])(
		"does not dispatch outside rendered content: %j",
		(overrides) => {
			const { child, padded } = setup();
			expect(padded.handleMouse?.(event(overrides))).toBeUndefined();
			expect(child.handleMouse).not.toHaveBeenCalled();
		},
	);

	it.each([1, 2, 3, 4, 5])("uses the render padding clamp at narrow width %s", (width) => {
		const { child, padded, result } = setup();
		const pad = Math.min(2, Math.max(0, Math.floor((width - 1) / 2)));
		const inner = width - 2 * pad;
		expect(padded.render(width)).toEqual([`${" ".repeat(pad)}${"x".repeat(inner)}${" ".repeat(pad)}`]);
		expect(child.render).toHaveBeenCalledWith(inner);
		const click = event({ width, x: pad });
		expect(padded.handleMouse?.(click)).toBe(result);
		expect(child.handleMouse).toHaveBeenCalledWith({ ...click, x: 0, width: inner });
	});

	it("preserves an unhandled result and tolerates children with no mouse handler", () => {
		const child = { render: () => ["plain"], invalidate() {} };
		expect(withToolOutputPad(child, { outputPad: 2 }).handleMouse?.(event())).toBeUndefined();
		const handleMouse = vi.fn(() => undefined);
		expect(withToolOutputPad({ ...child, handleMouse }, { outputPad: 2 }).handleMouse?.(event())).toBeUndefined();
		expect(handleMouse).toHaveBeenCalledOnce();
	});
});
