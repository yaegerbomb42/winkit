# 63 — SSE lifecycle: drain streams cleanly on shutdown (SSE LIFECYCLE BUILDER-63)

Merge-ready patch proposal (`sprint/63-sse.patch`, mechanically generated via
`git diff`, **not applied** to the real daemon — orchestrator merges) so daemon
shutdown ends live SSE responses cleanly and `server.close()` completes on the
in-flight work's schedule instead of burning the full 5 s force cap.
Temp-tree verification: patched drain **819 ms** vs unpatched **5012 ms**, SSE
client gets headers + a final `event: shutdown` frame + clean FIN (was:
`aborted`/RST at force-exit), slow POST still completes 201 during drain,
sessions/scheduler intact in both runs (negative control included).

## Defect recap (reproduced this session, before any patch work)

`DrainProof-53` findings, re-run verbatim (`node sprint/53-drainproof.mjs`, S1:
SSE `/events` stream + slow-body POST completing 800 ms into drain + idle
keep-alive socket, then SIGTERM):

```
S1 exit=code:0 5006ms | SSE headersAt=2 outcome=aborted() | slowPOST=completed/201 | idle=clean-close(FIN)@6ms | sessionsIntact=true schedulerParses=true seedKept=true slowCreated=true
```

Patch D-v2's `res.flushHeaders()` (daemon line 13672) fixed the *front* of the
stream — headers now arrive in ~2 ms instead of zero-bytes-then-RST. It did not
fix the *end*: Patch B's shutdown handler (`writeLocalPairSecret`, lines
12664–12681) calls `server.close()` + a one-shot `closeIdleConnections()`, but
nothing ever ends an SSE response, so `server.close()` cannot complete while a
stream is open; the process sits until the 5000 ms force timer fires
(line 12674) and the client is reset mid-stream (`aborted`). The slow POST
completing 201 during drain proves Patch B's basic drain works for ordinary
requests — SSE responses are simply invisible to it.

A second, subtler failure was found during verification (first patched
iteration): even with SSE responses ended, exit was still 4804 ms. Cause: the
one-shot `closeIdleConnections()` runs before the just-ended SSE sockets (and
the slow POST's socket, once it finishes at ~800 ms) *become* idle; sockets that
go idle after that single call wait out Node's 5 s keep-alive timeout, i.e. the
force cap by another path. The final patch therefore reaps idle connections
repeatedly during drain (below).

## Patch design (4 hunks, `sprint/63-sse.patch`)

Root-relative paths (`a/apps/winkit/public/winkit.mjs`); apply from the repo
root — see Merge instructions. Generated mechanically from the current daemon
(unique-anchor string edits → `git diff`), `git apply --check` clean in a temp
tree, patched copy passes `node --check`.

1. **Registry** (new, immediately before `const server = …`, ~line 13249):
   `const liveSseResponses = new Set();` holding records `{res, dispose}`.
   `dispose()` is the stream's existing cleanup (clear keepalive interval,
   remove listener/unsubscribe) plus self-unregistration — idempotent by
   construction (`clearInterval`/Set deletes tolerate repeats).
2. **`/events` registration** (handler at lines 13669–13678): after the existing
   `fn`/`ka` setup, register `sseRec` and route the existing `req.on("close")`
   through `sseRec.dispose()`. Client disconnect behaviour is unchanged.
3. **`/runs/:id/stream` registration** (`streamRun`, lines 10562–10578): same
   pattern (`dispose` = clear 15 s keepalive + `unsubscribe()`). This stream is
   also indefinite and daemon-owned, so it is covered by the same drain path;
   its keepalive already guards `writableEnded` (line 10576).
4. **Shutdown handler** (lines 12664–12681), *before* `server.close(...)`:
   for every tracked record — write one final frame, `dispose()`, `res.end()` —
   then clear the set, then start `server.close()` with an idle-reaper:
   `setInterval(() => server.closeIdleConnections?.(), 100)` (unref'd, cleared
   in the close callback). The reaper only ever closes sockets Node reports as
   *idle* (no in-flight request/response), so a slow POST mid-drain is never
   touched; sockets that finish during drain are reaped within 100 ms instead
   of waiting out keep-alive. The existing 5 s force timer and
   second-signal-force-exit semantics are otherwise unchanged, and in-flight
   ordinary requests still drain to completion exactly as under Patch B.

Ordering detail that prevents a write-after-end hazard: the shutdown loop calls
`dispose()` **before** `res.end()`. The `/events` keepalive (line 13675) has no
`writableEnded` guard of its own, so clearing it first — and removing the
workspace listener `fn` — guarantees nothing writes to the response after it
ends. Whether `req.on("close")` fires after a server-side `res.end()` is
therefore moot for cleanup: the interval and listener are already gone, and the
eventual `req` close (when the reaped socket dies) calls the same idempotent
`dispose()`. No leak is observable in the harness: exit happens via the
`server.close` callback at 819 ms, i.e. the process did not wait on any leaked
interval or socket.

Module-order note: `streamRun` (line 10562) and the shutdown closure (line
12664) both reference `liveSseResponses`, declared near line 13249. That is safe
— both execute only after module evaluation completes (request/signal time),
the same pattern by which the shutdown closure already references the later
`const server`. The patch relies on no new inter-module surface.

### Client compatibility of the final frame

On drain each tracked response receives, before `res.end()`:

```
event: shutdown
data: {"reason":"daemon draining"}

```

- **EventSource (browser UI):** a named `shutdown` event does not dispatch to
  `onmessage` handlers (only unnamed `message` events do), so existing UI code
  sees no bogus data message. The subsequent clean FIN fires EventSource's
  `error` event and triggers its **automatic reconnect** against a closing
  daemon — connection refused, native backoff, exactly the behaviour every
  daemon restart already produced (previously via RST + `aborted`; a clean FIN
  is strictly gentler: no half-parsed final frame, no console RST noise class
  change that matters). If the UI later wants a "daemon is restarting" toast,
  it can `addEventListener("shutdown", …)` — the frame is there to be used,
  and harmless if ignored.
- **fetch-stream / raw HTTP consumers** (the 53/63 harnesses, future API
  clients): receive headers, any data frames, the shutdown frame, then a clean
  end-of-body (HTTP/1.1 chunked terminator) — `outcome=clean-end` in the
  harness, versus `aborted`/ECONNRESET today.

## Verification transcripts (temp trees, this session)

Harness: `sprint/63-drainproof-patched.mjs` (copy-adapted from
`53-drainproof.mjs`; daemon path via `WINKIT_DAEMON_PATH`, S1 scenario,
temp `WINKIT_HOME`, `WINKIT_DEFER_DOCKER_START=1`). Negative control runs the
identical harness against a pristine temp copy; patched runs against a temp
copy with `63-sse.patch` git-applied (both temp trees include `shared/` because
the daemon imports `../shared/*.mjs`).

```
[patched] git apply --check OK (repo-root layout a/apps/winkit/…)
[patched] git apply OK
[patched] patched node --check OK

[UNPATCHED] S1 exit=code:0 5012ms | SSE headersAt=2 outcome=aborted shutdownFrame=false() | slowPOST=completed/201 | idle=clean-close(FIN)@6ms | sessionsIntact=true schedulerParses=true seedKept=true slowCreated=true
[PATCHED]   S1 exit=code:0  819ms | SSE headersAt=1 outcome=clean-end shutdownFrame=true() | slowPOST=completed/201 | idle=clean-close(FIN)@7ms | sessionsIntact=true schedulerParses=true seedKept=true slowCreated=true
VERIFY_PASS
```

Reading the patched number: 819 ms against a slow POST that completes 800 ms
into the drain means shutdown finished ~19 ms after the last in-flight request
— there was no remaining wait to optimise. Criteria mapping: exit <1000 ms ✓
(not 5005 ms force cap), headers + clean end instead of ECONNRESET ✓, slow POST
201 ✓, sessions hash unchanged + scheduler parses with seed and slow-body
entries preserved ✓.

Double-SIGTERM (S2) semantics change, observed on the patched copy:
`S2 exit=code:0 3ms aliveAt500=false` — the first SIGTERM now drains the held
SSE stream immediately, so the process is gone long before a second signal at
+500 ms; the force-exit-1 path remains reachable only if drain is genuinely
stuck on non-SSE work past the second signal. This is an improvement, recorded
so nobody mistakes the old S2 expectation (`code:1` at ~503 ms) for a regression.

## Merge instructions

From the **repo root** (`/Users/yaeger/Desktop/winkit`) — paths in the patch are
root-relative (`a/apps/winkit/public/winkit.mjs`), so no `--directory` is needed:

```bash
git apply --check apps/winkit/sprint/63-sse.patch
git apply apps/winkit/sprint/63-sse.patch
node --check apps/winkit/public/winkit.mjs
# re-run the harness against the merged daemon:
node apps/winkit/sprint/63-drainproof-patched.mjs   # S1, expect exit <<5s, clean-end
```

(From inside `apps/winkit`, use `git -C .. apply apps/winkit/sprint/63-sse.patch`
equivalently.) The real daemon was not modified by this build — every write
went to temp trees or `sprint/63-*`. Provenance note: the daemon's md5 at
session start was `bbe26ea65242c72fcff753f32b4d9c55`; mid-session the
orchestrator committed the hardening batch (commit `2a17bf3`), after which the
file hashes `a81eb0ac93fd049df43fecc13a20831f` (index == worktree). The patch
above was generated against the pre-commit bytes and **re-verified against the
current committed file** after that commit landed: `git apply --check` clean,
and the full temp-tree drain comparison re-run (unpatched 5012 ms/aborted vs
patched 819 ms/clean-end — transcripts in Verification are from that re-run
where they differ by a few ms from the first pass).

## Residual risks / not covered (grepped `text/event-stream` + upgrades)

| Stream | Site | Covered? | Why / what remains |
|---|---|---|---|
| `GET …/events` (workspace event bus) | lines 13669–13678 | ✅ this patch | Indefinite, daemon-owned; registered + ended on drain |
| `GET /runs/:id/stream` (`streamRun`) | lines 10562–10578 | ✅ this patch | Indefinite until run ends; same registration pattern |
| Provider-translation SSE (Anthropic passthrough) | line 12299 | ❌ | Bounded by the upstream model stream, not indefinite. Ending `res` mid-response requires cancelling the upstream reader (`reader.cancel()`) — plumbing this patch deliberately avoids. At shutdown such a stream is truncated at the 5 s force exit (pre-existing behaviour, no regression); the client is the in-VM agent, and the run is being stopped by the same shutdown anyway |
| `streamTranslate` (OpenAI-compat passthrough) | line 12436 (`streamTranslate`) | ❌ | Same as above: upstream-bounded `reader` loop (line 12444); needs reader-cancel plumbing in a follow-up |
| WebSocket upgrade (`server.on("upgrade")` → `handleUpgrade`) | lines 13696–13698 | ❌ | Upgraded sockets detach from HTTP server accounting; `server.close()` ignores them and `closeIdleConnections()` does not reap them. A connected WS client still extends drain to the 5 s force cap (then process exit closes it). Follow-up: track sockets from the `connection` event / upgrade handler and end them (close frame) during drain |
| Slow ordinary requests (e.g. slow-body POST) | router-wide | ✅ by design | `server.close()` already waits for in-flight requests (Patch B); the idle-reaper only closes sockets with no in-flight work. Verified: 201 at 800 ms into drain |

Other residual notes: the final-frame write is wrapped per-record (`try/catch`)
so one dead socket cannot abort the drain loop; `dispose()` is idempotent, so
shutdown racing a natural client disconnect is safe; and if a *new* SSE client
connects during the drain window the listening socket is already closing
(`server.close()` stops acceptance first in effect order — clients racing the
drain may still connect in the milliseconds before the close takes effect and
would then be force-timed-out at 5 s like any stuck connection; acceptable and
unchanged from Patch B).

## Post-merge test fix (34 suite)

`sprint/34-heartbeat.test.mjs` was updated to post-merge assertions (its two
patch-plan tests assumed the heartbeat patch was unapplied): they now assert the
v2 fields/helpers are **present** in the live daemon (`runHitlHeld`,
`journalTailInfo`, `lastEventAtMs` stamp, live/disk field wiring), that the
daemon passes `node --check`, and that the recorded 34 `PATCH_PLAN` correctly
**no longer applies** to a copy (proving applied state, not drift). The other
five tests are untouched. Result: `tests 7 · pass 7 · fail 0`.
