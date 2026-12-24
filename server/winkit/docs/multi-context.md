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

Step 66 (2026-12-22) — dedupe ownership + cap honesty: protected-class
content (pinned/constraint/goal/verdict/system/preferences) is copied
per plug instead of single-owner deduped, so disabling/unplugging the
first owner cannot silently drop recall another enabled plug ingested;
same-plug re-ingest dedupes (refresh no longer stacks constraint
copies), with fact→protected upgrade storing the protected copy.
Priority 0 is honored (was coerced to 5). Water-fill shares now
redistribute unused cap in priority order (shares alone dropped a
relevant needle at 10/4000 tokens), and `assembleTurn` reports
`omittedRelevant`/`omittedTokens`/`capUnusedTokens` (per-plug
`omitted`/`omittedTokens`) so cap-bound omissions are counted, never
silent. Ingest validates the whole batch before mutating (unknown kind
no longer poisons dedupe ownership); non-finite caps fall back to the
32k default. Honest limits: stale same-key versions both remain
resident (no key supersede yet); plug count and summary memo are
unbounded; redistribution query limit is 128 hits/plug/pass.

Lane B (2026-12-23 overnight) — plugs wired + stale elision + stable
prefix + self-mod gate. Clean-room patterns: Claude Code stable-first
prompt-cache layering + tool-result clearing; OpenCode summarize-older /
keep-recent-tail compaction. `plugRunContexts()` (wiring.mjs) really
plugs task/repo/docs/chat/tools/memory in startRun and assembleTurn
telemetry rides `run:multi_context`; the prompt sections remain the
model-facing copy (no duplicate injection). `elideStaleToolResults()`
runs in `sliceRequestToolResults` on every gateway turn: tool results
older than the ~15k-token recent tail collapse to deterministic summary
stubs (hash + protected lines + re-run note), batch-gated at >=8,192
reclaimable tokens so prefix churn is rare, idempotent thereafter.
`stablePrefixRequest()` sorts tools, canonicalizes schema keys, and
moves volatile brain/run-tag system blocks after stable layers;
assembleSystemPromptParts now puts runtime policy before brain.
Self-mod: agent-initiated skill/MCP/bundle/connector install or enable
can never self-approve (`self-mod:install`, human re-issues); plan and
disable/uninstall stay ungated. Limits: actor is caller-asserted at the
extension-store layer (route derives it from the session); stale stubs
are extractive, exact bytes need a re-run; fixture savings are
synthetic (test MEASURE lines), real-run savings need James live runs.
