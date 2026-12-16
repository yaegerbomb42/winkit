# Sprint 19 — Invariant Fuzzer (BUILDER-19)

- Fuzzer: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/19-fuzz.mjs`
- Target (read-only, not edited): `/Users/yaeger/Desktop/winkit/apps/winkit/public/winkit.mjs`
- Method: import-only, no daemon subprocess. Seeded `mulberry32` PRNG (inline), no `Math.random`/`Date.now`, so `--seed S` fully replays the campaign; a failure's `iteration` regenerates its exact input.
- Run: `node sprint/19-fuzz.mjs [--seed N] [--iters N] [--json]` (defaults: `--seed 42 --iters 5000`). Each iteration also runs one fixed 200-step `ThermalGovernor` sequence (1,000,000 governor samples per 5000-iteration run). Exit non-zero on any failure. `--json` emits one JSON object with counts, `failuresByInvariant`, and the first 25 failure repros.

## Real run results (node --check clean; both runs exit 1 due to the findings below)

| Run | Iterations | Invariant checks | Failures | Exit |
|---|---|---|---|---|
| `node sprint/19-fuzz.mjs` (seed 42) | 5000 | 1,238,931 | 931 | 1 |
| `node sprint/19-fuzz.mjs --seed 1337` | 5000 | 1,239,009 | 829 | 1 |

Check totals differ slightly between seeds because two check groups are conditional (`hostCpuReserve` domain guard, and thermal checks emitted only on steps that return a new factor). `--json` was cross-verified for seed 42: identical counts (`checks=1238931`, `failures=931`, `failureLogTruncated=true`, 25 logged repros), exit 1.

Failure breakdown (both seeds):

| Invariant | seed 42 | seed 1337 |
|---|---|---|
| strict-mode miss returns backend `'error'` | 521 | 469 |
| ceilings.safeCpus >= 1 | 82 | 72 |
| ceilings.safeCpus <= ceilings.maxCpus | 82 | 72 |
| ceilings reserves sane | 82 | 72 |
| clamped cpus > 0 | 82 | 72 |
| clamped cpus within [minCeil..ceil] | 82 | 72 |

## Adaptations (names/signatures confirmed by grep before building)

All seven target exports exist exactly as named — no renames needed:

- `hostCpuReserve` (`winkit.mjs:594`), `computeCeilings` (`:604`), `shmForMem` (`:620`), `clampCompute` (`:628`), `planGpu` (`:728`), `fallbackToCpu` (`:773`), `ThermalGovernor` (`:783`).

Generator-to-source field adaptations:

- Host-cap concepts map to the real caps fields documented at `winkit.mjs:601`: cores→`hostCores`, memGb→`hostMemGb`, engine limits→`engineNcpu`/`engineMemGb`, plus `vmBacked`, `swapLimit`, `platform`. `sidecarMemReserveGb` is a *request* field (`:609`), so the generator puts it on `req`.
- GPU hardware uses the shape at `winkit.mjs:724` `{platform, wsl, nvidia, dri, kfd, renderGids, dxg, wslLib, sidecarUrl}`. WSL is represented canonically as `platform:"linux", wsl:true` (see `detectWsl`, `:718`); the generator occasionally uses `platform:"wsl"` with `wsl:true`, which `planGpu` treats identically (`:742`).
- Caps are generated mainly in-domain (cores 1..64, mem 1..256) with a 10% edge tail (`0, -1, NaN, "16", "abc", 1024, 1.5`, etc.) — see Finding 2 for why that tail matters and its domain caveat. Requests are generated hostile per spec: `cpus/memGb/swapGb/shmMb` include NaN, ±Infinity, negatives, 0, huge (up to `Number.MAX_SAFE_INTEGER`), and strings (`"abc"`, `" 12 "`, `"1e3"`, …); `allowUnsafeLimits` is mostly bool with occasional `"true"`/`1`/`undefined` (only `=== true` counts, `winkit.mjs:631`).
- Strict-mode oracle scoping (documented in-code at `isStrictMiss`): `gpuStrict` is only meaningful for explicit non-`auto`, non-`off`/`cpu` modes, mirroring `winkit.mjs:765` (`mode !== "auto"`). A "miss" is defined semantically (requested backend unavailable for that platform), independently of `planGpu`'s branch order.
- Thermal domain: `baseCpus` is finite numeric (occasionally 0/negative/1024/numeric-string) and `minCpus` a small positive int, matching how the governor is fed clampCompute output internally (`:790-808`). NaN `baseCpus` was deliberately excluded so the governor invariant is tested in-contract; NaN *can* reach consumers via Finding 2's `cpus:NaN`, which is reported there rather than hidden.
- `shmMb` invariant is asserted on the *applied* memory from `clampCompute` (always ≥2 GiB in-domain, `winkit.mjs:644`), so the mem-derived bound `floor(memGb*1024*0.5)` is ≥1024 and the `[64..4096]` window is meaningful. The fuzzer also cross-checks `applied.shmMb === shmForMem(applied.memGb, req.shmMb)` directly.
- Fuzzer-correctness note: the ceilings-consistency check initially used `===` and produced a false mismatch for `NaN===NaN`. It now uses `Object.is` (SameValue). This does not hide Finding 2 — NaN ceilings are still caught by five other invariants (82 iterations on seed 42). Counts above are post-fix, from full reruns.

## Invariants that held (both seeds, every iteration)

- `clamped memGb >= 2` and `memGb <= ceiling` (safe or unsafe per `allowUnsafeLimits===true`) — held even for NaN/Infinity/string/huge memory requests and huge `sidecarMemReserveGb`.
- `swapGb >= 0`, `swapGb <= applied memGb`, and `swapGb === 0` whenever `caps.swapLimit === false` — held (swap is silently zeroed with a note at `winkit.mjs:650-652`).
- `shmMb > 0`, `shmMb ∈ [64..4096]`, `shmMb <= floor(appliedMemGb*1024*0.5)`, and consistency with `shmForMem` — held for all request shapes including string/NaN/negative/huge `shmMb`.
- `notes` is always an array of strings — held.
- Ceilings mem ordering (`safeMemGb >= 2`, `safeMemGb <= maxMemGb`), `ramReserve >= 4`, `engineOverhead ∈ {0.5, 1}` — held (the cpu-side ceiling invariants are Finding 2).
- `hostCpuReserve ∈ [1, cores]` for finite cores ≥1 — held.
- `planGpu` never threw; backend always in `{cpu, metal-sidecar, wsl-nvidia, wsl-d3d12, nvidia, dri, error}`; result shape (`args` array, `env` object) always valid — held across darwin/linux/wsl/other profiles and modes incl. `bogus-mode`.
- `fallbackToCpu` always yields `gpu.backend:"cpu"` with `LIBGL_ALWAYS_SOFTWARE:"1"` and records the requested backend — held (including on `error` plans and a synthetic plan).
- `ThermalGovernor`: factor stayed in `[0.25, 1]` on every one of the 1,000,000 steps per run (2,000,000 across both seeds), and every returned step had `cpus >= minCpus` with a sane factor/direction — held.

## Violations found (severity-ranked; neither was tuned away)

### Finding 1 — Low-Medium: strict GPU request silently downgraded to CPU on darwin

- `planGpu` returns `backend:"cpu"` instead of `"error"` for an explicit strict-mode miss on darwin, contradicting the strict rule applied on every other platform.
- Minimal repro (verified by direct run):
  `planGpu({platform:"darwin"}, {gpuMode:"nvidia", gpuStrict:true})`
  → `{"backend":"cpu","env":{"LIBGL_ALWAYS_SOFTWARE":"1"},"fallbackReason":"no Metal sidecar reachable"}`
  The identical input with `platform:"linux"` correctly returns `{"backend":"error",…}`.
- Root cause: the darwin branch returns at `winkit.mjs:737-741` before the strict-error check at `winkit.mjs:765` can fire. (darwin `mode:"sidecar"` with a URL is a genuine hit returning `metal-sidecar` and is not counted as a miss — verified. `auto`+strict is excluded from the oracle per `:765`, on all platforms.)
- First fuzzer repro: seed 42, iteration 8 (`hw.platform:"darwin"`, `gpuMode:"nvidia"`, `gpuStrict:true`). Counts: 521 (seed 42), 469 (seed 1337).
- Impact: a user who explicitly required a GPU and forbade fallback gets silent software rendering on macOS instead of a visible error — wrong backend recorded, wasted session. No safety/data impact; hence Low-Medium rather than High.

### Finding 2 — Low: NaN propagation from a non-numeric caps value poisons cpu ceilings and applied cpus

- A truthy non-numeric string in a numeric caps field defeats `computeCeilings`' sanitization and yields `NaN` ceilings and `cpus:NaN`.
- Minimal repros (verified by direct run):
  `computeCeilings({hostCores:"abc", hostMemGb:32}, {})` → `cpuReserve:NaN, safeCpus:NaN, maxCpus:NaN` (mem ceilings fine: `safeMemGb:24, maxMemGb:32`).
  `clampCompute({cpus:4, memGb:8}, {hostCores:"abc", hostMemGb:32})` → `cpus:NaN`, note `"cpus 4 -> NaN (ceiling NaN)"`.
  Same class on the mem side: `computeCeilings({hostCores:8, hostMemGb:"abc"}, {})` → `ramReserve:NaN, safeMemGb:NaN, maxMemGb:NaN` (verified).
- Root cause: `winkit.mjs:605-608` uses `caps.x || fallback` then `Math.max(1, …)`; `"abc"` is truthy so the fallback never applies, and `Math.max` coerces it to `NaN` (`Math.max(1, NaN) === NaN`), which then flows through `hostCpuReserve` (`:594-598`), `safeCpus/maxCpus` (`:613,615`), and the clamp (`:638`). Numeric `NaN` caps are rescued by `||` — only truthy non-numeric strings slip through.
- First fuzzer repro: seed 42, iteration 28 (`caps.hostCores:"abc"`). Counts: 82 affected iterations (seed 42) / 72 (seed 1337), failing 5 invariants each (410 / 360 failures).
- Domain caveat (transparency): caps are internal host facts built from host detection at call sites (`winkit.mjs:2142-2149`, `:2588`), not user input — every *request*-side garbage value was sanitized correctly. Severity is therefore Low robustness hardening (e.g. `Number(...)` + finite-fallback coercion for caps fields in `computeCeilings`), not a user-reachable defect demonstrated by this fuzz. It is reported, not hidden, because the sanitization code clearly intends to tolerate bad caps values and NaN defeats it.

## How to add an invariant

1. In the per-iteration block of `sprint/19-fuzz.mjs`, generate any needed inputs **upfront** with the existing generators (or a new `gen*` function) — inputs are all generated before assertions so the RNG stream per iteration stays fixed and seed+iteration replay remains exact.
2. Assert with `check("<invariant name>", <boolean>, ctxBase)` — it counts the check, and on failure records `{invariant, repro}` (full caps/req/hw/gpuReq/thermal context; first 25 kept in the log, all counted in `failuresByInvariant`). For a call that must not throw, use `guarded("<name> does not throw", ctxBase, () => fn(...))` and assert on its `.value` when `.ok`.
3. If the invariant involves a new backend/enum value, extend the relevant known-set in the fuzzer (e.g. `KNOWN_BACKENDS`).
4. Smoke-test with `node sprint/19-fuzz.mjs --seed 42 --iters 200`, then run the full default and a second seed; confirm counts in both human and `--json` modes. Record the invariant in this file's held/violations lists.

## Verification

- Incremental build followed: minimal version written first, run (`--iters 20`), read back from disk, then expanded in place.
- `node --check sprint/19-fuzz.mjs` clean before every full run.
- Full runs quoted above are real: seed 42 `checks=1238931 failures=931 exit=1`; seed 1337 `checks=1239009 failures=829 exit=1`. Repeat `--json` run reproduced seed-42 counts exactly.
- No source outside `sprint/19-*` was edited.
