# 05 — VM/daemon doctor & the 24/7 control loop

**Deliverable:** `sprint/05-vm-doctor.mjs` — a pure-Node-builtins CLI prototype
(`doctor` / `status` / `heal`) for supervising the WINKIT daemon and its Docker
Linux VMs. This note explains the control loop it belongs to: how Claude Code
inside a VM is supervised, what the daemon already does on its own, and which
self-healing actions are safe to automate versus dangerous.

References are to the daemon source, `public/winkit.mjs` (moved there from
`./winkit.mjs` during this sprint; both paths are probed by the doctor).
Line numbers below were verified against that file.

---

## 1. The system being supervised

One host process (`winkit.mjs`, HTTP on `127.0.0.1:7777`, `WINKIT_PORT`) manages
one hardened Linux-desktop container per workspace, named `winkit-vm-{id}`
(`containerName()`, `WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/`; the legacy
un-suffixed `winkit-vm` is replaced on next start). Inside each VM:

- **Claude Code is the agent.** The daemon-generated Dockerfile installs it
  globally (`npm install -g @anthropic-ai/claude-code @playwright/mcp`, Node 22
  from nodesource) — it lives in the *image* (`winkit-vm:<content-hash>`), not
  on the host. Runs are spawned by the daemon into the running container.
- **VNC desktop:** `Xtigervnc :1` (password auth only, never `None`) behind a
  websockify/noVNC viewer, proxied by the daemon with single-use tickets
  (30 s TTL). The entrypoint fails fast if Xdpyinfo never answers — a container
  must not look alive with a dead desktop.
- **Secret proxy on 8787 — but in-VM only.** A bridge listens on
  `127.0.0.1:8787` *inside* the VM (`secretBridge()`) and forwards to the
  host-side proxy, authenticating with a per-workspace token from
  `/run/winkit/proxy-token` (never in env/argv). Transport: a bind-mounted Unix
  socket (`~/.winkit/run/{id}/secret-proxy.sock`) on Linux, or a per-workspace
  loopback TCP port on macOS/Windows whose current value is persisted in
  `~/.winkit/run/{id}/secret-proxy.port` and re-read per request — so a daemon
  restart (new ephemeral port) does not strand a running VM with
  `ECONNREFUSED`. Raw provider/GitHub/Slack keys never enter the VM; git and
  the Anthropic base URL are rewritten to `http://127.0.0.1:8787/...` at image
  build, and the host proxy injects auth (allowlisted upstreams/methods,
  blocked paths, no redirect following).
- **Host state:** everything durable lives under `~/.winkit` (`WINKIT_HOME`),
  `0700`, symlink-refused (`ensurePrivateDir`): `workspaces/{id}` (+ legacy
  `workspace/` for `default`, `{id}.home` VM homes), `run/{id}` (runtime
  sockets, `vnc.pass`/`vnc.password`, proxy token/port, approvals),
  `checkpoints/` (shadow-git bare repos), `runs/` (journals, below), `image/`
  (generated build context), plus vault/session/auth data.
- **Checkpoints:** before a run (unless the runtime plan says otherwise) the
  daemon snapshots the workspace into a shadow git repo
  (`ShadowCheckpointEngine`): secrets/`node_modules`/large files excluded,
  rollback keeps a pre-rollback backup and appends a linear commit so a
  rollback is itself undoable.

Container hardening (relevant to healing: these are *immutable* spec fields):
`--cap-drop=ALL`, `--read-only` + sized tmpfs, custom seccomp, `--pids-limit=512`,
`--oom-score-adj=500`, user `1000:1000`. Changing image/shm/GPU/hardening means
*recreate* (`lifecyclePlan` → `immutableHash` mismatch), never in-place edit;
cpus/memory/swap are hot-updatable on a running container.

## 2. How a run is supervised today (the pieces a 24/7 loop must reuse)

### 2.1 Detached run journals — runs survive their client, and are replayable

`startRun()` reserves the workspace's single run slot *synchronously* (no two
runs can slip past the check), then either streams to the attached HTTP socket
or — detached — returns `202 { runId, turnId, stream: "/runs/<id>/stream" }`
immediately. Every event goes through `RunJournal`:

- append-only NDJSON on disk: `~/.winkit/runs/<runId>.ndjson` (+ `<id>.meta.json`
  with workspace, turn, prompt head, fingerprint, **daemon pid**, status),
  flushed as events arrive, with a monotonic `seq` per event;
- an in-memory `RingBuffer` (512 entries, oversized inline images slimmed to
  `{type:"blob", sha256, bytes}` refs) serves replay via
  `/runs/:id/stream?after=<seq>`; if the ring has aged out, replay falls back
  to the disk journal. A client that disconnects, or a daemon that restarts,
  loses nothing durable.
- On reload after a restart, a journal whose meta still says `running` is
  immediately reclassified `status:"error"` ("daemon process exited while run
  was active") — **the journal is the source of truth that a run died**, even
  though the in-VM Claude process may have been left orphaned.
- `pruneRunJournals()` (daemon-internal, the model for safe healing): a
  `running`/`paused` journal with a recorded pid is stale the moment that pid
  is dead; without a pid it needs 24 h (`RUN_STALE_MS`) of age. Stale journals
  are *finalised* (`error` + note), not deleted; deletion only happens after
  the 7-day retention (`RUN_RETENTION_MS`).

### 2.2 The idle sweeper — pause/stop, never during a run

Every 30 s (`setInterval(sweepIdle, 30_000).unref()` at boot) the daemon runs
the pure policy function already exported from the daemon:

```js
idleAction({ state, idleMs, runActive, autonomousActive },
           { pauseMs = IDLE_PAUSE_MS /*15m*/, stopMs = IDLE_STOP_MS /*60m*/ })
  runActive || autonomousActive        -> null     // 24/7 supervisor keeps VM awake
  state=="running" && idleMs >= pauseMs -> "pause"  // docker pause
  state=="paused"  && idleMs >= stopMs  -> "stop"   // docker stop -t 5
  otherwise                             -> null
```

`sweepIdle()` applies it per workspace under the per-workspace `vmLock`
(`KeyedMutex`, 409 on contention — lifecycle ops never race), skipping busy
workspaces, emitting `vm-idle` events, and releasing hosted pool slots on
idle-stop. Two deliberate exceptions:

- **Admin workspace** (`WINKIT_ADMIN_WORKSPACE`): `adminIdleAction()` downgrades
  a `stop` to `pause` (running) or `null` (already paused) — the persistent
  admin container is never idle-stopped; reconnect stays instant.
- **Quota:** `ensureAwake()` (called before any use of a paused VM) refuses to
  unpause a disk-quota-paused VM until the workspace is back under its cap.

The lesson for the control loop: *idle is a policy decision with a pure,
test-contested function* (`idleAction` is asserted in `tests/compute.test.mjs`
and the gauntlet) — a 24/7 supervisor should reuse this predicate verbatim
rather than inventing its own thresholds, and must treat `runActive` /
`autonomousActive` (`autonomousActiveFor()` — the in-daemon 24/7 autonomous
supervisor keeps its VM awake between cycles) as a hard "hands off" signal.

### 2.3 Health surface

- `GET /ping` (unauthenticated) → `{ winkit:true, version }` — the liveness
  probe; also how the doctor distinguishes "port 7777 is ours" from "port 7777
  is squatted by something else".
- `GET /state` → `daemonState()`: version, docker/image flags, VM state,
  `running` + `activeRunId`, `idle { idleMs, pauseAfterMs, stopAfterMs }`,
  compute applied/capabilities, disk quota, context pressure, thermal/pool/
  autonomous status. Authenticated (paired session); a 401 from `/state`
  combined with a winkit `/ping` still proves the daemon is alive.
- Docker itself is the second source of truth: `docker ps -a` / inspect for
  `winkit-vm-{id}` state, image, and (for the doctor) nothing more — doctor
  never `exec`s, starts, stops, or freezes a container, except an optional
  read-only `claude --version` probe *inside an already-running* VM.

## 3. The 24/7 control loop (design)

```
sense ──► decide ──► act (safe set only) ──► journal ──► verify ──► escalate
  ▲                                                              │
  └────────────────── re-sense after act ────────────────────────┘
```

**Sense** (read-only, cheap enough to run every 30–60 s — the same cadence as
`sweepIdle`): `doctor --json` from this CLI.

| Signal | Source | Healthy |
|---|---|---|
| daemon alive | `GET :7777/ping` | `winkit:true` |
| daemon detail | `GET /state` (401 = alive, unauthenticated) | 200 with paired token, else known-401 |
| docker CLI + server | `docker --version`, `docker info` | both answer |
| containers | `docker ps -a --filter name=winkit-vm` | `running`/`paused`/`exited` enumerated; `dead`/`restarting` = anomaly |
| ports | TCP connect to 3000/7777/8787 | 7777 = winkit (or free), 3000 = UI (or free), 8787 free on host |
| dirs | `lstat ~/.winkit/{image,workspaces,run,checkpoints,runs}` | exist, real dirs (not symlinks), 0700 |
| node | `process.version` | ≥ 20 |
| claude in VM | Dockerfile grep + (running VM only) `docker exec … claude --version` | binary present when a VM runs |
| run journals | count/newest in `~/.winkit/runs/*.ndjson` | newest advancing when runs are expected |

**Decide:** pure mapping from signals → findings (`pass`/`warn`/`fail` rows
with a concrete fix string), exactly as `doctor` prints. No actuation is
decided here; the output *is* the decision record.

**Act:** only the safe set (§4), only via `heal` (dry-run default), each action
re-validated immediately before execution. Everything else becomes an
*escalation* (operator notification with the doctor row + suggested manual
command) — never a silent improvisation.

**Journal:** every sense/decide/act cycle appends to the same kind of
append-only record the daemon already trusts (run journals): timestamp,
findings, planned actions, applied actions with per-action results. If the
supervisor itself dies mid-heal, the next cycle reconciles from Docker +
filesystem state, not from memory.

**Verify:** after acting, re-sense. `heal --apply` is idempotent by
construction — a second run must find an empty plan (verified in testing,
§6). Non-convergence (same FAIL after a heal attempt) escalates with backoff
instead of retrying forever; the daemon's own idiom is the same (thermal
governor hysteresis, `LifecyclePlan`, journal finalisation vs deletion).

**Cadence & placement:** the supervisor should be a *separate* small process
or timer (this CLI is designed for that: `--json` rows, exit 1 iff any FAIL),
not code inside the daemon — the daemon is one of the things being supervised,
and a crashed daemon cannot supervise itself. Target: sense every 30–60 s,
heal at most every cycle but only the safe set, escalate immediately on FAIL.

### Failure-mode playbook (sense → safe act → escalate)

| Failure | Detect | Safe auto-act | Escalate (human/supervised) |
|---|---|---|---|
| Daemon down | `/ping` ECONNREFUSED | stale pid/lock/sock cleanup (daemon confirmed down) | restart daemon (`node public/winkit.mjs …`) — a supervisor outside the daemon may do this, `heal` never does |
| Docker server down | `docker info` fails | none | start Docker Desktop / service; every VM row is downstream of this |
| Exited `winkit-vm-{id}` | `docker ps` state | `docker rm` (no `-f`/`-v`), re-checked at apply time | *why* it exited: read journal tail + `docker logs`; entrypoint X-fail → recreate only after a fresh checkpoint |
| Paused VM gone stale | state `paused` | none (paused = live RAM state) | let `idleAction` stop it at 60 m; never rm a paused container |
| Port 7777 squatted | connect + `/ping` not winkit | none | stop the squatter or move daemon via `WINKIT_PORT` |
| Port 8787 busy on host | connect | none | identify listener (`lsof -i :8787`); it's not winkit (8787 is in-VM) |
| Missing `~/.winkit/*` dirs | lstat | none needed | daemon recreates 0700 at boot; symlink dir = FAIL, human must fix path |
| Run journal stuck `running` | meta status + pid dead | none here | daemon's `pruneRunJournals` finalises it; do not edit journals by hand |
| Secret proxy `ECONNREFUSED` in VM | run journal error | none | daemon already re-creates the proxy in `startRun` and the bridge re-reads `secret-proxy.port` per request; if it persists, restart the VM (supervised) |
| Disk quota exceeded | `/state.diskQuota` | none | VM stays quota-paused by design (`ensureAwake`); free space in the workspace, then it unpauses itself |

## 4. Safe vs dangerous self-healing

**Rule:** an action may be automated only if it is (a) idempotent, (b) a no-op
on data — it deletes only *recreatable* state, (c) re-validatable at the
moment of execution (state may have changed since the plan), (d) bounded to
winkit-owned names/paths, and (e) observable in a journal. Failing any one
criterion demotes it to "escalate".

### Safe — implemented in `heal --apply`

| Action | Why it's safe |
|---|---|
| `docker rm <winkit-vm[-{id}]>` when state is `exited`/`dead` (**never `-f`, never `-v`**) | An exited container holds no live processes and no RAM state; workspace data lives in bind mounts (`~/.winkit/workspaces/**`), not the container layer. Name must match `^winkit-vm(-[a-z0-9][a-z0-9_-]{1,47})?$` and state is re-listed immediately before removal (TOCTOU guard). Next start recreates it from the immutable spec. |
| Unlink `*.pid` whose recorded pid is verifiably dead, in `~/.winkit/run/**` or `~/.winkit/*.{pid,lock}` — **only when `/ping` refuses** | Pid/lock files are rendezvous artefacts, recreatable by the daemon. Liveness is re-checked (`kill(pid,0)`; `EPERM` = alive) right before unlink. Skipped entirely while the daemon answers. |
| Unlink pid-less `*.lock` older than 24 h (daemon down) | Conservative mirror of `RUN_STALE_MS`: age alone proves staleness only slowly. |
| Unlink `*.sock` under `~/.winkit/run/**` that refuses unix-socket connections (daemon down) | A socket file with no listener is inert; the daemon recreates sockets on boot/run start. |

All four are **dry-run by default**; `--apply` is explicit. Running the plan
twice is a no-op the second time.

### Dangerous — never automated by `heal` (escalate instead)

| Action | Why it's dangerous |
|---|---|
| `docker rm -f`, or removing `running`/`paused`/`restarting` containers | Paused = frozen live RAM (a Claude session mid-thought); `-f` kills without the daemon's `stopRun` + slot release + journal finalisation. |
| `docker rm -v`, `docker volume/system prune` | Can destroy bind-mount-adjacent/warm-pool state far beyond winkit VMs; blast radius is the whole Docker host. |
| Deleting anything under `workspaces/`, `workspace/`, `checkpoints/`, `runs/` | That is user data, shadow-git history, and the audit trail. `heal`'s path guard refuses these prefixes outright. |
| Killing the pid named in a stale file | **Pid reuse:** a dead daemon's pid number may now belong to an unrelated process. Liveness ≠ identity. |
| Deleting `vnc.password`, `vnc.pass`, `proxy-token`, `secret-proxy.port` | Rotating/removing these desyncs a *running* VM (its Xtigervnc read the password at create; its bridge re-reads the port/token per request) and can strand sessions. They are runtime config, not stale locks. |
| Recreating a VM on immutable-spec mismatch without a checkpoint | Image/GPU/shm changes require recreate (`lifecyclePlan`); doing it unattended mid-project can discard the container-layer delta. Checkpoint first, then let the daemon reconcile. |
| `docker stop/pause/unpause` from the doctor | Lifecycle belongs to the daemon (`vmLock`, `sweepIdle`, `ensureAwake`, quota checks). An external stop desyncs daemon state (`w.vm`, hosted slots, `w.run`). |
| Editing run journals / `.meta.json` to "fix" a stuck run | Destroys the replay/audit record; the daemon's finalise-don't-delete path already handles this correctly. |
| Recursive `chmod 700` over `~/.winkit` | Would also rewrite user workspace files and mask the real signal (a symlinked/pre-existing loose dir is a FAIL to eyeball, not to paper over). The daemon tightens only its own dirs at boot. |
| Removing Chromium `Singleton*` files on the host | They live in the VM-home bind mount (`workspaces/{id}.home/.config/chromium`); the in-VM entrypoint already clears them pre-launch. Host-side removal = deleting workspace data. |

### The supervised middle ground

Actions that are safe *only with daemon cooperation* — a future supervisor
process may request them through the daemon API, never by shelling out:
`ensureAwake` unpause, `POST /vm/start` recreate-after-checkpoint, hot compute
updates, checkpoint snapshots, and daemon restart. `heal` deliberately does
none of these; it reports the finding and the exact manual/API fix.

## 5. CLI surface

```
node sprint/05-vm-doctor.mjs doctor [--json]     # pass/warn/fail table + fixes; exit 1 iff any FAIL
node sprint/05-vm-doctor.mjs status [--json]     # /ping + /state + app probes; tolerates refusal, exit 0
node sprint/05-vm-doctor.mjs heal [--apply] [--json]   # dry-run default; safe set only (see §4)
env: WINKIT_HOME (default ~/.winkit), WINKIT_PORT (7777), WINKIT_APP (http://localhost:3000)
```

Design choices worth noting:

- **Probe, never bind.** Port checks are `connect()` probes (450 ms timeout),
  never trial `listen()`s — binding can steal a port or race the real owner.
  Ownership of 7777 is proven by the winkit `/ping` body, not by "something
  answered".
- **8787 is expected free on the host.** It is the *in-VM* bridge port; the
  host proxy is a unix socket (Linux) or an ephemeral loopback port recorded
  in `secret-proxy.port` (macOS/Windows). A busy host 8787 is reported WARN
  with that explanation, never treated as the secret proxy.
- **Claude Code is a hint, not a verdict.** Proof of install is static
  (daemon Dockerfile line) + local `winkit-vm:*` image tags; a live
  `docker exec … claude --version` probe runs only against an *already
  running* VM. Doctor never starts a container to check.
- **`status` treats "down" as data.** Connection refused prints a summary and
  the exact start command (`node public/winkit.mjs http://localhost:3000
  --no-open`), exit 0. A supervisor loop needs the *finding*, not a crash.
- **Fail-closed file healing.** Stale-file cleanup is skipped wholesale while
  the daemon answers `/ping`; symlinked candidates are skipped for a human;
  pid-less locks need 24 h of age + daemon-down; every unlink path must
  resolve inside `WINKIT_HOME` and outside `workspaces/`/`checkpoints/`.

## 6. Verification on this machine (real output)

Environment: macOS, Node `v26.12.0`, Docker CLI `29.5.2`, server `29.2.1`,
`~/.winkit` present with all expected dirs. Daemon and web app were **not**
running; one exited container existed. Nothing was started, stopped, or
removed on the real host during verification (`heal --apply` was exercised
only against a stub `docker` on `PATH` + a temp `WINKIT_HOME`, §6.3).

### 6.1 `node --check` + `doctor` (exit 0)

```
$ node --check sprint/05-vm-doctor.mjs && echo NODE_CHECK_OK
NODE_CHECK_OK
$ node sprint/05-vm-doctor.mjs doctor; echo EXIT=$?
winkit vm-doctor — home /Users/yaeger/.winkit — daemon :7777, app :3000, probe ports 3000, 7777, 8787

STATUS  CHECK                                  DETAIL                                          FIX
---------------------------------------------------------------------------------------------------------------------
PASS  Node.js version                        v26.12.0                                        —
PASS  Docker CLI present                     Docker version 29.5.2, build 79eb04c7d8         —
PASS  Docker daemon running                  server 29.2.1                                   —
WARN  winkit-vm-* containers                 1 found (exited:1): winkit-vm-default [exited] winkit-vm:69c20ed165  prune exited ones with: node sprint/05-vm-doctor.mjs heal --apply   (never touches workspaces/)
PASS  port 3000                              free — web app port free (UI down)              —
PASS  port 7777                              free — daemon port free (daemon down)           —
PASS  port 8787                              free — host port free (expected: 8787 is in-VM only)  —
PASS  ~/.winkit (WINKIT_HOME)                dir exists (0700)                               —
PASS  ~/.winkit/image (build context)        dir exists (0700)                               —
PASS  ~/.winkit/workspaces                   dir exists (0700)                               —
PASS  ~/.winkit/run (per-workspace runtime)  dir exists (0700)                               —
PASS  ~/.winkit/checkpoints (shadow git)     dir exists (0700)                               —
PASS  ~/.winkit/runs (run journals)          dir exists (0700)                               —
WARN  Claude Code in VM image                daemon Dockerfile installs @anthropic-ai/claude-code globally; 7 local image(s): winkit-vm:346cf623d8, winkit-vm:3691f16236, winkit-vm:5984349363, winkit-vm:62796ab4f9, winkit-vm:69c20ed165, winkit-vm:85073bb89c, winkit-vm:e6b7655e3d — not probed (no running VM)  start a VM (`POST /vm/start` / UI) and re-run doctor for a live `claude --version` probe; doctor never starts containers
---------------------------------------------------------------------------------------------------------------------
12 pass, 2 warn, 0 fail
EXIT=0
```

Exit-code contract exercised by construction: any FAIL row → exit 1 (this run
had none). The two WARNs are the honest state of this machine: an exited VM
awaiting prune, and Claude Code unverifiable without starting a VM.

### 6.2 `status` with the daemon down (exit 0, no throw)

```
$ node sprint/05-vm-doctor.mjs status; echo EXIT=$?
winkit vm-doctor status — 2026-12-16T02:52:11.910Z
  home        /Users/yaeger/.winkit
  daemon      DOWN — :7777 connection refused (ECONNREFUSED) — daemon is not running
              state: not probed (daemon down)
  web app     down — http://localhost:3000 (ECONNREFUSED)
  containers  winkit-vm-default [exited] winkit-vm:69c20ed165
  run journals 24 journal(s) in ~/.winkit/runs, newest: 036baf73-4215-450c-82e2-818597bcc6f3.ndjson

  daemon is down (connection refused is expected and tolerated). Start it with:
    node public/winkit.mjs http://localhost:3000 --no-open
EXIT=0
```

### 6.3 `heal` — dry-run on the real host; `--apply` against stubs only

Real host, dry-run (nothing changed):

```
$ node sprint/05-vm-doctor.mjs heal
winkit vm-doctor heal — DRY-RUN (default; pass --apply to execute)
  plan (2 action(s)):
    [docker-rm] winkit-vm-default is exited (winkit-vm:69c20ed165) — `docker rm winkit-vm-default` (no -f/-v)
    [unlink] stale socket (connect: ECONNREFUSED; daemon down)
  note: never touched: ~/.winkit/workspaces/**, ~/.winkit/checkpoints/**, ~/.winkit/runs/**, vault/sessions/auth data, running/paused containers

  dry-run only — nothing was changed. Re-run with --apply to execute the plan above.
```

(The unlink target is `~/.winkit/run/default/vm.sock`, shown in `--json`
output.) The `--apply` code path was then proven in a sandbox: temp
`WINKIT_HOME` + a stub `docker` first on `PATH` logging every invocation,
offering four containers — `winkit-vm-ws1` (exited), `winkit-vm-live`
(running), `winkit-vm-paused1` (paused), `/evil-winkit-vm-x` (exited,
non-matching name) — plus a dead-pid file and a sentinel file under
`workspaces/ws1/`:

```
$ PATH="$T/bin:$PATH" WINKIT_HOME="$T/home" node sprint/05-vm-doctor.mjs heal --apply
winkit vm-doctor heal — APPLY
  plan (1 action(s)):
    [docker-rm] winkit-vm-ws1 is exited (winkit-vm:deadbeef00) — `docker rm winkit-vm-ws1` (no -f/-v)
  note: no verifiably-stale pid/lock/sock files found
  note: never touched: ...
  done  removed winkit-vm-ws1

  heal complete (idempotent: re-running finds nothing to do).
--- docker.log (stub) ---
DOCKER ps -a --filter name=winkit-vm --format {{json .}}
DOCKER ps -a --filter name=winkit-vm --format {{json .}}
DOCKER rm winkit-vm-ws1            ← no -f, no -v; running/paused/look-alike untouched
```

A second sandbox run (dead `daemon.pid` = 999999) unlinked exactly that file,
left `workspaces/ws1/keep.txt` intact, and a repeat `heal --json` returned
`"actions": []` — idempotence confirmed. No real container was started,
stopped, paused, or removed at any point.

## 7. Open items for whoever productises this

1. **Daemon restart belongs to the supervisor, not `heal`** — decide the
   restart policy (backoff, max restarts/hour) where `status`'s DOWN finding
   is consumed; the daemon's own boot (`schedulerBoot`, pool warm-up) already
   reconciles journals/slots on restart.
2. **Live Claude probe coverage** only exists while a VM runs; a scheduled
   probe against the pool/admin VM (if any) would upgrade the WARN hint.
3. **Journal the supervisor itself** — append one NDJSON line per cycle
   (findings + actions) under `~/.winkit/run/` or a dedicated dir, reusing the
   `RunJournal` conventions, before wiring any timer/cron to this CLI.
4. **`status` auth:** with a paired token env (`WINKIT_DAEMON_TOKEN`), `/state`
   could report `activeRunId`/idle per workspace; today a 401 is correctly
   reported as "alive, unauthenticated" rather than faked.
