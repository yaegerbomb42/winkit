# 86 — Merge-ready `/health` daemon patch (generated, temp-tree verified, NOT applied)

**Deliverable:** `sprint/86-health.patch` — a unified diff generated
mechanically with `git diff` from an edited temp mirror (never hand-written
against the real file), root-relative `a/apps/winkit/public/winkit.mjs`.
**The real daemon was not edited:** md5 before and after this build is
identical (`f490fb24d2c5fe54cf5ff90a494152c1`). The orchestrator merges.

Context: sprint/52 built the prototype (`buildHealth` pure function +
handler gated by the real daemon policy) but the route was never added to
the daemon. This patch wires 52's logic into the real daemon, inlined
(single-file daemon — no sprint imports), using only existing daemon-internal
sources.

## Patch summary (2 hunks, +82 lines, 0 deletions)

**Hunk 1 — helpers after `listRuns()` (~line 5060):**
`HEALTH_MIN_FREE_BYTES` (1 GiB), `HEALTH_STALL_MS` (600_000), `healthCount`,
`healthVmPool()`, `daemonHealthSnapshot()`, `buildHealth()`,
`healthHttpStatus()` — the pure readiness logic adapted from
`52-health.mjs` (`normalizeDocker`/`normalizeVmPool`/`normalizeRuns`/
`normalizeDisk` collapsed into the daemon-wired snapshot builder; rules and
precedence identical to 52: not-ready > degraded > ready).

**Hunk 2 — route after `/ping` (line 13274):**
```js
if (p === "/health" && req.method === "GET") { const h = buildHealth(daemonHealthSnapshot()); return json(res, healthHttpStatus(h), { ...h, version: VERSION, uptimeMs: Math.floor(process.uptime() * 1000) }); }
```
Placement is load-bearing: it sits **after** the router's existing
`validateRequest(policy, req)` gate (line 13268 — Host/Origin enforced,
421/403 exactly like every other route incl. `/ping`) and **before**
`authenticate()` (line 13296), mirroring `/ping`: unauthenticated but
policy-gated infrastructure. `/ping` itself is untouched.

**Payload (enumerated fields only — exactly 7 top-level keys):**
`{status, ready, degraded, checks:{daemon:{up}, docker:{status},
vmPool:{total,ready,status}, runs:{active,stalled,waiting},
disk:{freeBytes,minFreeBytes,status}}, reasons, version, uptimeMs}`.
Run metas are **counted, never spread** (52's structural lesson — persisted
meta carries the run prompt). Status codes per 52 spec: `ready`/`degraded`
→ 200, `not-ready` (disk < 1 GiB, or daemon reported down) → 503.

## Source wiring map (each health field → real daemon helper at generation time)

| Health field | Real source | Notes |
|---|---|---|
| `daemon.up` | always `true` (handler only runs while serving; 52 default) | — |
| `docker.status` | `state.docker` / `state.dockerError` (state init ~L1717; maintained by `tick()` probing `docker version --format {{.Server.Version}}` every 1.5s, ~L1900) | `ok`/`down`/`unknown` (pre-first-tick) — no per-request exec |
| `vmPool.total/ready/status` | `poolStatus()` (L3187): `size`→total, `claimable`→ready; disabled pool ⇒ `{0,0,"empty"}` (neutral, per 52) | below size ⇒ degraded |
| `runs.active` | live `workspaces` map (`w.run`, the `startRun` slot) | persisted metas alone never count active |
| `runs.waiting` | live run + `runStatus(runId).hitlHeld` (L5023; `runHitlHeld` L5012: HITL lock or pending approval) | waiting-on-human is healthy, neutral |
| `runs.stalled` | live: not held && last event (`runStatus.lastEventAt`, journal tail) older than `HEALTH_STALL_MS`; **orphans**: persisted meta `status:"running"` with no live run, counted stalled when dead-pid or pid-less ≥ `RUN_STALE_MS` (L10525) — the same stale definition as `pruneRunJournals` (L10527), whose boot pass finalizes such metas | counts only; meta never spread |
| `disk.freeBytes` | `hostFreeDiskGb()` (L2179, `statfsSync(bavail×bsize)`) × `GIB`; null ⇒ `unknown` ⇒ degraded | `< HEALTH_MIN_FREE_BYTES` (1 GiB) ⇒ not-ready |
| `version` / `uptimeMs` | daemon `VERSION` const; `process.uptime()` | — |

One honest divergence from 52's sketched builder, documented here: 52
counted stalled from `listRuns()` statuses. In the real daemon,
`runStatus()` *downgrades* persisted `running` metas to `error`
(“daemon restarted while run was active”, L5041), so a listRuns-only stall
counter can never see restart-orphaned runs — which are precisely the
stalled runs a readiness probe should surface. The patch therefore counts
orphans directly from meta files (bounded `readdir` + `loadRunMeta`),
mirroring `pruneRunJournals`' own stale predicate. Live-run stalling keeps
52's rule (active ∧ ¬hitlHeld ∧ lastEventAt >10m old).

## Temp-tree verification transcript (real patched daemon)

Mirror: `cp -R public shared vm` into a temp tree with `git init` + pristine
commit → edited → `git diff` = this patch → `git checkout` → `git apply` →
`node --check` OK → booted with temp `WINKIT_HOME`, ephemeral port 17861,
`WINKIT_DEFER_DOCKER_START=1`:

```
$ curl :17861/ping
{"winkit":true,"version":"0.2.0"}                       ← byte-exact, unchanged
$ curl :17861/health
{"status":"ready","ready":true,"degraded":false,
 "checks":{"daemon":{"up":true},"docker":{"status":"ok"},
           "vmPool":{"total":0,"ready":0,"status":"empty"},
           "runs":{"active":0,"stalled":0,"waiting":0},
           "disk":{"freeBytes":138790670336,"minFreeBytes":1073741824,"status":"ok"}},
 "reasons":[],"version":"0.2.0","uptimeMs":537}          HTTP 200
$ curl -H "Host: evil.example:17861" :17861/health    → 421 {"error":"misdirected host"}
$ curl -H "Origin: https://evil.example" :17861/health → 403 {"error":"origin not allowed"}
```

**Stalled fixture (seeded after boot, real code path):** a fabricated orphan
meta (`status:"running"`, `startedAt` 2h ago, dead pid 999999999, prompt
planted) at `<home>/runs/<uuid>.meta.json` — the shape `pruneRunJournals`
itself would finalize. Result:

```
$ curl :17861/health
{"status":"degraded",…,"runs":{"active":0,"stalled":1,"waiting":0},…,
 "reasons":["1 run(s) stalled"],…}                       HTTP 200
secret-scan: "SECRET-PROMPT-DO-NOT-LEAK-xyz" absent from body (grep count 0)
top-level keys: checks, degraded, ready, reasons, status, uptimeMs, version  (exactly the enumerated set)
SIGTERM clean
```

Note the seeding subtlety, discovered honestly: seeding *before* boot does
**not** work — boot runs `pruneRunJournals()` (L13760), which finalizes
dead-pid orphans to `error` before any probe. Seeding after boot works
because the next prune is 6h out (L13761). A live-run stall (the other
counter path) cannot be fixture-driven without a real VM run; its predicate
is 52's, unit-proven there.

**Negative control (unpatched temp daemon, port 17862):** `/ping` identical;
`/health` → **`401 {"error":"unauthorized"}`** — deviation from the expected
404, reported honestly: the real router authenticates before its 404
fallthrough (L13731), so an unauthenticated probe to an unpatched daemon
stops at the auth gate. Either way: no health payload exists pre-patch
(verified: zero `/health` occurrences in pristine source).

## Merge instructions (orchestrator)

From the **repo root** (`/Users/yaeger/Desktop/winkit`):

```bash
git apply apps/winkit/sprint/86-health.patch
node --check apps/winkit/public/winkit.mjs
```

No `--directory`, no fuzz expected (patch generated against current source;
if the daemon moved under it, `git apply` will say so rather than corrupt).
Post-merge smoke: boot daemon, `curl localhost:7777/ping` (byte-compat),
`curl localhost:7777/health` (shape above). Rollback: `git apply -R`.

## Residual / follow-ups (not in this patch)

- `scripts/supervisor.mjs` (sprint/04) could consume `/health` (status +
  reasons) instead of `/ping` alone — consumer change, intentionally out of
  scope here; `/ping` remains byte-compatible for existing consumers
  (`scripts/dev.mjs` `winkitDaemonAlive`).
- The orphan-stall counter duplicates a slice of `pruneRunJournals`'
  predicate; if that predicate changes upstream, keep the two in sync
  (comment in the patch says so).
- Disk `not-ready` threshold is a const (1 GiB), mirroring 52; env-tuning
  it is a one-line follow-up if desired.
