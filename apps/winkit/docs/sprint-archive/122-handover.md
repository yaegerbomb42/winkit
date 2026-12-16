# 122 — Handover rehearsal: swap mechanics proven without touching the live daemon

Proves the BUILDER-120 handover sequence end-to-end against **rehearsal
processes only**: a stub double of the pre-patch daemon is stopped, a real
supervisor (spawning the real current daemon binary + a stub web child on
alternate ports) takes ownership and passes 120-verify, then everything is
rolled back to the old-world stub. The live daemon on 7777 was probed
read-only before/after and never signalled.

```bash
node sprint/122-handover.mjs rehearse [--inject-fault supervisor-start] [--json]
node sprint/122-handover.mjs fixture-old --port 17877 [--real-binary]
node sprint/122-handover.mjs plan        # delegates to 120-portguard plan (real ports, printed only)
```

## Real rehearsal transcript (quoted, PASS, 1,217ms)

```
real-before              PASS    44ms  real 7777 before: identity=winkit-old pid=31730 version=0.2.0 (read-only probe; rehearsal never signals it)
spawn-stub-old           PASS   107ms  stub-old (REHEARSAL DOUBLE) pid=9539 probe identity=winkit-old version=0.2.0 /health=401
stop-stub-old            PASS   155ms  SIGTERM to rehearsal-spawned stub-old pid=9539 only; exited, port 17877 free
supervisor-start         PASS   513ms  supervisor pid=9540 children running: daemon(pid=9542), web(pid=9543)
verify-handover          PASS    23ms  120-verify logic PASS: daemon-ping, daemon-health-ready, supervisor-children, web-root-200
rollback-stop-supervisor PASS   230ms  supervisor pid=9540 SIGTERM exit ok; daemon/web/status ports free
restart-stub-old         PASS   106ms  rollback rehearsal: stub-old back (pid=9638, identity=winkit-old) — old-world restored
real-7777-untouched      PASS    36ms  real 7777 identity=winkit-old pid=31730 (before pid=31730)
cleanup                  PASS     0ms  temp root gone
```

Post-drill evidence: `curl 127.0.0.1:7777/ping` still answers v0.2.0, `lsof`
still shows pid 31730 LISTEN on 7777, rehearsal daemon port 17878 free.

## How the rehearsal is wired

- **Stub-old double** (`fixture-old`): a spawned child process serving the
  pre-patch observable surface (`/ping {winkit:true,version:"0.2.0"}`,
  `/health` → 401) with a request log. `--real-binary` prints the documented
  substitution notice and still uses the stub: the current daemon's `/health`
  route is hard-coded pre-auth beside `/ping` and cannot be disabled by any
  flag/env, so a *real-binary* pre-patch double cannot be produced without
  editing daemon source. The stub is labeled “REHEARSAL DOUBLE” in every
  output. What is real: signaling, port-claim, probe classification, and the
  supervisor takeover are all exercised for real.
- **Supervisor children** (`SUPERVISOR_CHILDREN_JSON`, supervisor's own
  supported custom-child surface): daemon child = the **real** current
  `public/winkit.mjs` on a temp home with `WINKIT_DEFER_DOCKER_START=1`
  (health `/health` ready is proven against the real new binary); web child
  = a tiny stub HTTP server (the rehearsal does not need a Next build).
  Supervisor status port/log/lock all live in the drill temp root.
- **Verify** is 120's `verifyHandover` imported directly (ping + health
  ready + supervisor children running + web 200), adapted only by ports.
- **Rollback rehearsal** is a first-class sequence, not just cleanup:
  SIGTERM the supervisor (it drains its children), assert all rehearsal
  ports free, restart stub-old, re-probe it as `winkit-old`.

## Safety architecture

- **Hard real-port refusal:** rehearsal flags reject 7777/3000/7799 in code
  (`parseArgs` throws; `plan` mode is exempt because it only *prints* the
  real handover via 120 and binds nothing).
- **Tracked-pid manifest:** every spawned pid (stub-old, supervisor, and the
  supervisor's children as reported by its `/health`) is recorded; `finally`
  cleanup signals **only** those pids (SIGTERM → SIGKILL escalation), in
  supervisor→descendants→stub-old order. Fault injection
  (`--inject-fault supervisor-start`, test-proven) aborts mid-sequence and
  the finally block restores stub-old, verifies it, then stops it again.
- **Real 7777 evidence:** probed before and after (identity + pid + ping).
  A pid change with ping still answering reports as NOTE (honest: unrelated
  operator restart), never silently PASS.
- The real handover itself remains the operator-run 120 plan — this drill
  proves its mechanics; it does not perform it.

## Tests (6/6 pass, ephemeral ports only)

Fixture-old CLI surface + SIGTERM exit; full happy-path rehearsal
(swap → verify → rollback → stub-old back, all rehearsal ports free after);
fault-injection cleanup (abort → stub-old restored in finally → all ports
free); real-port refusal matrix; `plan` delegation output (templated
`<DAEMON_PID>`, no numeric pid); web-stub script standalone. No test touches
7777 beyond the drill's own read-only before/after probe.

## Remaining gaps

- The supervisor's **real web child** (`next start` prod) is not rehearsed —
  only its stub; first real handover still needs the 120 step-3 build check.
- VM/Docker paths are untouched here (`WINKIT_DEFER_DOCKER_START=1` for the
  daemon child): this rehearses *process ownership* handover, not VM boot
  (77) or Claude execution (89 next layer).
- Stub-old is a behavioral double, not the pre-patch binary: shutdown-drain
  nuances of the actual old daemon (pre-63/75 behavior) are exactly
  what the live handover's step-2 active-run check exists to de-risk.
