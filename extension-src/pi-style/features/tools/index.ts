import { visibleWidth } from "@earendil-works/pi-tui";
import { EMPTY_BATCH_COMPONENT } from "./boxed/batch.js";
import { renderBoxedToolCall as boxedCall, renderBoxedToolResult as boxedResult } from "./boxed/index.js";
import { stopAllElapsedTickers } from "./boxed/session-config.js";
import { noteTurnMemberExpansion, noteTurnMemberPresentation } from "./boxed/turn-summary.js";
import { isOwnedToolRenderer, publicToolRendererBridge } from "./public-renderers.js";

// Retained legacy selectors still render history between sessions, but must not
// restart elapsed timers after shutdown (including incomplete historical calls).
let presentationLive = true;
export function setToolPresentationLive(live: boolean): void {
	presentationLive = live;
	if (!live) stopAllElapsedTickers();
}
function renderBoxedToolCall(...args: Parameters<typeof boxedCall>) {
	try {
		return boxedCall(...args);
	} finally {
		if (!presentationLive) stopAllElapsedTickers();
	}
}
function renderBoxedToolResult(...args: Parameters<typeof boxedResult>) {
	try {
		return boxedResult(...args);
	} finally {
		if (!presentationLive) stopAllElapsedTickers();
	}
}

/** Capture the public native setter and its most recent render-context flag.
 * No private expanded field, prototype patch, or second disclosure state. */
function noteNativeExpansion(instance: object, context: unknown): void {
	const host = instance as { setExpanded?: (open: boolean) => void };
	const native = context as { toolCallId?: unknown; expanded?: unknown } | undefined;
	if (typeof host.setExpanded !== "function" || typeof native?.toolCallId !== "string") return;
	if (typeof native.expanded !== "boolean") return;
	const expanded = native.expanded;
	noteTurnMemberExpansion(native.toolCallId, {
		setExpanded: (open) => host.setExpanded?.(open),
		isExpanded: () => expanded,
	});
}

/**
 * Batch members render zero lines. Pi's ToolExecutionComponent always adds a
 * built-in Spacer child (one blank line) and only sets hideComponent when
 * hasContent is false — but adding an empty renderer still marks hasContent
 * true. Mark the instance hidden so members contribute zero lines (no stray
 * blank margin after the batch panel). updateDisplay resets hideComponent on
 * every pass; the wrapper re-applies it on each dispatch.
 */
function updateBatchMemberVisibility(instance: object, component: unknown, result?: unknown): void {
	const host = instance as { toolName?: unknown; hideComponent?: boolean };
	if (component === EMPTY_BATCH_COMPONENT) host.hideComponent = true;
	else if (
		host.toolName === "read" &&
		(result as { details?: { imageUnsupportedByModel?: unknown } } | undefined)?.details?.imageUnsupportedByModel
	) {
		// A quiet call may already have hidden this row. Its semantic result
		// warning must remain visible independently of batch/turn membership.
		host.hideComponent = false;
	}
}

type ToolContainer = { paddingX: number; paddingY: number; setBgFn(fn: (text: string) => string): void };

/** Selector certification does not certify the private layout it happens to use. */
function toolContainer(instance: object): ToolContainer | undefined {
	try {
		const shell = dataMethod(instance, "getRenderShell");
		if (shell ? shell.call(instance) !== "default" : "getRenderShell" in instance) return undefined;
	} catch {
		return undefined;
	}
	const container = ownData(instance, "contentBox");
	if (!isObject(container)) return undefined;
	for (const key of ["paddingX", "paddingY"]) {
		const descriptor = Object.getOwnPropertyDescriptor(container, key);
		if (
			!descriptor ||
			!("value" in descriptor) ||
			!descriptor.writable ||
			typeof descriptor.value !== "number" ||
			!Number.isFinite(descriptor.value)
		)
			return undefined;
	}
	const method = dataMethod(container, "setBgFn");
	if (!method) return undefined;
	return container as ToolContainer;
}

function dataMethod(instance: object, key: string): ((...args: unknown[]) => unknown) | undefined {
	let cursor: object | null = instance;
	while (cursor) {
		const descriptor = Object.getOwnPropertyDescriptor(cursor, key);
		if (descriptor)
			return "value" in descriptor && typeof descriptor.value === "function" ? descriptor.value : undefined;
		cursor = Object.getPrototypeOf(cursor);
	}
	return undefined;
}

function selfShell(instance: object): boolean {
	try {
		return dataMethod(instance, "getRenderShell")?.call(instance) === "self";
	} catch {
		return false;
	}
}

/** Only the supported default Box shell needs neutralization. Public self-shell
 * renderers own their framing and padding and never enter this private route. */
function neutralizeToolContainerBackground(instance: object): void {
	const container = toolContainer(instance);
	if (!container) return;
	container.paddingX = 0;
	container.paddingY = 0;
	container.setBgFn((text) => text);
}

type RenderFunction = (this: object, ...args: unknown[]) => unknown;
type RendererSubtype = "tool-call-renderer" | "tool-result-renderer";
type RendererKind = "call" | "result";
type TransactionState = "never-written" | "installed-owned" | "owner-changed" | "rollback-restored" | "rollback-failed";
type ToolRenderContext = {
	args: object;
	toolCallId: string;
	invalidate: () => void;
	lastComponent: object | undefined;
	state: object;
	cwd: string;
	executionStarted: boolean;
	argsComplete: boolean;
	isPartial: boolean;
	expanded: boolean;
	showImages: boolean;
	isError: boolean;
};
type ToolDecorationSnapshot = Readonly<{
	callMarker: string;
	resultMarker: string;
	/** marker = prefix lines; compact-box = boxed tool call/result rendering. */
	style?: "marker" | "compact-box";
}>;
type DescriptorView = Readonly<{
	kind: "data" | "accessor";
	value?: unknown;
	get?: unknown;
	set?: unknown;
	writable?: boolean;
	enumerable: boolean;
	configurable: boolean;
}>;
type FailureEntry = Readonly<{ reason: string; transaction: TransactionState }>;
export type ToolDiagnosticArchive = Readonly<{
	owner: string;
	generation: number;
	reasons: Readonly<Record<string, number>>;
	restored: number;
	failed: number;
	laterOwner: number;
	failures: readonly FailureEntry[];
}>;
type CleanupOutcome = "restored" | "later-owner" | "retry";
type DecorationRecord = {
	component: object;
	nativeRender: RenderFunction;
	wrappedRender: RenderFunction;
	attemptedDescriptor: PropertyDescriptor;
	originalOwnDescriptor?: PropertyDescriptor;
	inheritedDescriptor?: PropertyDescriptor;
	context: ToolRenderContext;
	transaction: TransactionState;
	lastFailureSignature?: string;
};
type DecorationState = {
	snapshot: ToolDecorationSnapshot;
	decorated: WeakMap<object, DecorationRecord>;
	active: Set<DecorationRecord>;
	diagnostics: Map<string, number>;
	failures: FailureEntry[];
	archive?: ToolDiagnosticArchive;
	restored: number;
	failed: number;
	laterOwner: number;
	generation: number;
};
const DEFAULT_SNAPSHOT: ToolDecorationSnapshot = Object.freeze({
	callMarker: "[tool] ",
	resultMarker: "[tool:result] ",
	style: "marker",
});
let ownerGeneration = 0;
const piStyleWrappers = new WeakSet<RenderFunction>();

/**
 * The real Tui instance captured from decorated tool components (`instance.ui`),
 * used to request a repaint after the turn registry flips a turn to collapsed
 * (pi only re-paints after its own events; the renderer selectors re-run on
 * updateDisplay, but the screen refresh still needs a requestRender).
 */
let capturedToolUi: { requestRender?: (force?: boolean) => void } | undefined;

/** Request a screen repaint through the captured tool Tui (no-op headless). */
export function requestToolPresentationRender(): void {
	capturedToolUi?.requestRender?.();
}
let toolTestHooks: { defineProperty?: typeof Reflect.defineProperty; deleteProperty?: typeof Reflect.deleteProperty } =
	{};
export function __setToolDecorationTestHooks(hooks: typeof toolTestHooks): () => void {
	const previous = toolTestHooks;
	toolTestHooks = hooks;
	return () => {
		toolTestHooks = previous;
	};
}

function note(state: DecorationState, reason: string, transaction: TransactionState = "never-written"): void {
	state.diagnostics.set(reason, (state.diagnostics.get(reason) ?? 0) + 1);
	if (state.failures.length < 32) state.failures.push(Object.freeze({ reason, transaction }));
}
function isObject(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}
function ownData(object: object, key: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(object, key);
	return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
function hasOwnData(object: object, key: string): boolean {
	const descriptor = Object.getOwnPropertyDescriptor(object, key);
	return descriptor !== undefined && "value" in descriptor;
}
function validContext(value: unknown): value is ToolRenderContext {
	if (!isObject(value)) return false;
	const booleans = ["isPartial", "expanded", "isError", "executionStarted", "argsComplete", "showImages"] as const;
	return (
		isObject(ownData(value, "args")) &&
		typeof ownData(value, "toolCallId") === "string" &&
		typeof ownData(value, "invalidate") === "function" &&
		isObject(ownData(value, "state")) &&
		typeof ownData(value, "cwd") === "string" &&
		booleans.every((key) => typeof ownData(value, key) === "boolean") &&
		hasOwnData(value, "lastComponent") &&
		(ownData(value, "lastComponent") === undefined || isObject(ownData(value, "lastComponent")))
	);
}
function validCallArgs(args: unknown[]): args is [object, object, ToolRenderContext] {
	return args.length === 3 && isObject(args[0]) && isObject(args[1]) && validContext(args[2]);
}
function validResultArgs(args: unknown[]): args is [object, object, object, ToolRenderContext] {
	const [result, options, theme, context] = args;
	return (
		isObject(result) &&
		hasOwnData(result, "content") &&
		Array.isArray(ownData(result, "content")) &&
		hasOwnData(result, "details") &&
		isObject(options) &&
		typeof ownData(options, "expanded") === "boolean" &&
		typeof ownData(options, "isPartial") === "boolean" &&
		isObject(theme) &&
		validContext(context)
	);
}
function descriptorView(descriptor: PropertyDescriptor | undefined): DescriptorView | undefined {
	if (!descriptor) return undefined;
	if ("value" in descriptor)
		return Object.freeze({
			kind: "data",
			value: descriptor.value,
			writable: descriptor.writable === true,
			enumerable: descriptor.enumerable === true,
			configurable: descriptor.configurable === true,
		});
	return Object.freeze({
		kind: "accessor",
		get: descriptor.get,
		set: descriptor.set,
		enumerable: descriptor.enumerable === true,
		configurable: descriptor.configurable === true,
	});
}
function descriptorEqual(actual: PropertyDescriptor | undefined, expected: PropertyDescriptor | undefined): boolean {
	const a = descriptorView(actual),
		e = descriptorView(expected);
	return (
		a?.kind === e?.kind &&
		a?.value === e?.value &&
		a?.get === e?.get &&
		a?.set === e?.set &&
		a?.writable === e?.writable &&
		a?.enumerable === e?.enumerable &&
		a?.configurable === e?.configurable
	);
}
function renderDescriptor(
	component: object,
): { own?: PropertyDescriptor; inherited?: PropertyDescriptor; native?: RenderFunction } | false {
	const own = Object.getOwnPropertyDescriptor(component, "render");
	if (own && !("value" in own && typeof own.value === "function" && own.writable === true && own.configurable === true))
		return false;
	let cursor = Object.getPrototypeOf(component);
	let inherited: PropertyDescriptor | undefined;
	while (cursor && !inherited) {
		const descriptor = Object.getOwnPropertyDescriptor(cursor, "render");
		if (descriptor) inherited = descriptor;
		cursor = Object.getPrototypeOf(cursor);
	}
	if (!own && inherited && !("value" in inherited && typeof inherited.value === "function")) return false;
	const native = own?.value ?? (inherited && "value" in inherited ? inherited.value : undefined);
	return typeof native === "function"
		? { ...(own ? { own } : {}), ...(inherited ? { inherited } : {}), native }
		: false;
}
function marker(state: DecorationState, context: ToolRenderContext, kind: RendererKind): string {
	if (context.isError) return "[tool:error] ";
	if (context.isPartial) return context.executionStarted ? "[tool:running] " : "[tool:pending] ";
	return kind === "call" ? state.snapshot.callMarker : state.snapshot.resultMarker;
}
function decorateLines(state: DecorationState, value: unknown, width: unknown, prefix: string): unknown {
	if (!Array.isArray(value) || !value.every((line) => typeof line === "string")) {
		note(state, "malformed-render");
		return value;
	}
	if (typeof width !== "number" || !Number.isFinite(width) || width < 0) {
		note(state, "invalid-width");
		return value;
	}
	const lines = value as string[],
		prefixWidth = visibleWidth(prefix),
		bodyWidth = width - prefixWidth;
	if (width <= prefixWidth || !lines.every((line) => visibleWidth(line) <= bodyWidth)) {
		note(state, "reduced-native-fallback");
		return value;
	}
	const output =
		lines.length === 0 ? [prefix.trimEnd()] : lines.map((line, index) => (index === 0 ? `${prefix}${line}` : line));
	if (output.every((line) => visibleWidth(line) <= width)) return output;
	note(state, "overwide-decoration");
	return value;
}
function createRecord(
	state: DecorationState,
	component: object,
	nativeRender: RenderFunction,
	context: ToolRenderContext,
	kind: RendererKind,
	descriptors: { own?: PropertyDescriptor; inherited?: PropertyDescriptor },
): DecorationRecord {
	const attemptedDescriptor = descriptors.own
		? { ...descriptors.own, value: undefined as unknown as RenderFunction }
		: { value: undefined as unknown as RenderFunction, writable: true, enumerable: false, configurable: true };
	const record = {
		component,
		nativeRender,
		wrappedRender: undefined as unknown as RenderFunction,
		attemptedDescriptor,
		...(descriptors.own ? { originalOwnDescriptor: descriptors.own } : {}),
		...(descriptors.inherited ? { inheritedDescriptor: descriptors.inherited } : {}),
		context,
		transaction: "never-written" as TransactionState,
	};
	record.wrappedRender = function (this: object, ...renderArgs: unknown[]): unknown {
		const width = renderArgs[0],
			prefix = marker(state, record.context, kind);
		const nativeArgs =
			typeof width === "number" && width > visibleWidth(prefix)
				? [width - visibleWidth(prefix), ...renderArgs.slice(1)]
				: renderArgs;
		return decorateLines(state, Reflect.apply(record.nativeRender, this, nativeArgs), width, prefix);
	};
	piStyleWrappers.add(record.wrappedRender);
	return record;
}
function installDecoration(state: DecorationState, record: DecorationRecord): void {
	record.attemptedDescriptor.value = record.wrappedRender;
	let wrote = false;
	try {
		wrote = Reflect.defineProperty(record.component, "render", record.attemptedDescriptor);
	} catch (error) {
		note(state, `render-install-threw: ${error instanceof Error ? error.message : String(error)}`, "never-written");
		return;
	}
	if (!wrote) {
		note(state, "render-install-rejected", "never-written");
		return;
	}
	const current = Object.getOwnPropertyDescriptor(record.component, "render");
	if (!descriptorEqual(current, record.attemptedDescriptor)) {
		if (current?.value === record.wrappedRender) {
			const restored = record.originalOwnDescriptor
				? (toolTestHooks.defineProperty ?? Reflect.defineProperty)(
						record.component,
						"render",
						record.originalOwnDescriptor,
					)
				: (toolTestHooks.deleteProperty ?? Reflect.deleteProperty)(record.component, "render");
			const after = Object.getOwnPropertyDescriptor(record.component, "render");
			if (
				restored &&
				(record.originalOwnDescriptor ? descriptorEqual(after, record.originalOwnDescriptor) : after === undefined)
			) {
				record.transaction = "rollback-restored";
				note(state, "render-install-flags-mismatch-rolled-back", record.transaction);
				return;
			}
			record.transaction = "rollback-failed";
			state.decorated.set(record.component, record);
			state.active.add(record);
			note(state, "render-install-rollback-failed", record.transaction);
			return;
		}
		record.transaction = "owner-changed";
		note(state, "render-owner-changed-during-install", record.transaction);
		return;
	}
	record.transaction = "installed-owned";
	state.decorated.set(record.component, record);
	state.active.add(record);
}
function restoreDecoration(state: DecorationState, record: DecorationRecord): CleanupOutcome {
	const current = Object.getOwnPropertyDescriptor(record.component, "render");
	if (!descriptorEqual(current, record.attemptedDescriptor)) {
		record.transaction = "owner-changed";
		state.laterOwner++;
		note(state, "render-owner-changed", record.transaction);
		return "later-owner";
	}
	const restored = record.originalOwnDescriptor
		? (toolTestHooks.defineProperty ?? Reflect.defineProperty)(record.component, "render", record.originalOwnDescriptor)
		: (toolTestHooks.deleteProperty ?? Reflect.deleteProperty)(record.component, "render");
	const after = Object.getOwnPropertyDescriptor(record.component, "render");
	const ok = record.originalOwnDescriptor ? descriptorEqual(after, record.originalOwnDescriptor) : after === undefined;
	if (!restored || !ok) {
		record.transaction = "rollback-failed";
		const signature = JSON.stringify(descriptorView(after));
		if (record.lastFailureSignature !== signature) {
			record.lastFailureSignature = signature;
			note(state, "render-restore-failed", record.transaction);
		}
		return "retry";
	}
	record.transaction = "rollback-restored";
	return "restored";
}
function finalize(state: DecorationState): ToolDiagnosticArchive {
	if (state.archive) return state.archive;
	const reasons = Object.freeze(Object.fromEntries(state.diagnostics));
	state.archive = Object.freeze({
		owner: `tool-owner-${state.generation}`,
		generation: state.generation,
		reasons,
		restored: state.restored,
		failed: state.failed,
		laterOwner: state.laterOwner,
		failures: Object.freeze(state.failures.slice(0, 32)),
	});
	return state.archive;
}
export function createToolDecorationOwner(snapshot: Partial<ToolDecorationSnapshot> = {}) {
	const state: DecorationState = {
		snapshot: Object.freeze({ ...DEFAULT_SNAPSHOT, ...snapshot }),
		decorated: new WeakMap(),
		active: new Set(),
		diagnostics: new Map(),
		failures: [],
		restored: 0,
		failed: 0,
		laterOwner: 0,
		generation: ++ownerGeneration,
	};
	// Native updateDisplay restores horizontal padding/fill, but not paddingY.
	const containers = new Map<{ paddingY?: number }, number | undefined>();
	const containerFor = toolContainer;
	const restoreContainer = (container: { paddingY?: number } | undefined) => {
		if (!container || !containers.has(container)) return;
		const paddingY = containers.get(container);
		if (paddingY === undefined) delete container.paddingY;
		else container.paddingY = paddingY;
		containers.delete(container);
	};
	const restoreContainers = () => {
		for (const container of containers.keys()) restoreContainer(container);
	};
	const neutralize = (instance: object) => {
		const container = containerFor(instance);
		if (container && !containers.has(container)) containers.set(container, container.paddingY);
		neutralizeToolContainerBackground(instance);
	};
	const dispose = () => {
		restoreContainers();
		if (state.archive)
			return {
				restored: state.restored,
				failed: state.failed,
				diagnostics: new Map(state.diagnostics),
				archive: state.archive,
			};
		for (const record of [...state.active]) {
			const outcome = restoreDecoration(state, record);
			if (outcome === "restored") {
				state.restored++;
				state.active.delete(record);
			} else if (outcome === "later-owner") state.active.delete(record);
			else state.failed++;
		}
		capturedToolUi = undefined;
		const archive = state.active.size === 0 ? finalize(state) : undefined;
		return { restored: state.restored, failed: state.failed, diagnostics: new Map(state.diagnostics), archive };
	};
	return Object.freeze({
		decorateToolRendererSelection(subtype: RendererSubtype, original: unknown, instance: object, args: unknown[]) {
			if (typeof original !== "function") return undefined;
			let renderer = Reflect.apply(original, instance, args);
			// Exact detached and teammate callbacks already own their framing.
			// Never decorate them again or capture detached UI/state.
			if (isOwnedToolRenderer(renderer)) return renderer;
			const bridge = publicToolRendererBridge(renderer);
			const supportedShell = () => !!toolContainer(instance) || (selfShell(instance) && !!bridge);
			if (state.snapshot.style === "compact-box") {
				const supported = supportedShell();
				const toolCallId = ownData(instance, "toolCallId");
				if (typeof toolCallId === "string") noteTurnMemberPresentation(toolCallId, supported);
				if (!supported) {
					note(state, `${subtype}-unsupported-layout`);
					return renderer;
				}
			}
			capturedToolUi = (instance as { ui?: { requestRender?: (force?: boolean) => void } }).ui ?? capturedToolUi;
			if (bridge) {
				const selected = renderer;
				renderer = function (this: unknown, ...rendererArgs: unknown[]) {
					const valid = subtype === "tool-call-renderer" ? validCallArgs(rendererArgs) : validResultArgs(rendererArgs);
					const restoreShell = () => restoreContainer(containerFor(instance));
					if (!valid) {
						restoreShell();
						return Reflect.apply(selected, this, rendererArgs);
					}
					const boxed = state.snapshot.style === "compact-box" && bridge.active() && supportedShell();
					if (boxed) noteNativeExpansion(instance, rendererArgs.at(-1));
					else restoreShell();
					const component = bridge.invoke(this, rendererArgs, boxed, restoreShell);
					if (boxed) {
						neutralize(instance);
						updateBatchMemberVisibility(
							instance,
							component,
							subtype === "tool-result-renderer" ? rendererArgs[0] : undefined,
						);
					}
					return component;
				};
				if (state.snapshot.style === "compact-box") return renderer;
			}
			if (state.snapshot.style === "compact-box") {
				const toolName = (instance as { toolName?: unknown }).toolName;
				// Tools without a native renderCall/renderResult (e.g. extension tools
				// like TaskUpdate/TaskList) still get boxed presentation through a
				// fallback renderer, mirroring the generic boxed fallback used for
				// unknown tool names.
				if (typeof renderer !== "function") {
					if (subtype === "tool-call-renderer")
						return (callArgs: unknown, theme: unknown, context: unknown) => {
							if (!validCallArgs([callArgs, theme, context]) || !toolContainer(instance)) return undefined;
							noteNativeExpansion(instance, context);
							const component = renderBoxedToolCall(
								toolName,
								callArgs as Record<string, unknown>,
								theme as never,
								context as never,
							);
							neutralize(instance);
							// Same batch-member contract as the native-renderer path: a
							// collapsed turn member (or quiet batch member) returns the
							// singleton and must be hidden, or Pi leaves a stray native
							// placeholder row per block after the collapse.
							updateBatchMemberVisibility(instance, component);
							return component;
						};
					return (result: unknown, options: unknown, theme: unknown, context: unknown) => {
						if (!validResultArgs([result, options, theme, context]) || !toolContainer(instance)) return undefined;
						noteNativeExpansion(instance, context);
						const component = renderBoxedToolResult(
							toolName,
							result as { content?: readonly unknown[]; details?: unknown },
							options as { expanded: boolean; isPartial: boolean },
							theme as never,
							context as never,
						);
						neutralize(instance);
						updateBatchMemberVisibility(instance, component, result);
						return component;
					};
				}
				return function (this: unknown, ...rendererArgs: unknown[]) {
					const valid = subtype === "tool-call-renderer" ? validCallArgs(rendererArgs) : validResultArgs(rendererArgs);
					if (!valid || !toolContainer(instance)) {
						note(state, `${subtype}-malformed-context`);
						return Reflect.apply(renderer, this, rendererArgs);
					}
					noteNativeExpansion(instance, rendererArgs.at(-1));
					const component =
						subtype === "tool-call-renderer"
							? (() => {
									const [args, theme, context] = rendererArgs as [object, object, ToolRenderContext];
									return renderBoxedToolCall(
										toolName,
										args as Record<string, unknown>,
										theme as never,
										context as never,
									);
								})()
							: (() => {
									const [result, options, theme, context] = rendererArgs as [object, object, object, ToolRenderContext];
									return renderBoxedToolResult(
										toolName,
										result as { content?: readonly unknown[]; details?: unknown },
										options as { expanded: boolean; isPartial: boolean },
										theme as never,
										context as never,
									);
								})();
					neutralize(instance);
					updateBatchMemberVisibility(
						instance,
						component,
						subtype === "tool-result-renderer" ? rendererArgs[0] : undefined,
					);
					return component;
				};
			}
			if (typeof renderer !== "function") return renderer;
			return function (this: unknown, ...rendererArgs: unknown[]) {
				const valid = subtype === "tool-call-renderer" ? validCallArgs(rendererArgs) : validResultArgs(rendererArgs);
				if (!valid) {
					note(state, `${subtype}-malformed-context`);
					return Reflect.apply(renderer, this, rendererArgs);
				}
				const component = Reflect.apply(renderer, this, rendererArgs);
				if (!isObject(component)) return component;
				const descriptors = renderDescriptor(component);
				if (descriptors !== false && descriptors.native && piStyleWrappers.has(descriptors.native)) {
					note(state, `${subtype}-owner-conflict`);
					return component;
				}
				if (!descriptors) {
					note(state, `${subtype}-unsafe-render-descriptor`);
					return component;
				}
				const record = state.decorated.get(component);
				if (record) {
					record.context = rendererArgs.at(-1) as ToolRenderContext;
					return component;
				}
				const next = createRecord(
					state,
					component,
					descriptors.native as RenderFunction,
					rendererArgs.at(-1) as ToolRenderContext,
					subtype === "tool-call-renderer" ? "call" : "result",
					descriptors,
				);
				installDecoration(state, next);
				return component;
			};
		},
		getDiagnostics: () => new Map(state.diagnostics),
		getFinalArchive: () => state.archive,
		getActiveRecordCount: () => state.active.size,
		dispose,
	});
}
