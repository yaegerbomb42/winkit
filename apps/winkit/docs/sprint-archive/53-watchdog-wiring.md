# 53 — Watchdog → supervisor escalation wiring (SUPERVISOR-LEAD BUILDER-52)

Connects the lineage's verdicts to supervisor-style escalation **without editing
`scripts/supervisor.mjs` and without this layer ever killing anything**:

```
daemon GET /runs/:id/status (34-heartbeat fields, live)
  └─ snapshots[] ─▶ SupervisorEscalation.tick(snapshots)
                      ├─ classify: statusV2 (34) when hitlHeld known
                      │            evaluateRun (23) fallback when not
                      ├─ silent ×2 consecutive ─▶ WARN event (once per episode)
                      ├─ transition → stalled ─▶ recommend-restart-child event
                      │                            + webhook {runId,verdict,idleMs,atISO}
                      └─ waiting-human ─▶ (nothing, ever)
        events ─▶ logger / onEvent sink / returned per-tick arrays
```

Prototype: `sprint/53-watchdog-wiring.mjs` (imports `evaluateRun` from
`./23-watchdog.mjs` and `statusV2` from `./34-heartbeat.mjs`, sprint-relative; no
other dependencies). Tests: `sprint/53-watchdog-wiring.test.mjs` (8 tests).

## Escalation policy

Per run, tracked across ticks (verdict, consecutive-silent count, warned flag):

- **`silent` × 2 consecutive ticks → WARN** (`warn-silent` event + log line),
  fired **once per silent episode**: the 3rd, 4th… silent tick does not re-warn,
  and any non-silent verdict (alive, waiting-human, stalled, done) resets the
  counter so a later silent episode warns again. Threshold is configurable
  (`silentWarnThreshold`, default 2).
- **Transition into `stalled` → restart recommendation** (`recommend-restart-child`
  event with `action: "recommend-restart-child"`, `reportOnly: true`), fired on
  **entry** into stalled only — a persistent stall does not re-fire per tick.
  Leaving and re-entering stalled is a new transition and fires a new event.
- **Webhook** (optional, `WATCHDOG_WEBHOOK_URL` /
  `WINKIT_WATCHDOG_WEBHOOK_URL` / `SUPERVISOR_WEBHOOK_URL` env fallback, same
  names the 23-watchdog uses): POSTed only for the stall recommendation, body is
  exactly `{runId, verdict, idleMs, atISO}` — four keys, no snapshots, no state
  dumps, nothing secret-shaped (asserted in tests against both injected-fetch
  captures and a real local HTTP server). Deduped per run by
  `webhookCooldownMs` (default 900 s, the 23-watchdog cooldown shape): within the
  window a re-entry still emits the in-process event but does not re-POST; after
  expiry the next stall entry POSTs again. The dedupe timestamp is stamped before
  the attempt, so a down webhook endpoint cannot cause a per-tick retry storm.
- **`waiting-human` never escalates.** Held-by-a-human runs produce no WARN, no
  recommendation, no webhook at any age (tested at 1h, 2h, 24h held). They also
  reset the silent counter: silence while held is expected silence.
- **Never kills.** REPORT-ONLY by construction: the module contains no
  `process.kill`, no `.kill(`, no `child_process`, no signal names — a test scans
  the source to keep it that way. This is the external-first boundary from the
  backlog: the supervisor (`scripts/supervisor.mjs` / sprint 04 lineage) is the
  only process-killer and only for its own children (daemon/web processes);
  a stalled *run* lives inside the daemon's VM and is acted on — if at all — by
  the daemon's own §0.2 path or a human/orchestrator reading the recommendation
  event. This layer's job ends at a well-formed, deduped, secret-free signal.

## Verdict source: v2 first, honest v1 fallback

Snapshots carrying a boolean `hitlHeld` (the post-34 daemon status shape) are
classified by `statusV2` — the only classifier that can emit `waiting-human`.
Snapshots without the field (pre-heartbeat daemons, FS-derived watchdog records)
fall back to 23-watchdog's `evaluateRun` with `procAlive` mapped from the
snapshot; events and verdicts are tagged `verdictSource: "v1-fallback"` and the
reason states plainly that waiting-human is unknowable on that path. A legacy
snapshot that is elderly and `running` will therefore still recommend — by
design, with the caveat attached, never silently pretending to v2 knowledge.
Thresholds (warn 120 s / stall 600 s defaults) are validated by both lineages'
parsers at construction so a wiring typo fails fast, not mid-soak.

## Induced-transition simulator

`runInducedTransitionSimulation()` drives one run through
alive(5s) → silent(200s) → silent(210s) → silent(220s) → stalled(900s) →
stalled(950s) → waiting-human(3600s, held) → waiting-human(7200s, held), each
tick at its own clock with explicit last-event ages. Observed output
(`node sprint/53-watchdog-wiring.mjs --simulate`):

```
tick#1 alive           events=0
tick#2 silent          events=0
tick#3 silent          events=1   ← warn-silent (2nd consecutive)
tick#4 silent          events=0   ← no repeat
tick#5 stalled         events=1   ← recommend-restart-child + webhook (once)
tick#6 stalled         events=0   ← persistent stall does not re-fire
tick#7 waiting-human   events=0   ← 1h held: never escalates
tick#8 waiting-human   events=0   ← 2h held: never escalates
total events=2: ["warn-silent","recommend-restart-child"]
```

The test suite asserts the same sequence programmatically, the webhook payload's
exact key set, once-per-transition semantics including stall re-entry under
cooldown, per-run counter independence, and the v1-fallback tagging.

## Wiring it into a real loop (deployment sketch, not built here)

A runner holds one `SupervisorEscalation` instance and, per tick (e.g. every
30 s — escalation cadence is independent of the 10 s FS poll in 23-watchdog):

```js
const runs = await (await fetch(`${daemon}/runs`)).json(); // v2 fields since 34
const result = await escalation.tick(runs.runs, { nowMs: Date.now() });
// result.events → logger/alerts; stall events are recommendations for the
// orchestrator (daemon §0.2 kill+retry or autonomous resume), never auto-kills.
```

Until the daemon-side §0.2 actuator exists, the recommendation is the terminal
output of this lineage: a human or the orchestrator decides. That is deliberate —
detection (23) → evidence (34) → readiness (52) → escalation signal (53), with
exactly one killer in the system (the supervisor, for its own children).

## Verification (this build)

```
$ node --check sprint/53-watchdog-wiring.mjs && node --check sprint/53-watchdog-wiring.test.mjs
$ node --test sprint/53-watchdog-wiring.test.mjs
✔ simulator: alive->silent->stalled->waiting-human fires WARN once and recommendation once
✔ silent x2: WARN fires once per silent episode; non-silent verdicts reset the counter
✔ waiting-human never escalates: 1h and 24h held ticks produce no events and no webhook
✔ stalled: recommendation per ENTRY into stalled; webhook deduped by cooldown across re-entry
✔ stall webhook against a real local server: exactly one POST, secret-free payload
✔ classifySnapshot: v2 when hitlHeld present, honest v1 fallback when absent
✔ per-run independence: silent counters and stall state are tracked per runId
✔ report-only guarantee: module source contains no kill/signal/spawn machinery
ℹ tests 8 · pass 8 · fail 0
```
