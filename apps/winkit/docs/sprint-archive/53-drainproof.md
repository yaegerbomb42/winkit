# WINKIT — Drain Proof (BUILDER-53): does Patch B actually drain?

Harness: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/53-drainproof.mjs` (pure Node builtins).
Real daemon (`public/winkit.mjs`, Node v26.12.0), fresh temp home per scenario,
`WINKIT_DEFER_DOCKER_START=1`, stdout-code pairing. **Ran twice — verdicts identical**
(times ±4 ms). Run: `node sprint/53-drainproof.mjs`.

## Results (run 1; run 2 in parentheses where different)

| scenario | exit | time | drain log | client outcomes | state integrity |
|---|---|---|---|---|---|
| S1 SIGTERM under load (SSE `/events` + slow-body POST + idle socket) | code:0 | 5005 ms (5009) | `SIGTERM received — draining (5s grace)` ✓ | idle socket: clean FIN @5 ms ✓ · slow POST: **completed 201** (body finished 800 ms into drain) ✓ · SSE: `ECONNRESET`, **headers never received** (headersAt=null, 0 bytes) | sessions hash unchanged+parses ✓ · scheduler parses, seed kept, slow schedule created during drain (hash change is legitimate growth, not corruption) |
| S2 2nd SIGTERM @+500 ms (SSE holding drain) | **code:1** | 508 ms (509) | first line only (2nd signal exits silently) | SSE reset at force | n/a (exit-path proof) |
| S3 fabricated running journal + SIGTERM | code:0 | 8 ms (2 ms) | yes | — | meta **unchanged**, status still `running`, sleeper pid alive; after sleeper death + reboot, prune finalized meta → `error` ✓ |

S3 setup (runtime, not just code-reading): `runs/run-drain-fixture1.meta.json`
`status:"running"`, `pid` = live sleeper, 2-frame ndjson, seeded pre-boot. Boot prune
kept it `running` (pid alive ✓). SIGTERM (no held connections) exited in 2–8 ms via
the normal `server.close` callback — and did **nothing** to the journal. Killing the
sleeper and rebooting let the existing prune path finalize it to `error`.

## Drain semantics verdict

**B drains idle and completing work; it does not drain streams.** Proof, not speculation:

- `closeIdleConnections()` works exactly as documented in Node 26: the held idle
  keep-alive socket got a clean FIN **5 ms** after SIGTERM.
- An in-flight request whose body completes during grace **finishes normally**
  (slow POST → 201, schedule persisted intact).
- A long-lived SSE response is an *active* connection: `server.close`'s callback
  can never fire while it exists, `closeIdleConnections` will not touch it, so exit
  waits the **full 5 s force cap every time a stream client is connected**, then
  `process.exit(0)` severs it. In S1 the SSE client never even received headers
  (`headersAt=null`): the `/events` handler (`public/winkit.mjs:13667`) calls
  `writeHead` but never `flushHeaders()`, and no frame was emitted in-window, so
  the client saw a hang→RST with 0 bytes. A client that had received frames would
  see the same RST with no close frame — the handler has no shutdown path
  (listeners are only removed on request `close`, :13671).
- No connections at all (S3): close callback fires immediately, exit 2–8 ms, code 0.
  So the 5 s is not handler overhead — it is precisely "a stream/hung request exists."

Verdict: B is a correct *bounded* drain (idle + completing requests finish, exit is
capped, second signal forces code 1 — S2 verified at 508 ms). Calling it "graceful
shutdown" for streaming clients would be false: they always eat the full cap + RST.

## B-handler defects found

1. **Stream clients always burn the 5 s cap, then RST** (above). Fix class (future
   patch, not D-v2): track SSE `res` objects per workspace and `res.end()` them in
   the signal handler before `server.close()`; also `flushHeaders()` in `/events`
   so clients can tell "live stream" from "hang" pre-first-frame.
2. **Force-timeout exit is silent and code 0**, indistinguishable in logs/code from a
   clean drain. Fixed by the log line folded into D-v2 below.
3. **Second signal exits 1 with no log line** (S2 tail shows only the first drain
   line). Functional but opaque; one `console.log` would fix.
4. **No run teardown on signal** (the Patch D gap): with B alone and an active
   in-memory Claude Code run, nothing stops the run proc or the autonomous
   supervisor — the journal freezes mid-seq and boot-prune later marks it `error`
   (proven recovery path, S3). D-v2 below closes the in-memory half of this.

## Patch D evaluation (code-reading + S3 runtime evidence)

28-shutdown.md's Patch D, re-expressed for the *current* B handler (`:12664-12677`,
post-Batch-1 `logCatch` style, `stopRun` :4989, `stopAutonomous` :8302, `workspaces` :1671):

- `stopRun(w)` (only when `w.run` in-memory): sets stopRequested, SIGTERMs the run
  proc synchronously, fires async `docker exec pkill claude`. Inserted *before*
  `server.close`, B's drain window gives that async pkill time to land — the
  standalone-28 version exited immediately and mostly raced it.
- `stopAutonomous(w)`: stops the supervisor / persists a stopped snapshot.
- **Limits (S3-proven):** both act only on in-memory state. A fabricated/on-disk-only
  running journal is untouched by D exactly as by B (meta hash unchanged) — recovery
  remains boot-prune's job, which S3 proves works. D also does not call journal
  `finish()`, so meta stays `running` until prune even for real runs; and D does
  nothing for the SSE force-cap (defect 1).

**Recommendation: APPLY D-v2.** It is strictly better for the active-run case,
try/catch-wrapped per workspace (one bad workspace cannot block shutdown), and
verified below. Merge it knowing it is run-teardown, not stream-drain.

## Patch D-v2 (combined with force-timeout log; verified, NOT applied)

Two micro-patches against the same hunk conflict when applied sequentially
(overlapping context — proven during generation), so D-v2 is shipped as one
combined diff. Mechanically generated from the current file; `git apply --check`
clean in a temp tree (`cp -R public shared` → `mktemp` tree → `git init` →
check → apply → `node --check` + import smoke 407 exports OK). Real daemon untouched.

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12667,7 +12667,11 @@
       if (shuttingDown) process.exit(1);
       shuttingDown = true;
       console.log("\n  winkit: " + sig + " received — draining (5s grace)");
-      const force = setTimeout(() => process.exit(0), 5000);
+      for (const w of workspaces.values()) {
+        try { if (w.run) stopRun(w); } catch (e) { logCatch("b1:shutdown-stopRun", e); }
+        try { stopAutonomous(w); } catch (e) { logCatch("b1:shutdown-stopAutonomous", e); }
+      }
+      const force = setTimeout(() => { console.log("  winkit: drain grace expired — force exit"); process.exit(0); }, 5000);
       force.unref?.();
       try {
         server.close(() => { clearTimeout(force); process.exit(0); });
```

Post-merge check: `node --check public/winkit.mjs && node sprint/53-drainproof.mjs`
(S1 should then log the force-exit line at ~5 s; S2/S3 verdicts unchanged).

## Limits

No Docker VM / real Claude Code run held during signal — D's stopRun/pkill benefit
is code-proven + S3-bounded, not runtime-proven against a live run (needs a
Docker-backed drill). SSE behavior measured with no workspace events emitted
(20 s keepalive never fired; headers-buffering observation stands regardless —
with frames flowing, headers+frames arrive but shutdown is still RST-at-cap).
Temp homes/children cleanup verified in-harness (`finally` per scenario).
