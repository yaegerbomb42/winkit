# WINKIT — Graceful-Shutdown Drills (BUILDER-28)

Harness: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/28-shutdown.mjs` (pure Node builtins).
Scout-01 flagged the daemon's signal handler as abrupt; 13-drills proved SIGKILL recovery.
This proves (or refutes) graceful-shutdown consistency, per signal, on fresh instances.

## Real results (2026-12-15, this machine, final harness)

| signal | exit | ms | port-freed | rebindable | state-intact | orphans | verdict |
|---|---|---|---|---|---|---|---|
| SIGTERM (17883) | code:0 | 4 | 0 ms | yes | true | [] | PASS |
| SIGINT (17884) | code:0 | 2 | 0 ms | yes | true | [] | PASS |
| SIGHUP (17885) | code:0 | 2 | 0 ms | yes | true | [] | PASS |
| SIGTERM×2 (17886) | code:0 | 2 | 0 ms | yes | true | [] | PASS |

Per case: fresh temp `WINKIT_HOME`, `WINKIT_DEFER_DOCKER_START=1`, boot → `/ping` 200 →
paired session (`POST /auth/pair`) → disabled schedule created →
sha256(`sessions.json`) and sha256(`scheduler.json`) snapshotted → signal →
exit ≤5 s asserted (actual 2–4 ms) → port-free poll + rebind probe →
both files re-hashed and `JSON.parse`d → `ps` orphan check → stdout tail captured.
State hashes identical before/after in all 4 cases (e.g. SIGTERM
`963f6113e6f16b97` → `963f6113e6f16b97`); scheduler present + unchanged in all 4.
Harness exit 0. Run it: `node sprint/28-shutdown.mjs` (`--only SIGTERM` for one case).

Double-signal actual behavior: process exits ~2 ms after the first SIGTERM, so at
+300 ms the pid is already gone (`already-exited-before-300ms`) — the second signal
is never delivered. No hang is possible today precisely because shutdown is instant;
if a future handler goes async, a second-signal force-exit must be added (see patches).

Orphan methodology note (honest): the first full run flagged one "orphan" on SIGHUP —
a short-lived `(docker)` probe subprocess still finishing at the ~ms check (gone
minutes later, and gone by exit in the instrumented rerun, which captures child
commands and rechecks after a 500 ms settle). Transient probe ≠ orphan; `ps` evidence
is in the harness output (`childrenBefore`, `orphansAtExit`, `orphansAfter500ms`).

## What the daemon actually does (current code)

The only signal handling in `public/winkit.mjs` is inside `writeLocalPairSecret()`:

```js
// public/winkit.mjs:12578-12589 (registered from startDaemon via writeLocalPairSecret, :12563)
const cleanup = () => {
  try {
    if (localPairSecret && fs.readFileSync(file, "utf8").trim() === localPairSecret) fs.rmSync(file, { force: true });
  } catch {}
};
process.once("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(sig, () => {
    cleanup();          // remove ~/.winkit/local-pair if it's still ours
    process.exit(0);    // immediate, synchronous
  });
}
```

Observed stdout tail for every signal ends at the pairing line — **no shutdown
logging exists**:

```
winkit 0.2.0  ·  127.0.0.1:17883
pairing code, valid 2 min, one use:
http://localhost:3000/#pair=…        ← last line before exit(0); nothing after
```

So per signal: remove the local-pair secret file (if unchanged), exit 0 within
2–4 ms. Identical for SIGTERM/SIGINT/SIGHUP. No `server.close()` anywhere in the
daemon; SSE/WS connections are severed by process death; the OS frees the port
instantly (rebind probe passes at 0 ms).

## Gaps vs premium standard

1. **Silent exit.** No log line on shutdown — supervisors reading logs cannot
   distinguish clean SIGTERM exit 0 from an abrupt crash except by exit code.
2. **No drain.** In-flight HTTP/SSE/WS requests are cut mid-flight; `server.close()`
   is never called. Idle-shutdown drills can't see this — a signal during a streamed
   run response would truncate it (journal replay covers recovery, not elegance).
3. **No flush/fsync step.** Idle state survived because writes are synchronous at
   mutation time. But `SessionStore.save()` (`public/winkit.mjs:305`) is a direct
   `writeFileSync` — a signal landing mid-save can truncate `sessions.json`; the
   daemon already has `atomicWrite()` (tmp+rename, `:9316`) used elsewhere.
   Mid-checkpoint/mid-vault-write shutdown was **not** exercised here (idle daemon).
4. **No run/VM teardown handshake.** Nothing stops an active Claude Code run,
   pauses autonomous supervisors, or closes per-workspace secret-proxy servers
   before exit. Containers intentionally persist, but the in-VM run's fate on
   host-signal is undefined by this handler (untested — needs Docker).
5. **Stale heartbeat left behind.** `run/<ws>/host.alive` is left to go stale
   (the in-VM HITL logic tolerates this via 10-min staleness, by design).
   Acceptable, but a graceful handler could stamp a clean-shutdown marker.
6. **SIGHUP = exit(0).** Defensible under a supervisor (restart-on-HUP), but it
   forecloses reload-on-HUP; worth an explicit comment if kept.
7. **No second-signal semantics.** Moot today (exit is synchronous); becomes a
   hang risk the moment patch 2 makes shutdown async without a force path.

Credit where due: state consistency at idle is genuinely fine — hashes unchanged,
files parse, port rebinds instantly, no orphans, 2–4 ms exit. The gaps are
observability and mid-activity behavior, not idle correctness.

## Proposed minimal hardening patches (NOT applied — proposals only)

**Patch A — logging-only (2 lines, zero behavior change).** In the handler at
`public/winkit.mjs:12580-12583`:

```js
process.once(sig, () => {
  console.log(`\n  winkit: ${sig} received — shutting down`);
  cleanup();
  process.exit(0);
});
```

**Patch B — drain then exit (~12 lines, still in `startDaemon` scope).**
Register once in `startDaemon()` instead of relying solely on the local-pair
handler; first signal drains, second forces:

```js
let shuttingDown = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    if (shuttingDown) process.exit(1);            // second signal: force
    shuttingDown = true;
    console.log(`\n  winkit: ${sig} received — draining (5s grace)`);
    const force = setTimeout(() => process.exit(0), 5000);
    server.close(() => { clearTimeout(force); cleanupLocalPair(); process.exit(0); });
    server.closeIdleConnections?.();
  });
}
```

(Intervals are already `.unref()`'d, so they don't block exit; SSE/WS clients
receive a clean close via `server.close` + idle-close rather than a sever.)

**Patch C — atomic session save (1 line).** `SessionStore.save()` at
`public/winkit.mjs:305`: replace the direct `fs.writeFileSync(this.file, …)` with
the existing `atomicWrite(this.file, …)` (mode handled by `atomicWrite`'s caller
conventions — verify 0600 is preserved), eliminating the mid-save truncation window.

**Patch D — follow-up (Phase 0.2 territory, not minimal):** on signal, call the
existing run-stop/autonomous-pause paths (`stopRun`, supervisor pause) and stamp
`run/<ws>/host.alive` removal so in-VM HITL staleness resolves immediately.
Needs a Docker-backed drill (signal mid-run) to validate — do not ship blind.

## Limits of this drill

Idle daemon only: no active run, no VM, no in-flight writes, Docker deferred off.
Mid-run/mid-write shutdown consistency remains unproven and is the real risk area
for patches B/D. Pairing codes quoted in tails are ephemeral (temp homes, deleted
in `finally` — verified: no `winkit-shutdown-home-*` dirs remain).

---

## Merge-ready patch proposals (verified contexts, NOT applied)

Prepared by the Lead Hardening Architect track. Each patch is an exact unified diff
against current `public/winkit.mjs` (contexts re-grepped/read 2026-12-15) and applies
independently with `git apply` from repo root `/Users/yaeger/Desktop/winkit`
(verify first: `git apply --check <patch>`). Suggested order: **C, E, then A *or* B, then D**.
Verification note: the first hand-written drafts were caught by `git apply --check`
(hunk-count/context errors in B and D); the diffs below were regenerated mechanically
from the current file (difflib, 3 context lines) and **all five pass
`git apply --check` verbatim** as printed. Line numbers reflect the file as of this
writing — `public/winkit.mjs` shifted +5 lines under parallel work during this
assignment, which is exactly why the check was re-run last.
**A and B are alternatives — apply one, not both** (B includes A's logging, and both
rewrite the same handler loop). C and E compose with either. D is standalone against
the pristine handler; if B was applied, insert D's 3 lines inside B's handler
immediately before the `server.close(...)` try-block instead.

### Patch A — shutdown log line only (gap 1; logging-only, zero behavior change)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12583,6 +12583,7 @@
   process.once("exit", cleanup);
   for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
     process.once(sig, () => {
+      console.log("\n  winkit: " + sig + " received — shutting down");
       cleanup();
       process.exit(0);
     });
```

### Patch B — graceful drain + second-signal force (gaps 1, 2, 7; supersedes A)

Replaces the handler loop. `server` is the module-scope `const` at
`public/winkit.mjs:13150`, initialized during module evaluation before
`startDaemon()` runs as main (the `if (IS_MAIN) startDaemon()` at module end),
so the closure is safe in daemon operation; library imports never register this
handler (`writeLocalPairSecret` is only called from `startDaemon`). Local-pair
cleanup still runs via the surviving `process.once("exit", cleanup)` hook on
every exit path below.

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12581,10 +12581,18 @@
     } catch {}
   };
   process.once("exit", cleanup);
+  let shuttingDown = false;
   for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
-    process.once(sig, () => {
-      cleanup();
-      process.exit(0);
+    process.on(sig, () => {
+      if (shuttingDown) process.exit(1);
+      shuttingDown = true;
+      console.log("\n  winkit: " + sig + " received — draining (5s grace)");
+      const force = setTimeout(() => process.exit(0), 5000);
+      force.unref?.();
+      try {
+        server.close(() => { clearTimeout(force); process.exit(0); });
+        server.closeIdleConnections?.();
+      } catch { process.exit(0); }
     });
   }
 }
```

### Patch C — atomic session persistence (gap 3; truncation window)

`SessionStore.save()` (`public/winkit.mjs:302-308`) writes `sessions.json`
directly; `atomicWrite(file, data)` (`:9316-9320`) already exists — same 0600
mode via its tmp file, then rename. Hoisted function declaration, safe to call.

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -302,7 +302,7 @@
   save() {
     if (!this.file) return;
     try {
-      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 });
+      atomicWrite(this.file, JSON.stringify(Object.fromEntries(this.sessions)));
     } catch {}
   }
   create({ scope = "workspace", label = "", namespace = null } = {}) {
```

### Patch D — stop active run/autonomous work on signal (gap 4; best-effort)

Symbols verified: `workspaces` Map (`:1671`), `stopRun(w)` (`:4989`, sets
stopRequested + SIGTERMs the run proc), `stopAutonomous(w)` (`:8302`, stops and
persists supervisor snapshot). Honest limit: standalone (without B's drain grace)
`process.exit(0)` follows immediately, so the async `docker exec pkill` inside
`stopRun` may not land — the synchronous proc SIGTERM still sends. With B applied,
this patch's 3 lines buy the drain window to take effect.

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12583,6 +12583,10 @@
   process.once("exit", cleanup);
   for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
     process.once(sig, () => {
+      for (const w of workspaces.values()) {
+        try { if (w.run) stopRun(w); } catch {}
+        try { stopAutonomous(w); } catch {}
+      }
       cleanup();
       process.exit(0);
     });
```

### Patch E — document SIGHUP semantics (gap 6; comment only)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12581,6 +12581,7 @@
     } catch {}
   };
   process.once("exit", cleanup);
+  // SIGHUP exits like SIGTERM by design: launchd/systemd/supervisor restarts the daemon.
   for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
     process.once(sig, () => {
       cleanup();
```

### Gap 5 (heartbeat file) — deliberately NO patch

Left stale-by-design is correct: the in-VM lock check treats a *missing*
`host.alive` as "not stale" (recovery left to the host daemon), so deleting it
on shutdown would strand a stale HITL lock until the daemon returns unchanged;
touching it would delay expiry by refreshing the timestamp. The current
leave-it-stale behavior lets the 10-minute staleness path clear locks while the
daemon is down. A clean-shutdown marker would need a coordinated in-VM reader
change — not minimal, not proposed here.

### Post-apply verification (for whoever applies)

```bash
git apply --check <patch> && git apply <patch>
node --check apps/winkit/public/winkit.mjs
node apps/winkit/sprint/28-shutdown.mjs   # all PASS; B/D also show the shutdown log line
npm --prefix apps/winkit test             # full suite (daemon import surface unchanged)
```
