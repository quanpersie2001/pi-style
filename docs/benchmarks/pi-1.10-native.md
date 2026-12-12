# Pi 1.10 native overlap measurements

Local decision evidence, not a terminal-latency or cross-platform claim.
Environment: Pi 1.10.0, Node v24.13.0, macOS arm64, Apple M1 Pro.
Commands:

```sh
npx vitest bench --run test/performance/native-width.bench.ts
npx vitest bench --run test/performance/presentation-buffer.bench.ts
```

## Width and truncation

Before removing the redundant width scanners, 2,000 distinct lines per iteration:

| Workload | Native mean ms | pi-style mean ms |
| --- | ---: | ---: |
| ASCII width | 0.394 | 0.764 |
| ANSI SGR width | 0.424 | 0.785 |
| Unicode framed width | 3.477 | 3.501 |
| ASCII truncation | 0.404 | 0.759 |
| ANSI SGR truncation | 3.563 | 1.860 |
| Unicode framed truncation | 3.723 | 3.795 |

Decision: delegate width measurement to pi-tui instead of scanning twice. Remove
assistant decoration's duplicate ASCII/ANSI width parser too; keep its small
prefix memo and decoration cache, which serve distinct repeated-render work.
Retain specialized SGR truncation: it is not made redundant by native width
improvements. The shared truncation helpers also serve box assembly; changing
all truncation/ANSI reset behavior is not justified by an ASCII-only result.
The retained benchmark compares the current implementation, not an archived
copy of the removed scanner; the table above records the pre-removal run.

## Assistant streaming

The production-decorated benchmark checks output parity for both modular and
bundled artifacts. With 24 frames and 8 updates per frame, presentation buffering
reduces rebuilds from 192 to 24. One-update-per-frame workloads keep 24 rebuilds
with either mode. In the initial mixed-burst diagnostic samples, median streaming
phase time was 8.43 to 2.01 ms (modular) and 8.26 to 2.20 ms (bundled).
Whole-workload benchmark ratios varied substantially by workload/artifact and
sample size; large finished transcripts were near parity or sometimes slower.
Do not infer a universal speedup or improved terminal interaction latency.

Decision: retain assistant streaming coalescing and native Markdown reuse. Native
row/subtree reuse does not replace update coalescing. Remove the separate
completed direct-bash frame cache for correctness: its key omitted native
content/padding invalidation, while native children already cache their work.

## Other native overlap decisions

- Keep extension-provided custom message components native, preserving mouse,
  invalidation and lifecycle behavior; box only generic fallback content.
- Keep pi-style's detached tool framing/budgets and batching. Native display-only
  renderer support is useful, but dropping these implementations outright would
  change the product. Preserve upstream semantic warnings explicitly.
- Keep the outer preview worker's isolation. Native resize also uses a worker,
  but the outer boundary contains header validation, conversion and synchronous
  fallback work. No end-to-end latency/RSS comparison establishes safe removal.
- Keep old-host capability fallbacks while the package still advertises those
  runtimes; current CI coverage is documented separately in TESTING.md.
