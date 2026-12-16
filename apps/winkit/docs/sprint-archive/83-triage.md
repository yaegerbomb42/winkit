# Sprint 83 — Triage + Regression (BUILDER-83)

- Triage: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/83-triage.mjs` (subprocess wrapper + direct probe battery; exit 0 = all probe expectations matched source reading)
- Regression pack: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/83-regression.mjs` (17 `node:test` cases, directly runnable, `--selftest-buggy` sensitivity mode)
- Post-fix fuzzer re-runs: seed 42 `checks=206766 failures=5196 contractThrows=9915`; seed 1337 `checks=207626 failures=5463 contractThrows=9689` (both exit 1, reproduced by triage and matching the orchestrator's 5196/5463). Pre-fix (sprint-56): 6813/7039 failures.
- No daemon/source files edited. `sprint/56-contextfuzz.mjs` untouched (a temporary enlarged-log copy used once for iteration-278 extraction was deleted; verified absent afterwards).

## Method / adaptations

- `56-contextfuzz.mjs` exports **nothing** (grep `^export ` = no matches — it is a runnable script), so generators cannot be imported. `83-triage.mjs` subprocess-runs 56 with `--json` per seed and clusters `failuresByInvariant` + first-25 log exception shapes, then executes a 23-probe direct battery against the daemon to confirm/refute each residual shape with minimal repros.
- Harn­ess quirk found: 56 ends with `console.log(JSON)` + `process.exit()`, which truncates async **pipe** writes (~55 KB observed; JSON.parse fails). The wrapper redirects subprocess stdout to a temp **file** (synchronous) and parses that. (Same quirk noted in sprint-56's verification.)
- One iteration-level extraction: the first bug-classified `compactCanonicalRequest threw` in seed 42 was located by binary search over `--iters` prefixes (first exhibiting prefix 279 ⇒ iteration index 278), then regenerated via a temporary copy of 56 with `MAX_LOG` raised (copy deleted; repo 56 verified untouched). Its repro meta/error are quoted in C4.
- Daemon file drift: `public/winkit.mjs` gained ~75 lines during this session from concurrent edits (e.g. the `some()` site read at `:9571` during triage is now `:9646`). Line refs below are the final-read current values; patch hunks carry their own context and were generated + verified against a snapshot copy (see Patch proposals).

## Before → after failure counts (per invariant, seed42 / seed1337)

| Cluster (invariant) | Pre-fix (56) | Post-fix (83 rerun) | Verdict |
|---|---|---|---|
| `summarizeContextEvent threw` | 673 / 653 | 337 / 326 | **BUG residual** (C1) |
| `ContextAccumulator.ingestAll threw` | 1745 / 1759 | 1131 / 1152 | **BUG residual** (C1) |
| `compactContexts threw` | 1604 / 1607 | 1037 / 1055 | **BUG residual** (C1) |
| `cachedTokensFromUsage: finite >= 0` | 666 / 684 | 0 / 0 | F3 **fixed in daemon**; failures moved to oracle row below |
| `cachedTokensFromUsage: matches precedence oracle` | 0 / 0 | 666 / 684 | **ORACLE-DEFECT in 56** (C3) — identical counts = same iterations |
| `compactCanonical: target finite` (F5) | 87 / 69 | 0 / 0 | **FIXED** (C6) |
| `compactCanonicalRequest threw` (+mono) | 17(+1) / 19(+4) | 4(+1) / 2(+0) | **ORACLE-DEFECT in 56** over a contract throw (C4) |
| `compactTurns: budget echoed finite` | 254 / 262 | 254 / 262 | **HARDENING-ONLY** (C5, F4 unchanged) |
| `compactTurns: usedPct finite` | 506 / 557 | 506 / 557 | HARDENING-ONLY (F4) |
| `compactTurns: plane budgets/tokens finite` | 503 / 557 | 503 / 557 | HARDENING-ONLY (F4) |
| `compactTurns: total finite` | 373 / 434 | 373 / 434 | HARDENING-ONLY (F4) |
| `compactTurns: history plane enforced` | 384 / 433 | 384 / 433 | HARDENING-ONLY (F4, NaN-coincident) |
| `compactTurns: larger budget => total non-decreasing` (F6) | 0 / 1 | 0 / 1 | HARDENING-ONLY (C5) |
| Totals | 196852 checks / 6813 fail / 10544 contract | 206766 / 5196 / 9915 | — |
| Totals | 197738 / 7039 / 10333 | 207626 / 5463 / 9689 | — |

## Clusters

### C1 — BUG (residual F1): third null-block deref missed by the fix pass — `summarizeContextEvent:9646`
`ev.message.content.some((b) => b.type === "tool_result")` still dereferences null/undefined blocks. The orchestrator's guards in `eventText` (current `:9560`, guard in map) and `countImages` (`:9571`) hold — proven by probes P2/P5 (assistant null-block events now succeed: short-circuit `ev.type === "user"` never reaches `some`, and the accumulator records the turn) — but for **user** events any null block reached by `some` throws `reading 'type'` (position-dependent: P3 `[tool_result, null]` passes because `some` stops at the first match). Accumulator partial mutation persists for user events (P4: `frames=1, turns=0` after the throw; `turnIndex` likewise pre-incremented for assistant events at ingest, though assistant events no longer throw). Minimal repros (executed): P1 user `[null]` throws; P4 accumulator user `[null]` throws with `frames=1`; P6 `compactContexts` propagates. Patch A below.

### C2 — BUG (newly exposed): `compactCanonicalRequest` candidate loop crashes on null *messages*
`estimateCanonicalTokens` now skips null/non-object messages (`:12010`), so it no longer throws first; the compactor's candidate loop then reads `messages[i].content` unguarded (current `:12057`) and throws `reading 'content'` for a pre-cutoff null message (P9, executed). In 56's accounting this path hides inside the contract-throw bucket (nullMessage meta), so it does not appear in the failure counts above — triage surfaced it by direct probe. Null *blocks* are correctly skipped (`:12059`, P8/P22 pass). Patch B below (mirror the estimator's guard). Severity Low: canonical messages are daemon-built (`:12194`-era call sites), null entries require an upstream adapter bug; the inconsistency with the estimator's deliberate tolerance is the defect.

### C3 — ORACLE-DEFECT (56): cached-tokens precedence oracle replicates pre-fix logic
56's oracle (`Number(v) > 0 ? Number(v) : 0`) now disagrees with the fixed daemon (`Number.isFinite(n) && n > 0 ? n : 0`, current `:11370`) on exactly the 666/684 Infinity iterations that previously failed the finite invariant. Daemon behavior is the new contract (finite passthrough otherwise, including float `12.9` — P7a/P7b). No daemon patch; the corrected oracle is encoded in regression R56-4. 56 itself was not edited (per assignment); orchestrator may update its oracle when next touching it.

### C4 — ORACLE-DEFECT (56) over a CONTRACT-THROW: counted `compactCanonicalRequest threw` (4/2)
First occurrence extracted (seed 42, iteration 278): meta `{stringContent:true, nullBlock:true, nullMessage:false, …}`, error `TypeError: content.forEach is not a function`. Mechanism (proven for this iteration): a pre-cutoff message with **string** content reaches the candidate loop, whose post-fix null-block skip (`:12059`) now correctly passes the earlier null blocks that 56's first-index precedence predicate assumed would throw first — so the predicate (`firstStringIdx < firstNullIdx` ⇒ contract) misclassifies the string-content throw as a bug. The underlying throw is **contract** (canonical content is block arrays by construction; string content is not a canonical shape — P10). No daemon patch proposed for string content (tolerating it would diverge from the estimator, which counts string-content chars as 0 tokens); the fix is in 56's predicate (recompute precedence with null blocks as non-throwing), left to the orchestrator since 56 was not to be edited. Attribution for the remaining 3 seed-42 / 2 seed-1337 counted throws is by identical predicate mechanism (labeled inference; only iteration 278 was input-extracted).

### C5 — HARDENING-ONLY (F4 + F6 re-verdict: **still present, unchanged counts**)
`compactContextTurns` (current `:9587`) still echoes raw `budget` and passes through raw numeric `item.tokens`: P15 `budget:0` → `usedPct: NaN`; P16 `tokens:NaN` → `total: NaN`; P17 negative-token monotonicity example still totals 2000@889 vs 500@1334. In-domain control P18 (normalized budget ≥ 1000, finite tokens ≥ 0) is exact/finite. Classification stands: sole internal caller `contextStats` normalizes budget and passes accumulator turns, so this is hardening, not an in-domain bug. Optional Patch C below fixes all three manifestations (verified on patched copy: `usedPct0=0`, NaN-token total finite, mono 2000→2000, in-domain total unchanged 1610).

### C6 — FIXED (F5 re-verdict): threshold clamp verified
`thr` (current `:12045`) clamps finite thresholds to [0,1] and defaults non-finite to 0.8: P11 `NaN → target 160000` (budget 200k), P12 `2 → 200000`, `-1 → 0`. `target finite` failures: 87/69 → **0/0**. Note the clamp range is [0,1], wider than `compactionConfig`'s [0.3,0.98] — acceptable (caller contract), documented.

Contract-throws remaining (~9.9k/seed) are the predeclared by-design shapes (null tools/messages in the estimator where unguarded, non-iterable tools/messages/content, null turn items/opts in `compactContextTurns`, non-iterable events, exotic `{toString:undefined}` coercion, `summarizeContextEvent(null)` at P21 — caller-guarded). `estimateCanonicalTokens` contract count fell 2016→1793 (seed 42) because null messages now succeed there (and surface in C2's loop instead).

## Patch proposals (mechanically generated, temp-tree verified, NOT applied)

Generated by exact-string replacement on a snapshot copy + `difflib.unified_diff`; verified in a fresh temp tree mirroring `apps/winkit/{public,shared}`: `git apply --check` clean, applied, `node --check` clean, probes executed against the patched copy. **Not applied to the real daemon.** Because the daemon file is actively drifting under concurrent edits, re-run `git apply --check` against current source before applying; if context shifted, regenerate from the two one-line replacements (strings asserted unique at generation time).

### Patch A+B — confirmed bugs (C1 residual + C2)
```diff
--- a/public/winkit.mjs
+++ b/public/winkit.mjs
@@ -9643,7 +9643,7 @@
     tokens: estimateTokens(full),
     chars: full.length,
     images: countImages(ev),
-    toolResult: ev.type === "user" && Array.isArray(ev.message && ev.message.content) && ev.message.content.some((b) => b.type === "tool_result"),
+    toolResult: ev.type === "user" && Array.isArray(ev.message && ev.message.content) && ev.message.content.some((b) => b && typeof b === "object" && b.type === "tool_result"),
   };
 }
 
@@ -12054,6 +12054,7 @@
   // Candidate elisions in priority order (class, then oldest first), each with its token saving.
   const candidates = [];
   for (let i = 0; i < cutoff; i++) {
+    if (!messages[i] || typeof messages[i] !== "object") continue;
     const content = messages[i].content || [];
     content.forEach((block, j) => {
       if (!block || typeof block !== "object") return;
```
Verified on patched copy: `patched-AB probes OK: {"text":"\nhi","tokens":1,"chars":3,"images":0,"toolResult":false} after/before 180 1252` (summarize user+null now safe; compact null-message req compacts with `after<=before`).

### Patch C — optional hardening (C5/F4+F6)
```diff
--- a/public/winkit.mjs
+++ b/public/winkit.mjs
@@ -9585,7 +9585,8 @@
  * the visual ring keeps the latest 3 images and archives the rest.
  */
 export function compactContextTurns(turns, lastTurn, { budget = 200000, system = "", ltm = "", stm = null, keepImages = 3, maskAfterTurns = 4 } = {}) {
-  const planes = Object.fromEntries(CONTEXT_PLANES.map((p) => [p.id, { ...p, budget: Math.floor(budget * p.share), tokens: 0 }]));
+  const budgetN = Number.isFinite(Number(budget)) && Number(budget) > 0 ? Number(budget) : 200000;
+  const planes = Object.fromEntries(CONTEXT_PLANES.map((p) => [p.id, { ...p, budget: Math.floor(budgetN * p.share), tokens: 0 }]));
   planes.system.tokens = estimateTokens(system);
   planes.ltm.tokens = estimateTokens(ltm);
   planes.stm.tokens = stm ? estimateTokens(JSON.stringify(stm)) : 0;
@@ -9599,13 +9600,13 @@
     const { turn, images: imgs, toolResult: isToolResult } = item;
     const age = lastTurn - turn;
     const chars = typeof item.chars === "number" ? item.chars : (item.text || "").length;
-    let tokens = typeof item.tokens === "number" ? item.tokens : estimateTokens(item.text || "");
+    let tokens = typeof item.tokens === "number" && Number.isFinite(item.tokens) && item.tokens >= 0 ? item.tokens : estimateTokens(item.text || "");
     let text = item.text || "";
     let kept = 0;
     for (let k = 0; k < imgs; k++) {
       if (imagesSeen < keepImages) { imagesSeen++; kept++; } else archivedImages++;
     }
-    if (isToolResult && age > maskAfterTurns && chars > 160) {
+    if (isToolResult && age > maskAfterTurns && chars > 160 && typeof text === "string") {
       text = "[tool output masked: " + text.replace(/\s+/g, " ").slice(0, 120) + "…]";
       tokens = estimateTokens(text);
       masked++;
@@ -9622,9 +9623,9 @@
   }
   const total = CONTEXT_PLANES.reduce((s, p) => s + planes[p.id].tokens, 0);
   return {
-    budget,
+    budget: budgetN,
     total,
-    usedPct: Math.round((total / budget) * 1000) / 10,
+    usedPct: Math.round((total / budgetN) * 1000) / 10,
     planes: CONTEXT_PLANES.map((p) => ({ id: p.id, label: p.label, budget: planes[p.id].budget, tokens: planes[p.id].tokens, pct: Math.round((planes[p.id].tokens / Math.max(1, planes[p.id].budget)) * 1000) / 10 })),
     masked,
     dropped,
```
*(Diff generated mechanically (`difflib.unified_diff`) against the generation snapshot and verified byte-exact by `git apply` in the temp tree; if the daemon file has drifted since, regenerate from the asserted-unique replacement strings before applying.)*
Verified on patched copy: `patched-C probes OK: usedPct0= 0 naNTokensTotal= 1 mono= 2000 -> 2000` and in-domain exactness retained (total 1610 at budget 1000 asserted in the probe).

**Predicted post-patch 56 counts** (labeled prediction): with A+B applied and 56's two oracle defects fixed (cached oracle → finite version; compact predicate → null-blocks-non-throwing), remaining failures = C5/F4 classes only: seed 42 ≈ 2020, seed 1337 ≈ 2243 + mono 1 (if Patch C also applied: ≈ 0).

## Regression pack (`83-regression.mjs`, 17 tests)

- **R56-1/1b, R56-2/2b, R83-4:** guarded summarize/accumulator paths pass (assistant null-block, user tool_result-first); user-leading-null characterization tests assert today's `reading 'type'` throw + partial `frames` mutation — flip to safe-output assertions when Patch A lands.
- **R56-3/3b/3c, R83-2/3:** null/undefined block skip passes; null-message and string-content throws characterized (Patch B target / contract); estimator null-message skip and null-tool contract characterized.
- **R56-4:** cached finite contract incl. updated precedence semantics (`Infinity→0`, `"1e400"→0`, `"12.9"→12.9`, precedence chain).
- **R56-5/5b, R56-7/7b:** in-domain exactness/monotonicity pass today; F4/F6 manifestations characterized (flip if Patch C lands).
- **R56-6:** threshold clamp (NaN→160000@200k, 2→cap, −1→0, 0.5→half) — passes post-fix.
- **R83-1:** `sessionFacts`/`buildSessionStateSummary` null tolerance (orchestrator guards).
- Sensitivity (`--selftest-buggy`): old-logic fixtures for F1/F2/F3 all correctly detected — `sensitivity OK: 3/3` (`reading 'text'`, `reading 'type'`, `Infinity !== 0`).

## Verification (real runs)

- `node --check` clean on all three new files' predecessors (`83-triage.mjs`, `83-regression.mjs`); 56 untouched (`MAX_LOG` still 25 in repo copy; temp extraction copy deleted).
- Triage: both seeds via subprocess file-redirect — seed 42 `checks=206766 failures=5196 contractThrows=9915`, seed 1337 `checks=207626 failures=5463 contractThrows=9689`, subprocess exit 1 each (expected: findings remain), triage exit 0 with **23/23 probes MATCH**.
- Regression: direct run **17 pass / 0 fail**, `duration_ms=12.42` (wall 0.07 s); `node --test` 17/17 (`duration_ms=74.25`); `--selftest-buggy` **sensitivity OK 3/3**, exit 0.
- Patches: `git apply --check` + apply + `node --check` + executed probes on the patched temp copy (outputs quoted above). Stronger re-verification: the two diff blocks *as printed in this report* were extracted from this file, applied in order to a fresh copy of the then-current daemon (`md-patches apply+check OK`), and re-probed (`patched summarize: {"text":"\nhi",…}`, `patched compact null-message after/before: 180 1252`, `patched turns budget0 usedPct: 0`). Real daemon not modified.
