# WINKIT — Long-Endurance Soak Runner (BUILDER-17)

Runner: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/17-soak.mjs` (pure Node builtins).
Plan: `sprint/02-plan.md` Phase 0.5 (24h soak) — this runner is the scaled instrument;
`--minutes 1440` is the real soak, `--demo` is 1 minute. Reuses 13-drills boot/pair/kill
patterns; `sprint/13-drills.mjs` was not edited.

## How to run

```bash
cd /Users/yaeger/Desktop/winkit/apps/winkit

# demo (1 min, 5 s sampling, no chaos) — ~60 s wall clock
node sprint/17-soak.mjs --demo --kill-every-min 0

# THE REAL 24H SOAK (1440 min, 30 s sampling = 2880 samples,
# SIGKILL+restart every 6 h = 3 mid-soak restarts):
node sprint/17-soak.mjs --minutes 1440 --port 17881 --interval-sec 30 --kill-every-min 360 --out sprint/17-soak-24h

# same, harder chaos (restart every hour):
node sprint/17-soak.mjs --minutes 1440 --port 17881 --interval-sec 30 --kill-every-min 60 --out sprint/17-soak-24h

# debugging a failure: keep the temp home for inspection
node sprint/17-soak.mjs --demo --keep-home
```

Flags: `--minutes N` (default 10; `--demo` ⇒ 1 unless `--minutes` given; fractional
values allowed for tests), `--port` (17881), `--interval-sec` (5), `--kill-every-min`
(0 = never), `--out PREFIX` (default `sprint/17-soak-report`), `--keep-home`.
Run the 24h soak under tmux/nohup; `SIGINT`/`SIGTERM` stops gracefully at any point
(report still written, daemon + temp home cleaned up; second signal forces exit 1).

## What it samples (every interval)

Boot: daemon spawned with fresh temp `WINKIT_HOME`, `WINKIT_DEFER_DOCKER_START=1`
(+ `WINKIT_NO_AUTO_DOCKER=1`), pairing via the stdout code → `POST /auth/pair`.
Then per sample: `/ping` latency (ms, fetch wall time), daemon RSS (`ps -o rss=`),
temp-home total bytes/files (recursive walk, capped), journal `.ndjson` count+bytes
under the home, and heartbeat age. **Heartbeat honesty:** grepping `public/winkit.mjs`
shows no HTTP heartbeat route (only the `run/default/host.alive` file, touched at boot
+ every 15 s) — so the runner samples that file's mtime age and says so in its output.
Chaos marks: SIGKILL → port-free check → respawn → `/ping`, recovery ms recorded, and
the boot session token revalidated (`GET /runs` 200) after every restart.

Anomalies (printed live, counted in report): `ping latency > 10× running median`
(needs ≥4 ok samples), `RSS growth > 50 MB over run` (flagged once), `missed-sample`
(ping fail/timeout), `restart-ping-failed`, `eaddrinuse`, `session-lost`, `zombies`
(ps Z-state at end), `final-ping-failed`. Exit 1 iff anomalies > 0 or final ping fails.

Output: `<out>.json` = `{config, samples[] (full time series), restarts[], anomalies[],
summary{samples, ok/failed, ping p50/p95/max, RSS start/end/delta, home bytes,
journal end count/bytes, restart recovery list, tokenValidAfterRestarts, zombies,
finalPingOk, stopReason, durationSecActual}}` + compact stdout table.

## Verified runs (2026-12-15, this machine)

**Demo** — `node sprint/17-soak.mjs --demo --kill-every-min 0`, report
`sprint/17-soak-report.json`:

```
duration actual      60.1s (requested 1 min, stop=completed)
samples              12 (ok 12, failed 0)
ping ms p50/p95/max  2 / 4 / 4
RSS KB start/end/d   63152 / 63616 / 464
home bytes end       102825  journals end: 0 files, 0 bytes
restarts             0 recoveryMs=[] tokenValid=null
anomalies            0
final ping ok        true
exit=0
```

Heartbeat ages in the demo saw-toothed 67 ms → 5.07 s → 10.07 s → 77 ms …, exactly the
daemon's 15 s `touchHostHeartbeat` cadence sampled at 5 s — the heartbeat path is real.

**Chaos check** (fast config `--minutes 0.2 --interval-sec 1 --kill-every-min 0.05`,
report `sprint/17-soak-report-chaos.json`): 3 SIGKILL restarts, recovery
109/112/114 ms, boot token valid after every restart, 12/12 samples ok, RSS Δ −336 KB,
0 anomalies, exit 0.

**SIGINT check** (`--minutes 5`, INT at ~4 s): `stop=SIGINT`, report still written,
daemon cleaned up, exit 0 (graceful stop with green state is not a failure).

## What the report proves

At soak-lite scale: the daemon boots in ~120 ms, serves `/ping` at p50 ≈ 2 ms
sustained, holds RSS flat (±0.5 MB over 60 s, no leak trend), writes nothing to its
home while idle (102,825 bytes constant), keeps its heartbeat cadence, and — the
Phase-0 point — survives repeated SIGKILL+restart with the pre-kill session token
still valid and ~110 ms recovery, no `EADDRINUSE`, no zombies. A clean 24h run
(`exit=0`, anomalies=0) extends exactly these claims to 2,880 samples + 3 restarts.

## Honest limits

- **No Docker VM, no Claude Code run is exercised.** Docker is deferred off; the
  daemon sits idle. Journals are therefore 0 in every run above — the
  **journal-`seq` monotonicity / no-phantom-run check still needs a real run**
  (the same SKIP as `13-drills.md` Phase B). This runner proves the host daemon
  process endures; it does not prove autonomous cycles endure.
- Latency is loopback `/ping` only — it measures the daemon's HTTP loop, not run
  throughput, gateway/proxy latency, or VM responsiveness.
- RSS via `ps` is the daemon process only (no Docker/pool children exist to miss).
- The 10×-median latency rule needs ≥4 samples and compares against a running
  median, so a slow-from-sample-1 boot would not trip it (boot ms is reported
  separately in the JSON).
- For the full Phase 0.5 gate, pair this with the 0.1 supervisor unit (soak
  restarts here are harness-driven, not yet launchd-driven) and a VM-backed
  autonomous workload writing real journals.
