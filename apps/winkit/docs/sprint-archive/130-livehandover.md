# 130 — Live handover executor (guarded; real execute is the operator's click)

Executes the BUILDER-120 handover for real — standalone daemon → supervisor-owned
daemon+web — behind two independent confirmations, a live re-probe, and an
automatic rollback. **This builder never ran it against the real ports:**
real proof below is `preflight` plus both refusal demos, with the live pid
verified unchanged afterwards.

```bash
node sprint/130-livehandover.mjs preflight                                    # read-only GO/NO-GO
node sprint/130-livehandover.mjs execute --confirm-handover HANDOVER-7777 --allow-real-ports
node sprint/130-livehandover.mjs rollback --allow-real-ports                  # undo via state file
```

Reuse: probe/verify logic imported from `./120-portguard.mjs`
(`probePort`, `verifyHandover`, `tcpListening`), rehearsal patterns from
`./122-handover.mjs` (stub web child, children-JSON supervisor). No
reimplementation of probe or verify logic.

## Operator contract (read before executing)

**When:** any time the standalone daemon should become supervisor-owned
(e.g. after the 112 launchd unit exists, or for a foreground supervisor).
Preflight must be GO or GO-WITH-NOTES at execution time — execute re-probes
live, never trusts a cached run.

**Two keys, both required for real ports:** `--confirm-handover <exact phrase>`
(phrase is `HANDOVER-<daemonPort>`, printed by preflight) **and**
`--allow-real-ports`. Either alone refuses (demonstrated below). Temp-port
rehearsals (tests) need only the phrase.

**What it does to your UI session:** the old daemon process exits, so open
SSE streams and the web page connection drop; browser *sessions* survive
(`sessions.json` digests on disk, loaded by the new daemon — counts preserved
in 38/71 drills), so after the supervisor's web child is up you reconnect
without re-pairing. There is a seconds-long gap with nothing on 3000.

**In-flight Claude runs are interrupted.** SIGTERM stops the in-VM run via
`stopRun` semantics; its journal is left for the next daemon to mark
errored, not resumed mid-turn (38/65 evidence). Sessions can continue via
`--resume <sessionId>` under the new daemon. Preflight scans
`runs/*.meta.json` for `status:"running"` (file reads only, no token) and
warns with run ids/ages — execute is still allowed after your explicit
phrase confirm, which is the acceptance of that interruption.

## Real preflight (quoted, today)

```
LIVE HANDOVER PREFLIGHT 130 — verdict: GO-WITH-NOTES (mode=prod)
  GO           daemon-identity        winkit-old version=0.2.0 pid=31730 health=401
  GO           active-runs            24 run journal(s) scanned, 0 status=running
  GO           supervisor-script      scripts/supervisor.mjs (node --check ok)
  GO           web-build              .next/BUILD_ID present (prod next start ready)
  GO           port-3000 / port-7799  free
  GO           disk-space             ~138.7 GB free
  NOTE         launchd-112            plist absent — execute spawns supervisor directly (detached)
confirm phrase for execute: HANDOVER-7777
```

Refusal demos (both exit 1, nothing probed past the guards, nothing written):

```
$ execute --confirm-handover HANDOVER-7777
execute REFUSED: refusing real port(s) 7777,3000,7799 without --allow-real-ports …
$ execute --allow-real-ports --confirm-handover HANDOVER-9999
execute REFUSED: refusing: --confirm-handover does not match the expected phrase HANDOVER-7777
```

Afterwards: `curl 127.0.0.1:7777/ping` still `{"winkit":true,"version":"0.2.0"}`,
`lsof` still pid **31730**, no state file in `~/.winkit`.

## Execute sequence (implemented; temp-port proven in tests)

1. Confirm guards (phrase + allow-real-ports) → refuse before any probe.
2. Existing state file ⇒ refuse (a previous handover wasn't rolled back).
3. **Live preflight re-probe** — NO-GO aborts before any signal.
4. **Fresh pid** from a new probe (never a cached pid); identity must be winkit.
5. SIGTERM that pid only; wait ≤30s for the port to free (timeout ⇒ abort
   with manual takeover commands, nothing started, no SIGKILL escalation
   beyond the tracked-pid helper's grace).
6. Write `~/.winkit/supervisor-handover.state.json` (**0600**:
   `{supervisorPid, daemonPidBefore, atISO, startMethod, mode, ports}`),
   then start the supervisor:
   - launchd branch (112 plist present): `launchctl kickstart -k` (state
     records `startMethod:"launchd-kickstart"`, pid null);
   - direct branch: detached+unref spawn of
     `node scripts/supervisor.mjs --mode <mode> --status-port <p>` with
     stdout/stderr → `~/.winkit/logs/supervisor-handover.log`. It survives
     this process exiting; it does **not** survive reboot (use 112 for that).
7. Poll 120-`verifyHandover` until daemon `/health` ready + supervisor
   children running + web `/ 200` (≤ `--ready-timeout-sec`, default 120s).
8. **Any failure after the old daemon stopped ⇒ auto-rollback:** stop the
   supervisor (tracked pid / bootout), restart the standalone daemon
   detached exactly as before (`node public/winkit.mjs http://localhost:<web>
   --no-open`, same home, same log), probe it answering, remove the state
   file. If rollback itself fails, manual takeover commands are printed.
9. Success prints new pids, the supervisor log path, the rollback command,
   and the 112 permanence pointer.

`rollback` loads+validates the state file (missing/mismatched ⇒ refuse),
stops the recorded supervisor pid (or bootouts the launchd label), restarts
the standalone, probes it, and removes the state file. It takes no phrase —
it is the safe undo path — but still requires `--allow-real-ports` on real ports.

**Signal confinement:** the only signalling call-sites in the file are the
`stopTrackedPid` helper (SIGTERM, then SIGKILL after grace) below the
`EXECUTE PATH` marker, reachable only after confirm guards + live preflight.
A test reads this source and asserts every signalling call sits after the
marker (≤4 call sites: existence check, TERM, KILL).

## Tests (6/6 pass, temp ports only)

Stub-old child (122 fixture-old) + real supervisor with
`SUPERVISOR_CHILDREN_JSON` (real daemon child on temp home/port + stub web):
happy swap → state file mode 0600 with correct pids → rollback restores a
standalone real daemon answering on the temp port; wrong-phrase and
missing-allow refusals leave stub-old answering and untouched; preflight
NO-GO (prod without build) refuses before signals; double-flag gate proven
at function level with real-port numbers (guards fire before any probe);
source-guard grep. The real execute against 7777 was **not** run in tests
or anywhere in this assignment.

## Limits

- Direct-spawn mode does not survive reboot — permanence is BUILDER-112's
  launchd unit (execute branches to kickstart when its plist exists).
- Prod mode needs `.next/BUILD_ID` (preflight NO-GO otherwise, with the exact
  `npm --prefix … run build` fix); `--mode dev` is the documented alternative
  (next dev compiles on demand, slower first paint, still supervised).
- In-flight run interruption is real (see operator contract); the tool warns
  via its active-run scan but the phrase confirmation is the acceptance.
- VM/Docker execution inside the handed-over daemon is 77/89 territory and
  unchanged: this swaps *process ownership*, `WINKIT_DEFER_DOCKER_START`
  handling inside the supervisor's daemon child follows your environment.
