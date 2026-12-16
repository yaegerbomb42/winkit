# 87 — Permanent drain regression pack (DRAIN REGRESSION BUILDER-87)

`sprint/87-drainregression.mjs` is a self-contained regression suite for daemon
shutdown/drain semantics, built to land **verbatim** as
`tests/daemon-drain.test.mjs`. It is both `node:test`-compatible and directly
runnable (`node sprint/87-drainregression.mjs`), uses only Node builtins, boots
the real daemon per scenario on an ephemeral port with a temp `WINKIT_HOME`,
and pairs via the stdout pairing code (the established harness pattern from
53-drainproof / 63-drainproof / 75-streamdrain).

Daemon path resolution is relative to the file itself — `../public/winkit.mjs`
first (correct from both `sprint/` and `tests/`), then `./public/winkit.mjs`,
then `$CWD/public/winkit.mjs`, with a `$WINKIT_DAEMON_PATH` override — so the
verbatim copy works in its landed location without edits. Verified by copying
to a temp `tests/` layout (with `public/` + `shared/` siblings) and running
there: **7/7 pass, exit 0**.

## Scenario matrix

| # | Scenario | Asserts | Observed (runs below) |
|---|---|---|---|
| R1 | Idle SIGTERM | exit 0 < 2 s; `SIGTERM received — draining` log line; pid gone; **port freed and rebindable** (fresh listen on the same port succeeds) | 177 ms |
| R2 | SSE drain (`/events`) | headers < 1 s (flushHeaders), client gets `event: shutdown` frame + **clean end** (not abort), exit < 2 s (not the 5 s cap), `sessions.json` hash unchanged | 978 ms |
| R3 | Slow POST during drain | body completed at +800 ms into drain answers **201 before exit**, persisted in `scheduler.json`, exit follows promptly | 1287 ms |
| R4 | Double signal | SIGTERM, then SIGTERM at +400 ms **while a slow POST holds the drain open** → force exit **code 1**, prompt, no hang | 866 ms |
| R5 | SIGHUP ≡ SIGTERM | same drain log shape (`SIGHUP received — draining`), SSE clean-end + shutdown frame, exit 0 < 2 s — codifies today's shared handler list (`SIGINT/SIGTERM/SIGHUP`) so changing it is a deliberate, test-visible act | 768 ms |
| R6 | State integrity + orphans | seeded `scheduler.json` **byte-identical** after SIGTERM, reboot on same home, and SIGINT; `sessions.json` byte-identical; every daemon pid spawned by the suite verified dead (pid sweep) | 628 ms |
| R7 | Handler-source assertions (no boot) | `liveSseResponses` registry + an `add` within the `/events` block and within `streamRun`; provider records present (`frame: false` ×3, `reader.cancel()` ×2, passthrough `r.body?.cancel()`); `liveUpgradeSockets` declared, `add(socket)` at **both** upgrade sites, shutdown ends both sets (`sock.end()`, `sseRec.res.end()`) | 3 ms |

Total suite runtime: **~4.8 s** wall (test-runner `duration_ms` 4776), well
under the 60 s budget. Thresholds are deliberately generous (2 s exit bounds
vs observed tens-of-ms drains; fixed 300–800 ms sleeps are arming delays, not
pass criteria) so loaded CI does not flake the pack.

One timing subtlety worth codifying (found while building R4): if SIGTERM
arrives *before* the daemon has dispatched the slow-POST handler, the drain
idle-reaper can close the not-yet-active socket and the daemon exits 0 at
once — the request was never in-flight from the server's perspective. R4
therefore arms 300 ms after `flushHeaders()` so the handler is genuinely
in-flight, matching the 53/63 harness pattern. If a future daemon change makes
pre-dispatch sockets hold the drain, R4's "still alive at +400 ms" assertion
is where that behavioural change will (correctly) surface for review.

## Sensitivity proof (`--selftest-broken`)

The pack ships its own negative control:

```
$ node sprint/87-drainregression.mjs --selftest-broken
[selftest-broken] neutered-copy R2 measurements: {"exit":"code:0","exitMs":5005,"headersAtMs":2,"sseOutcome":"aborted","sawShutdownFrame":false,"sessionsUnchanged":true}
SENSITIVITY OK: R2 assertions detect the broken drain (SSE client must get clean end, got aborted)
exit=0  (~6.1s wall)
```

Mechanics: the exact shutdown SSE-end block is string-replaced **in a temp
copy only** (unique-anchor assert; the copy syntax-checks), R2's core scenario
runs against it, and the mode exits 0 iff the R2 assertions *fail* there —
i.e. iff the assertions can see the regression (5005 ms force-cap exit,
`aborted`, no shutdown frame). A blind pack would pass the neutered daemon and
exit 1. This mode is not part of the landed test run; it is the pack's
maintenance check if the shutdown block's text changes (the anchor assert
fails loudly with instructions rather than silently passing).

## Verification (this build)

```
$ node --check sprint/87-drainregression.mjs
$ node --test sprint/87-drainregression.mjs     → tests 7 · pass 7 · fail 0 · duration_ms 4776 (~4.8s wall)
$ node sprint/87-drainregression.mjs            → tests 7 · pass 7 · fail 0 · exit 0 (~4.8s wall)
$ node sprint/87-drainregression.mjs --selftest-broken
                                                  → SENSITIVITY OK (neutered R2: 5005ms, aborted) · exit 0 (~6.1s)
$ cp to temp tests/ layout (tests/daemon-drain.test.mjs + public/ + shared/)
  node --test tests/daemon-drain.test.mjs       → tests 7 · pass 7 · fail 0 · exit 0 (~4.9s wall)
```

## Landing instructions

```bash
cp apps/winkit/sprint/87-drainregression.mjs apps/winkit/tests/daemon-drain.test.mjs
cd apps/winkit && node --test tests/daemon-drain.test.mjs
# and/or via the suite entry point (builtins-only file; the ts loader import is harmless):
npm test   # picks up tests/daemon-drain.test.mjs alongside the existing suites
```

No edits are needed at landing time: daemon resolution, pairing, and temp-home
boot all work from `tests/` unchanged (proven above in a temp layout).

## Honest limits

- **Provider-streaming and WS e2e remain credential/VM-gated** (75-streamdrain
  findings): no temp-home scenario can hold a real translated provider stream
  or a real upgraded VNC/preview socket (both need a live VM workspace,
  in-memory proxy tokens, and tickets). R7 therefore covers those paths at
  source-registration level only (records exist, cancel/end calls exist,
  both upgrade sites tracked) — it proves coverage cannot *silently disappear*,
  not that a held provider stream drains end-to-end. The mechanism-level proof
  for cancel→protocol-end and socket-end→FIN lives in the 75 fixtures.
- **R5 codifies, not endorses.** SIGHUP ≡ SIGTERM is asserted because that is
  the current handler list; if semantics intentionally change, R5 failing is
  the prompt for a deliberate decision, not a bug report.
- **Orphan sweep scope** is the daemon pids this process spawned (the suite's
  own children). With `WINKIT_DEFER_DOCKER_START=1` and no runs started, the
  daemon spawns no VM/run children in these scenarios; a future scenario that
  starts runs should extend the sweep to the daemon's process group.
- **Timing margins** assume a normally-loaded dev/CI host. The slowest fixed
  sleeps are arming delays (300–800 ms); pass bounds are 2 s+ where the daemon
  is expected to answer in tens of ms.
- The daemon file was never written by this build (selftest neutering happens
  only in a temp copy; md5 at session start
  `f490fb24d2c5fe54cf5ff90a494152c1`, end-of-build value in the builder report).
