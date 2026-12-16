# Sprint 33 — Regression Pack (BUILDER-33)

- Pack: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/33-regression.mjs`
- Origin: permanent regression encoding of the two bugs found by `sprint/19-fuzz.mjs` (seed 42: 931 failures / 1,238,931 checks; seed 1337: 829 / 1,239,009), both since fixed in `public/winkit.mjs` by the orchestrator (this pack edits no daemon/source files).
- Style: `node:test` (`test()` + `node:assert/strict`), runnable directly (`node sprint/33-regression.mjs`), under `node --test`, and with `--iters` / `--seed` for the R3 mini-fuzz (defaults: seed 42, 300 iterations).

## Bug root causes (one line each)

- **R1:** darwin early-return before strict check — `planGpu`'s darwin branch returned `cpu` before the strict-error rule could fire.
- **R2:** `||` + `Math.max` NaN coercion — truthy non-numeric caps values slipped past `caps.x || fallback` and `Math.max(1, "abc")` coerced them to `NaN` ceilings/`cpus`.

## Case table (11 tests, all passing post-fix)

| Case | Test | Asserts |
|---|---|---|
| R1 | darwin strict nvidia -> error | `planGpu({platform:"darwin"},{gpuMode:"nvidia",gpuStrict:true}).backend === "error"` (the exact fuzz minimal repro) |
| R1 neighbour | darwin auto -> cpu | auto (explicit and defaulted) still yields `cpu` with `LIBGL_ALWAYS_SOFTWARE=1`; strict error must not swallow the auto fallback |
| R1 neighbour | darwin sidecar with url -> metal-sidecar | sidecar hit via `hw.sidecarUrl` and via `req.hostSidecarUrl`, including under `gpuStrict:true` (a hit is not a miss) |
| R1 | darwin strict sidecar, no url -> error | `gpuMode:"sidecar", gpuStrict:true` with no/empty URL returns `error` |
| R1 control | linux strict miss -> error | linux `nvidia`/`dri` strict misses error; strict *hits* (`nvidia`) and non-strict misses (cpu fallback) unchanged |
| R2 | garbage caps -> all ceilings finite | `computeCeilings` finite for `{hostCores:"abc"}`, `{hostMemGb:"abc"}`, all-string caps, and NaN/Infinity caps; `safeCpus>=1`, `safeMemGb>=2`, safe ≤ max |
| R2 | clampCompute garbage caps finite | applied `cpus/memGb/swapGb/shmMb` finite, `cpus>0`, `memGb>=2`, `notes` array — incl. fully stringy request fields |
| R2 neighbour | stringy numerics ('8') still work | `"8"/"32"` caps coerce numerically (`safeCpus=6, maxCpus=8, safeMemGb=24, maxMemGb=32`); stringy request `cpus/memGb` applied as numbers |
| R2 neighbour | missing caps defaults | `computeCeilings({})` finite at the mins (`safeCpus=1, safeMemGb=2`); `clampCompute(..., {})` finite |
| R2 neighbour | negative/zero caps clamped to mins | negative and zero caps stay finite with `safeCpus>=1, safeMemGb>=2`; clamped request stays finite |
| R3 | mini-fuzz invariants subset | fixed-seed (42) 300-iteration campaign, hostile caps/requests incl. `"abc"` caps: ceilings finite+ordered, `cpus ∈ [minCeil..ceil]` and >0, `memGb>=2` and ≤ceil, `0<=swapGb<=memGb` (0 if `swapLimit===false`), `shmMb ∈ [64..4096]` and ≤ mem-derived half-bound, `notes` strings, plus 200-step thermal sequences (`factor ∈ [0.25,1]`, returned `cpus>=minCpus`); asserts wall time < 5 s internally |

## Orchestrator fixes applied (described from current source; not edited by BUILDER-33)

- **R1 fix** — `public/winkit.mjs:747`: an explicit strict-error return was added inside the darwin branch, between the sidecar hit (`:746`) and the cpu fallback (`:748`): `if (mode !== "auto" && req.gpuStrict) return { backend: "error", … }`. Pre-fix, the darwin branch returned `cpu` at old `:740` before the general strict check at old `:765` (now `:773`, unchanged) could fire.
- **R2 fix** — `public/winkit.mjs:608-615`: a `capNum(v, fallback, min)` helper now coerces each caps field with `Number(v)` and accepts it only when finite and `> 0` (`Math.max(min, n)`), otherwise uses the fallback; applied to `hostCores`, `engineNcpu` (fallback: hostCores), `hostMemGb`, and `engineMemGb` (fallback: hostMemGb). Pre-fix, `:605-608` used `caps.x || fallback` + `Math.max`, which `NaN`-poisoned on truthy non-numeric strings.
- Re-running `sprint/19-fuzz.mjs` post-fix: 0 failures on seeds 42 and 1337 (~1.24M checks each), per orchestrator.

## Sensitivity proof (`--selftest-buggy`)

The pack contains inline fixtures copying the OLD logic (`buggyPlanGpu` darwin early-return branch; `buggyComputeCeilings` `||`+`Math.max`; `buggyClampCpus` old cpus path). `--selftest-buggy` runs the same R1/R2 assertion helpers against the fixtures and requires each to fail:

```text
expected-failure detected: R1 darwin strict (buggy planGpu: darwin early-return) :: Expected values to be strictly equal: 'cpu' !== 'error'
expected-failure detected: R2 ceilings finite (buggy computeCeilings: || + Math.max) :: cpuReserve must be finite, got NaN
expected-failure detected: R2 clamped cpus finite (buggy clampCompute cpus path) :: clamped cpus must be finite, got NaN
sensitivity OK: 3/3 buggy fixtures correctly fail the R1/R2 assertions
```

Exit 0. Expected failures are reported as sensitivity evidence only and are not counted as suite failures; if a fixture ever passed its assertions, the selftest would exit 1.

## Verification (real runs)

- `node --check sprint/33-regression.mjs` — clean.
- Direct run `node sprint/33-regression.mjs` — **11 pass / 0 fail**, runner `duration_ms=8.255875` (shell wall 0.068 s). R3 diagnostic: `seed=42 iters=300 checks=68474 elapsed_ms=4.4` (well under the 5 s budget; the pack also asserts < 5 s internally).
- Harness-mode run `node --test sprint/33-regression.mjs` — **11 pass / 0 fail**, `duration_ms=70.8`.
- Scale smoke `node sprint/33-regression.mjs --iters 1000` — 11 pass / 0 fail; R3 `checks=228097 elapsed_ms=8.0`.
- `node sprint/33-regression.mjs --selftest-buggy` — **sensitivity OK 3/3**, exit 0 (output above).

## Proposed landing: `tests/compute-regression.test.mjs`

Verified against the existing harness pattern: `tests/helpers.mjs:5-10` creates a tmp `WINKIT_HOME` and exports `daemon = await import("../public/winkit.mjs")`; existing tests consume it as e.g. `import { daemon } from "./helpers.mjs"` (`tests/gradient.test.mjs:3`, `tests/compaction.test.mjs:5`) and call `daemon.<fn>(...)`. The ts-loader `node --test` harness therefore takes a plain `.mjs` test importing the daemon module exactly this way — no TS or build step involved.

Landing steps for the orchestrator (not done here; sprint-only by assignment):

1. Copy `sprint/33-regression.mjs` to `tests/compute-regression.test.mjs`.
2. Replace the static `../public/winkit.mjs` import with `import { daemon } from "./helpers.mjs";` and destructure once (`const { planGpu, computeCeilings, clampCompute, ThermalGovernor, hostCpuReserve } = daemon;`) — preserving the helpers' home isolation. (A static `../public/winkit.mjs` import would also resolve from `tests/`, but the helpers pattern is the house style.)
3. Optionally keep the `--selftest-buggy` fixtures in the landed file (they inertly branch off unless the flag is passed, and they document the exact pre-fix logic) or strip that branch once sensitivity is recorded here.
4. R3 defaults (300 iterations, seed 42, ~5 ms) are harness-safe as-is; `--iters` remains available for manual campaigns since the runner passes through post-file args only when invoked directly — under `node --test` with no extra args the defaults apply.

No daemon or other source files were edited by BUILDER-33.
