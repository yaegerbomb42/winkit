# Multi-context manager — plug/play contexts, hard turn cap

Code: `daemon/runs/multi-context.mjs`, wiring `createMultiContext()` in
`daemon/runs/wiring.mjs`, tests `tests/multi-context.test.mjs`,
bench `scripts/bench-multi-context.mjs`.

Context OS pages ONE address space. This coordinates MANY plugged-in
contexts (task/repo/docs/chat/tools/memory/web/custom, each with a
refreshable loader, priority, enable/disable) under one hard per-turn
cap: **32k default, 64k ceiling** unless explicitly overridden. A turn
is a working set, not an archive dump — no hundreds of thousands of
tokens per turn.

Assembly hierarchy: protected/pinned recall first (never dropped,
overflow loud) → remaining budget water-filled by plug priority →
each plug relevance-queries its pages → merge deduped by content hash.
Identical content across contexts is stored once (global dedupe).
Compaction is frequent and small (every 4 turns or >70% resident):
cold large pages get hard-budget summaries (memoized by content hash,
summarized once ever) and originals page out losslessly to swap.

Telemetry/view: per-plug pages/resident/ingested/deduped, turn tokens
last/avg/max, cap meter, compaction + memo stats, saved-vs-naive.
No bodies in telemetry.

Daemon + root UI: each workspace lazily owns one manager
(`multiContextFor(w)` in `public/winkit.mjs`). `GET /contexts/multi`
returns `multiContextView(w)` (the manager `view()` plus `available:true`,
or `available:false` with a reason when `WINKIT_CONTEXT_OS=off`);
`POST /contexts/multi` takes `{ id, enabled }` (or `action:
"enable"|"disable"`) and returns the updated view. The root studio
Contexts pane (`assets/studio.js`) renders this telemetry: plug cards
with enable/disable, resident/ingested/deduped tokens, cap meter,
compaction savings, and explicit empty/offline/old-daemon states.
Unavailable/missing routes never show guessed numbers.

Benchmark (synthetic only): 6 contexts × 60 items, naive 141,319 tok
→ turn 2,923 tok, protected + all needles kept. Real savings must be
measured on real runs; synthetic ≠ claim.
