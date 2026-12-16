# 91 — Supervisor `/health` consumption patch (temp-verified, NOT applied to real supervisor)

**Deliverable:** `sprint/91-supervisor-health.patch` (+194 lines diff,
85 insertions / 5 deletions in one file), generated mechanically via
`git diff` from an edited temp mirror, paths relative to `apps/winkit`
(`a/scripts/supervisor.mjs`).
**Real `scripts/supervisor.mjs` untouched:** md5
`3849804df820affa6095c891b06a2b13` before and after this build. The
orchestrator merges. Test suites: existing supervisor suite **4/4 before
and after** (baseline recorded on the pristine mirror); new scenario suite
`sprint/91-supervisor-health.test.mjs` **4/4 on the patched copy** (it
resolves the supervisor as `../scripts/supervisor.mjs`, so in this repo it
goes fully green only post-merge — by design).

## Design decisions (as specified, implemented exactly)

1. **Daemon health URL becomes `/health`** — built-in daemon child now
   probes `http://127.0.0.1:<daemonPort><daemonHealthPath>`
   (`--daemon-health-path` / `SUPERVISOR_DAEMON_HEALTH_PATH`, default
   `/health`, validated as an absolute URL path). **`/ping` is fallback
   only when `/health` returns 404** (older daemon); the recorded `source`
   (`health` | `ping-fallback`) is exposed per child in status output —
   probe order is fixed: health first, ping only on 404.
2. **`ready`** (200 + `status:"ready"`, or ping-fallback ok): healthy;
   resets failure **and** degraded counters.
3. **`degraded`** (200): WARN state. Separate `consecutiveDegraded`
   counter with sticky `degradedSinceMs`; reasons logged and surfaced as
   `children[].health.degradedReasons` (plus `verdict`/`healthVerdict`,
   `lastHealthAt`, `source` — all additive fields inside the existing
   `health` object, whose shape existing consumers already parse).
   **No restart from degraded alone.** Opt-in escape hatch
   `--degraded-restart-after-sec` / `SUPERVISOR_DEGRADED_RESTART_AFTER_SEC`
   (default `0` = never): once degraded continuously beyond the window,
   checks fall into the existing failure-counting path and restart via the
   existing threshold/backoff machinery. Default-off rationale: degraded
   causes (docker down, stalled run, pool short) are usually *not* cured by
   bouncing the daemon — restarting loses journals-in-flight and pairing
   state for no gain; degraded-for-very-long is made opt-in per deployment.
4. **`not-ready`** (503, or 200 with `status:"not-ready"`): counts toward
   the existing `healthFailureThreshold` → existing terminate + backoff
   restart path, unchanged.
5. **Malformed payloads fail**: non-JSON body, or `status` not in
   `{ready,degraded,not-ready}` on a 200, counts as a health failure
   (strict shape check — a future daemon that changes the contract fails
   loudly into the restart path rather than silently passing).
6. **Web child and non-daemon children unchanged**: the new probe runs only
   for specs with `daemonHealth: true` (built-in daemon auto-opts-in;
   `SUPERVISOR_CHILDREN_JSON` can opt any child in). Grace-period semantics
   preserved for both paths.
7. Top-level supervisor status now also reports `degraded` when any child's
   health verdict is `degraded` (previously only restarting/down/starting).

## Patch hunks (`scripts/supervisor.mjs`)

- Header/USAGE docs: daemon health `/ping` → `/health (ping fallback on
  404)`; two new flags documented.
- `VALUE_FLAGS`: `--daemon-health-path`, `--degraded-restart-after-sec`.
- `resolveConfig`: `daemonHealthPath` (validated), `degradedRestartAfterSec`
  (default 0).
- `normalizeChildrenJson`: accepts `daemonHealth` bool per child.
- `buildChildSpecs`: daemon child gets the `/health` URL + `daemonHealth:true`.
- Child state init: `lastHealthVerdict`, `lastHealthSource`,
  `degradedReasons`, `consecutiveDegraded`, `degradedSinceMs`.
- New `checkDaemonHealth(url)`: health probe → strict verdict mapping →
  404-only `/ping` fallback with `source:"ping-fallback"`.
- `healthCheckOnce`: daemon branch unified into the existing
  grace/failure machinery (degraded branch resets failures, increments its
  own counter, logs reasons; too-long-degraded falls through to failure
  counting; kill path resets degraded counters so a restarted child starts
  clean).
- `getStatus`: additive per-child health fields + degraded top-level status.

## Verification transcripts

Temp mirror (`scripts/` + `tests/` copied, git-initialised), three runs:

```
baseline (pristine supervisor):  node --test tests/supervisor.test.mjs
  ✔ backoff · ✔ parseArgs · ✔ rotation · ✔ integration — tests 4, pass 4, fail 0

patched (same suite, unmodified test file — fixture child uses healthUrl:null,
  so the fallback/compat path is what keeps it green):
  ✔ backoff · ✔ parseArgs · ✔ rotation · ✔ integration — tests 4, pass 4, fail 0

new scenarios (sprint/91-supervisor-health.test.mjs in mirror sprint/):
  ✔ degraded daemon: no restart, degraded surfaced (verdict+reasons in status,
    spawnedCount stays 1 over >1s of degraded checks, consecutiveFailures 0)
  ✔ not-ready x threshold: restart via existing backoff path (starts ≥2 in ~1s)
  ✔ malformed JSON: failure counting -> restart (log: malformed /health payload)
  ✔ /health 404 -> ping fallback healthy (source=ping-fallback, verdict ready, no restart)
  tests 4, pass 4, fail 0

patch integrity: git checkout pristine && git apply 91-supervisor-health.patch
  -> APPLY_OK, node --check OK, existing suite still 4/4
```

Note on the existing-suite-green requirement: the real test file's fixture
child sets `healthUrl: null`, so with the patch the daemon-health branch is
simply never entered for it — green by construction, and proven above. The
404→ping fallback is proven specifically by scenario 4 against a stub that
serves `/ping` 200 but `/health` 404.

## Merge instructions (orchestrator)

From the **repo root** (`/Users/yaeger/Desktop/winkit`) — patch paths are
relative to `apps/winkit`, hence `--directory`:

```bash
git apply --directory=apps/winkit apps/winkit/sprint/91-supervisor-health.patch
node --check apps/winkit/scripts/supervisor.mjs
node --test apps/winkit/tests/supervisor.test.mjs apps/winkit/sprint/91-supervisor-health.test.mjs
```

Rollback: `git apply -R --directory=apps/winkit apps/winkit/sprint/91-supervisor-health.patch`.
Post-merge smoke: start supervisor against the real daemon (now serving
`/health` per sprint/86) and confirm `children[daemon].health` shows
`verdict:"ready", source:"health"` on the supervisor status endpoint; then
repeat against a pre-86 daemon build to see `source:"ping-fallback"`.

## Residual notes

- `degradedRestartAfterSec` interacts with the startup grace (`inGrace`
  suppresses degraded counting during grace, same as failures) — a daemon
  that boots degraded starts its degraded clock when grace ends.
- The strict-shape failure mode means a future `/health` contract change
  (new status strings) will read as failures and restart-loop against the
  supervisor's restart budget, then alert — intended loudness, but merge
  with eyes open if 52/86's contract ever revs.
- Supervisor's own `/health` status payload remains unauthenticated
  loopback-by-default like before; new fields disclose only verdicts,
  reasons (daemon-generated strings), and timestamps — no payloads.
