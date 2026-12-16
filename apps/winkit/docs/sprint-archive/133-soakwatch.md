# 133 — Soak watch: 10 minutes over the live supervisor stack

Read-only sampler over the post-handover stack (supervisor pid from
`~/.winkit/supervisor-handover.state.json`, daemon `:7777`, web `:3000`,
supervisor status `:7799`). No signals, no restarts, no config writes — the
only write is the JSON report.

```bash
node sprint/133-soakwatch.mjs watch --minutes 10 --interval-sec 30   # default real run
node sprint/133-soakwatch.mjs watch --samples 3 --interval-sec 1 --out /tmp/r.json
node sprint/133-soakwatch.mjs watch --json                            # compact stdout summary
```

Per sample (30s): daemon `/health` (status, runs active/stalled/waiting,
disk, uptime, latency timed), supervisor `/health` (children
pid/status/restarts/spawnedCount/health verdict+consecutiveFailures),
web `/` status, per-pid RSS via `ps -o rss=` for supervisor+children pids
(seeded from the handover state file, then tracked dynamically), and host
free disk via `statfs`. Pure detectors fire events for: child pid change,
restart-count increase, health-status transitions, sustained
consecutive-failure episodes (once per episode), RSS growth >100MB vs first
sighting per pid, disk drop >1GB vs first sample, web non-200 (and recovery),
and transport failures (recorded, never fatal). SIGINT/SIGTERM finalize
gracefully with partial data and exit 0 — documented behavior, proven in tests.

## Real 10-minute run (quoted from `sprint/133-soakwatch-report.json`)

Window **03:43:20–03:52:50Z** (570s), 20/20 samples, verdict
**ANOMALIES-OBSERVED** — exactly two events, one genuine restart:

```
#1  03:43:20 daemon=ready sup=ok [daemon:running/pid23468 web:running/pid23469] web=200
#2  03:43:50 daemon=ready sup=ok [daemon:running/pid23468 web:running/pid23469] web=200
#3  03:44:20 daemon=ready sup=ok [daemon:running/pid28680 web:running/pid23469] web=200 events=child-pid-change,child-restart-count
#4–#20 daemon=ready sup=ok [daemon:running/pid28680 web:running/pid23469] web=200 events=-
```

- **Restart evidence:** daemon child pid 23468 → **28680** between samples
  #2/#3; supervisor reports new child `startedAt 03:44:06`, `lastExitCode 0`,
  `spawnedCount 2`, `restarts 1`. I.e. the old child exited *cleanly* and the
  supervisor respawned it within the 30s sampling gap (started 14s before
  sample #3 observed it). Cause is **not** determinable from the sampler
  (no stack, exit 0 — consistent with a clean daemon self-exit/restart or an
  operator action in that minute); it is reported as observed evidence, not
  a tool failure. After it: 17 consecutive clean samples.
- **Health timeline:** `ready` ×20, zero transitions, zero
  consecutive-failure episodes, zero transport failures, web 200 ×20.
- **Latency (fetch ms):** daemon min 1 / p50 5 / max 17; supervisor
  0 / 3 / 9; web 2 / 7 / 13 (n=20 each).
- **RSS:** supervisor (23466) 77,968 → 83,280 KB (**+5,312KB**); web child
  (23469) 128,688 → 129,040 KB (+352KB, flat); daemon child 66,720KB (old
  pid) → new pid 64,512KB at first sighting → 68,096KB last (+3,584KB over
  its ~8.5min life). No growth crossed the 100MB anomaly threshold; the
  supervisor's +5.2MB/10min includes warmup/cache effects and is a watch
  item for the 24h soak, not a leak verdict.
- **Disk:** free fell 138,665,017,344 → 137,911,611,392 bytes (**−0.70GiB**,
  below the 1GiB event threshold) during a window with concurrent repo
  activity by other builders — not attributed to winkit growth.
- Post-watch spot check: supervisor `status:ok`, daemon child 28680 running,
  `/ping` answering — stack healthy at write time.

## What 10 minutes does and doesn't prove

Proves: the handed-over stack survives its first minutes unattended, the
supervisor actually detects+restarts a dead child and the daemon returns
`/health ready` after respawn, and sampling/evidence capture works against
the live system with no interference. Does **not** prove 24h stability:
slow leaks (supervisor RSS trend), disk-eating log growth, restart-window
exhaustion over long horizons, and overnight load patterns all need the
real gate — the 24h soak (`sprint/17-soak.md` command + report) remains
that gate. Recommended: run this watcher at `--minutes 1440 --interval-sec
300` under 17's harness, or point 17's sampler at the same endpoints; treat
this 10-minute run as the smoke-scale predecessor.

## Tests (6/6 pass)

`node --test sprint/133-soakwatch.test.mjs`: pure detector matrix (pid
change + restart count + health transition + cf-episode-once + RSS growth +
disk drop + web non-200/recovery all fire exactly as specified),
transport-failure tolerance, stub-server watch (pid flip + degraded
transition detected mid-run), server-down run completing with recorded
failures, and CLI SIGINT finalize (partial report written, exit 0).
Stub servers only on ephemeral ports; the live stack is never probed by tests.
