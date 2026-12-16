# Sprint 56 — Context Fuzz (BUILDER-56, census Campaign #1)

- Fuzzer: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/56-contextfuzz.mjs` (pure Node builtins, seeded mulberry32 inline, import-only from `../public/winkit.mjs`, no daemon subprocess)
- Run: `node sprint/56-contextfuzz.mjs [--seed N] [--iters N] [--json]` (defaults seed 42, 3000 iterations). Exit non-zero on any non-contract failure. `--json` emits counts, per-invariant breakdown, contract-throw breakdown, and the first 25 log entries (seed+iteration in every repro regenerates the exact input).
- Build was incremental: import-discovery greps first, minimal fuzzer run at `--iters 100` (300 checks, 0 failures) and read back, then expanded. Four fuzzer-oracle bugs found in the first 100-iteration expanded run were fixed and are disclosed under Verification; no generator was tuned to hide a target failure.

## Targets + contracts discovered (grep-first, current line refs)

Discovery greps — `export …[Cc]ontext` (21), `export …[Cc]ompact…` (7), `export …[Tt]oken|[Bb]udget…` (7), plus the census-target names. Census Campaign #1 targets (`normalizeMaxContextTokens`, `resolveMaxContextTokens`, `estimateTokens`, `estimateCanonicalTokens`, `summarizeContextEvent`, `ContextAccumulator`) all exist exactly as named; scope was expanded per assignment and adapted as below.

**Fuzzed (18):**

| Target | Line | Contract read from source |
|---|---|---|
| `normalizeMaxContextTokens(value)` | 3809 | numeric strings coerced; `null` unless finite number > 0; else integer clamped [1000, 1e6] |
| `resolveMaxContextTokens(body, plan)` | 3819 | precedence body.maxContextTokens > plan.memory.maxContextPerTurn > effectiveContextCap > 200_000 |
| `estimateTokens(text)` | 9482 | `ceil(String(text\|\|"").length/4)` (UTF-16 code units; emoji/CJK count by length) |
| `estimateCanonicalTokens(req)` | 11926 | 0 for non-object; sums system + tool name/desc/schema + canonical blocks (image = 1600 flat); null blocks count 0 (`:11917`) |
| `compactCanonicalRequest(req, opts)` | 11960 | budget normalized internally (`:11962`); only messages older than `keepRecent` touched; blocks never dropped (images→text, tool blocks shrunk in place); input cloned before mutation (`:11968`) |
| `compactContextTurns(turns, lastTurn, opts)` | 9511 | 5-plane budgets from raw `budget` (**not** normalized here); history plane enforced by dropping oldest while `> budget && history.length > 1` (`:9543`); masking for old tool results |
| `compactContexts(events, opts)` | 9600 | `ContextAccumulator.ingestAll` → `compactContextTurns` |
| `summarizeContextEvent(ev)` | 9563 | `text` = first 512 chars of full text; `tokens` always over full text; `chars` = full length |
| `ContextAccumulator` | 9578 | `frames` counts object events; `turnIndex` counts assistant events; turns capped at `CONTEXT_MAX_TURNS` (5000) |
| `sanitizePlanContext(raw)` | 4465 | null for non-object; else bounded name lists (≤64, trimmed-then-sliced ≤120 chars, deduped) + non-negative int token fields |
| `sanitizeBrainContext(raw)` | 4486 | null unless object with string text; strips brain delimiters, trims, caps 64_000 chars |
| `sanitizeRuntimePlan(raw)` | 3627 | null for non-object; every numeric field clamped to its documented range; `destructive_or_external` always in approval list |
| `compactionConfig(env)` | 11877 | `{enabled, threshold ∈ [0.3,0.98], keepRecent ∈ [2,50]}` from env strings |
| `contextWindowForModel(model)` | 11908 | first matching family window table (`:11893`) or null |
| `isContextLengthError(status, text)` | 12022 | false unless status ∈ {400,413,422}; regex classifier with max_tokens exclusion |
| `cachedTokensFromUsage(u)` | 11288 | first positive of the cached-token field precedence chain, else 0 |
| `usesMaxCompletionTokens(protocol, model)` | 11269 | `(protocol \|\| "openai-chat") === "openai-chat" && isReasoningModel(model)` |
| `brainContextPromptBlock(brain)` | 4501 | `""` without `brain.text`; else one delimited block (assumes sanitized text) |

**Discovered but excluded (fs/workspace-coupled or other domain), with reasons:** `workspaceContextBudget` (12105; reads contexts index via `readJsonFile(path.join(w.work,…))` — only its `!w` guard is pure), `readContextState` (3852), `collectWorkspaceContexts` (3898), `writeContextsIndex` (3950), `contextsPromptSummary` (3971; reads pinned bodies when `workspaceRoot` set, `:3976`), `contextStateResponse` (3992), `contextStateChange` (3998; throws `HttpError` by design), `exportVmContext` (1636), `contextForRun` (9645; NDJSON file reader), `contextStats` (9664; fs reads), `writeSessionState` (12096), `sessionFacts`/`buildSessionStateSummary` (12033/12065; canonical-messages renderer, throws on null entries by construction), `compactGraveyard` (5541) / `compactDecisions` (5579) / `compactTaste` (5901) (markdown-artifact truncators — separate campaign), `assembleSystemPrompt` (4535; pulls in the above).

**Throw classification (predeclared from call-site reading, in the fuzzer header):** sanitizers must never throw on JSON-ish garbage (call sites pass client `body.*`, e.g. `sanitizeRuntimePlan(body.runtimePlan)` `:4559`). CONTRACT-THROW (counted separately, not failures): `summarizeContextEvent` on null/non-object `ev` (sole caller `ingest` guards at `:9585`); `estimateCanonicalTokens`/`compactCanonicalRequest` on null tools/messages entries or non-iterable tools/messages/content (only caller passes daemon-built canonical requests, `:12194`); `compactContexts`/`ingestAll` on non-iterable events (producer always returns an array); `compactContextTurns` on null opts / null turn items / non-string text reaching the masking `replace` (caller `:9677` passes accumulator turns + literal opts). Everything else that throws — notably null *blocks* inside object events/messages — is counted BUG-classified.

## Results per seed (real runs, `node --check` clean)

| Run | Iters | Checks | Failures | Contract-throws | Exit | Wall |
|---|---|---|---|---|---|---|
| seed 42 (default) | 3000 | **196,852** | **6,813** | 10,544 | 1 | 1.77 s |
| seed 1337 | 3000 | **197,738** | **7,039** | 10,333 | 1 | 1.76 s |

Failure breakdown:

| Invariant | seed 42 | seed 1337 |
|---|---|---|
| `ContextAccumulator.ingestAll threw` | 1745 | 1759 |
| `compactContexts threw` | 1604 | 1607 |
| `summarizeContextEvent threw` | 673 | 653 |
| `cachedTokensFromUsage: finite >= 0` | 666 | 684 |
| `compactTurns: plane budgets/tokens finite >= 0` | 503 | 557 |
| `compactTurns: usedPct finite >= 0` | 506 | 557 |
| `compactTurns: total finite >= 0` | 373 | 434 |
| `compactTurns: history plane enforced` | 384 | 433 |
| `compactTurns: budget echoed finite >= 0` | 254 | 262 |
| `compactCanonical: target finite` | 87 | 69 |
| `compactCanonicalRequest threw` (+ mono) | 17 (+1) | 19 (+4) |
| `compactTurns: larger budget => total non-decreasing` | 0 | 1 (iteration 1575) |

Contract-throws by target (seed 42 / 1337): estimateCanonicalTokens 2016/1990, compactCanonicalRequest 2038/2008 (+mono 2018/1990), compactContextTurns 1961/1909 (+mono 1931/1865), compactContexts 243/250, summarizeContextEvent 221/242, estimateTokens (exotic `{toString:undefined}` coercion) 116/79.

Generator pressure note (counts are iterations exhibiting the class under this generator, not field prevalence): event/turn sequences are drawn at sizes 0–30 (70%), 31–150 (20%), 151–500 (10%); null content blocks are injected at ~5% per block in valid events, so long sequences almost always contain one — hence the large throw counts for a single root cause (F1). Texts are unicode/emoji/CJK fragments up to ~20k chars; budgets span 0..1e12 plus NaN/±Infinity/strings/null.

## Findings (deduplicated; minimal repros verified by direct execution)

### F1 — Medium-Low (BUG): null content block crashes summarize / accumulator / compactContexts, with partial state mutation
- Repro (proven): `summarizeContextEvent({type:"user",message:{content:[null]}})` throws `Cannot read properties of null (reading 'text')`. Via `ContextAccumulator.ingest` the same input throws after `frames` was already incremented (proven: after catch, `frames=1, turns=0`); for an assistant event `turnIndex` is also incremented before the throw (`:9586-9589` order).
- Root cause (proven by reading): `eventText` maps blocks with `b.text` (`:9490`) and `countImages` reads `b.type` (`:9501`) with no null guard — unlike `canonicalBlockTokens` (`:11917`) which guards `!block`. `ingest` guards only the outer event (`:9585`), not block-level malformation.
- Reachability: frames come from the daemon's own NDJSON run files (`contextForRun` → `IncrementalNdjson.read()` → `ingestAll`, `:9654`), feeding `contextStats` (`:9664+`). A corrupt/crafted frame line with a null content block crashes that path (proven call chain; how a null block could get into a run file in practice is a hypothesis — requires a malformed/crafted frame).
- Counts are one root manifesting at three entry points (summarize 673/653, accumulator 1745/1759, compactContexts 1604/1607 per seed).

### F2 — Low (BUG): `compactCanonicalRequest` throws on null block that `estimateCanonicalTokens` handles
- Repro (proven): req with messages `[{text 5000 chars}, null]` in the first (pre-cutoff) message, `keepRecent:2, budget:1000` → `estimateCanonicalTokens` returns 1252 fine; `compactCanonicalRequest` throws `Cannot read properties of null (reading 'type')` in the candidate-collection loop (`block.type`, `:11976`).
- Consistency defect: estimator deliberately null-guards blocks (`:11917`), compactor does not. Only reachable when compaction actually runs (`before > target`) and the null block is pre-cutoff; bug-classified throws were 17/19 (+1/+4 mono) because most null-block requests first hit a contract-throw shape or never reach the loop. Reachability: canonical requests are daemon-constructed (`:12194`), so null blocks require an adapter bug — Low.

### F3 — Low (BUG): `cachedTokensFromUsage` returns Infinity for infinite/overflow values
- Repro (proven): `{cached_tokens: Infinity}` → `Infinity`; `{cached_tokens: "1e400"}` → `Infinity` (`Number("1e400")` overflows). Root: `:11291` returns `Number(v)` with only a `> 0` check — no finite clamp, unlike the token-budget paths. Upstream usage JSON can contain `1e400` (parses to Infinity), which would then poison downstream token accounting sums. Counts 666/684 under this generator's Infinity-heavy usage pool.

### F4 — Info-Low (contract-boundary): `compactContextTurns` passes raw budget/token garbage into its outputs
- Proven repros: `compactContextTurns([], 0, {budget:0})` → `usedPct: NaN` (0/0); one turn with `budget:0` → `usedPct: Infinity`; turn with `tokens: NaN` → `total: NaN`. Plane budgets go NaN/negative with garbage `budget`; `history plane enforced` fails exactly when budget/tokens are NaN (comparisons false) — by the loop structure it cannot fail with finite inputs.
- Classification: **not an in-domain bug** — the sole internal caller `contextStats` normalizes budget to ∈ [1000, 1e6] (`:9674-9677`) and passes accumulator turns whose tokens are `estimateTokens` outputs (finite ≥ 0). Hardening opportunity only: normalize budget and finite-guard item tokens inside `compactContextTurns`, mirroring `compactCanonicalRequest:11962`.

### F5 — Info (contract-boundary): `compactCanonicalRequest` does not clamp `threshold`
- `threshold: NaN` → returned `target: NaN` (proven), and `before <= target` is false so all eligible candidates are applied. Callers pass `compactionConfig().threshold` clamped to [0.3, 0.98] (`:11883`, used `:12194`) or the 0.8 default — garbage thresholds are out-of-contract direct calls. Counts 87/69.

### F6 — Info (contract-boundary): budget-monotonicity of `compactContextTurns.total` breaks only with negative item tokens
- One occurrence: seed 1337, iteration 1575 (located by binary search over `--iters` prefixes; first exhibiting prefix = 1576). Mechanism proven by constructed example: turns with tokens `[2000, -1500, 2000]` → budget 889 (history plane 400) total **2000**, budget 1334 (plane 600) total **500** — larger budget, smaller total, because dropping the negative-token turn *increases* the running sum (drop loop `:9543-9546`). By elimination this is the only mechanism (it is the sole budget-dependent path, and the check only counts when both totals are finite): with in-domain tokens ≥ 0 the drop sequence is non-increasing and monotonicity held in every other counted case on both seeds. Accumulator-produced turns always have tokens ≥ 0, so in-domain severity is nil.

## Clean bill (held on every applicable iteration, both seeds)

- **Token arithmetic:** `normalizeMaxContextTokens` range/null contract, `resolveMaxContextTokens` precedence oracle + range, `estimateTokens` exact `ceil(len/4)` oracle — zero failures. Monotonicity of normalize/resolve on positive numerics held.
- **Sanitizers:** `sanitizePlanContext`, `sanitizeBrainContext`, `sanitizeRuntimePlan` never threw on any generated garbage (primitives, arrays, wrong-type fields, huge/NaN numbers, delimiter injection, 70k texts); output shapes/ranges, name-list bounds (trim-then-slice semantics), brain delimiter stripping, and the sanitized→`brainContextPromptBlock` single-delimiter-pair pipeline all held. `brainContextPromptBlock` on direct garbage always returned a string.
- **Canonical compaction core contract** (when not throwing): `before === estimateCanonicalTokens(req)`, `0 <= after <= before`, budget normalized, elided counts sane, message/block counts never dropped, system and latest-`keepRecent` messages untouched, input never mutated, deterministic (double-call deep-equal), and budget-monotonicity (`after` non-decreasing in budget) — zero failures in those invariant names.
- **Summarize/accumulator shape** (when not throwing on null blocks): 512-char cap, `tokens` over full text, `chars >= text.length`, counter oracles (`frames`/`turnIndex`/accepted), monotone turn ids, two-accumulator determinism — zero failures.
- **Classifiers/config:** `compactionConfig` ranges, `contextWindowForModel` oracle equality, `isContextLengthError` oracle equality, `usesMaxCompletionTokens` boolean/defaulting — zero failures.
- **Determinism:** no determinism invariant failed for any target.

## Proposed regression cases for the orchestrator (sprint-33 pattern)

Land as `tests/context-regression.test.mjs` (helpers pattern: `import { daemon } from "./helpers.mjs"`). F1–F3 encode current bugs (write them failing-first, then fix daemon); F4–F6 are hardening decisions — include only if the orchestrator adopts the in-function normalization.

| Case | Assertion (post-fix expectation) | Guards |
|---|---|---|
| R56-1 | `summarizeContextEvent({type:"user",message:{content:[null,{type:"text",text:"hi"}]}})` does not throw; `text==="hi"`, `chars===2` | F1 |
| R56-2 | `new ContextAccumulator().ingest({type:"user",message:{content:[null]}})` does not throw and counters stay consistent (`frames`/`turns` match accepted turns — transactional or skip-and-count, whichever semantics the fix chooses, asserted explicitly) | F1 partial mutation |
| R56-3 | `compactCanonicalRequest` on the F2 repro req does not throw, `after <= before`, block counts preserved | F2 |
| R56-4 | `cachedTokensFromUsage({cached_tokens:Infinity}) === 0`; `cachedTokensFromUsage({cached_tokens:"1e400"}) === 0`; finite values unchanged | F3 |
| R56-5 (hardening) | `compactContextTurns([],0,{budget:0}).usedPct` finite; turn with `tokens:NaN` yields finite `total` | F4 |
| R56-6 (hardening) | `compactCanonicalRequest(req,{threshold:NaN}).target` finite within `[0.3*budget, 0.98*budget]` | F5 |
| R56-7 (characterization) | `compactContextTurns` monotonicity on the F6 negative-token example *documented as out-of-domain* if F4 hardening is declined; or total-monotonic after token finite/≥0 guarding if adopted | F6 |

## Verification

- Incremental: discovery greps → minimal fuzzer (`--iters 100`: 300 checks, 0 failures) read back → expanded. First expanded 100-iteration run exposed 4 fuzzer-oracle bugs, fixed against source and disclosed here (not target tuning): sanitize-name trim ordering (`:4457` trim-then-slice), falsy-protocol defaulting (`:11270`), JSON-clone tail comparison (`:11968`), and a generator meta flag for fallback-branch null messages. Post-fix small run: sanitize-shape 38→0 failures, usesMax 15→0, tail-untouched 4→0, estimate throw 1→contract-classified.
- `node --check` clean. Full runs: seed 42 `checks=196852 failures=6813 contractThrows=10544` exit 1 (1.77 s); seed 1337 `checks=197738 failures=7039 contractThrows=10333` exit 1 (1.76 s).
- `--json` cross-check (seed 42, file-redirect parse): identical counts, 25 logged repros, exit 1. (Piping `--json` through a subprocess pipe truncated on lone-surrogate-heavy output; file redirect parses cleanly — the on-disk JSON is the verified artifact.)
- All minimal repros above were executed directly and observed (throws, `Infinity`/`NaN` shown as JSON `null`, partial accumulator state `frames=1, turns=0`).
- No daemon/source files edited; generators were not tuned to hide any failure class (contract-throws are separately counted and reported, never silently dropped).
