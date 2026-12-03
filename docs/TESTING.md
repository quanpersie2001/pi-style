# Testing and validation

> Status: **Phase 7 verified**

## Goals

Visual output must be proven by executable contracts, not only screenshots. Tests distinguish pure layout correctness, Pi lifecycle integration, compatibility behavior, render performance, and real terminal validation.

## Validation ladder

```text
npm run typecheck
npm run lint
npm run depcruise
npm run test
npm run build
npm run check
```

`npm run check` runs all required automated gates in a stable order; release workflows run it from a clean checkout.

## Test structure

```text
test/
├── unit/
│   ├── foundation.test.ts            — config, scheduler, snapshot, theme/ANSI, disposal
│   ├── config-control-plane.test.ts  — precedence, persistence, commands, doctor, composition
│   ├── status.test.ts                — status contracts, responsive renderer, cached providers
│   ├── editor.test.ts                — styled editor renderer
│   ├── startup.test.ts               — startup presentation
│   ├── startup-lifecycle.test.ts     — startup lifecycle safety
│   ├── startup-logo.test.ts          — startup logo + ANSI foreground parsing
│   ├── startup-resources.test.ts     — startup tool resource collection
│   ├── session-usage.test.ts         — session usage aggregation
│   ├── boxed-tools.test.ts           — box primitives, boxed tools, special blocks
│   └── compatibility-probe.test.ts   — identity-certified compatibility probe and patch lifecycle
├── render/           surface-rendering-widths.test.ts
├── integration/      extension-load.test.ts, startup.test.ts
├── performance/      scheduler-runtime-lifecycle.test.ts, git-provider-cache.test.ts,
│                     status-rendering-bounds.test.ts
├── e2e/              render-no-io-boundary.test.ts
└── helpers/          fake-pi-host.ts, fake-theme.ts, render-assertions.ts
```

## Unit coverage

- config normalization and precedence;
- preset merging and explicit-empty-array semantics;
- segment registry and disabled/custom layout resolution;
- thinking-level mapping including `max`;
- responsive priority/overflow decisions;
- ANSI-aware visible width and truncation;
- path/model/Git formatting;
- theme semantic fallback and glyph mode;
- session usage cache updates;
- Git parser and invalidation state;
- doctor diagnostic classification.

## Render contract tests

Render tests call components or pure renderers at fixed widths and themes.

- **TEST-001:** every line satisfies `visibleWidth(line) <= width`.
- **TEST-002:** independently rendered lines end in safe/reset styling.
- **TEST-003:** empty/missing data does not leave duplicate separators.
- **TEST-004:** `NO_COLOR` preserves meaningful labels and state.
- **TEST-005:** Unicode/ASCII built-in glyphs contain no private-use code points.
- **TEST-006:** theme invalidation changes output when semantic colors change.

### Snapshot policy

Prefer semantic snapshots: strip/normalize ANSI when testing layout text, separately assert semantic color token usage, avoid raw full-screen byte snapshots, and use small golden fixtures for complex editor/message/tool examples.

## Fake Pi host

Integration tests use a bounded fake host recording: registered handlers and commands, widget/header/editor/footer installations, working indicator changes, render requests, current theme/model/thinking/context, footer branch and extension statuses, ownership restoration, and notifications/diagnostics. It supports capability toggles so tests simulate older/missing APIs without installing multiple Pi versions.

## Lifecycle and composition coverage

- factory starts no background resources; session start installs configured surfaces;
- model/thinking events update the snapshot and request render;
- shutdown disposes in reverse order; repeated start/shutdown leaves counts unchanged;
- late provider promises are ignored after generation changes;
- disable restores previous editor/footer/working indicator; reload changes only affected surfaces;
- print/json modes create no terminal components;
- previous editor/footer matrices: none, composable, preferred, forced, preserved-later-owner.

### Native editor and overlay regressions

`test/integration/native-ui-lifecycle.test.ts` uses Pi's real editor, TUI overlay stack, and `InteractiveMode` prototype methods on a structural host. It verifies expanded large-paste text across native/pi-style editor swaps and inline custom UI, plus cleanup of multiple extension overlays (including hidden overlays) without removing Pi-owned overlays. These are native behavior contracts, not pi-style workarounds. The test does not run a terminal input loop or full reload/session-switch orchestration; those remain manual checks.

## Compatibility and patch coverage

For every Tier C patch: supported shape installs once; repeated install is idempotent; unsupported shape disables only the feature; restore succeeds while the wrapper is active; restore never overwrites a later replacement; streaming/partial render stays correct; native fallback remains available; doctor reports active/fallback state.

## Provider tests

**Git** — one in-flight command per key; stale-while-refresh; timeout/error backoff; write/edit invalidation; branch-changing command invalidation; not-a-repository behavior; process disposal.

**Usage/context** — no full branch scan on unchanged snapshot; compaction/tree change invalidates correctly; live usage never double counts finalized usage; missing model context window produces hidden/unknown state.

## Performance tests

- no filesystem/process/network call inside render;
- cached status render is within an agreed local budget;
- a streaming burst produces bounded render requests;
- layout work is linear in configured segment count;
- usage aggregation is incremental/cached;
- repeated reload does not grow memory/listeners/timers;
- Git refreshes are deduplicated and bounded.

Performance regressions fail CI only after stable baselines exist; before that, record measurements and alert thresholds.

The assistant-buffer benchmark runs separately from CI against the selected Pi runtime (historical Pi 1.5.2 measurements remain linked below):

```sh
npx vitest bench --run test/performance/presentation-buffer.bench.ts
```

It compares real modular and bundled native components with buffering enabled/disabled, asserts output parity and deterministic update/render counts, and reports timings without timing-based failures. See [measurements and limitations](benchmarks/pi-1.5.2-streaming.md); reduced rebuild counts alone are not an elapsed-time speedup claim.

Image/tool hotpath regressions cover preserved image encodings through native entry rebuilds, one-anchor-per-line fullscreen placement reuse, zero-copy clipboard views, bounded per-tool fingerprint hashing and indexed batch lookups. See [audit evidence and remaining bottlenecks](benchmarks/render-hotpaths.md). These enforce deterministic work/freshness contracts; terminal paint and initial image decode/transfer remain manual measurements.

Thumbnail-specific checks use `test/unit/image-preview-preparation.test.ts`, `test/performance/image-thumbnail-preparation.test.ts`, and `test/integration/image-preview-{worker,runtime}.test.ts`. They cover bounded queues/artifacts, actual PNG/JPEG/WebP decoding outside the UI thread, abort/deadline teardown, original-byte invariants, metadata fallback, and live repaint/lifecycle hydration. Build copies the source worker next to the dist extension; package verification must check both worker paths. A successful worker test is not a terminal first-paint or RSS measurement.

## Pi runtime selection

CI runs the full check stages with Pi `1.6.0`, `1.7.0`, and `1.8.0` dependencies. Native-artifact suites share `test/helpers/pi-runtime.ts`; by default they use the repository install. To select another installed coding-agent package root for explicit modular/bundled suites:

```sh
PI_STYLE_TEST_RUNTIME_ROOT=/absolute/path/to/pi-coding-agent npm test
```

This override does not redirect ordinary package imports or typechecking. Install the four matching Pi development packages to validate the entire project against that version. Identity-artifact tests also discover available managed/global installs and fail loudly on unrecorded identities. Both artifacts are checked independently; the package smoke only validates source-entry wiring, not an interactive terminal launch.

## Manual terminal matrix

| Dimension | Cases |
| --- | --- |
| Terminal | Ghostty, iTerm2, Kitty, WezTerm, Linux terminal, Windows Terminal/WSL |
| Width | 40, 60, 80, 120, 160 columns |
| Height | short and normal viewports |
| Glyph mode | Unicode default, ASCII mode |
| Color | truecolor, 256-color approximation, `NO_COLOR` |
| Environment | local, tmux, SSH where practical |
| Lifecycle | startup, reload, new/resume/fork, shutdown |
| Content | long model/path/branch, multiline prompt scrolled up/down, streaming, expanded tools, images at screen bottom |
| Pi 1.7 | `!`/`!!`, compaction, remapped keys, `--tools` restrictions, custom `--agent-dir`, terminal resume |

Manual evidence records Pi version, terminal/version, OS, config preset, and observed limitations. This remains manual evidence pending for the real-terminal matrix.

## Feature-specific proof

Each file under `docs/ui/` defines acceptance criteria. A feature is not `Implemented` until every requirement ID has at least one automated or explicitly manual proof, automated tests pass, manual-only claims are labeled, and fallback behavior is tested — not only the happy path.

## Phase gates

| Phase | Required proof |
| --- | --- |
| 0 | Typecheck/lint/depcruise/test/build scaffold. |
| 1 | Config, theme, runtime, scheduler, disposal, fake-host tests. |
| 2 | Status segments/layout/providers/render-width tests. |
| 3 | Editor alignment/composition/lifecycle/render tests. |
| 4 | Startup reasons/dismissal/stale-generation/render tests. |
| 5 | Message/tool patch idempotence, streaming, fallback tests. |
| 6 | Persistence, migration, commands, conflict and doctor tests. |
| 7 | Full check, performance audit, package smoke, terminal matrix. |

## Release checklist

- `npm ci` and `npm run check` pass from a clean checkout.
- Packed contents include only declared runtime files, docs, themes, and licenses.
- `pi -e` package smoke starts and shuts down cleanly; install/update/remove paths are tested.
- Peer dependency range matches tested Pi versions.
- Changelog lists compatibility-sensitive changes; docs no longer describe shipped behavior as planned.
- No unresolved blocking diagnostic exists for edited files.

## Testing requirements

- **TEST-007:** tests never depend on external reference repositories at runtime.
- **TEST-008:** renderer tests exercise width extremes and missing data.
- **TEST-009:** compatibility tests prove disposal identity safety.
- **TEST-010:** manual terminal claims record reproducible environment details.
- **TEST-011:** a phase cannot be marked complete with failing required gates.

## Roadmap coverage

- Harness/scaffold: Phase 0.
- Expanded continuously through Phases 1–6.
- Full release proof: Phase 7.
- Requirement IDs: `TEST-001` through `TEST-011`.
