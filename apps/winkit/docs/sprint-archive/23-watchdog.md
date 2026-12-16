# 23 — Run-silence watchdog (WATCHDOG BUILDER-23)

External, read-only, filesystem-based detector for Claude Code runs that go silent
inside a live VM. It implements the *detection* half of `sprint/02-plan.md` Phase 0 §0.2
("a run that goes silent inside a live VM (hung CC, stalled MCP) is never detected")
from outside the daemon, using only evidence the daemon already writes to disk.
It deliberately does **not** implement §0.2's in-daemon actuation (kill the run, emit an
event, let the autonomous cycle retry) — that needs a daemon change in `startRun()`,
which is out of scope here (`No source edits outside sprint/23-*`). What this gives
Phase 0 today: a detector/alert layer, a soak-evidence tool ("zero runs stuck `running`
> watchdog window"), and a precise specification of what the daemon-side version must
be able to see that a filesystem watcher cannot (see Gaps).

Files:

- `sprint/23-watchdog.mjs` — the watchdog (pure Node builtins, no dependencies)
- `sprint/23-watchdog.test.mjs` — 10 tests, `node --test sprint/23-watchdog.test.mjs`
- this document

## Usage

```bash
node sprint/23-watchdog.mjs --once                              # one pass, print table, exit 0
node sprint/23-watchdog.mjs                                     # loop: poll every 10s forever
node sprint/23-watchdog.mjs --runs-dir ~/.winkit/runs \
  --warn-after-sec 120 --stall-after-sec 600 --interval-sec 10 \
  --log sprint/23-watchdog.log --webhook https://example.invalid/hook
node sprint/23-watchdog.mjs --once --fail-on-stall              # exit 3 if any run is stalled
```

Environment fallbacks: runs dir from `WINKIT_WATCHDOG_RUNS_DIR` / `WINKIT_RUNS_DIR` /
`$WINKIT_HOME/runs` / `~/.winkit/runs`; webhook from `WATCHDOG_WEBHOOK_URL` /
`WINKIT_WATCHDOG_WEBHOOK_URL` / `SUPERVISOR_WEBHOOK_URL` (same name the 04-supervisor uses).

Exit codes: `0` report printed · `2` usage error or refused `--act` · `3` `--fail-on-stall`
with a stalled run · `1` runtime error. A stalled run's mere presence does not change the
exit code unless `--fail-on-stall` is given — a monitoring tool should not be conflated
with a gate by default.

Each poll prints a table (`run | last-event-age | verdict | state | last-event`) and a
one-line summary. Verdict *transitions* (and first sightings) are appended as JSONL to
`--log` (default `sprint/23-watchdog.log`, `--no-log` disables). On a transition **to**
`stalled`, the webhook is POSTed a JSON payload, deduped per run by
`--webhook-cooldown-sec` (default 900s): a run that stays stalled re-alerts at most once
per cooldown window.

## Evidence sources in the real daemon (`public/winkit.mjs`, grepped 2026-12-16)

| Evidence | Where | How the watchdog uses it |
|---|---|---|
| Runs dir `RUNS_DIR = $HOME/runs`, `HOME = $WINKIT_HOME \|\| ~/.winkit` | lines 10235, 40 | Default `--runs-dir`; `$WINKIT_HOME` honoured so isolated test homes work |
| Journal frames `{...event, seq: ++seq, t: Date.now()}` appended to `<id>.ndjson` | `RunJournal.append`, line 10319 | Last-event time = newest parseable frame's `t` (scanned backwards from the tail; full re-read fallback for >1 MiB tails). Frame `type`/`event` shown in the table |
| `<id>.meta.json` written by `writeMeta()` on construction and on `finish()` | lines 10313–10338 | Run state. **Not** used for last-event time: `lastSeq` on disk lags while a run is live, because `writeMeta()` is not called per append |
| Terminal statuses `completed` / `error` / `stopped` with `endedAt`, set only by `finish()` | line 4934 (`journal.finish(stopped ? "stopped" : exitCode === 0 ? "completed" : "error", …)`), line 4554 | Completion evidence → verdict `done`, however old the last event is. Any non-active status with a parseable `endedAt` also counts (daemon only writes `endedAt` on finish) |
| Meta recorded at start: `pid: process.pid` (the **daemon** pid), `workspaceId`, `turnId`, `prompt` (≤2000 chars), `sessionId` | line 4541 | `pid` corroborates daemon-death (below). `prompt` is never read — a watchdog has no business re-reading user prompts |
| `runStatus()`: live workspace run → `running`; meta `running` with no live owner → reconciled `error` ("daemon restarted while run was active") | lines 4989–5000 | Mirrored conceptually: on-disk `running` is *not* trusted as proof of life |
| `pruneRunJournals()`: a `running`/`paused` journal whose recorded pid is dead is finalised immediately; without a pid only after `RUN_STALE_MS` (24 h) | lines 10436–10467 | Mirrored read-only as the pid-dead inference (below), minus the 24 h wait the daemon needs because it mutates state |
| `touchHostHeartbeat()` → per-workspace `run/host.alive`, every 15 s | lines 9348–9352, 13633 | **Not used.** It proves the *daemon* is alive (0.1's job; the 04-supervisor watches `/ping`), not that a *run* is progressing. Correlating it per-run would need workspace-dir mapping for no extra run-liveness signal |
| Routes: `POST /runs` (new detached run), `GET /runs`, `GET /runs/:id/status`, `GET /runs/:id/stream`, `POST /runs/:id/stop` | lines 13330–13351 | Observation exists; actuation for restart does not (next section) |
| Retention: journals pruned after 7 days (`RUN_RETENTION_MS`) | line 10234 | Disappearing runs are forgotten quietly; that is normal pruning, not a verdict |

Real-dir audit (read-only, this build): `~/.winkit/runs` holds **24 journals** —
`completed` ×10, `error` ×11, `stopped` ×3, all with `endedAt` and a recorded pid, and
`meta.lastSeq` equal to the last frame's `seq` in all 24 (expected: `finish()` rewrites
meta). `--once` against it reports `{"done":24}` (table head in Verification below).

## Silence policy (`evaluateRun`, exported pure function)

```js
evaluateRun({ nowMs, lastEventMs, runState }, thresholds)
  -> { verdict: 'alive'|'silent'|'stalled'|'done'|'unknown', idleMs, reason }
```

`thresholds` accepts `{warnAfterMs, stallAfterMs}` or `{warnAfterSec, stallAfterSec}`
(defaults 120 s / 600 s — the stall default matches §0.2's "no stream event for N minutes
(default 10)"). `runState` is a status string or `{status, endedAt, pidAlive}` as built
by `scanRuns`. Rules, in order:

1. **Terminal** (`completed|error|stopped|…`, or `endedAt` with a non-active status) → `done`.
2. **No event timestamp at all** → `unknown` (idle `null`).
3. **Recorded daemon pid dead + last event at/past the warn threshold + active/paused** →
   `done`, reason stating this is *inferred* from daemon semantics (mirroring
   `pruneRunJournals`), not observed from the run. A seconds-old event from a just-died
   daemon is still reported from its age (`alive`), because a Claude Code process inside
   the VM can briefly outlive its controller.
4. **Idle < warn** → `alive`. (Future timestamps from clock skew clamp idle to 0.)
5. **Paused** → `silent` at any age: a paused run is silent *on purpose*; calling it
   stalled would be a false accusation by design.
6. **Warn ≤ idle < stall** → `silent`.
7. **Idle ≥ stall + still-active state** → `stalled`. Boundaries are inclusive exactly as
   written: idle == warn is already `silent`; idle == stall is already `stalled`.
8. **Idle ≥ stall + completion unknown** (no meta, unreadable meta, or an unrecognised
   status) → **`silent`, capped**, reason `completion unknown … verdict capped at silent,
   not stalled`. This is the honesty rule: absence of events plus absence of state is
   not proof of a hung run — it is also what a finished run whose meta was lost, or a
   journal being pruned mid-read, looks like.

Last-event derivation per run: newest parseable frame's `t` → else `.ndjson` mtime →
else `.meta.json` mtime. Malformed lines (torn final appends while the daemon is
mid-write, embedded garbage) are counted and skipped; scanning continues to earlier
valid frames. Empty `.ndjson` and meta-only runs therefore still classify via mtime.

## Actions: report-only, and why `--act restart` refuses

**There is no daemon route to resume or restart an existing run.** Grep of
`public/winkit.mjs` routes (lines 13330–13351) shows exactly: `POST /runs` starts a
*new* detached run, `GET /runs/:id/status` / `GET …/stream` observe, `POST /runs/:id/stop`
stops (kills Claude Code in the VM via `stopRun`, lines 4981–4987). The look-alikes do
not qualify:

- `claude --resume <sessionId>` (line 4816) is a CLI flag for a **new** run started via
  `POST /run` with a caller-supplied prompt/session — restarting a stalled run that way
  would require reconstructing its original prompt (meta stores at most 2000 chars,
  line 4541) and guessing the right workspace/body. That is faking a restart.
- `POST /hitl/resume` ends a human takeover; it does not touch run processes.
- `autonomousBoot()` / `schedulerBoot()` (lines 13635–13636) resume *supervisors and
  schedules* internally at daemon boot. They are daemon-internal recovery, not an API,
  and §0.2's retry is the autonomous cycle starting a fresh run on its own schedule.

So `--act restart` is implemented as an explicit refusal (exit 2, message quoting the
route evidence), and the watchdog never kills anything. `--act report` is the only
supported value. If Phase 0.2 lands a real route (e.g. an authenticated
`POST /runs/:id/resume` or the in-daemon kill+retry), `--act restart` is the seam to
wire it into — with the same evidence discipline: only act on `stalled`, never on
`silent`-capped verdicts.

## Verification (this build, 2026-12-16)

```
$ node --check sprint/23-watchdog.mjs && node --check sprint/23-watchdog.test.mjs
$ node --test sprint/23-watchdog.test.mjs
✔ evaluateRun: exact threshold boundaries (running)          (119999 alive / 120000 silent / 599999 silent / 600000 stalled)
✔ evaluateRun: completion evidence beats silence; unknown completion caps at silent
✔ evaluateRun: paused never stalls; dead daemon pid finalises only past warn
✔ evaluateRun: unknowns, future timestamps, seconds-form thresholds, validation
✔ scanRuns: alive/silent/stalled/done/orphan/paused/malformed classification   (10 utimes-controlled fixtures)
✔ scanRuns: empty dir is empty (not an error); missing dir is flagged soft
✔ CLI --once: empty dir exits 0 cleanly
✔ CLI --once: classification table, JSONL transitions, --fail-on-stall exit 3
✔ CLI --act restart refuses with exit 2 and a clear reason (no daemon route exists)
✔ RunWatchdog: stall webhook fires once per cooldown window; log only on transitions
ℹ tests 10 · pass 10 · fail 0
```

Against the real `~/.winkit/runs` (read-only, `--no-log`):

```
[watchdog] 2026-12-16T02:57:16.869Z poll #1 runs-dir=/Users/yaeger/.winkit/runs
run                                   last-event-age  verdict  state      last-event
------------------------------------  --------------  -------  ---------  ---------------------
036baf73-4215-450c-82e2-818597bcc6f3  2d02h           done     completed  winkit/checkpoint
0597472b-48eb-4729-840a-8442764de017  2d02h           done     error      winkit/checkpoint
e7b2b720-3757-4c63-b32f-0c5a1fc4f9d6  2d02h           done     error      winkit/checkpoint
051dba7f-db2a-4e02-9ebd-9af90a17c1f6  2d02h           done     error      winkit/checkpoint
c09cfa62-eb0b-43b1-9a5e-35c823190657  2d02h           done     error      winkit/checkpoint
…                                    (24 rows, all done)
[watchdog] summary: {"done":24}   exit=0
```

Loop mode smoke: `--interval-sec 1 --max-polls 2` → two polls, `{"done":24}` both, exit 0.
`--act restart` → exit 2 with the refusal text. Missing runs dir → warning, empty table,
exit 0 (the dir may simply not exist yet on a fresh host; a *present but unreadable* dir
is reported in `errors` the same soft way — silence about a broken watcher would be worse,
so it goes to stderr on every poll rather than hiding in the table).

## Gaps — what a real 24/7 deployment still needs

1. **Detection is not recovery (the §0.2 gap proper).** This watchdog can prove a run
   went silent; it cannot safely restart it (no route, above) and must not kill it
   (mandate + no-kill design). True 24/7 needs the daemon-side piece §0.2 specifies:
   inside `startRun()`, no stream event for N minutes while `status=running` → stop the
   run through the existing internal path, emit a journal event, and let the autonomous
   cycle retry with backoff. The external watchdog then becomes the independent
   cross-check/soak instrument, not the actuator.
2. **No per-run heartbeat exists, so silence is ambiguous.** A healthy long tool call,
   a model thinking for minutes, or — most importantly — a run legitimately **waiting
   on a human**: the in-VM PreToolUse hook can hold a run for high-stakes approval
   (`WINKIT_APPROVAL_TIMEOUT_MS`, default 15 min in `vm/pretool-hook.cjs`) and HITL
   takeover pauses agent input for arbitrarily long. None of that changes run meta
   status away from `running`, and the journal may receive no frames meanwhile, so an
   external watcher can false-positive `stalled` on a run politely waiting for a human.
   The daemon-side watchdog must exempt HITL-held/approval-waiting runs; a filesystem
   watcher can only see the HITL lock indirectly (workspace `run/hitl.lock` +
   `host.alive`), which is why this build caps uncertainty at `silent` whenever state
   is not known-active instead of reaching for `stalled`.
3. **A daemon heartbeat/status route would fix (2) properly.** `GET /runs/:id/status`
   today returns `lastSeq` (live) or meta (dead) — no `lastEventAt`, no proc-liveness,
   no held-by-human flag. Adding `lastEventAt`, `procAlive`, and `hitlHeld` to that
   payload (daemon-side, not done here) would let an external watchdog distinguish
   *hung* from *waiting* with evidence instead of thresholds, and would extend
   watching to hosted-VPS daemons where there is no local `~/.winkit/runs` to tail.
   Until then this watchdog is local-filesystem only, by design and by limitation.
4. **Filesystem races are handled conservatively, not eliminated.** The daemon appends
   with `appendFileSync` and rewrites meta with `writeFileSync` (neither atomic):
   a poll can catch a torn last line (counted as malformed; earlier frames still
   classify the run) or a half-written meta (→ status unknown → capped `silent`).
   The failure direction is always *under*-claiming, never a false `stalled`.
5. **pid evidence has limits.** Meta `pid` is the daemon pid on the same host (local
   mode). Pid reuse can make a dead daemon look alive (→ falls back to pure age
   thresholds, still correct-ish), and in hosted mode the pid belongs to the VPS
   daemon, unreachable from a local watcher — another reason the API route in (3)
   is the real fix.
6. **Operational plumbing still owed by the deployer:** run it under the same
   supervisor story as §0.1 (launchd/systemd, or as a child of `sprint/04-supervisor.mjs`
   via `SUPERVISOR_CHILDREN_JSON`, which also gives the JSONL watch log size-rotation —
   the watchdog's own `--log` file is append-only and unbounded if run standalone),
   and point `--webhook` at something a human actually reads. A stall alert with
   nowhere to go is just a log line with ambitions.
