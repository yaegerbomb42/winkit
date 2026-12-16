# WINKIT — Phase-0 Kill Drills (BUILDER-13)

Harness: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/13-drills.mjs` (pure Node builtins, no deps).
Plan: `sprint/02-plan.md` Phase 0 (0.1 external supervision, 0.5 soak).

## What it does

Spawns the real daemon (`public/winkit.mjs`, v0.2.0) on port **17879** with a fresh
temp `WINKIT_HOME`, `WINKIT_DEFER_DOCKER_START=1` (+ `WINKIT_NO_AUTO_DOCKER=1`, the
same hermetic pair as `tests/daemon-http.test.mjs` — Docker/Colima is never booted).

- **A boot** — poll `/ping` until `200 {winkit:true}`; record boot ms.
- **B state** — exercised only over the daemon's real HTTP surface:
  pairing code captured from daemon stdout → `POST /auth/pair` (origin
  `http://localhost:3000`) → session token; `sessions.json` checked on disk;
  `POST /schedules {prompt:"kill-drill sentinel", dailyAt:"03:00", enabled:false}`
  → round-tripped via `GET /schedules/:id` and `scheduler.json`; `host.alive`
  heartbeat freshness; `GET /runs`. The disabled schedule can never fire during
  the drill. **Run journal `.ndjson` is SKIPPED with reason** — writing one
  requires `POST /runs`, i.e. a Docker VM + Claude Code run; not forced here.
- **C kill drill** — `SIGKILL` mid-life → assert exit signal + port 17879 free →
  restart on same port + same home → `/ping` again + recovery ms → pre-kill
  session token and schedule re-verified; any loss is reported by name.
- **D chaos soak-lite** — 3 rapid SIGKILL/restart cycles (`WINKIT_DRILL_CYCLES=N`
  to change), recovery ms each, `EADDRINUSE` scan of every child's log, state
  re-verified after cycle 3, zombie check via `ps -o pid,stat,ppid` over all
  spawned pids (Z-state = FAIL; the still-running current child excluded).
- Cleanup in `finally`: SIGTERM→SIGKILL current child, temp home removed.
  Exit 1 iff any FAIL row; SKIP never fails.

Run it:

```bash
cd /Users/yaeger/Desktop/winkit/apps/winkit
node --check sprint/13-drills.mjs
node sprint/13-drills.mjs            # exit 0 = 14 PASS / 0 FAIL / 1 SKIP (below)
WINKIT_DRILL_CYCLES=5 node sprint/13-drills.mjs
```

## Real run output (2026-12-15, this machine, final harness version)

```
A boot                         PASS       118ms  /ping 200 {winkit:true, version:0.2.0}
B pairing                      PASS         2ms  POST /auth/pair 200, session token issued (len 43), method=code
B session persisted            PASS         0ms  /var/folders/tk/8pxhdgm91j3cn59vq8p80_lh0000gn/T/winkit-drill-home-j0WXz9/sessions.json exists with >=1 session digest
B schedule persisted           PASS         2ms  id=s-17dcc0acaacd round-trips via GET and scheduler.json
B heartbeat                    PASS        67ms  host.alive age 67ms at run/default/host.alive
B runs list                    PASS         0ms  GET /runs -> 200, 0 runs
B journal file                 SKIP         0ms  no .ndjson journal exercised (0 found in runs/); POST /runs requires a Docker VM + Claude Code run — not forced in soak-lite. Journal survival belongs to the 24h soak.
C SIGKILL + port free          PASS         3ms  exit signal=SIGKILL, port 17879 free after 1ms
C restart + /ping              PASS       104ms  /ping 200 {winkit:true, version:0.2.0}, recovery=104ms incl. spawn
C state survived               PASS         0ms  pre-kill session token + schedule still valid after SIGKILL restart
D cycle 1/3                    PASS       107ms  SIGKILL->/ping recovery 107ms (port-free 0ms)
D cycle 2/3                    PASS       106ms  SIGKILL->/ping recovery 106ms (port-free 0ms)
D cycle 3/3                    PASS       106ms  SIGKILL->/ping recovery 106ms (port-free 0ms)
D state after cycles           PASS         0ms  session + schedule still valid after all cycles
D zombies                      PASS         0ms  no Z-state children among 5 spawned pids; ps-alive(excl. current)=none

================ DRILL REPORT ================
phase                          result      ms  note
--------------------------------------------------------------
A boot                         PASS       118ms  /ping 200 {winkit:true, version:0.2.0}
B pairing                      PASS         2ms  POST /auth/pair 200, session token issued (len 43), method=code
B session persisted            PASS         0ms  /var/folders/tk/8pxhdgm91j3cn59vq8p80_lh0000gn/T/winkit-drill-home-j0WXz9/sessions.json exists with >=1 session digest
B schedule persisted           PASS         2ms  id=s-17dcc0acaacd round-trips via GET and scheduler.json
B heartbeat                    PASS         67ms  host.alive age 67ms at run/default/host.alive
B runs list                    PASS         0ms  GET /runs -> 200, 0 runs
B journal file                 SKIP         0ms  no .ndjson journal exercised (0 found in runs/); POST /runs requires a Docker VM + Claude Code run — not forced in soak-lite. Journal survival belongs to the 24h soak.
C SIGKILL + port free          PASS         3ms  exit signal=SIGKILL, port 17879 free after 1ms
C restart + /ping              PASS       104ms  /ping 200 {winkit:true, version:0.2.0}, recovery=104ms incl. spawn
C state survived               PASS         0ms  pre-kill session token + schedule still valid after SIGKILL restart
D cycle 1/3                    PASS       107ms  SIGKILL->/ping recovery 107ms (port-free 0ms)
D cycle 2/3                    PASS       106ms  SIGKILL->/ping recovery 106ms (port-free 0ms)
D cycle 3/3                    PASS       106ms  SIGKILL->/ping recovery 106ms (port-free 0ms)
D state after cycles           PASS         0ms  session + schedule still valid after all cycles
D zombies                      PASS         0ms  no Z-state children among 5 spawned pids; ps-alive(excl. current)=none
--------------------------------------------------------------
TOTAL: 14 PASS, 0 FAIL, 1 SKIP  ->  exit 0
temp home removed: true; spawned pids: 31224,31282,31340,31400,31458
exit=0
```

Ran twice back-to-back (before/after a cleanup edit): identical 14/0/1, recovery
104–107 ms every cycle — deterministic, not a lucky boot.

## What this proves (and doesn't)

Proves: the daemon process itself is kill-safe at the HTTP/persistence layer —
SIGKILL loses nothing it had flushed (`sessions.json`, `scheduler.json`,
heartbeat), the port is freed instantly, restart on the same home/port is
~105 ms with zero `EADDRINUSE`, and no zombies accumulate across rapid cycles.
`autonomousBoot()`/`schedulerBoot()` resume paths run on every restart above
(empty stores here, so this proves the boot path, not resumed work).

Does **not** prove: anything inside a VM. No Docker, no container, no Claude
Code run, no journal `.ndjson`, no scheduler firing, no pool, no secret proxy.

## What Phase 0 still needs (per 02-plan.md)

1. **0.1 supervisor unit** — this harness restarts the daemon by hand; production
   needs the launchd/systemd unit with backoff so `kill -9` self-heals unattended.
   The drill then becomes its acceptance test (kill the supervised daemon, watch
   the unit revive it).
2. **0.5 real 24h soak** — autonomous cycles against a scoreboard with injected
   daemon/VM/Docker kills; journal `seq` monotonicity + 0 phantom runs checked
   over `~/.winkit/runs/*.ndjson` (the SKIP row above becomes PASS/FAIL there).
3. **0.2 run-silence watchdog** — hung Claude Code inside a live VM; needs a real
   run to exercise.
4. **0.3 workspace VM probe/recycle + 0.6 cold-boot drill** — container kill,
   `vm.sock`, CDP :9222, host reboot variance (Colima vs Docker Desktop).
5. **0.4 provider probe/exclude** — `scripts/probe-profiles.mjs` against the
   rotated keys noted in WHY.md:109.
