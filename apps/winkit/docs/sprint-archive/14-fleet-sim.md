# 14 — Fleet sim: what 7 simulated days prove about the real idle sweeper

**Deliverable:** `sprint/14-fleet-sim.mjs` (357 lines, pure Node builtins).
It imports the daemon's own policy from `../public/winkit.mjs` —
`idleAction`, `adminIdleAction`, `isAdminWorkspace`, `poolConfig`,
`poolRefillPlan`, `poolSlotHealth`, `claimPoolSlot` — and reimplements
**none** of it. The per-tick composition is `sweepIdle()`'s own, verbatim:

```js
adminIdleAction(
  idleAction({ state, idleMs, runActive, autonomousActive }, { pauseMs, stopMs }),
  isAdminWorkspace(id, simEnv), state)
```

Built incrementally: a minimal 2-workspace version first (proving the import
is side-effect-free and the autonomous workspace already survives), then
expanded to the full fleet below.

## 1. Scenario (deterministic, seed 42 default)

Accelerated clock: 7 days × 24 h, tick every 5 simulated minutes
(2,016 ticks), all randomness from a mulberry32 PRNG seeded by `--seed`.
Activity is pre-generated per workspace as sessions (kind `activity` =
human/agent touching it, kind `run` = `runActive`), then the loop is pure:

| Workspace | Pattern | Why it's here |
|---|---|---|
| `autonomous-247` | run cycle 20–40 min, gap 5–15 min, all week; `autonomousActive` throughout | the 24/7 case that must **never** pause/stop, even in gaps |
| `runner-long` | multi-hour runs Mon–Fri (9h/7h/5h/4h/6h ± jitter) | `runActive` veto under real long runs |
| `burst-1..3` (`--workers`) | 2–4 sessions/weekday 08:00–22:00, rare weekend check-in | normal fleet economics |
| `nightly-batch` | run ~01:00 nightly, 90–150 min | nightly pause/stop rhythm |
| `admin` | 3 short sessions (Tue/Thu/Sun) | persistent admin: may pause, must never stop |
| `dormant` | Mon 09:00 + Fri 16:00 only | deep-idle stale state |

State machine per workspace mirrors the daemon: session ⇒ `running` +
`lastActivity=now` (cold start from `off`, unpause from `paused` — the
`ensureAwake` path); otherwise `idleMs = now − lastActivity` feeds the real
policy. Accounting per tick uses post-transition state: running = 1.0×,
paused = `--paused-factor` (default 0.05×), off = 0. Baseline = naive
always-on (every VM running 24/7 = N × 24 × days vm-hours).

The warm pool (default size 1, `--pool`) runs on the real helpers: each tick
`poolSlotHealth` (6 h TTL from real `poolConfig`) recycles stale slots,
`poolRefillPlan` tops up to size, and each cold start tries real
`claimPoolSlot`. Pool slot-hours are metered separately.

## 2. Exact invariants checked (halt with FAIL, exit 1)

Checked **before** applying any action, every tick, per workspace
(50,466 assertions in the default run):

1. **Protected-action veto** — `action ≠ null && (runActive || autonomousActive)`
   ⇒ violation. This is the core 24/7 guarantee.
2. **Admin stop veto** — `action === "stop" && isAdminWorkspace(id)` ⇒ violation
   (defence in depth: `adminIdleAction` should already prevent it).
3. **Transition validity** — `pause` only from `running`, `stop` only from
   `paused`.
4. **Autonomous end-state** — after transitions, an `autonomousActive`
   workspace must be `running` at every tick end.
5. **Post-sim tallies** — autonomous workspace: pauses = 0 and stops = 0;
   admin workspace: stops = 0.

On violation the sim halts immediately (no totals printed — a violated
invariant invalidates the economics). The checker is proven non-vacuous by
`--sabotage-autonomous`, a test aid that feeds the sweeper a buggy
`autonomousActive:false`:

```
$ node sprint/14-fleet-sim.mjs --sabotage-autonomous; echo EXIT=$?
FAIL — INVARIANT VIOLATION at t=245m ws=autonomous-247: action=pause while runActive=false autonomousActive=true
Simulation halted. The sweeper policy violated a 24/7 invariant.
EXIT=1
```

## 3. Results (seed 42, defaults, real output)

```
Σ baseline (always-on) 1344.00 vm-h | fleet 301.09 vm-h | pool 168.00 slot-h
saved 1042.91 vm-h (77.6% fleet-only, 65.1% incl. pool)
cost @ $0.05/h: baseline $67.20 → fleet $15.05 (pool $8.40) — saved $52.15 fleet-only
transitions: 52 pauses, 46 stops, 47 cold starts | pool: 47 claims, 13 stale recycles
invariants: 50466 checks, 0 violations → PASS
```

Per-workspace (`. `=running `P`=paused `S`=off, hourly majority, `|`=day):

```
autonomous-247  h=168.0 pause=0 stop=0  …………………………|…………………………|…(all 7 days dots)
runner-long     h= 32.9 pause=5 stop=5  SSSSSSSS..........SSSSSS|…(weekend all S)
burst-1         h= 23.5 pause=11 stop=10
nightly-batch   h= 15.2 pause=7 stop=7  S..PSSSS… (repeats daily)
admin           h=  9.3 pause=3 stop=0  …PPPPPPPPPPPPPPPPPPPPPPPP (paused Tue→Sun, never S)
dormant         h=  1.7 pause=2 stop=2
```

Day-by-day fleet hours: Mon 50.46, Tue 48.86, Wed 45.03, Thu 45.58,
Fri 54.03, Sat 28.15, Sun 28.99 — weekends are where the sweeper earns;
the autonomous workspace alone is a flat 24 vm-h/day of the baseline,
untouched by design.

### What this proves about the existing sweeper for 24/7 operation

1. **The protection lives in the pure policy, not in loop ordering.**
   `idleAction`'s first line (`runActive || autonomousActive → null`) held
   across 2,016 ticks × the autonomous workspace's ~250 idle gaps, including
   gaps engineered to exceed the 15-minute pause threshold. A supervisor
   that reuses this function (as `sweepIdle` does) inherits the guarantee;
   one that reimplements "idle ⇒ pause" loses it — the sabotage run shows
   exactly that failure arriving within 245 simulated minutes.
2. **Admin persistence works as composed.** `adminIdleAction` downgrades
   stop→pause/null, so `admin` sits paused from Tuesday to Sunday: zero
   stops, instant reconnect semantics, at the modelled price of 0.05×
   paused accrual (~6 of its 9.3 vm-h). This is a deliberate trade, visible
   in the strip as an unbroken `P…` band.
3. **Savings are large and threshold-insensitive.** 77.6% fleet-only
   (65.1% after paying for a size-1 warm pool) at daemon defaults.
   Doubling thresholds (`--pause-min 30 --stop-min 120`) moves fleet hours
   only 301.09 → 315.50 (+4.8%): the money is in nights/weekends, not in
   the exact minutes. Tuning can therefore favour gentler thresholds
   (fewer cold starts: 47 in the default week) at little cost.
4. **Pauses are transient by construction.** Pause→stop takes 45 simulated
   minutes (idle 15→60m), shorter than the strip's 1-hour majority bucket,
   so `P` rarely dominates an hour even though 52 pauses occurred. Read
   tick-level counts, not just the strip, for transition rates.
5. **Pool helpers behave under the same clock.** Every one of the 47 cold
   starts claimed the warm slot (47 claims); slots left unclaimed over the
   weekend went stale at the real 6 h TTL and were recycled (13×) via real
   `poolSlotHealth`. A size-1 always-refilled pool costs a flat 168
   slot-h/week in-sim — the honest denominator for "65.1% incl. pool".

**Determinism (verified):** two runs (text and `--json`) diffed identical —
`diff` empty, both exit 0. No `Date.now()`/`Math.random()` anywhere in the
sim path; identical seed+flags ⇒ byte-identical output. A different seed
(`--seed 7`) changes sessions and totals but still passes all invariants.

## 4. Limits — simulation ≠ real Docker lifecycle

- **No Docker.** `docker pause/stop/unpause/rm` latency, failure modes
  (daemon down, inspect errors, `KeyedMutex` contention, `w.busy` skips in
  the real `sweepIdle`), cold-boot time, and container-layer state are all
  abstracted into instant transitions. Cold-start *cost* (the real price of
  47 starts/week) is counted, not charged.
- **Cadence mismatch.** The daemon sweeps every 30 s; the sim ticks every
  5 min. Threshold crossings are detected at tick granularity in both, but
  exact pause/stop instants differ; treat vm-hours as ±a few percent.
- **Activity is scripted, real `touch()` is broader.** Real
  `lastActivity` advances on HTTP, VNC, telemetry and run events, so real
  idle stretches are usually *shorter* than scripted ones — real savings
  will be somewhat lower than 77.6%, real cold starts fewer.
- **Paused cost is an assumption** (`--paused-factor`, default 0.05×):
  a paused container holds RAM reservation but no CPU; on a memory-priced
  host the true factor varies. All VMs are also priced equal — real
  presets (light/recommended/admin) differ in cpus/RAM.
- **Not modelled:** quota-paused workspaces (`ensureAwake` gate), thermal
  governor, hosted slot accounting (`claimHostedSlot`/`releaseHostedSlot`),
  pool boot latency (refill is instant here, so pool slot-hours are an
  upper bound), `building` state, and run-journal/checkpoint side effects.
- **Cost is linear** (`vm-hours × --rate`): no host baseline, storage,
  egress, or spot/interrupt pricing. Use it for ratios and planning
  (`--rate 0.20` scales dollars only), not billing.

## 5. Usage

```
node sprint/14-fleet-sim.mjs [--seed 42] [--days 7] [--tick-min 5] [--workers 3]
                             [--pool 1] [--rate 0.05] [--paused-factor 0.05]
                             [--pause-min 15] [--stop-min 60] [--json]
                             [--sabotage-autonomous]   # test aid: must FAIL, exit 1
```

Exit codes: 0 invariants held · 1 invariant violation (halted) · 2 usage.
Verified: `node --check` clean; default run PASS (50,466 checks, real
totals above); double-run `diff` identical (text and JSON); sabotage run
FAILs at t=245m as designed. No real containers were started.
