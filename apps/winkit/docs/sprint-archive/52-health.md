# 52 — Daemon `/health` readiness endpoint (SUPERVISOR-LEAD BUILDER-52)

Prototype + merge-ready proposal for a readiness endpoint on the Winkit daemon.
Today the daemon has only `GET /ping` (`public/winkit.mjs:13247`,
`{ winkit: true, version: VERSION }`) behind the request-security gate
(`validateRequest`, line 13241). `/ping` answers "the process is up" — it cannot
answer "should I start work here". This proposal adds `GET /health` as a strictly
**additive** route: `/ping` is byte-for-byte untouched.

Prototype: `sprint/52-health.mjs` — pure `buildHealth(snapshot)`, a handler factory
`makeHealthHandler({snapshotFn, policy})` gated by the daemon's *real*
`createSecurityPolicy`/`validateRequest`/`corsHeaders` (imported from
`../public/winkit.mjs`), and a demo server on an ephemeral port when run directly.
Tests: `sprint/52-health.test.mjs` (7 tests, all passing — see Verification).

## Readiness truth table (`buildHealth`)

Input is a plain snapshot of enumerated counts/statuses (never spread into the
output — see Secret safety). Output shape is exactly
`{status, ready, degraded, checks:{daemon:{up}, docker:{status}, vmPool:{total,ready,status}, runs:{active,stalled,waiting}, disk:{freeBytes,minFreeBytes,status}}, reasons[]}`.

| Condition | Verdict | Why |
|---|---|---|
| daemon reported down (`daemon.up === false`) | `not-ready` | Nothing serves; probes must stop routing here |
| disk free < 1 GiB (`1024**3`, configurable) | `not-ready` | VM/container creation will fail imminently; starting work is worse than refusing it |
| docker `down`/`unknown` | `degraded` | The daemon still serves the API, pairing, and journals — runs just cannot start. Degraded, not dead |
| VM pool `ready < total` (configured size > 0) | `degraded` | Warm capacity short; existing workspaces unaffected |
| any `runs.stalled > 0` | `degraded` | A hung run needs attention (§53 escalation) but the daemon is still the thing that can fix it |
| disk free unknown / docker unknown / pool unknown | `degraded` | Unknown evidence degrades; it never fakes `ready` |
| pool `total === 0` | neutral (`empty`) | A configured-empty hosted pool is legitimate, not degradation |
| runs `waiting` (held by a human) | neutral | Waiting-on-human is a healthy state (34-heartbeat), not a fault |
| everything known-good | `ready` | — |

Precedence: `not-ready` > `degraded` > `ready`. HTTP mapping
(`healthHttpStatus`): `ready`/`degraded` → **200** (the process is live and
serving; the body carries the nuance), `not-ready` → **503** (orchestrators and
the 04-supervisor's health checker should treat the daemon as unrouteable).
Boundary: exactly 1 GiB free meets the floor (tested); 1 GiB − 1 byte is
`not-ready` (tested).

## Probe matrix (real policy, demo server)

`makeHealthHandler` runs the daemon's own `validateRequest` first (mirroring the
router at lines 13241–13242), so the matrix below is the production gate, not a
reimplementation. Verified empirically against the demo server (ephemeral port,
policy built from the actual bound port):

| Probe | Result |
|---|---|
| Loopback Host (`127.0.0.1:<port>`), no Origin (local curl/probe) | **200** `ready` payload |
| Loopback Host + allowed Origin `http://localhost:3000` | **200** |
| Loopback Host + foreign Origin `https://evil.example` | **403** `{error:"origin not allowed"}` |
| Foreign Host `evil.example:<port>` | **421** `{error:"misdirected host"}` |
| Unknown route | 404; non-GET on `/health`/`/ping` → 405 |

Client note, verified in test: Node `fetch`/undici passes a spoofed `Origin`
through (403 exercised via fetch) but strips a spoofed `Host` header (the server
never sees it) — the 421 case is therefore probed with raw `node:http`
`http.request`, which is also how a hostile/buggy client would actually arrive.
Both paths hit the identical handler and policy.

Placement rationale: the proposed daemon route sits **before** `authenticate()`
(next to `/ping`, line 13247), because readiness probes are unauthenticated
infrastructure (the 04-supervisor health-checks with no session token). This is
safe only because of the two properties enforced in the prototype and required of
the merge: (1) the request still passes the Host/Origin gate at line 13241 —
foreign hosts/origins never reach the route; (2) the payload contains only
aggregate counts and statuses (§Secret safety).

## Secret safety

`buildHealth` copies only enumerated numeric/status fields from the snapshot —
the input object is never spread. The test suite poisons a snapshot with
`apiToken`, `password`, nested `secret`/`pairingCode`, and an `authorization`
header value, then asserts (a) the module's `findSecretShaped` scan is clean,
(b) an independent test-side recursive scan of keys **and** values
(`token|pass|secret|code|api-key|bearer|sk-…`) is clean, and (c) none of the
poisoned values appear anywhere in the serialized payload. Merger warning:
the daemon's disk-branch `runStatus()` spreads persisted meta, which *does*
contain the run `prompt` — the health snapshot builder must count runs from
status fields only and must never spread a meta/run object into `/health`.

## `/ping` byte-compatibility

The daemon's ping line is unchanged by this proposal:

```js
if (p === "/ping") return json(res, 200, { winkit: true, version: VERSION });
```

`VERSION` is the daemon's non-exported const (`0.2.0`, line 35), so the body is
exactly `{"winkit":true,"version":"0.2.0"}`. The prototype's demo server serves
the same shape (stand-in version string, since the const is not exported) and
the test asserts the exact body bytes. `/health` is a new route after it;
existing `/ping` consumers (e.g. `winkitDaemonAlive` in `scripts/dev.mjs`) see
no change.

## Proposed daemon changes (NOT applied — orchestrator merges)

Route registration, exact context from current source (lines 13244–13249):

```diff
--- a/public/winkit.mjs
+++ b/public/winkit.mjs
@@ -13244,6 +13244,7 @@
     const url = new URL(req.url || "/", "http://x");
     const p = url.pathname;
     try {
       if (p === "/ping") return json(res, 200, { winkit: true, version: VERSION });
+      if (p === "/health" && req.method === "GET") { const h = buildHealth(await daemonHealthSnapshot()); return json(res, healthHttpStatus(h), h); }
       if (p === "/auth/pair" && req.method === "POST") return await handlePair(req, res);
```

Helpers to add with the route (pure `buildHealth`/`healthHttpStatus` copied from
the prototype verbatim, plus this snapshot builder placed near `runStatus`):

```js
let dockerHealthCache = { at: 0, ok: false };
async function daemonHealthSnapshot() {
  // docker: reuse the daemon's existing version probe pattern
  // (run("docker", ["version", "--format", "{{.Server.Version}}"], …), lines 1901/2832),
  // cached 30s so probes never exec per request; failure/timeout => down.
  // disk: hostFreeDiskGb() (line 2179, statfsSync bavail*bsize) * 1024**3, null => unknown.
  // vmPool: poolStatus() (line 3187) => { total: size, ready: claimable }.
  // runs: from listRuns(50)/runStatus (v2 fields, lines 5023ff): active = status==="running";
  //   waiting = active && hitlHeld; stalled = active && !hitlHeld &&
  //   lastEventAt older than 600_000ms (same stall rule as 23-watchdog/34 statusV2).
  // Counts/statuses ONLY — never spread meta (it contains the prompt).
}
```

Snapshot cost is deliberately probe-friendly: one cached docker exec per 30 s,
one `statfs`, one pool count, and run statuses that are already in memory or
tail-scanned boundedly by the 34 patch. If the merger prefers, `docker` can be
reported from a cheaper cached `inspectContainer`-style probe already warm in
the daemon; the readiness semantics do not change.

## Verification (this build)

```
$ node --check sprint/52-health.mjs && node --check sprint/52-health.test.mjs
$ node --test sprint/52-health.test.mjs
✔ buildHealth: all-good snapshot is ready with the exact documented shape
✔ buildHealth: docker down is degraded (not not-ready); stalled run is degraded
✔ buildHealth: disk below 1 GiB is not-ready (boundary), daemon-down is not-ready
✔ buildHealth: unknown evidence degrades (never fakes ready); pool rules
✔ buildHealth: poisoned snapshot cannot leak secret-shaped keys/values
✔ probe matrix: loopback 200 (fetch + raw), allowed Origin 200, foreign Origin 403, foreign Host 421
✔ demo server: degraded snapshot serves 200/split verdict, not-ready serves 503
ℹ tests 7 · pass 7 · fail 0
```

Demo: `node sprint/52-health.mjs` prints its ephemeral
`http://127.0.0.1:<port>/health` URL and serves until SIGINT/SIGTERM; with the
default demo snapshot (real disk statfs, docker honestly `unknown`) it reports
`degraded`, demonstrating the unknown-evidence rule rather than a fake `ready`.
