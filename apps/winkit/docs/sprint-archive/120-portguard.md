# 120 — Port guard: read-only probes + supervisor handover plan

Identifies exactly what is listening on the winkit ports, proves the running
daemon's generation, and prints a safe standalone→supervisor handover sequence.
**This tool never signals any process** (source-grep-enforced in tests): every
`kill`/start command in `plan` output is an OPERATOR step with a
`<DAEMON_PID>` placeholder — a pid observed during a probe is evidence from
that moment, never baked into a copy-paste signal command.

```bash
node sprint/120-portguard.mjs probe     [--ports 3000,7777,7799] [--json]
node sprint/120-portguard.mjs plan      [--target supervisor]
node sprint/120-portguard.mjs verify    # post-handover assertions, exit 1 on any FAIL
```

HTTP probes are plain fetches to `127.0.0.1:<port>` (Host header correct by
construction for the daemon's 421 host rules, no Origin sent, 1.5s timeouts).
Process ownership is best-effort `lsof`+`ps` parsing (read-only).

## Findings on this machine (real probe, quoted)

```
PORT PROBE 120 (read-only)
  3000  free               connection refused / no listener
  7777  winkit-old         /ping winkit:true; /health 401 = pre-health-patch daemon (route falls through to auth) pid=31730 cmd=node ppid=1 etime=41:34
  7799  free               connection refused / no listener
```

- **7777 is a pre-health-patch winkit daemon** (version 0.2.0): `/ping`
  answers `{winkit:true}` but `/health` returns 401 — its code predates the
  sprint-86 `/health` readiness route (current source has it pre-auth beside
  `/ping`, `public/winkit.mjs:13378`). This confirms the 112 plan's
  "owned-by-winkit" note with a generation attached: the live standalone
  daemon predates the recent patches, so 63/75 drain behavior should **not**
  be assumed for it (see risks).
- **3000 free** (no web), **7799 free** (no supervisor) — the handover has
  clear runways on both ports it will own.
- Owner at probe time: pid 31730, ppid 1 (detached/adopted), node, etime
  ~41m. This pid is *evidence from audit time only*; the printed plan
  re-discovers it live (step 1) because pids go stale.

Identity classes: `winkit-new` (ping + `/health` ready|degraded|not-ready),
`winkit-old` (ping + `/health` 401), `supervisor` (`/health` children[]),
`web-next` (x-powered-by Next.js), `foreign` (other HTTP, server/peek shown),
`listening-unknown`, `free`. `verify` currently FAILs correctly on this
machine (health-ready, supervisor-children, web-root all absent) — it is the
post-handover assertion tool, not a health check of the pre-handover state.

## Handover runbook (operator-executed; tool prints, never signals)

1. **Discover** the pid fresh: `lsof -nP -iTCP:7777 -sTCP:LISTEN`, then
   `ps -p <DAEMON_PID> -o pid=,ppid=,comm=,etime=` — confirm it's the winkit daemon.
2. **Check active runs first**: UI if web is up, or
   `grep -l '"status":"running"' ~/.winkit/runs/*.meta.json`.
   This tool deliberately never reads your operator token, so its own
   `/runs` view stays 401 — the active-run judgement is the operator's.
3. **Ensure prod build**: `npm run build` in `apps/winkit` (supervisor prod
   runs `next start`; without `.next` the web child restart-loops).
4. **Stop standalone**: `kill -TERM <DAEMON_PID>`, then wait for the port to
   free. TERM only, never -9.
5. **Start supervisor** (pick one): foreground
   `node scripts/supervisor.mjs --mode prod` (tmux/nohup), or
   `launchctl kickstart -k gui/$(id -u)/com.winkit.supervisor` if BUILDER-112
   installed it.
6. **Verify**: `node sprint/120-portguard.mjs verify` (expect daemon-ping +
   health-ready + children running + web 200).

**Rollback:** stop the supervisor (Ctrl-C foreground, or
`launchctl bootout gui/$(id -u)/com.winkit.supervisor`), restart standalone
exactly as before —
`cd apps/winkit && WINKIT_HOME=$HOME/.winkit node public/winkit.mjs http://localhost:3000 --no-open` —
then re-run `probe` to confirm the pre-handover state.

**Data safety:** sessions, journals, and workspace files live in `~/.winkit`
on disk and survive the process swap untouched — the 31/38/65/71 drills
proved snapshot/restore/boot/pair on restored homes with session counts
preserved. Only port ownership changes hands.

## Risks (stated plainly)

- **In-flight Claude runs are interrupted by the stop.** SIGTERM to the
  standalone daemon ends SSE/idle quickly, but a live run is stopped via
  `stopRun` semantics and its journal is left for the next daemon to mark
  errored — it is not resumed mid-turn (38/65 evidence). Resumable sessions
  can continue via `--resume` under the new daemon serving the same home.
  Because today's live daemon is pre-patch, do **not** assume the 63/75
  drain improvements apply to it; drain/check active runs first (step 2).
- The supervisor's web child in prod falls back to `npm start` if the local
  `next` binary is missing (`scripts/supervisor.mjs` header) — still build
  first (step 3) for a deterministic start.
- `/health ready` after handover doubles as a version check: it proves the
  supervisor-spawned daemon is current code, not the pre-patch binary.

## Tests

`node --test sprint/120-portguard.test.mjs` — **8/8 pass**, stub HTTP servers
on ephemeral loopback ports only (new daemon, old daemon, foreign service,
free port): classification matrix exact (ready/degraded/not-ready/old/
supervisor/web/foreign/unknown), lsof/ps parsers, probe integration,
handover-plan shape (operator-only steps, `<DAEMON_PID>` placeholder with no
numeric pid in any signal command, rollback present), verify PASS against
all-good stubs and FAIL (health/supervisor/web) against the old-daemon
fixture, and a source guard asserting this file contains no process-signalling
calls. No real process was signalled or probed destructively at any point.
