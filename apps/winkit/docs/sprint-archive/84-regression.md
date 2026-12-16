# Sprint 84 — Fuzz V2 + Regression Flips (BUILDER-84)

- Fuzzer v2: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/84-contextfuzz2.mjs` — self-contained copy of sprint-56 (generators/invariants carried over) with the two triaged oracle defects fixed. `sprint/56-contextfuzz.mjs` itself untouched.
- Regression pack: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/84-regression.mjs` — copy of sprint-83 pack with characterization tests flipped to safe-output assertions (Patch A+B+C now live in the daemon). `sprint/83-regression.mjs` untouched.
- Result: **failures = 0 on seeds 42, 1337 (3000 iters each) and holdout seed 777 (3000 iters)**; regression **17/17** in every layout; sensitivity **4/4**.

## Oracle defects fixed (why 56 miscounted post-fix)

### C3 — cached-token oracle replicated the pre-fix passthrough
56's `cachedOracle` encoded the old contract `Number(v) > 0 ? Number(v) : 0`. After the daemon's finite fix (`Number.isFinite(n) && n > 0 ? n : 0`, current `winkit.mjs:11380`), the oracle disagreed with the daemon on exactly the Infinity iterations that previously failed the finite invariant — identical counts (666 seed 42 / 684 seed 1337) proved same-iteration oracle disagreement, not new daemon failures. **V2 fix:** oracle now asserts the finite contract (`const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0`), matching the daemon's corrected semantics including finite-float passthrough (`"12.9" → 12.9`).

### C4 — compact-throw predicate assumed null blocks throw first
56's predicate classified a string-content throw as CONTRACT only when the first string-content message preceded any null-block message (`firstStringIdx < firstNullIdx`), because pre-fix the candidate loop threw on the null block before ever reaching string content. Post-fix, null blocks are *skipped* (`:12059`), so the loop sails past them and throws `content.forEach is not a function` on the later string-content message — which the stale predicate counted as a BUG. Proven at seed 42 iteration 278 (extracted in sprint-83: meta `{stringContent:true, nullBlock:true, nullMessage:false}`, error `content.forEach is not a function`). **V2 fix:** predicate classifies by actual post-fix throwing paths: contract iff (a) estimator-throwing shapes (null tools / non-iterable tools/messages/content — `canonContract`, which also drops `nullMessage` since both functions now skip null messages), or (b) string content inside the pre-cutoff region *this attempt* scans (main attempt uses its `keepRecent`, mono attempt uses keep=8 — separate predicates). Null-block presence is recorded in meta for diagnostics but is no longer a precedence factor.

## Before → after failure tables (per seed, 3000 iters)

| Stage | seed 42 checks / failures / contract | seed 1337 checks / failures / contract |
|---|---|---|
| 56-original (pre-daemon-fix, old oracles) | 196852 / **6813** / 10544 | 197738 / **7039** / 10333 |
| post-fix-56 (daemon Patch A+B+C live, 56 oracles stale) | 219982 / **671** / 9677 | 221098 / **686** / 9441 |
| **v2 (84-contextfuzz2, oracles fixed)** | 219982 / **0** / 9682 | 221098 / **0** / 9443 |
| holdout seed 777 (v2 only) | — | 220968 / **0** / 9519 |

Per-invariant detail for the middle stage (the only stage this campaign changed): seed 42 remaining post-fix-56 failures were `cachedTokensFromUsage: matches precedence oracle` 666 + `compactCanonicalRequest threw` 4 (+ mono 1); seed 1337: oracle 684 + compact threw 2. All other pre-fix classes (null-block throws, F4 finite classes, F5 target, F6 mono) were already 0 at that stage because daemon Patches A+B+C were live — v2's oracle fixes account for the entire 671/686 → 0 delta (contract-throws rise by exactly the reclassified compact throws: +5 seed 42, +2 seed 1337). Oracle-fix smoke (300 iters, before full runs): seed 42 `checks=21900 failures=0`, seed 1337 `checks=22083 failures=0`.

## Flipped regression cases (83 → 84)

| 83 test (characterization) | 84 test (safe-output) | New assertion |
|---|---|---|
| R56-1b user leading null block throws `reading 'type'` | R56-1b tolerated | `text==="\nhi"`, chars 3, tokens 1, `toolResult===false` |
| R56-2b accumulator user null-block throws, partial mutation | R56-2b no partial mutation | ingest returns true; `frames/turns/turnIndex` exactly match a clean user event (1/1/0) |
| R56-3b null MESSAGE throws `reading 'content'` | R56-3b null message skipped | finite `after<=before`, message count 4 preserved, null entry retained |
| R56-5b F4 passthrough (usedPct NaN, total NaN) | R56-5b normalized finite | budget 0 → finite `usedPct===0`, budget > 0; NaN/negative tokens → finite totals |
| R56-7b F6 negative tokens break monotonicity (2000 vs 500) | R56-7b monotonicity holds | same repro pair now `big >= small`, both finite |
| *(unchanged)* R56-3c string content `forEach` throw | R56-3c characterization (contract) | canonical content is block arrays — still throws by design |
| *(unchanged)* R83-3 null tool throws `reading 'name'` | R83-3 characterization (contract) | estimator tools loop remains unguarded — canonical tools are objects |

Sensitivity (`--selftest-buggy`, now **4 fixtures**): old-logic `buggySummarize` (F1, `reading 'text'`), new `buggySummarizeSomeOnly` (F1b — fixed text path + pre-Patch-A `some()` deref, `reading 'type'`), `buggyCompact` (F2, `reading 'type'`), `buggyCached` (F3, `Infinity !== 0`) — **`sensitivity OK: 4/4`**, exit 0. Expected failures in selftest mode are never counted as suite failures.

## Landing instructions

1. **Regression pack:** copy `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/84-regression.mjs` verbatim to `tests/context-regression.test.mjs`, replacing the landed sprint-83 version (its characterization tests intentionally invert against the patched daemon). No import changes needed: `../public/winkit.mjs` resolves identically from `sprint/` and `tests/` (both one level below app root) — verified in a temp tests-layout tree (see Verification). Optionally strip the `--selftest-buggy` branch (and fixtures) at landing; it is inert under `node --test` (flag absent) and documents the pre-fix logic.
2. **Fuzzer v2:** `sprint/84-contextfuzz2.mjs` is self-contained (56 generators copied, oracles fixed, header updated to post-fix contracts). Land it as the succeeding campaign file (e.g. replace/supersede `56-contextfuzz.mjs` at orchestrator discretion — BUILDER-84 did not edit 56 in place, per assignment).
3. Remaining characterization tests (R56-3c string content, R83-3 null tool) encode deliberate contract boundaries of the canonical shapes; flip them only if a future hardening patch guards those paths.

## Verification (real runs)

- `node --check` clean on both new files.
- Fuzz v2 full runs (3000 iters): seed 42 `SUMMARY seed=42 iters=3000 checks=219982 failures=0 contractThrows=9682` exit 0 (~1.96 s); seed 1337 `checks=221098 failures=0 contractThrows=9443` exit 0 (~1.94 s); **holdout seed 777** `checks=220968 failures=0 contractThrows=9519` exit 0 (~2.04 s).
- Regression pack: direct run **17 pass / 0 fail** `duration_ms=13.124`; `node --test sprint/84-regression.mjs` **17/17** `duration_ms=77.95`; temp tests-layout copy (`tests/context-regression.test.mjs` + current `public/` + `shared/`): `node --test` **17/17** `duration_ms=83.25`, direct run **17/17** `duration_ms=13.94`.
- Sensitivity: `node sprint/84-regression.mjs --selftest-buggy` → 4/4 expected-failure detections (`reading 'text'`, `reading 'type'`, `reading 'type'`, `Infinity !== 0`), `sensitivity OK: 4/4`, exit 0.
- Existing suites still green: `node --test tests/compaction.test.mjs tests/contexts-state-daemon.test.mjs` → **14 pass / 0 fail**, `duration_ms=124.06`.
- No daemon/source files edited; `56-contextfuzz.mjs` and `83-regression.mjs` untouched (84 files are new).
