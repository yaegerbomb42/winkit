# 34 — Run-status heartbeat fields (HEARTBEAT BUILDER-34)

Merge-ready proposal + working prototype for enriching `GET /runs/:id/status` so the
23-watchdog and the UI can distinguish **alive / silent / stalled / waiting-on-human /
done** instead of guessing from journal silence alone. The companion prototype
`sprint/34-heartbeat.mjs` contains (a) the pure truth-table function `statusV2()`,
(b) `applyStatusV2PatchPlan()` returning the exact unified diff for the daemon change
as the string constant `PATCH_PLAN` — **not applied**; the orchestrator merges it —
and (c) a demo HTTP server serving the v2 shape from fixture snapshots.
`sprint/34-heartbeat.test.mjs` proves the truth table, verifies every patch anchor
against the current daemon source, actually `git apply`s the plan to a temp copy of
the daemon and `node --check`s the result, and exercises the demo server via `fetch`.

Line numbers below were verified by grep/read against `public/winkit.mjs` at proposal
time; symbols are the durable anchors if lines drift before merge.

## 1. Current handler (what exists today)

Route dispatch, `public/winkit.mjs:13344–13354`:

```js
const rm = sub.match(/^\/runs\/([^/]+)(?:\/(stream|stop|status))?$/);
…
if (action === "status" && req.method === "GET") {
  const st = runStatus(runId);
  return st ? json(res, 200, st) : json(res, 404, { error: "run not found" });
}
```

`runStatus(runId)`, `public/winkit.mjs:4997–5008` — two branches:

- **Live** (line 5001): run owned by an in-memory workspace →
  `{ runId, status: "running", workspaceId, startedAt, lastSeq, detached }`.
  It already reads the in-memory journal (`const j = journals.get(runId)`, line 5000)
  for `lastSeq` — but exposes no event *time*.
- **Disk** (lines 5004–5007): `loadRunMeta(runId)`; a persisted `running` meta is
  reconciled to `{…meta, status: "error", note: "daemon restarted while run was active"}`
  (line 5006), otherwise the meta object is returned as-is.

What is missing today, and why the 23-watchdog had to cap itself at `silent`:
no last-event timestamp on the API, no owner-liveness bit, and no "a human is holding
this run" bit — so a hung Claude Code and a run politely waiting for an approval
look identical from outside (journal silence in both cases).

## 2. Proposed fields (additive only)

| Field | Type | Computed where | Source |
|---|---|---|---|
| `state` | string | `runStatus()`, both branches | Alias of the existing `status` value, unchanged (`running` live; reconciled `error` for orphaned disk runs; terminal meta statuses thereafter). `status` itself is kept byte-identical for existing clients |
| `lastEventAt` | ISO string \| `null` | Live: in-memory journal. Disk: `journalTailInfo()` tail scan | Live: `j.lastEventAtMs` (new memory-only stamp, below). Disk: newest parseable frame's `t` from `<id>.ndjson`; falls back to `endedAt`, then `null` |
| `lastEventSeq` | number | Live: `j.seq`. Disk: tail scan | Newest frame `seq`; disk fallback `meta.lastSeq \|\| 0`. (`lastSeq` keeps its existing meaning/value in both branches) |
| `procAlive` | boolean \| `null` | `runStatus()` via existing `pidAlive()` (`public/winkit.mjs:9328–9330`) | Liveness of the **recorded pid** (`meta.pid`). `null` only when no pid was recorded. See semantics note below |
| `hitlHeld` | boolean | New `runHitlHeld(w, runId, startedAtMs)` helper in the patch | Real HITL/approval mechanism, §3 |

Everything else in the response is untouched: `runId`, `status`, `workspaceId`,
`startedAt`, `lastSeq`, `detached`, `endedAt` (disk), and the persisted meta fields
the disk branch already spreads — including the existing `running → error`
reconciliation (preserved verbatim, line 5006) and the 404 shape.

### `procAlive` semantics — read this before renaming it

The recorded pid is the **daemon** pid: journals are created with
`pid: process.pid` in `startRun` (`public/winkit.mjs:4549`). So `procAlive` answers
"is the process that owns this journal still around" — exactly the signal
`pruneRunJournals` (line 10446) and the disk-branch reconciliation already use to
decide orphanhood. It does **not** prove the in-VM Claude Code process is alive:
that handle (`w.run.proc`, the `docker exec` spawn at lines 4826–4827) exists only
in memory and is deliberately not conflated into this field. If reviewers want that
bit later, add it as a separate `vmProcAlive` — do not overload `procAlive`.

### Where `lastEventAt` comes from (memory first, journal as source of truth)

- **Live runs:** `RunJournal.append()` already builds the frame
  `const frame = { ...event, seq: ++this.seq, t: Date.now() }` (line 10327).
  The patch adds one memory-only line after it — `this.lastEventAtMs = frame.t;` —
  plus the field's initialisation in the constructor (`this.lastEventAtMs = null;`
  next to `this.seq = 0`, line 10309). **No per-event disk write is added**: the
  NDJSON append on line 10331 and the existing `meta.lastSeq` bookkeeping are
  unchanged; `writeMeta()` (lines 10321–10325) still runs only on construction and
  `finish()`. The in-memory stamp is a cache of the last frame's `t`, nothing more.
- **Disk runs (after daemon restart):** memory is gone, so the patch adds
  `journalTailInfo(runId)` — a bounded tail scan (last 1 MiB, dropping the partial
  first line; full re-read only if no timestamped frame is in the tail) returning
  the newest `{seq, t}`. This mirrors the 23-watchdog's `readJournalTail` exactly,
  so API and watchdog agree by construction. The existing disk-reconstruction path
  `journalFor()` (lines 10433–10441) is left untouched and is *not* used for this —
  `runStatus()` calls `journalTailInfo()` directly on the disk branch.
- `GET /runs` inherits all of the above for free, because `listRuns` (lines
  5010–5020) already maps every entry through `runStatus()` (line 5016).

## 3. `hitlHeld` — the real mechanism (not a proxy)

A run is waiting on a human through two daemon mechanisms, both per-workspace files
on the workspace run dir (section header line 9311):

1. **HITL lock.** `hitlLockPath(w) = path.join(w.runDir, "hitl.lock")` (line 9313).
   `hitlTakeOver()` (lines 9374–9383) atomically writes
   `{since, ts, pid: process.pid, pidNs: "host", by, runId}` (line 9379) — including
   when LoopGuard trips `human_control` (lines 4866–4868). The live check is
   `hitlStatus(w).locked` (lines 9362–9372), which first runs
   `recoverStaleHitlLock()` (lines 9337–9353): a lock older than
   `HITL_STALE_MS` (10 min, line 9326) whose owning pid is dead — or whose
   `host.alive` heartbeat (lines 9356–9360) is stale — is cleared and reported unlocked.
2. **Pending approval.** The in-VM PreToolUse hook writes approval records under
   `approvalsDir(w)` (line 9314); the daemon lists them with `listApprovals(w)`
   (lines 9400–9404) and resolves them in `resolveApproval()` (lines 9406–9416,
   `rec.status !== "pending"` → 409). A record with `status === "pending"` while a
   run is active means the run is blocked in the hook awaiting a human decision
   (the daemon surfaces these as `approval:pending` events, lines 4883–4889).

The patch's `runHitlHeld(w, runId, startedAtMs)` returns true when
`hitlStatus(w).locked` with a lock whose `runId` is absent (legacy locks) or equals
this run, **or** when any pending approval predates nothing — pending approvals are
filtered to `createdAt >= startedAtMs` when both are known, because approval files
are per-*workspace*, so a stale pending file from a previous run must not brand a
fresh run "waiting". Workspace-level ⇒ run-level is sound for the live case because
a workspace runs one run at a time (`if (w.run) return json(res, 409, …)`, line 4542).

Two honest caveats for the merger:

- `hitlStatus()` has a (pre-existing) write side effect: stale-lock recovery may
  unlink `hitl.lock`. Calling it from `runStatus()` therefore can mutate state on a
  GET, but only in the already-defined stale-cleanup case that every HITL route
  already performs. If that matters, swap the helper's first line for a read-only
  reimplementation of the freshness check — behaviour for consumers is unchanged.
- On the disk branch, `hitlHeld` describes the *workspace now*, obtained only if the
  workspace is currently loaded in memory (`workspaces.get(meta.workspaceId)`);
  otherwise `false`. For terminal runs this is cosmetic — the truth table (§4)
  evaluates `done` before `waiting-human`.

## 4. Watchdog `evaluateRun` v2 truth table (`statusV2` in the prototype)

Thresholds: warn 120 s / stall 600 s by default (stall matches plan §0.2's
"no stream event for N minutes (default 10)"). Boundaries are inclusive:
idle == warn ⇒ already past `alive`; idle == stall ⇒ `stalled` when active.
Precedence is top-down, first match wins:

| # | Conditions | Verdict |
|---|---|---|
| 1 | Terminal `state` (`completed\|error\|stopped\|…`), or `endedAt` with a non-active/non-paused state | `done` |
| 2 | `procAlive === false` **and** idle ≥ warn **and** state active/paused | `done` *(inferred — reason says so; mirrors `pruneRunJournals` finalising orphans)* |
| 3 | `hitlHeld === true` (any idle, including ≥ stall, including no event yet) | `waiting-human` |
| 4 | No parseable `lastEventAt` (and not held) | `unknown` (`idleMs: null`) |
| 5 | idle < warn | `alive` |
| 6 | `paused`, idle ≥ warn | `silent` (paused silence is expected; never `stalled`) |
| 7 | warn ≤ idle < stall | `silent` |
| 8 | idle ≥ stall, state `running`/`active`, not held | `stalled` |
| 9 | idle ≥ stall, completion unknown (no/unrecognised state) | `silent` — capped, reason `completion unknown`; v1 honesty rule retained |

Row 2 sits above row 3 deliberately: a held snapshot whose recorded owner pid is
dead is a *stale* lock by the daemon's own recovery rule (§3), not a live hold.
Row 3 sits above all age rules: **waiting-human must never classify as stalled,
even at 24h of silence** (tested at 1h and 24h). `statusV2()` also emits
`{idleMs, reason, lastEventAt (ISO), lastEventSeq, procAlive, hitlHeld, state}`
so the watchdog v2 and UI consume one shape; the *daemon* patch deliberately does
not compute verdicts — classification stays client-side, where thresholds live.

Migration for the 23-watchdog: replace its filesystem scan with polling
`GET /runs/:id/status` (or keep both: API when reachable, FS scan as fallback —
the fields agree by construction, §2). `evaluateRun` v1's `runState` object gains
exactly one input, `hitlHeld`, and one verdict, `waiting-human`; every v1 verdict
for non-held runs is preserved.

## 5. Backwards compatibility

- **Additive only.** No existing field is renamed, removed, or retyped; `status`
  values and the disk-branch `running → error` reconciliation are preserved
  verbatim; persisted meta format and the NDJSON journal format are unchanged
  (the new stamp is memory-only), so downgrading the daemon is safe and journals
  written by either version are readable by the other.
- Old clients (UI, 23-watchdog v1) ignore unknown fields. New clients must tolerate
  `lastEventAt: null` / `procAlive: null` (no pid recorded / no frames yet) and
  should treat `state` as an alias, not a replacement, of `status`.
- `GET /runs` grows the same fields per entry (it funnels through `runStatus()`).
  Cost note for the merger: the disk branch's tail scan reads ≤1 MiB per run; on a
  50-run list that is bounded but real I/O. If list latency ever matters, memoise
  `journalTailInfo` by `(mtimeMs, size)` — do not change the fields to fix it.

## 6. The patch plan (4 hunks, generated — not hand-typed)

`applyStatusV2PatchPlan()` in `sprint/34-heartbeat.mjs` returns the exact diff
(generated via `git diff` from an edited copy of the then-current daemon, so context
and counts are machine-verified; the test suite re-applies it to a fresh copy on
every run). Anchors it is based on, all asserted present in the current source by
the tests: the live return line (5001), the reconciliation line (5006),
`const frame = { ...event, seq: ++this.seq, t: Date.now() };` (10327),
`export function loadRunMeta…` (10424), `const hitlLockPath…` (9313),
`export function hitlStatus(w) {` (9362), `if (a.status !== "pending") continue;`
(4884), and the status route (13351).

To merge:

```bash
cd apps/winkit
node --input-type=module -e "import {applyStatusV2PatchPlan} from './sprint/34-heartbeat.mjs'; import fs from 'node:fs'; fs.writeFileSync('sprint/34.patch', applyStatusV2PatchPlan())"
git apply --check sprint/34.patch && git apply sprint/34.patch
node --check public/winkit.mjs
node --test sprint/34-heartbeat.test.mjs   # anchors + re-application must stay green
```

Hunks: (1) `runHitlHeld` helper + enriched `runStatus()` (both branches);
(2) `RunJournal` constructor stamps `lastEventAtMs = null`;
(3) `RunJournal.append()` stamps `lastEventAtMs = frame.t`;
(4) new exported `journalTailInfo()` tail scan after `releaseFinishedJournals()`.
All new identifiers are function declarations, so calling `journalTailInfo` /
`pidAlive` / `hitlStatus` from `runStatus()` (defined earlier in the file) is safe
under module hoisting — the same pattern `pruneRunJournals` already relies on.

## 7. Prototype & verification

```js
import { statusV2, startDemoServer, applyStatusV2PatchPlan } from "./sprint/34-heartbeat.mjs";
statusV2({ runId: "r1", status: "running", nowMs: Date.now(), lastEventAt: Date.now() - 1000, hitlHeld: true });
// → { …, verdict: "waiting-human", … }   (held beats age, always)
const demo = await startDemoServer(fixtures, { nowMs: NOW });   // ephemeral port
await (await fetch(`${demo.url}/runs/r1/status`)).json();
```

Verified this build (`node --check` on both files; `node --test
sprint/34-heartbeat.test.mjs`):

```
✔ statusV2: alive/silent/stalled boundaries at exactly warn/stall (default 120s/600s)
✔ statusV2: waiting-human is NEVER stalled, even at 1h / 24h silence
✔ statusV2: procAlive=false + old event => done (inferred); fresh event still alive
✔ statusV2: terminal precedence, paused cap, unknown caps, shape + immutability
✔ patch plan: anchors quoted from current daemon source are all present
✔ patch plan: git-applies cleanly to a copy of the current daemon and passes node --check
✔ demo server: GET /runs/:id/status serves all v2 fields; 404 for unknown; /runs lists
ℹ tests 7 · pass 7 · fail 0
```

The third test from the bottom is the merge gate: it copies the *current*
`public/winkit.mjs`, `git apply`s `PATCH_PLAN`, and syntax-checks the result — so if
the daemon drifts, the test turns red before the diff silently rots, and the plan
must be regenerated (the regeneration procedure is exactly §6's first command run
against edited sources; see the generator approach in the builder notes). The real
daemon file is asserted untouched by the test.

## 8. Open questions for the merger

1. **`procAlive` naming.** It is recorded-pid (daemon) liveness, §2. If the name
   misleads reviewers, rename to `ownerAlive` in both patch and prototype before
   merge — the truth table only depends on the boolean.
2. **Actuating on `stalled`.** This proposal still does not actuate: with `hitlHeld`
   available, the §0.2 in-daemon watchdog can now kill-and-retry safely (exempting
   held runs), but that kill path is a separate change. The fields here are the
   evidence layer it needs; the 23-watchdog v2 should alert on `stalled` only,
   never on `waiting-human`.
3. **Approval `runId` linkage.** Approval records from the in-VM hook carry no
   `runId`; the `createdAt >= startedAt` filter is the available approximation.
   If the hook later stamps `runId`, tighten `runHitlHeld` to require it.
