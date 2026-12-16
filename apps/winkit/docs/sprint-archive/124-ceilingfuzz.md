# Sprint 124 — Ceilings Fuzz (BUILDER-124, Census Campaign #3)

- Fuzzer: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/124-ceilingfuzz.mjs` (seeded mulberry32, `--seed/--iters/--json`, import-only; seeds a temp `WINKIT_HOME` fixture before importing the daemon because `HOME` is captured at module import)
- Regression pack: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/124-regression.mjs` (7 `node:test` cases; **6 pass / 1 fail on the current daemon — the failure is exactly the confirmed bug R124-1, failing-first by design**; 7/7 on a patched temp copy)
- Build was incremental: catalog reads first → minimal fuzzer (100 iters, 400 checks, 0 failures) run + read back → full campaign. One oracle refinement during smoke is disclosed under Findings (O7).

## Catalog (contracts read from current source + call sites)

| Target | Line | Contract |
|---|---|---|
| `hostCpuReserve(cores)` | 608 | `<=4 → 1`, `<16 → 2`, else `max(2, floor(cores*0.15))` |
| `computeCeilings(caps, req)` | 618 | `capNum` finite-coercion per field (hostCores fallback 1, engineNcpu fallback hostCores, hostMemGb fallback 1, engineMemGb fallback hostMemGb min 0.5); `safeCpus = max(1, min(host-reserve, engine))`, `safeMem = max(2, floor(min(host-ram-sidecar, engine-overhead)*2)/2)`, max variants analog; caps object required (null derefs) |
| `shmForMem(memGb, requested)` | 638 | auto `clamp(mem*0.25, min(512,half), 2048)`; valid requested clamped `[min(64,half) .. min(4096,half)]`, `half = floor(mem*512)` |
| `clampCompute(req, caps)` | 646 | dual ceilings: safe unless `allowUnsafeLimits === true` → max; cpus rounded half-steps then clamped `[min(1,ceil)..ceil]`, mem `[min(2,ceil)..ceil]`, swap `min(swap, mem)` then zeroed if `swapLimit === false`; notes pushed exactly when a value actually clamps (or swap disables / shm changes) |
| `planGpu(hw, req)` | 746 | backend ∈ {cpu, metal-sidecar, wsl-nvidia, wsl-d3d12, nvidia, dri, error}; off/cpu → cpu empty env; darwin sidecar-or-error (strict) / cpu+LIBGL; wsl nvidia/dxg; linux nvidia (device-filtered `--gpus`) / dri (+kfd, renderGids); strict miss (non-auto) → `error`, auto miss → cpu+LIBGL |
| `fallbackToCpu(gpu, reason)` | 792 | always `{gpu:{cpu,[],LIBGL}, gpuFallback:{requested: gpu.backend\|\|"unknown", cpu, reason}}` |
| `resolveProfileUpstream(profileId, {owner}={})` | 10761 | reads `providers.json` + vault from `HOME` (captured at import); explicit id hit wins; unknown explicit id → `null` (no fallback); falsy id → owners `[owner, "local"]` or `["local", ...active]` in order, first candidate (active id → profile, else first profile with that owner); descriptor defaults protocol `openai-chat`, authScheme `bearer`, baseUrl trailing slashes stripped, `apiKey` from vault (try/catch → `""`). Callers: gateway `:4625` (`p.profileId \|\| null`), `:4676` (`null` active default), `:11062`, `scripts/probe-profiles.mjs:14` (the census-verified genuine used-but-untested candidate) |
| `normalizeMaxContextTokens` / `resolveMaxContextTokens` | 3818 / 3828 | null-or-clamped-[1000,1e6]; precedence body > maxContextPerTurn > effectiveContextCap > 200k |
| `contextStatePayload` (shared, via direct import) | shared:94 | budget finite>0 round else 200000 (unclamped above); normalized states; mapped contexts |
| `sessionCookie(token, opts)` | 380 | attrs oracle incl. SameSite/Secure/Partitioned matrix; `Max-Age=floor(maxAgeSec)` |

Excluded: `readProfilesFile`/`writeVault` (fixture seeding only, via exported `writeVault`), `contextStats`/`collectWorkspaceContexts` etc. (fs-coupled workspace reads — predecessor precedent), `ThermalGovernor` (fuzzed clean in sprint-19/84, not a ceilings target here).

## Results (3000 iters/seed; every iteration exercises every family)

| Run | Checks | Failures | Contract-throws | Exit |
|---|---|---|---|---|
| seed 42 | 152,044 | **1** | 1,441 | 1 |
| seed 1337 | 151,846 | **2** | 1,475 | 1 |
| seed 777 (holdout) | 152,279 | **3** | 1,390 | 1 |

The **only** failing invariant on all three seeds is `resolveProfileUpstream threw` (1/2/3). Contract-throws are the predeclared out-of-domain shapes: sessionCookie (lone-surrogate tokens / missing opts), resolveProfileUpstream (null opts destructuring — callers pass 0–1 args), planGpu (null hw on non-off modes), computeCeilings/clampCompute (null caps/req).

## Findings

### BUG-124-1 — Low: null profile entry crashes `resolveProfileUpstream` owner-fallback search
- Minimal repro (executed; regression R124-1 stack): with `providers.json` = `{profiles:{x:null, w:{id:"w",owner:"local",…}}, active:{local:"w"}}`, `resolveProfileUpstream(null, {owner:"bob"})` throws `TypeError: Cannot read properties of null (reading 'owner')` at the fallback `find` (`winkit.mjs:10768` in the failing stack; candidate guard is `x.owner === o`).
- Fuzzer evidence: seed 42's sole failure extracted (enlarged-log temp copy, deleted after): iteration 2972, `profileId=0` (falsy), `owner:"bob"`, malformed fixture, same TypeError. Seeds 1337/777 failures (2/3) attributed to the identical mechanism by generator/code inspection (labeled inference — only seed 42's was input-extracted).
- Root cause (proven by reading + stack): the fallback `Object.values(data.profiles).find((x) => x.owner === o)` dereferences every entry; `readProfilesFile` returns parsed JSON verbatim (only parse failure is caught), so a corrupt/hand-edited `providers.json` containing a `null` profile entry crashes resolution whenever the fallback search *reaches* that entry before a match (active-id hits short-circuit the search, which is why most paths are unaffected).
- Reachability: internal callers include the no-profile active-default path (`:4676 resolveProfileUpstream(null)`) and plan-driven gateway resolution (`:4625`, `:11062`) — a corrupt entry can crash those paths instead of resolving the valid local profile. How a null entry gets into `providers.json` in practice (manual edit vs buggy writer) is a hypothesis; `writeProfilesFile` only writes validated saves. Severity Low.
- Patch proposal below (one-line guard mirroring `countImages` style): `.find((x) => x && x.owner === o)`.

### Observations (not counted bugs)
- **O7 (formula-defined):** `safeMemGb` dips 0.5 GiB at half-GiB host-mem steps crossing a quarter boundary (332→332.5 GiB: safe 249→248.5, from the 300-iter smoke log) because `ramReserve = ceil(mem/4)`. Monotonicity in hostMemGb holds at integer-GiB steps (the fuzzer's mono probe is scoped accordingly, disclosed); the dip is the documented reserve formula, bounded 0.5 GiB, no patch proposed.
- **O1 disposition (in-scope, verified still present):** `sessionCookie` with `maxAgeSec: NaN` emits literal `Max-Age=NaN`. Live caller passes no maxAgeSec (finite default). Classified contract-boundary (like sprint-56 F4): regression R124-7 characterizes; no patch proposed this round.
- **O2 disposition (deferred):** lone-surrogate `validatePreviewTarget` URIError — parser-campaign territory (sprint-108, characterized there R108-14); URL paths are percent-encoded UTF-8 in-domain. Not re-fuzzed here.
- **O3 disposition (deferred):** `sanitizeProxyPath` 3-pass decode non-idempotence — parser campaign (108), by-design bound; safety invariants held there. Not in ceilings scope.
- **O4 disposition (in-scope note):** after the sprint-108 patch, `validateMcpPlan` http acceptance is hostname-exact `{localhost, 127.0.0.1}`; `http://[::1]/…` remains rejected there while `validateCustomMcp` accepts `[::1]` — preserved acceptance set, usability papercut only, no patch proposed.
- **O5/O6 disposition (deferred):** splitArgs escape semantics and string-`detected` coercion are parser-campaign (108) contracts, fuzzed clean there; not re-fuzzed here.

### Clean bill (zero failures, both primary seeds + holdout)
computeCeilings oracle equality + finiteness/ordering/reserves, clampCompute full-output oracle (incl. notes-iff-clamped), swap/shm bounds, derived MB fields, input immutability, determinism; shmForMem oracle + [64..4096]∩half bound for mem ≥ 2; hostCpuReserve oracle + range; mono-cores and integer-step mono-mem; planGpu decision-table oracle + strict/auto/darwin-sidecar intent properties; fallbackToCpu oracle; resolveProfileUpstream decision-table oracle on the well-formed fixture (explicit hit/miss, owner/local precedence, descriptor defaults, vault secret, determinism) and on malformed fixtures *except* the BUG-124-1 null-entry shape; normalize/resolve precedence+mono; contextStatePayload budget oracle; sessionCookie attrs oracle + round-trip (valid-token domain).

## Patch proposal (mechanically generated, temp-tree verified, NOT applied)

```diff
--- a/public/winkit.mjs
+++ b/public/winkit.mjs
@@ -10765,7 +10765,7 @@
     const owners = owner ? [owner, "local"] : ["local", ...Object.keys(data.active)];
     for (const o of owners) {
       const id = data.active[o];
-      const cand = id ? data.profiles[id] : Object.values(data.profiles).find((x) => x.owner === o);
+      const cand = id ? data.profiles[id] : Object.values(data.profiles).find((x) => x && x.owner === o);
       if (cand) { p = cand; break; }
     }
   }
```
Verified: `git apply --check` clean → applied → `node --check` clean → regression pack on patched copy **7/7** (`duration_ms=6.83`), vs 6/7 pre-patch (only R124-1 red). Re-run `git apply --check` against current source before applying (daemon file drifts; replacement string asserted unique at generation).

## Regression pack (`124-regression.mjs`, 7 tests)

- **R124-1 BUG (fails pre-patch, passes patched):** null-entry fallback resolves local profile `w` with stripped `baseUrl`.
- **Held behaviors:** R124-2 descriptor defaults + vault secret; R124-3 unknown-id null + owner/local precedence; R124-4 garbage-caps ceilings finite/ordered + stringy-numeric exact case; R124-5 clamp/shm/reserve boundaries; R124-6 planGpu decision spots.
- **Characterization:** R124-7 NaN Max-Age emission (O1).
- Sensitivity (`--selftest-buggy`): old-logic `buggyResolveAdapter` (unguarded find) detected — `sensitivity OK: 1/1`, exit 0.
- Landing: after applying the patch above, copy verbatim to `tests/ceiling-regression.test.mjs`. Keep the temp-home seeding + dynamic import structure (env must be set before the daemon import captures `HOME`; `node --test` isolates per file). Landing pre-patch leaves R124-1 red by design.

## Verification (real runs)

- `node --check` clean on both new files. Minimal first: 100 iters → 400 checks, 0 failures, read back; then expanded.
- Fuzzer-development disclosures (before full runs): oracle defaults mirrored (`req = {}`), a null-`hw` guard in a script-side property check, generator exotic-key fix, and the integer-step mono-mem scoping (O7) — none touch a target failure class; the sole full-run failure class (BUG-124-1) is unchanged by them.
- Full runs: seed 42 `checks=152044 failures=1 contractThrows=1441` exit 1; seed 1337 `checks=151846 failures=2 contractThrows=1475` exit 1; seed 777 `checks=152279 failures=3 contractThrows=1390` exit 1 (~0.35–0.37 s each). Seed-42 attribution extraction (temp enlarged-log copy, deleted): iteration 2972, `profileId=0, owner="bob", malformed=true`, `TypeError … reading 'owner'`.
- Regression: current daemon **6 pass / 1 fail** (only R124-1) `duration_ms=5.43`; patched temp copy **7/7** `duration_ms=6.83`; sensitivity **1/1** exit 0.
- Existing suites spot-green: `node --test tests/compute-regression.test.mjs tests/context-regression.test.mjs` → **28 pass / 0 fail** `duration_ms=78.66` (11 compute + 17 context as landed).
- No daemon/source files edited (patch exists only as proposal above + temp-tree verification).
