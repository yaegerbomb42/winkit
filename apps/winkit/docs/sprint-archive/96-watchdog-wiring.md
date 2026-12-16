# 96 — Watchdog wiring patch: run escalation inside the real supervisor (temp-verified, NOT applied)

**Deliverables:**
- `sprint/96-watchdog-wiring.patch` (553 lines, mechanically generated via
  `git diff` from an edited temp mirror; `a/scripts/supervisor.mjs` +
  new file `a/scripts/watchdog-escalation.mjs`)
- `sprint/96-watchdog-wiring.test.mjs` (scenario tests, **2 pass** on the
  patched mirror; resolves the supervisor as `../scripts/supervisor.mjs`,
  so fully green in-repo only post-merge — by design)

**Real files untouched:** `scripts/supervisor.mjs` md5
`9b5432bb07c55a8be8f8a26ceacdc682` (the post-91 state) before and after;
`scripts/watchdog.mjs` md5 `332ddc38cbf55c812141fbfb88c5d725` — untouched.
The orchestrator merges.

⚠️ **Naming collision found and avoided during this build:** a real
`scripts/watchdog.mjs` (sprint/23's standalone run-silence CLI, promoted
concurrently today) now exists. The in-supervisor companion therefore ships
as **`scripts/watchdog-escalation.mjs`**, regenerated and re-verified after
the rename; applying the earlier `watchdog.mjs` name would have clashed.

## Default: OFF (chosen and defended)

`--watchdog` is **opt-in** (env `SUPERVISOR_WATCHDOG=1`). Rationale:
- With the flag off, supervisor behavior is byte-for-byte today's (existing
  suite green in both states, zero `/runs` fetches when disabled — asserted
  in tests).
- The watcher adds a credential dependency (operator token file) and a
  periodic authenticated fetch; enabling it is an operational decision a
  24/7 deployment makes explicitly (service unit / supervisor invocation).
- When enabled it is deliberately noisy-free: token-missing and fetch
  failures log once per distinct error, not per tick.

## What the loop does (every `--watchdog-interval-sec`, default 30s)

1. Reads the daemon operator token fresh from `--watchdog-token-file`
   (default `$WINKIT_HOME/token`) — **never logged, never in status/events**.
2. `GET http://127.0.0.1:<daemonPort>/runs` with `Authorization: Bearer …`.
3. Keeps **only enumerated v2 fields** per run (`runId,status,state,
   workspaceId,startedAt,endedAt,lastEventAt,lastEventSeq,procAlive,
   hitlHeld,detached`) — the daemon's persisted-meta branch spreads prompt
   text, so field-picking is the secret boundary (test-planted prompt never
   reaches status or logs).
4. Feeds the inlined 23+34+53 escalation (`scripts/watchdog-escalation.mjs`):
   silent×2 ticks → WARN once per episode; transition into `stalled` →
   report-only `recommend-restart-child` event + webhook
   `{runId,verdict,idleMs,atISO}` (exactly four keys, 900s per-run dedupe);
   `waiting-human` never escalates.
5. Records `watchdog:{enabled,lastRunAt,runs:[{runId,verdict,episodeAgeSec}],
   events:[…≤50]}` in the supervisor status payload (additive).
6. **91 interplay:** a stalled run while the daemon child's own health
   verdict is `degraded` logs one combined warn line — still report-only.

**Boundary (in code comments and here):** no kill authority is added. The
supervisor kills only its own children via existing paths (crash backoff,
91 health threshold). A stalled *run* gets an event + webhook; restarting
it (daemon stop/resume, autonomous supervisor, user action) stays in the
daemon/user domain — exactly sprint/53's contract.

## Auth solution + tradeoff

Supervisor probes today (`/ping`, 91's `/health`) are unauthenticated but
policy-gated; `/runs` requires a session. Options found in the daemon:

- **Operator token file (chosen):** `authenticate()` accepts
  `Authorization: Bearer <token>` where token = contents of
  `~/.winkit/token` directly (scope `workspace`, namespace-unbound — sees
  all runs), persistent across daemon restarts. Supervisor (same OS user,
  same host) reads it per tick — rotation-safe, no exchange round-trip.
- Local-pair exchange (`~/.winkit/local-pair` → scoped session): least
  privilege in principle, but the secret rotates every boot and is deleted
  on daemon exit, sessions expire, and the exchange needs loopback-peer
  handling — more machinery for a same-user local process that can already
  read the token file itself.

Tradeoff stated plainly: the operator token is powerful (workspace scope),
so the supervisor must treat its one read per tick as a credential:
path-configurable, never logged (the supervisor's `logCatch` redaction is a
second line of defense), never echoed to status/webhooks. If that blast
radius is unacceptable for a deployment, run the watchdog with a
local-pair-scoped token instead (the token file just needs to contain a
valid Bearer value — a scoped session token dropped there works unchanged).

## Patch hunks

- **New `scripts/watchdog-escalation.mjs`**: inlined `thresholdsMs` +
  `evaluateRun` (23), `statusV2` (34), `classifySnapshot` +
  `SupervisorEscalation` (53), adapted: no fs journal scanning (daemon API
  is the source), logger/fetch injected by the supervisor.
- **`scripts/supervisor.mjs`**: `os` + companion imports; USAGE/env docs;
  `--watchdog*` flags (`--watchdog`, interval/warn/stall/cooldown/
  token-file) + `SUPERVISOR_WATCHDOG*` env config; escalation construction
  in the `Supervisor` constructor (only when enabled); `watchdogTick()`
  (token read, `/runs` fetch, field picking, escalation tick, episode
  tracking, 91-degraded interplay log); start/stop interval lifecycle;
  additive `watchdog` section in `getStatus()`.

## Verification transcripts (temp mirror, patched copy)

```
existing suite (watchdog disabled — the default):
  ✔ backoff · ✔ parseArgs · ✔ rotation · ✔ integration — tests 4, pass 4, fail 0
enabled-idle smoke (--watchdog, dead daemon port, missing token file):
  watchdog: {enabled:true, lastRunAt:…, runs:[], events:[]}
  log: "watchdog: operator token unreadable …; run escalation idle" (once)
  child stays running; supervisor healthy
new scenarios (sprint/96-watchdog-wiring.test.mjs, stub daemon + webhook sink):
  ✔ alive -> silent WARN once -> stalled recommend+webhook once
    -> waiting-human never escalates; spawnedCount stays 1 (report-only);
    prompt+token absent from status/logs; stub saw only good Bearer hits
  ✔ disabled by default: zero /runs fetches in 1.6s, enabled:false
  tests 2, pass 2, fail 0
patch integrity: reset mirror -> git apply 96-*.patch -> APPLY_OK,
  node --check both files, existing suite 4/4, scenarios 2/2 (post-rename re-run)
```

## Merge instructions (orchestrator)

From the **repo root** (`/Users/yaeger/Desktop/winkit`):

```bash
git apply --directory=apps/winkit apps/winkit/sprint/96-watchdog-wiring.patch
node --check apps/winkit/scripts/supervisor.mjs apps/winkit/scripts/watchdog-escalation.mjs
node --test apps/winkit/tests/supervisor.test.mjs apps/winkit/sprint/96-watchdog-wiring.test.mjs
```

Rollback: `git apply -R --directory=apps/winkit …` (also removes the new
file). Post-merge smoke: start supervisor with `--watchdog` against a live
daemon; confirm `watchdog.enabled:true` in the status payload and a
`lastRunAt` advancing each interval; without `--watchdog`, confirm zero
`/runs` requests at the daemon.

## Limits (carried honestly from 53/75)

- Verdicts ride on daemon v2 fields (`hitlHeld`, `lastEventAt`,
  `procAlive`); an older daemon without them drops to the v1 fallback,
  which **cannot** produce `waiting-human` — held runs then look merely
  silent/stalled. `verdictSource` in events says which path judged.
- All verification here is stub-daemon level: no real VM/provider run was
  driven through silent→stalled end-to-end (53/75 honesty carried over —
  the provider/VM-gated e2e remains the daemon-side autonomous tests'
  domain; this patch only consumes the already-live v2 fields).
- Thresholds are wall-clock seconds from `lastEventAt`; a run whose
  journal tail is unreadable by the daemon reports `lastEventAt: null` →
  verdict `unknown`, which never escalates (conservative by design).
- One escalation instance per supervisor process; multiple supervisors
  against one daemon would each warn/webhook (cooldown is per-process).
