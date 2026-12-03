import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ConfigFilePort } from "../app/config-storage.js";
import { createPiStyleApp, type PiStyleApp } from "../app/index.js";
import { resolveTheme } from "../domain/theme.js";
import { resetPendingImageRegistry } from "../features/messages/image-input.js";
import { setThoughtLabelTheme } from "../features/messages/index.js";
import { setMessagesRenderConfig } from "../features/messages/render-config.js";
import { setSpecialBlockTheme } from "../features/messages/special-blocks.js";
import { rebuildAgentThoughtRunsFromEntries } from "../features/messages/thought-summary.js";
import { setBashExecutionTheme } from "../features/tools/bash-execution.js";
import { resetBashTreeRegistry } from "../features/tools/boxed/bash.js";
import { resetBatchRegistry } from "../features/tools/boxed/batch.js";
import { resetGrepRegistry } from "../features/tools/boxed/grep.js";
import {
	setToolsRenderConfig,
	stopAllElapsedTickers,
	type ToolsRenderConfig,
} from "../features/tools/boxed/session-config.js";
import { rebuildTeammateRuns } from "../features/tools/boxed/team-run-labels.js";
import {
	getTurnEntry,
	rebuildTurnRegistryFromEntries,
	resetTurnRegistry,
} from "../features/tools/boxed/turn-summary.js";
import { requestToolPresentationRender, setToolPresentationLive } from "../features/tools/index.js";
import { createCompatibilityCoordinator } from "./compatibility-coordinator.js";
import {
	type CompatibilityCleanupResult,
	type CompatibilityProbeReport,
	disposePiCompatibilityProbe,
	retainPiCompatibilityProbe,
} from "./compatibility-probe.js";
import { createPiConfigFilePort, defaultStoragePaths } from "./config-host.js";
import { createConfigSourceAdapter, readSessionAuthorization } from "./config-session.js";
import { registerDetachedEditor } from "./detached-editor.js";
import { createImagePreviewRuntime } from "./image-preview-runtime.js";
import { buildOperationalState } from "./operational-state.js";
import { usageFromSession } from "./session-usage.js";
import { collectToolDetails } from "./startup-resources.js";
import { registerPublicToolRenderers } from "./tool-renderers.js";

/**
 * Add Pi's read-only tools (grep/find/ls) to the active tool set if they are
 * registered. Preserves any other active tools (e.g. extension tools).
 * Only calls setActiveTools when something actually changed.
 */
function activateReadOnlyTools(pi: ExtensionAPI): void {
	const available = new Set(pi.getAllTools().map((tool) => tool.name));
	const active = new Set(pi.getActiveTools());
	let changed = false;
	for (const name of ["grep", "find", "ls"] as const) {
		if (available.has(name) && !active.has(name)) {
			active.add(name);
			changed = true;
		}
	}
	if (changed) pi.setActiveTools([...active]);
}

export type CompatibilityTestHooks = {
	dispose?: (report: CompatibilityProbeReport) => CompatibilityCleanupResult;
	filePort?: ConfigFilePort;
	paths?: (cwd: string) => { globalPath: string; projectPath: string };
	/** Test-only capability seam; Pi's ExtensionContext does not provide a Git runner. */
	gitRunner?: import("../domain/providers.js").GitCommandRunner;
	/** Test-only deferred/worker processor seam; attachments are never rewritten. */
	previewProcessor?: import("../features/messages/image-preview-types.js").PreviewImageProcessor;
};

export function createPiStyleSessionCoordinator(pi: ExtensionAPI, hooks: CompatibilityTestHooks = {}) {
	const filePort = hooks.filePort ?? createPiConfigFilePort();
	const gitRunner =
		hooks.gitRunner ??
		({
			run: async (args, commandCwd, timeoutMs, signal) => {
				const result = await pi.exec("git", [...args], {
					cwd: commandCwd,
					timeout: timeoutMs,
					...(signal ? { signal } : {}),
				});
				return { stdout: result.stdout, stderr: result.stderr, code: result.code };
			},
		} satisfies import("../domain/providers.js").GitCommandRunner);
	const publicTools = registerPublicToolRenderers(pi);
	const imagePreviews = createImagePreviewRuntime(pi, hooks.previewProcessor);
	let startGeneration = 0;
	let cwd = process.cwd();
	let active = false;
	let tuiSession = false;
	let sessionTheme: unknown;
	let sessionUi: import("@earendil-works/pi-coding-agent").ExtensionUIContext | undefined;
	let detachedEditor: ReturnType<typeof registerDetachedEditor> | undefined;
	const source = createConfigSourceAdapter(
		pi,
		filePort,
		hooks.paths ?? ((sessionCwd) => defaultStoragePaths(sessionCwd)),
	);
	const compatibility = createCompatibilityCoordinator(
		(report) => hooks.dispose?.(report) ?? disposePiCompatibilityProbe(report),
	);
	// Initial read may be empty in real Pi (flag values apply after extension load);
	// start() re-reads and re-captures at every session_start.
	let authorization = readSessionAuthorization(pi);
	let productGate: "omitted" | "allow" | "deny" = "omitted";
	const syncPublicTools = (config: import("../domain/config-types.js").NormalizedPiStyleConfig) => {
		setToolPresentationLive(
			active &&
				tuiSession &&
				authorization.core &&
				authorization.tools &&
				productGate !== "deny" &&
				config.enabled &&
				config.tools.enabled,
		);
		publicTools.configure(
			active &&
				tuiSession &&
				authorization.core &&
				authorization.tools &&
				productGate !== "deny" &&
				config.enabled &&
				config.tools.enabled &&
				config.tools.style === "compact-box",
		);
		publicTools.invalidate();
		requestToolPresentationRender();
	};
	const syncOperational = (config: import("../domain/config-types.js").NormalizedPiStyleConfig) => {
		app.setOperationalState(
			buildOperationalState(
				config,
				authorization,
				compatibility,
				app.runtime.current?.installationState,
				app.productPolicy.corePatchGate,
				publicTools.registered,
			),
		);
	};
	/** Render-scoped tool config: line budgets + the resolved open-tree glyph. */
	const applyToolsRenderConfig = (config: import("../domain/config-types.js").NormalizedPiStyleConfig) => {
		const theme = resolveTheme(sessionTheme as never, config, process.env);
		setToolsRenderConfig({
			...config.tools,
			batchOpenGlyph: theme.glyph("batchOpen"),
			toolHeaderGlyph: config.theme.glyphs.toolHeader ?? (authorization.ascii ? ">" : theme.glyph("toolHeader")),
			nerdFonts: false,
			glyphMode: authorization.ascii ? "ascii" : theme.mode,
			// The thought leader owns the single run row; tools-only runs use the
			// identical format at their first tool. Legacy formatting is opt-out.
			mergedTurnSummary: config.messages.mergedTurnSummary && config.messages.thoughtSummary,
			mergedSummaryGlyph: authorization.ascii ? ">" : "◈",
		} satisfies ToolsRenderConfig);
	};
	/**
	 * Hide Pi's "Thinking..." placeholder label: an empty label renders zero
	 * lines, so the thinking block leaves no trace while content stays hidden.
	 * Passing undefined restores the default label.
	 *
	 * Gated on the certified `updateContent` surface actually being installed:
	 * blanking without the patch leaves Pi's native invisible-row gap (worse
	 * than the label it replaces), so an unsupported runtime identity keeps the
	 * native `Thinking...` label instead.
	 */
	const thinkingCollapseInstalled = (): boolean => {
		const records = compatibility.report?.recordSnapshots ?? [];
		return records.some(
			(record) =>
				record.subtype === "native-assistant-message" &&
				record.method === "updateContent" &&
				record.shape === "installed" &&
				!record.disposed,
		);
	};
	const applyMessagesConfig = (config: import("../domain/config-types.js").NormalizedPiStyleConfig) => {
		sessionUi?.setHiddenThinkingLabel?.(
			config.messages.hideThinkingLabel && thinkingCollapseInstalled() ? "" : undefined,
		);
		// User-prompt image previews (ADR 0008) + clipboard image input (ADR
		// 0009): the leaves gate their respective sides (preview: stage+render;
		// clipboard: input transform) and size the preview images.
		setMessagesRenderConfig({
			showImagePreviews: config.enabled && config.messages.showImagePreviews,
			clipboardImages: config.messages.clipboardImages,
			previewMaxWidth: config.messages.previewMaxWidth,
		});
		imagePreviews.configure(sessionUi, active && tuiSession && config.enabled && config.messages.showImagePreviews);
	};
	/**
	 * Auto-apply the configured pi-style theme (default "titanium") once per TUI
	 * session before any surface captures the active theme, so a fresh install
	 * renders with the intended palette. Failure-safe: an unresolvable target is
	 * never passed to Pi (its setTheme falls back to the dark theme on load
	 * error, which would clobber the user's theme), and "off" disables the
	 * surface for users who keep their own theme.
	 */
	const applyAutoTheme = (
		config: import("../domain/config-types.js").NormalizedPiStyleConfig,
		ctx: ExtensionContext,
	) => {
		const target = config.theme.autoApply;
		if (!config.enabled || ctx.mode !== "tui" || !target || target === "off") return;
		const ui = ctx.ui;
		if (ui?.theme?.name === target) return;
		// Resolve before switching (see failure-safe note above).
		if (!ui?.getTheme?.(target)) return;
		ui.setTheme?.(target);
	};
	const app: PiStyleApp = createPiStyleApp(
		undefined,
		{
			load: async (trusted) => {
				source.setSession(cwd, trusted);
				return source.load();
			},
		},
		(config) => {
			productGate = app.productPolicy.corePatchGate;
			if (!active) return;
			detachedEditor?.configure(config);
			// Apply render-scoped tool config live so `/pi-style set tools.*` takes
			// effect immediately (line budgets, dimOutput, open-tree glyph, …).
			applyToolsRenderConfig(config);
			applyMessagesConfig(config);
			publicTools.configure(false);
			stopAllElapsedTickers();
			if (compatibility.report) {
				const cleanup = compatibility.dispose();
				if (!cleanup.complete) {
					syncOperational(config);
					return;
				}
			}
			compatibility.install(config, tuiSession, productGate);
			syncPublicTools(config);
			syncOperational(config);
		},
	);

	return {
		app,
		resetImagePreviews: () => imagePreviews.reset(),
		invalidateTools: () => {
			publicTools.prune((id) => getTurnEntry(id) !== undefined);
			stopAllElapsedTickers();
			publicTools.invalidate();
		},
		async start(event: { reason: string }, ctx: ExtensionContext): Promise<void> {
			const generation = ++startGeneration;
			imagePreviews.stop();
			// Authorization is session-bound: Pi applies extension flag values only after
			// extension modules finish loading, so flags must be read here (session_start),
			// never at coordinator creation time.
			publicTools.configure(false);
			authorization = readSessionAuthorization(pi);
			compatibility.captureAuthorization(
				authorization.core,
				authorization.assistant,
				authorization.specialBlocks,
				authorization.tools,
				authorization.ascii,
			);
			// Replacement is failure-atomic: retain the current runtime until
			// compatibility ownership has been restored successfully.
			if (compatibility.report) {
				const cleanup = compatibility.dispose();
				if (!cleanup.complete) {
					syncOperational(app.config);
					return;
				}
			}
			detachedEditor?.dispose();
			detachedEditor = undefined;
			if (app.runtime.current) app.sessionShutdown();
			cwd = ctx.cwd ?? process.cwd();
			tuiSession = ctx.mode === "tui";
			app.setProjectTrusted(ctx.isProjectTrusted());
			source.setSession(cwd, ctx.isProjectTrusted());
			// Drop any batch state carried over from the previous session (Pi renders
			// the restored chat between session_shutdown and the next session_start).
			resetBatchRegistry();
			resetGrepRegistry();
			resetBashTreeRegistry();
			// Clipboard image pending markers (ADR 0009) never cross sessions.
			resetPendingImageRegistry();
			// Turn summaries (ADR 0007): rebuild the registry from session content so
			// restored/forked history renders collapsed before the first render pass
			// (deterministic; no in-process turn_end events needed).
			resetTurnRegistry();
			const sessionEntries =
				typeof ctx.sessionManager.getBranch === "function"
					? ctx.sessionManager.getBranch()
					: ctx.sessionManager.getEntries();
			// Turn registry FIRST: it publishes per-message tool stats to the merged
			// bridge; the thought rebuild then reads them while building labels.
			rebuildTurnRegistryFromEntries(sessionEntries);
			rebuildAgentThoughtRunsFromEntries(sessionEntries);
			rebuildTeammateRuns(sessionEntries);
			// Stop any 1s elapsed re-render ticker left by a tool that was still
			// running when the session ended.
			stopAllElapsedTickers();
			active = false;
			await app.reload();
			if (generation !== startGeneration) return;
			productGate = app.productPolicy.corePatchGate;
			active = true;
			compatibility.install(app.config, ctx.mode === "tui", productGate);
			// Auto-apply the configured theme before surfaces capture the active one.
			applyAutoTheme(app.config, ctx);
			// Session-scoped render configuration for the boxed tool/message surfaces.
			// Populate the thought theme BEFORE blanking/rebuilding hidden labels: the
			// UI setter immediately calls updateContent on historical components.
			sessionTheme = ctx.ui?.theme as never;
			sessionUi = ctx.ui as import("@earendil-works/pi-coding-agent").ExtensionUIContext | undefined;
			if (ctx.ui?.theme) setThoughtLabelTheme(ctx.ui.theme as never);
			applyToolsRenderConfig(app.config);
			applyMessagesConfig(app.config);
			if (ctx.ui?.theme) setSpecialBlockTheme(ctx.ui.theme as never);
			if (ctx.ui?.theme) setBashExecutionTheme(ctx.ui.theme as never);
			// Presentation must not expand an explicit --tools restriction by default.
			// Activation is a separate opt-in and never changes a parent's child allowlist.
			if (app.config.enabled && pi.getFlag("pi-style-readonly-tools") === true && process.env.PI_TEAMS_CHILD !== "1") {
				activateReadOnlyTools(pi);
			}
			const toolDetails = collectToolDetails(pi.getActiveTools?.(), pi.getAllTools?.());
			app.sessionStart(
				{
					mode: ctx.mode,
					hasUI: ctx.hasUI,
					...(ctx.ui ? { ui: ctx.ui } : {}),
					...(ctx.cwd ? { cwd: ctx.cwd } : {}),
					...(ctx.model
						? {
								model: {
									id: ctx.model.id,
									name: ctx.model.name,
									provider: ctx.model.provider,
									reasoning: ctx.model.reasoning,
								},
							}
						: {}),
					...(ctx.thinkingLevel ? { thinkingLevel: ctx.thinkingLevel } : {}),
					getContextUsage: ctx.getContextUsage,
					...(typeof ctx.sessionManager.getLeafId === "function"
						? {
								sessionUsage: {
									getLeafId: () => ctx.sessionManager.getLeafId(),
									getUsage: () => usageFromSession(ctx.sessionManager),
								},
							}
						: {}),
					projectTrusted: ctx.isProjectTrusted(),
					gitRunner,
				},
				event.reason as "startup" | "reload" | "new" | "resume" | "fork",
				{
					...(typeof ctx.getSystemPrompt === "function" ? { systemPrompt: ctx.getSystemPrompt() } : {}),
					...(toolDetails ? { toolDetails } : {}),
					...(ctx.scopedModels && ctx.scopedModels.length > 0 ? { models: ctx.scopedModels.length } : {}),
				},
			);
			// Leave thinking cycling to Pi: it honors configured keys and model-supported levels.
			if (ctx.mode === "tui" && ctx.ui) detachedEditor = registerDetachedEditor(() => app.config, { gitRunner });
			syncPublicTools(app.config);
			syncOperational(app.config);
		},
		shutdown(): void {
			startGeneration++;
			imagePreviews.stop();
			// Retained selectors still cover legacy render-before-bind rows.
			publicTools.configure(false);
			setToolPresentationLive(false);
			// Restore shells without re-entering streaming downstream renderers.
			publicTools.clear();
			detachedEditor?.dispose();
			detachedEditor = undefined;
			active = false;
			tuiSession = false;
			resetBatchRegistry();
			resetGrepRegistry();
			resetBashTreeRegistry();
			resetPendingImageRegistry();
			resetTurnRegistry();
			stopAllElapsedTickers();
			app.sessionShutdown();
			// Mark the retained wrappers as an explicit handoff. A fresh extension
			// coordinator can then restore and reinstall them at its session_start;
			// without this marker, a live owner remains a conflict and is never stolen.
			if (compatibility.report) retainPiCompatibilityProbe(compatibility.report);
			// Tier C prototype patches stay installed across session switches. Pi renders
			// the restored chat (renderBeforeBind) AFTER session_shutdown but BEFORE the
			// next session_start, so disposing here would rebuild the resumed tool and
			// special-block surfaces with native prototypes and they would never be
			// re-decorated (their boxed output is derived once at updateDisplay time and
			// cached; a later frame render does not re-invoke the renderer selectors).
			// The next start() disposes this report (restoring the native identities)
			// and reinstalls before any new render. On process exit (reason "quit") the
			// terminal is torn down immediately after, so retained patches are harmless.
		},
	};
}
