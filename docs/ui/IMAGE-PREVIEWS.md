# Image previews

Preview custom entries are display-only; staging never changes the attachments
sent to Pi/the model. Native attachment normalization remains independent.

## Persistence policy

New entries retain at most **16 image slots**, **512 KiB per image** and
**2 MiB aggregate base64 data**, counted conservatively as UTF-16 bytes.
MIME strings are restricted to bounded image MIME tokens. Oversized or
aggregate-budget-exhausted slots store `{ omitted: true, mimeType, dimensions? }`
instead of original data. Dimensions use only a bounded header prefix.
A numeric `omittedCount` summarizes images beyond slot 16. Slots are not
compacted when data is omitted: #2 never displays #3's pixels. Omitted slots
render an explicit “preview omitted” fallback; no worker is launched for them.
This intentionally favors bounded persistence over previews of large originals;
there is no synchronous thumbnail generation during staging.

Legacy `{ images: [{ data, mimeType }] }` entries remain readable without a
migration or rewriting the session. Rendering inspects at most 16 slots and
retains source identities (native caches survive entry reconstruction). Legacy
render admission permits up to 40 MiB UTF-16 per source and 64 MiB aggregate;
excess sources become metadata-only slots. The preparation worker independently
caps decoded input at 20 MiB. Existing session files are not shrunk retroactively.

Preparation has one active worker, eight queued jobs, 64 MiB source-reference
budget, and 16 ready artifacts / 32 MiB ready-cache budget. Failed, rejected,
and evicted slots remain metadata-only until reset, session boundary, or a
preview OFF/ON cycle. Re-render does not retry: automatic retry would cause
repaint-driven decode/eviction thrashing, not reliable viewport-aware revisiting.

## Worker protocol and isolation

Only `{ type: "pi-style-image-preview-result", result }` completes a job.
Result must be undefined or a structurally validated, bounded PNG artifact;
unrelated Node watch/control messages and malformed tagged artifacts are ignored.
Timeout, abort, errors and completion all await worker termination before reuse.

**Keep the outer worker.** Source evidence from installed native Pi 1.10.0:
`@earendil-works/pi-coding-agent/dist/utils/image-resize.js`, `resizeImage`,
first tries a nested worker but catches failures and calls
`resizeImageInProcess`. Thus nested-worker availability does not guarantee
UI-thread isolation; moving this call to the UI would expose its synchronous
fallback. `dist/utils/image-convert.js` also performs conversion in its calling
thread. Integration tests deny nested workers with Node permissions and verify
successful resize plus outer termination, and cancel a busy outer worker.
No comparative latency/RSS benchmark of nested versus outer workers was run;
removing isolation or replacing public APIs is not justified by current evidence.
