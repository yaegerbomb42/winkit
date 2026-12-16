# Sprint 43 — Export Census (BUILDER-43)

- Census: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/43-census.mjs` (pure Node builtins, import-only, **static classification — no exported function is ever called**)
- Target: `/Users/yaeger/Desktop/winkit/apps/winkit/public/winkit.mjs` via `import * as daemon from "../public/winkit.mjs"`
- Run: `node sprint/43-census.mjs` (ranked tables) or `node sprint/43-census.mjs --json` (full machine-readable census). Deterministic: sorted names/files, no timestamps.

## Method (as assigned; heuristics labeled)

- Universe = `Object.keys(daemon)` from the module namespace import. Kind = `class` if `Function.prototype.toString` starts with `class`, else `function` for `typeof === "function"`, else `const-value`. Arity = `Function.length` for functions/classes. `ctorName` = the class's own name for classes (their `.constructor` is the `Function` metaclass), otherwise literal `value.constructor.name` (so `AsyncFunction` is distinguishable).
- External reference corpora under the app root: `tests/*.test.mjs` (72 files), `src/**/*.ts(x)` (174), `scripts/*.mjs` (12). Whole-identifier regex match per export (identifier boundaries, so `daemon.<name>` / `d.<name>` member refs count, while a bare namespace import does not exercise everything). In tests ⇒ **exercised**; else in src/scripts ⇒ **used** (usedOnly); else **orphan**. Occurrence counts + referencing files are recorded per export in `--json`.
- `internalRefs` (evidence heuristic): whole-word occurrences inside `public/winkit.mjs` minus 1 (the export declaration). Externally-orphan ≠ unused: most orphans are heavily used inside the daemon itself.
- Impure markers (**heuristic**, per item in JSON/tables): source slice contains `fs.` / `fetch(` / `http(s)` word / `spawn(Sync)?(` / `exec(File|Sync)?(` / `process.env` / `Date.now(` / `Math.random(`. Shallow check only — transitive calls through helpers (e.g. `readJsonFile`, `vaultGet`) are invisible to it.
- `nameScore` (**heuristic**): camelCase words matched once per concept — compute/clamp/ceiling/parse/validate (5), plan/derive/format/hash/classify/summarize/normalize/sanitize/escape (4), encode/decode/resolve/estimate/score/slug/budget/convert (3), match/token (2).

## Totals reconciled

| Measure | Count |
|---|---|
| Exports (`Object.keys(daemon).length`) | **407** |
| by `typeof`: function / object / number / string | 342 / 26 / 29 / 10 |
| by kind: function / class / const-value | 324 / 18 / 65 (= 342 functions+classes; 65 = 26+29+10 const-values) |
| Exercised (referenced in `tests/*.test.mjs`) | **292** |
| Used-only (src/scripts, not tests) | **23** |
| Orphans (neither) | **92** — reconciles: 292 + 23 + 92 = 407 |
| Used in src/scripts (any) / in both tests+src | 80 / 57 |
| Pure candidates, Table 2 (usedOnly ∧ function/class ∧ ∅ impure markers ∧ nameScore>0) | **4** (see verification caveat below) |
| Orphan pure candidates (same test on orphans) | 2 (`summarizeContextEvent`, `workspaceContextBudget`) |

Orphans by kind: 52 functions, 39 const-values, 1 class (`ContextAccumulator`).

> **Source-drift note:** the first census runs in this session counted 406 exports. During the session an external edit added one export to `winkit.mjs` — `journalTailInfo` (defined `:10471`, internal call `:5040`; not made by BUILDER-43). All counts in this report were regenerated from a final rerun against the current 407-export surface; exercised/usedOnly counts are unchanged, and the delta is exactly +1 function, +1 orphan (tier 1).

**Method caveat, verified manually:** whole-word matching cannot tell a daemon import from a same-name local definition. Of the 4 algorithmic pure candidates, three are same-name TypeScript locals, not daemon calls — `summarizeSculptProgress` is defined locally at `src/lib/sculptor.ts:118` (daemon copy at `winkit.mjs:7314`, internalRefs 0), `usesMaxCompletionTokens` locally at `src/lib/providers/adapters.ts:182` (daemon `:11189`), and `cachedTokensFromUsage` locally at `adapters.ts:204` (daemon `:11208`). Only `resolveProfileUpstream` is a verified daemon member call among them (`scripts/probe-profiles.mjs:14`, `d.resolveProfileUpstream(id)`). So: algorithmic pureCandidates = 4; manually verified genuine daemon used-but-untested pure candidates = **1**. Exercised counts carry the same theoretical collision risk, mitigated in practice because tests overwhelmingly reference via `daemon.<name>`. Treat all counts as whole-word *reference* counts per the assigned method, and import-aware disambiguation as the obvious census v2.

## Table 2 — used-but-untested pure candidates (ranked by nameScore)

| # | Name | Score | Kind/arity | Internal | Evidence | Verified? |
|---|---|---|---|---|---|---|
| 1 | `summarizeSculptProgress` | 4 | function/0 | 0 | `src/lib/sculptor.ts` | **No — same-name local** (`sculptor.ts:118`); daemon copy (`:7314`) has 0 internal refs |
| 2 | `resolveProfileUpstream` | 3 | function/1 | 3 | `scripts/probe-profiles.mjs` | **Yes** — `d.resolveProfileUpstream(id)` at `:14`; shallow-pure only (reads profiles/vault via helpers, `winkit.mjs:10590`) |
| 3 | `cachedTokensFromUsage` | 2 | function/1 | 3 | `src/lib/providers/adapters.ts` | **No — same-name local** (`adapters.ts:204`); daemon copy at `:11208` |
| 4 | `usesMaxCompletionTokens` | 2 | function/2 | 1 | `src/lib/providers/adapters.ts` | **No — same-name local** (`adapters.ts:182`); daemon copy at `:11189` |

All 23 usedOnly exports (for reconciliation): `AUTONOMOUS_DEFAULTS, CONTEXT_PLANES, LOCAL_PAIR_FILE, MAX_MAX_CONTEXT_TOKENS, MIN_MAX_CONTEXT_TOKENS, ROUTING_STRATEGIES, SCULPT_DEPTHS, TRIVIAL_RFC_RE, WORKSPACE_ID_RE, bareModelId, cachedTokensFromUsage⚠, cancelQueuedRun, hardenCanonicalRequest, isClaudeModelAlias, readVault, reasoningText, resolveProfileUpstream, summarizeSculptProgress⚠, supportsSamplingParams, tierForClaudeAlias, upstreamErrorMessage, usesMaxCompletionTokens⚠, writeVault` (⚠ = verified same-name local above; other src hits may likewise be TS-side ports/declarations — per-export import-statement inspection is census v2 work).

## Top 15 fuzz-target candidates

Queue construction (transparent): Tier A = verified used-but-untested pure (1); Tier B = orphan pure candidates (2) — fuzz before any unexport/delete decision; Tier C = exercised pure boundary-rich functions (nameScore ≥ 5, no impure markers, ranked by score then thinnest test presence — a whole-word test hit proves reference, not depth). Runners-up just outside: `validateRequest` (score 5, 16 test refs; already probed in sprint-12), `parseListeningPorts` (5, 8 refs), `validatePreviewTarget` (5, 7 refs).

| # | Candidate | Why it is bug-prone (one line) |
|---|---|---|
| A1 | `resolveProfileUpstream` | Owner/profile fallback chain plus defaulting (`protocol`, `authScheme`, trailing-slash `baseUrl` strip) — unknown ids/owners and missing fields are the boundary; note transitive file/vault reads need a temp-home fixture |
| B2 | `summarizeContextEvent` | Malformed event shapes (null/non-object `ev`, missing `message.content`) and the 512-char truncation boundary (surrogate pairs) at `winkit.mjs:9533` |
| B3 | `workspaceContextBudget` | Stored → runtime-plan → default precedence chain over `normalizeMaxContextTokens`/`resolveMaxContextTokens`; shallow-pure caveat (`readJsonFile` transitive) |
| C4 | `clampCompute` (score 10) | Dual safe/unsafe ceilings × sidecar reserve × hostile request values; sprint-19/33 covered the core — extension campaign should probe interaction corners (unsafe+sidecar+stringy caps together) |
| C5 | `computeCeilings` (10) | Post-fix `capNum` sanitization boundary: every caps field × truthy-string/NaN/negative/huge values, safe ≤ max monotonicity |
| C6 | `sanitizePlanContext` (8, 1 test ref) | Thin coverage for a nested-plan sanitizer — wrong-type/missing nested fields are the classic crash/shape-leak boundary |
| C7 | `sanitizeRuntimePlan` (8) | Runtime-plan sanitization/defaulting over partially-specified plan objects |
| C8 | `normalizeMaxContextTokens` (6, 2 refs) | Single-function budget normalization: NaN/negative/huge/stringy token counts must stay finite and clamped |
| C9 | `validatePluginManifest` (5, 1 ref) | Manifest validation over missing/wrong-type/extra fields — thinnest test presence in the score-5 tier |
| C10 | `estimateCanonicalTokens` (5, 2 refs) | Token estimation over empty/huge/unicode inputs; determinism + finiteness invariants |
| C11 | `isValidWorkspaceId` (5, 3 refs) | Security gate regex: length bounds (2..48), leading-char and charset edges feed path-traversal safety |
| C12 | `parseUnifiedDiff` (5, 3 refs) | Diff parser over malformed hunk headers/truncated hunks/huge inputs — no-throw + shape invariants |
| C13 | `resolveMaxContextTokens` (5, 4 refs) | Source-precedence resolution for token budgets (distinct entry point from C8's normalization) |
| C14 | `parseCookies` (5, 5 refs) | Cookie parser over malformed percent-encoding, duplicates, `;`/`=` edge placement (sprint-12 verified no crash on basics) |
| C15 | `estimateTokens` (5, 6 refs, 25 internal refs) | Core estimator underpinning context budgets everywhere — empty/huge/unicode string arithmetic boundaries propagate widely |

## Orphans (92) — verify before delete

Tiered by `internalRefs` (whole-word occurrences inside `public/winkit.mjs` minus the declaration). **External-orphan ≠ dead**: tier ≥ 1 names are referenced inside the daemon, so the correct action is almost always *keep* (consider unexporting constants), never delete blindly.

- **Tier 0 — delete candidates (2), the only ones recommended for deletion review:** `sculptIsContinuous`, `splitConnectorArgs`. Evidence: whole-repo grep (including docs, this tree) finds each name exactly once — its definition (`winkit.mjs:6907` and `:4120` respectively); zero internal references, zero test/src/script references. Recommendation: *delete after orchestrator confirms no out-of-repo consumers; at minimum unexport.* (`splitConnectorArgs` also carries an `exec` impure marker — dead code that shells arg-splitting is worth removing on hygiene grounds alone.)
- **Tier 1 — keep (39):** `actionSignature, brainContextPromptBlock, buildArchitectPrompt, BUILTIN_SKILLS, collectVisualAttachments, compactDecisions, CONNECTOR_ENV_ALLOWLIST, FILE_LIST_MAX, FILE_MAX_DEPTH, FILE_SCAN_MAX, hostResources, isLoopbackAddress, JIT_CORE_MCP, journalTailInfo, LATENT_JSON_SHAPE, listDaemonProfiles, loopNudgeText, poolContainerName, PREVIEW_INFRA_PORTS, PREVIEW_TICKET_TTL_MS, renderGraveyardEntry, renderRfcBlock, renderSculptState, renderTelemetryBlock, resolveWorkspace, RUN_RETENTION_MS, RUN_STALE_MS, SCHEDULER_QUEUE_KEEP_MS, schedulerBoot, schedulerTick, SCOREBOARD_JSON_SHAPE, serviceForConnectorId, startDaemon, summarizeContextEvent, TEXT_ONLY_VISION_GUIDANCE, validateCustomMcp, workspaceContextBudget, workspaceDiskUsage, worstMetric`. Spot-verified internal/docs evidence: `startDaemon` is called by the `IS_MAIN` entry (`winkit.mjs:13663`) and documented in sprint-01/28 notes; `summarizeContextEvent` is called by `ContextAccumulator` (`:9547`); `workspaceContextBudget` called at `:12093`; the mid-session addition `journalTailInfo` (defined `:10471`) is called at `:5040`.
- **Tier 2 — keep (25):** `AUCTION_LENSES, autonomousActiveFor, autonomousStateComplete, COMPACT_DEFAULT_THRESHOLD, compactTaste, CONTEXT_MAX_TURNS, CONTEXT_TEXT_KEEP, contextStats, COSMETIC_BAN, createArgs, defaultRubricLevels, detectWsl, directorySizeBytes, FILE_DOWNLOAD_MAX_BYTES, FILE_SKIP_DIRS, imagePlaceholderText, OOM_SCORE_ADJ, PIDS_LIMIT, RING_CAPACITY, safeProviderBaseUrl, SCHEDULE_MAX_INTERVAL_MIN, SCHEDULER_VERSION, splitArgs, VERIFY_MAX_REPAIRS, VISION_EXT`. (`detectWsl` internal calls at `:1745`, `:2026`.)
- **Tier 3 — keep (12):** `autonomousStatus, COMPACT_DEFAULT_KEEP_RECENT, compactContextTurns, ContextAccumulator, hammingHex, progressLine, SCHEDULE_MIN_INTERVAL_MIN, SCHEDULER_TICK_MS, slimRingPayload, vaultMasterKey, verifyConfigFor, verifyStatus`.
- **Tier 4 — keep (5):** `appendDeadEnd, loadRunMeta, PREVIEW_KNOWN_PORTS, SCHEDULE_PROMPT_MAX, vaultSet`.
- **Tier 5 — keep (2):** `detectDockerProvider, pumpWorkspaceQueue`.
- **Tier 6 — keep (1):** `vaultDelete`.
- **Tier 7 — keep (2):** `HITL_STALE_MS, RUNS_DIR`.
- **Tier 8 — keep (1):** `SERVICE_CONNECTORS`.
- **Tier 13 — keep (1):** `DEFAULT_MAX_CONTEXT_TOKENS`.
- **Tier 26 — keep (2):** `GRADIENT_FILES, SCULPT_FILES` (e.g. `GRADIENT_FILES` is referenced throughout the gradient engine, `winkit.mjs:5976+`).

For tier ≥ 1 **const-values**, the proportionate action if minimizing surface is *unexporting* (drop `export`, keep the binding), not deletion — several are load-bearing internal constants (`GRADIENT_FILES`, `SCULPT_FILES`, `RUNS_DIR`, `SERVICE_CONNECTORS`). That remains an orchestrator call; this census only supplies the reference evidence.

## Proposed next 3 fuzz campaigns (ready to paste)

### Assignment N1 — Context-token arithmetic pack
> You are FUZZER-NN for WINKIT in `/Users/yaeger/Desktop/winkit/apps/winkit`. Build `sprint/NN-fuzz.mjs` (seeded mulberry32, `--seed`/`--iters`/`--json`, import-only from `../public/winkit.mjs`, incremental minimal-first) fuzzing: `normalizeMaxContextTokens`, `resolveMaxContextTokens`, `estimateTokens`, `estimateCanonicalTokens`, `summarizeContextEvent`, and `ContextAccumulator` sequences. Generators: token counts (NaN/negative/0/huge/stringy), runtime-plan shapes (missing/null/partial), event shapes (null, non-object, missing `message.content`, non-array content, huge strings incl. surrogate pairs, tool_result blocks). Invariants: budgets always finite and within documented min/max clamp; `summarizeContextEvent().text.length <= 512` with `tokens` computed over the *full* text and `chars === full.length`; accumulator turn/frame counters monotone and bounded by `CONTEXT_MAX_TURNS`; never throws. Report violations with seed+iteration repro JSON; do not tune generators to hide failures. Write `sprint/NN-fuzz.md`, run default + second seed, quote counts.

### Assignment N2 — Parser/sanitizer pack
> You are FUZZER-NN for WINKIT in `/Users/yaeger/Desktop/winkit/apps/winkit`. Build `sprint/NN-fuzz.mjs` (seeded, `--seed`/`--iters`/`--json`, import-only, incremental minimal-first) fuzzing: `parseCookies`, `parseUnifiedDiff`, `parseListeningPorts`, `sanitizePlanContext`, `sanitizeRuntimePlan`, `validatePluginManifest`, `isValidWorkspaceId`. Generators: hostile strings (unicode, lone surrogates, control chars, 100k-char inputs, malformed percent-encoding, duplicate cookie keys, truncated/corrupt diff hunks, port strings with ranges/leading zeros/junk), nested plan/manifest objects (missing/wrong-type/extra fields, null prototypes-ish shapes via JSON values). Invariants: never throws on string/object inputs in documented domain; outputs keep documented shape/types; workspace-id accepts iff regex-equivalent on generated cases; sanitizers are idempotent where the source/tests imply a normal form (verify, don't assume — report counterexamples); boolean validators agree with a simple independent oracle you write from the documented rule. Write `sprint/NN-fuzz.md` with held/broken invariants and minimal repros; run two seeds and quote counts.

### Assignment N3 — Ceilings extension + profile-upstream decision table
> You are FUZZER-NN for WINKIT in `/Users/yaeger/Desktop/winkit/apps/winkit`. Build `sprint/NN-fuzz.mjs` (seeded, import-only, incremental minimal-first) with two parts. (1) Extend sprint-19's clamp fuzzing: every caps field × {truthy non-numeric strings, numeric strings, NaN, ±Infinity, negatives, 0, huge} × `allowUnsafeLimits` × `sidecarMemReserveGb` extremes; invariants: all ceilings/applied finite, safe ≤ max for cpus and mem, applied within the selected ceiling, `swapGb <= memGb`, shm bounds — the R2 regression class must stay dead for *each field*, not just `hostCores`. (2) Decision-table fuzz for `resolveProfileUpstream` (`winkit.mjs:10590`): seed a temp `WINKIT_HOME` profiles/vault fixture (following `tests/helpers.mjs` isolation), generate profile sets (unknown ids, owner/active fallbacks, missing `protocol`/`authScheme`/`baseUrl`/`model`, trailing-slash base URLs) and assert the documented fallback order and defaults from the source comment; flag the transitive-io coupling explicitly if a case cannot run hermetically. Write `sprint/NN-fuzz.md`; run two seeds; quote counts; never call exported functions with blind zero-arg probes outside a temp-home sandbox.

## Verification (real runs)

- `node --check sprint/43-census.mjs` — clean. Human run: exit 0 in ~0.49 s, output ends `TABLE 3 - exercised count: 292 of 407 …`.
- Summary line verbatim (final rerun against the current 407-export source; see drift note above): `SUMMARY exports=407 byKind={"function":324,"class":18,"const-value":65} exercised=292 usedOnly=23 usedAny=80 both=57 orphans=92 pureCandidates=4 orphanPureCandidates=2 reconciles=true`
- `--json` parse check: exit 0; parsed via `python3 json.load` — 407 export entries, `pureCandidates` 4, `orphanPureCandidates` = [`summarizeContextEvent`, `workspaceContextBudget`], summary counts identical to the human run. Diffing the pre-drift (406) and post-drift (407) JSON snapshots shows exactly one added export, `journalTailInfo`, and no removals.
- Tier-0 orphan whole-repo greps (incl. docs) return only their `winkit.mjs` definitions (`:6907`, `:4120`).
- No source outside `sprint/43-*` was edited; no exported function was called (static classification only).
