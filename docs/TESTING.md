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

CI runs the full check stages with Pi `1.6.0`, `1.7.0`, `1.8.0`, `1.9.1`, and `1.10.0` dependencies. Native-artifact suites share `test/helpers/pi-runtime.ts`; by default they use the repository install. To select another installed coding-agent package root for explicit modular/bundled suites:

```sh
PI_STYLE_TEST_RUNTIME_ROOT=/absolute/path/to/pi-coding-agent npm test
```

This override does not redirect ordinary package imports or typechecking. Install the four matching Pi development packages to validate the entire project against that version. Identity-artifact tests certify only selected/local installs by default, so unrelated managed releases cannot change CI results. To audit all installed managed/global builds explicitly, run `PI_STYLE_DISCOVER_INSTALLED_RUNTIMES=1 npx vitest run test/integration/identity-artifacts.test.ts`; this diagnostic fails loudly on unrecorded identities. Both artifacts are checked independently; the package smoke checks the extracted tarball and reload, not an interactive terminal launch.

## Windows and macOS platform smoke

The additive `platform-smoke` CI job runs on `windows-latest` and `macos-latest` with Node 22 and the lockfile's Pi 1.10 install (`npm ci`), with a ten-minute job deadline. The Linux full five-version matrix remains unchanged. Run the same focused checks locally (explicit filenames work in PowerShell; do not use the shell-glob rendering script):

```sh
npm run typecheck
npm run build && npm run package:smoke
npx vitest run test/integration/platform-smoke.test.ts test/unit/clipboard-path.test.ts test/unit/pending-image-bounds.test.ts
npx biome check test/integration/platform-smoke.test.ts
```

The four platform integration tests exercise:

- Pi's public `DefaultResourceLoader` loading the actual TypeScript source entry through its native loader and registering commands/input/lifecycle/entry renderers, without starting a session;
- real `SettingsManager` writes interleaved with pi-style config persistence, real `proper-lockfile` synchronous lock ownership, atomic replacement/merge, bounded held-lock failure and recovery, and cleanup of temporary/lock files;
- a real PNG artifact directly under `os.tmpdir()` attached through the extension's registered input handler, with byte-exact payload and missing-path fallback;
- real empty/directory rejection using platform open flags, plus a deterministic stalled-reader deadline (injected promise/fake clock, **not** a claim that OS I/O is cancelled).

The existing clipboard-path suite adds Windows drive/case/separator, spaces, and UNC token contracts; pending-image-bounds reuses the established size, deadline, stale-session and platform-open-flag tests. Those unit seams do not substitute for real filesystem/native loading checks. All settings/project/agent directories are temporary; the direct temp artifact uses a UUID and is removed. No test reads or writes the system clipboard, starts a model session, or uses user settings. No platform smoke test is skipped on Windows, and loader/native dependency failures fail the job rather than becoming broad fallback success.

Local evidence: Darwin arm64, Node `24.13.0`, Pi `1.10.0`: **3 files / 17 tests passed**, typecheck and focused Biome passed. **Windows execution and both hosted Node 22 jobs remain pending CI**; adding a job is not evidence of a passing platform run. This bounded smoke does not cover Windows named pipes, POSIX FIFOs, cross-process lock contention, native clipboard permissions/backends, bundled/private prototype certification, full packaging, or real PTY/TUI startup/render/input. Linux suites and separate runtime/terminal validation cover their own contracts; the manual matrix below remains necessary.

## Packaged startup

`npm run build && npm run package:smoke` packs the built files without rerunning lifecycle scripts, extracts the real tarball outside the checkout, and loads it twice with Pi’s `DefaultResourceLoader`. It verifies registration, the shipped worker and legacy editor probe, and replacement of the compiled factory on reload. No host peer is installed in the fixture. The platform suite separately exercises the development source entry.

For startup attribution, set `PI_TIMING=1` and compare `pi --offline --no-mcp -ne --no-session` with the same invocation plus `-e /path/to/extracted/package`. Count both module import **and** factory time; the adapter now loads compiled code during factory invocation. Compare first and repeat runs separately, use a temporary agent directory and empty project, and check editor input rather than timing process exit.

Local PTY comparison (Darwin arm64, Node 24.13.0, bundled Pi 1.10.0, 120×40, offline, temporary HOME/agent/project, no MCP or inference). Five interleaved warm runs per configuration using the same workspace implementations of pi-style and pi-teams. The source baseline used the old manifests; the candidate used extracted npm archives. A tiny observer before and after the pair measured import + registration separately from session startup. Readiness required a typed sentinel to appear in the editor.

| Configuration | Median load + registration | Median process to input echo | Range to input echo |
| --- | ---: | ---: | ---: |
| No extensions | — | 1.644 s | 0.535–2.442 s |
| Both source entries | 2,958 ms | 5.853 s | 2.993–6.455 s |
| Both packed factories | 42 ms | 2.259 s | 0.908–3.759 s |

Machine load varied substantially. These are not CI thresholds, cold-cache guarantees, measurements of the user's complete extension set, or an estimate for another version of pi-teams. Session-start handlers still run. A separate tmux check opened `/agents` before and after `/reload` and observed 11 styled host wrappers and a custom editor both times.

## Local follow-up verification

The matrix below predates the four file-safety regression tests. After adding them, `npm run check` passed on Pi `1.10.0` / Node `24.13.0` (1,586 main + 17 timing tests); the six focused settings and clipboard suites passed on each of `1.6.0`, `1.7.0`, `1.8.0`, and `1.9.1` (79 tests each). These cover preserving linked settings, exclusive temporary-file creation, and rejecting linked or truncated clipboard artifacts on macOS.

The follow-up ran on Darwin arm64 (Apple M1 Pro), using **all four exact-version Pi peers** in isolated runtime/source directories. Ordinary imports and typechecking resolved those packages; a runtime-environment override alone was not used. Development tools were linked separately, with independent Vitest caches.

| Native Pi | Local Node | Full tests including the added platform suite | Typecheck / build |
| --- | --- | --- | --- |
| `1.6.0` | `24.13.0` | 1,593 passed, 6 explicit host-capability skips | passed |
| `1.7.0` | `24.13.0` | 1,597 passed, 2 explicit host-capability skips | passed |
| `1.8.0` | `24.13.0` | 1,599 passed after isolating the wall-clock gate | passed |
| `1.9.1` | `22.24.0` | 1,582 main + 17 isolated timing tests passed | passed |
| `1.10.0` | `22.24.0` | 1,582 main + 17 isolated timing tests passed | passed |

Timing tests initially exceeded bounds while other Vitest files/processes were consuming CPU; this was retained as a failed observation, not an API incompatibility or an accepted pass. `npm test` now runs the non-wall-clock suites; `npm run test:perf` runs `perf-regression.test.ts` alone with one worker. Both are mandatory in `npm run check` and the Linux CI matrix. Existing timing thresholds and assertions are unchanged. Run performance validation without another concurrent test/build/benchmark process; separate commands cannot isolate the machine from unrelated applications. Focused filters remain usable via `npm test -- <filter>`. Direct `npx vitest run` and `test:watch` do not provide this isolation. Node `22.24.0` also passed the unchanged timing gate three times against Pi `1.8.0`; no threshold, assertion, warmup, or sampling adjustment was needed.

### Real PTY/TUI smoke

Local terminal evidence: tmux `3.6a`, real pseudo-terminals, native **bundled Pi `1.10.0` CLI**, regular and fullscreen modes. Agent/project directories were temporary; startup was offline, MCP/discovered extensions/context files were disabled, and no inference/provider request was made. A temporary proxy allowed removal/re-addition on `/reload`; a second temporary witness command counted pi-style-marked prototype wrappers on the actual host classes and read the active theme/editor factory.

Observed:

- Initial startup: 11 wrappers, styled editor, `titanium`; native saved theme remained `dark`.
- Reload: 11 wrappers, styled editor, native theme `dark`, matching startup-only auto-theme policy.
- Live disable: zero wrappers/native editor; re-enable: 11 wrappers/styled editor.
- Persist-disabled reload and removed-proxy reload: zero wrappers/native editor. Re-add/reload: 11 wrappers/styled editor. No private wrapper was left behind on removal.
- Regular-mode Unicode input survived resize from 120 to 80 columns and remained editable.
- Fullscreen loaded a synthetic, persisted three-read session with an unsupported-image warning on the **second member**. The warning appeared once in the collapsed turn and expanded output; Ctrl+O, real command autocomplete, and resize at 100/80/40 columns did not crash. Narrow-screen viewport visibility is not proof that off-screen history is absent.
- Both processes exited through Ctrl+D with status 0; stderr was empty. Only the isolated tmux server was stopped.
- Native macOS clipboard helper loaded and an image-only read reported **no image**. No clipboard text/image content was logged, and the system clipboard was not modified.

This is actual PTY/input/lifecycle coverage, **not** graphical pixel/font/color sign-off in Ghostty/iTerm2/Kitty/WezTerm or Windows Terminal. tmux does not establish inline Kitty-image rendering support. A real system-clipboard image paste remains unverified because no image was present; controlled PNG artifact attachment is covered separately. Hosted Windows/macOS jobs are still pending CI.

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
