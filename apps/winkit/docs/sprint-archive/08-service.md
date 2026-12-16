# 08 — Winkit 24/7 service operations

Make the Winkit daemon (and, in prod, the web app) survive **reboots and crashes**.

| Piece | What it is | Default port |
|---|---|---|
| Daemon | `public/winkit.mjs` — compute daemon, Docker VMs, Claude Code runs, run journals | `7777` (`WINKIT_PORT`) |
| Web (prod only) | Next.js app via `next start` | `3000` (`--web-port`) |
| Web (dev) | `next dev` — **not** managed by the service; run `npm run dev` yourself | `3000` |

> The daemon entry point is `public/winkit.mjs`, not a top-level `winkit.mjs`:
> it imports `../shared/*.mjs` and reads `../vm/`, which only resolve from
> `public/`. That is also what `scripts/dev.mjs` launches. The generator
> probes for both paths and warns if neither exists.

Nothing in this sprint installs anything. `sprint/08-service.mjs` **only
generates files**; you copy them into place and load/enable them with the
commands below.

---

## 1. Generate

Run the generator **on the target machine** (it bakes in that host's `node`
path, `PATH`, user, and checkout path):

```bash
cd /path/to/apps/winkit

# Both platforms, prod (daemon + web), into a directory:
node sprint/08-service.mjs --platform both --mode prod --out ./service-out

# macOS only, daemon only (dev web stays manual):
node sprint/08-service.mjs --platform launchd --mode dev --out ./service-out

# Linux VPS, system units running as a dedicated user:
node sprint/08-service.mjs --platform systemd --mode prod \
  --user winkit --home /var/lib/winkit --out ./service-out
```

Generated files:

| File | Managed by | Runs |
|---|---|---|
| `com.winkit.daemon.plist` | launchd | daemon |
| `com.winkit.web.plist` | launchd | web (`next start`, prod only) |
| `winkit-daemon.service` | systemd | daemon |
| `winkit-web.service` | systemd | web (`next start`, prod only) |

Flags (see `--help` for the full list):

- `--platform launchd|systemd|both` — default `launchd` on macOS, `systemd` on Linux.
- `--mode dev|prod` — `prod` also emits the web service; `dev` emits the daemon
  only and sets `WINKIT_DEFER_DOCKER_START=1` (same as `scripts/dev.mjs`).
- `--port` — daemon port (`WINKIT_PORT`, default `7777`); `--web-port` (default `3000`).
- `--home` — Winkit state dir (`WINKIT_HOME`, default `~/.winkit`). Logs live at
  `<home>/logs/`, run journals at `<home>/runs/`, sessions at `<home>/sessions.json`.
- `--workdir` — checkout dir used as `WorkingDirectory` (default: the parent of
  `sprint/`, i.e. `apps/winkit`). Pass this if the checkout lives elsewhere on a VPS.
- `--host` — bind host, default loopback `127.0.0.1`. Pass `0.0.0.0` only when a
  reverse proxy / firewall is in front of the host.
- `--scope system|user` — install-time scope (see §2). Affects systemd
  `WantedBy=` (`multi-user.target` vs `default.target`) and launchd `UserName`.
- `--restart-sec` — systemd `RestartSec` (default `5s`; launchd uses a fixed
  `ThrottleInterval` of 10s and a `KeepAlive` dict of `Crashed=true`,
  `SuccessfulExit=false`).
- `--set-env KEY=VAL` (repeatable) and `--env-file` (systemd `EnvironmentFile=-…`).
  **Never pass secrets via `--set-env`:** values are baked into the generated
  file. Secrets belong in `.env.local` (web — Next loads it) or the Winkit
  secret vault (`~/.winkit/…`, daemon-side). The generator only forwards a
  non-secret allowlist of `WINKIT_*` flags from its own environment
  (e.g. `WINKIT_HOSTED=1`, `WINKIT_POOL_SIZE`, `WINKIT_ADMIN_WORKSPACE`).

Every generated file is validated before it is printed/written: plists get a
basic XML tag-balance + required-key check (`Label`, `ProgramArguments`,
`WorkingDirectory`, `RunAtLoad=true`, `KeepAlive`, `Standard{Out,Error}Path`,
`EnvironmentVariables`); units get a required section/key check (`[Unit]`,
`[Service]`, `[Install]`, `Type=simple`, `ExecStart=`, `WorkingDirectory=`,
`Restart=on-failure`, `RestartSec=`, `WantedBy=`). A failure exits non-zero and
emits nothing. Validation notes and the per-file `ok:` lines go to **stderr**;
in `--out` mode they still go to stderr and only `wrote …` lines go to stdout.

Key generated settings:

- launchd: `RunAtLoad`, `KeepAlive{Crashed, !SuccessfulExit}`, `ThrottleInterval=10`,
  `WorkingDirectory=<workdir>`, `StandardOutPath/StandardErrorPath=<home>/logs/*.log`,
  full `EnvironmentVariables` (including a `PATH` composed with the node dir,
  Homebrew and system bins — without this, launchd's minimal environment cannot
  find `docker`/`colima`).
- systemd: `Restart=on-failure`, `RestartSec=<n>s`, plus
  `StartLimitIntervalSec=120s` / `StartLimitBurst=5` in `[Unit]` as a crash-loop
  guard (systemd has no exponential backoff; this stops it spinning forever and
  failing loudly instead). `[Install] WantedBy=multi-user.target` (system) or
  `default.target` (`--scope user`).

---

## 2. Install / uninstall

### Preflight (both platforms)

```bash
cd <workdir>                                   # apps/winkit
node -v                                        # record it; must match the built app
test -f public/winkit.mjs                      # daemon entry
test -d node_modules && test -f .next/BUILD_ID # prod web (skip BUILD_ID in dev)
npm ci && npm run build                        # prod web; dev does not need a build
mkdir -p ~/.winkit/logs                        # FONT: launchd refuses to start a job
                                               #       whose log dir does not exist
chmod 700 ~/.winkit
docker info >/dev/null && echo "docker/colima up" \
  || echo "Docker NOT up — daemon boots, VMs start only once Docker is up"
```

### macOS launchd (per-user agent — the default here)

Install:

```bash
mkdir -p ~/.winkit/logs ~/Library/LaunchAgents
cp ./service-out/com.winkit.daemon.plist ~/Library/LaunchAgents/
cp ./service-out/com.winkit.web.plist    ~/Library/LaunchAgents/   # prod only
plutil -lint ~/Library/LaunchAgents/com.winkit.daemon.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.winkit.daemon.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.winkit.web.plist      # prod only
launchctl print gui/$(id -u)/com.winkit.daemon | head -40
```

Restart / logs / health:

```bash
launchctl kickstart -k gui/$(id -u)/com.winkit.daemon    # -k = kill + restart
tail -f ~/.winkit/logs/daemon.out.log ~/.winkit/logs/daemon.err.log
curl -fsS http://127.0.0.1:7777/ping                     # {"winkit":true,"version":…}
curl -fsSI http://127.0.0.1:3000/ | head -1              # web (prod)
```

Uninstall:

```bash
launchctl bootout gui/$(id -u)/com.winkit.daemon         # required: KeepAlive respawns
launchctl bootout gui/$(id -u)/com.winkit.web            # prod only
rm ~/Library/LaunchAgents/com.winkit.daemon.plist ~/Library/LaunchAgents/com.winkit.web.plist
```

Notes:

- A per-user `LaunchAgent` starts **at login**, not before — and only for a
  logged-in session. For a truly unattended Mac: enable auto-login (or keep
  the user logged in), disable sleep (`sudo pmset -a sleep 0`), and deal with
  FileVault accordingly. A system daemon (`/Library/LaunchDaemons/` +
  `--scope system`) can start pre-login, but Docker/Colima-for-that-user then
  becomes the hard part; the per-user agent is the supported default here.
- Docker/Colima autostart is separate from Winkit: make sure Docker Desktop
  (or your `colima` profile) starts at login, or the daemon will boot happily
  and every VM start will fail until Docker is up.

### Linux systemd

System units (default):

```bash
sudo cp ./service-out/winkit-daemon.service /etc/systemd/system/
sudo cp ./service-out/winkit-web.service    /etc/systemd/system/   # prod only
sudo systemctl daemon-reload
sudo systemctl enable --now winkit-daemon
sudo systemctl enable --now winkit-web                              # prod only
systemctl status winkit-daemon --no-pager
```

User units (regenerate with `--scope user` first):

```bash
mkdir -p ~/.config/systemd/user
cp ./service-out/winkit-daemon.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now winkit-daemon
loginctl enable-linger "$USER"   # so user units survive logout on a VPS
```

Restart / logs / health:

```bash
sudo systemctl restart winkit-daemon
journalctl -u winkit-daemon -f
journalctl -u winkit-daemon --since today --no-pager | tail -100
curl -fsS http://127.0.0.1:7777/ping
curl -fsSI http://127.0.0.1:3000/ | head -1
```

Uninstall:

```bash
sudo systemctl disable --now winkit-daemon winkit-web
sudo rm /etc/systemd/system/winkit-daemon.service /etc/systemd/system/winkit-web.service
sudo systemctl daemon-reload && sudo systemctl reset-failed
```

---

## 3. Logs and rotation

| Log | Location | Rotation |
|---|---|---|
| Daemon stdout/stderr (launchd) | `~/.winkit/logs/daemon.out.log` / `daemon.err.log` | none built in — see below |
| Web stdout/stderr (launchd) | `~/.winkit/logs/web.out.log` / `web.err.log` | none built in — see below |
| Daemon + web (systemd) | journal: `journalctl -u winkit-daemon -f` | journald (see below) |
| Run journals | `~/.winkit/runs/<runId>.ndjson` + `<runId>.meta.json` | daemon prunes after 7 days (`RUN_RETENTION_MS`); stale `running` entries are finalised to `error` |

launchd has no rotation. Point `newsyslog` at the log files, e.g. add to
`/etc/newsyslog.d/winkit.conf` (adjust paths):

```
# logfilename          mode  count  size  when  flags
/Users/you/.winkit/logs/daemon.out.log  640   7     5000  *     J
/Users/you/.winkit/logs/daemon.err.log  640   7     5000  *     J
/Users/you/.winkit/logs/web.out.log     640   7     5000  *     J
/Users/you/.winkit/logs/web.err.log     640   7     5000  *     J
```

then `sudo newsyslog -v` to test. (The generated systemd units log to the
journal by default; each unit carries commented-out
`StandardOutput=append:<home>/logs/….log` lines if you prefer files there too,
with `logrotate` instead of newsyslog.)

journald rotation on Linux:

```bash
journalctl --disk-usage
sudo journalctl --vacuum-time=30d        # one-off prune
# Persistent policy: /etc/systemd/journald.conf.d/winkit.conf
#   [Journal]
#   MaxRetentionSec=30day
#   SystemMaxUse=1G
sudo systemctl restart systemd-journald
```

---

## 4. Health checks

| Check | Command | Healthy |
|---|---|---|
| Daemon ping (unauthenticated) | `curl -fsS http://127.0.0.1:<port>/ping` | `{"winkit":true,"version":"0.2.0"}` |
| Web (prod) | `curl -fsSI http://127.0.0.1:3000/ \| head -1` | `HTTP/… 200` (or a redirect to login) |
| launchd job present | `launchctl print gui/$(id -u)/com.winkit.daemon` | `state = running`, recent pid |
| systemd unit present | `systemctl is-active winkit-daemon` | `active` |
| Listening ports | `lsof -nP -iTCP:7777 -iTCP:3000 -sTCP:LISTEN` (macOS) / `ss -ltnp` (Linux) | both ports listening |

Auth-gated endpoints (daemon state, run lists, streams) need a paired session
token/cookie; `/ping` deliberately does not, so it is the liveness probe for
scripts and uptime monitors. Note the daemon also has a host-side secret
bridge on `127.0.0.1:8787` — keep `7777`, `3000` and `8787` free.

---

## 5. What survives a daemon restart (and what does not)

Verified against `public/winkit.mjs` — this is the section to read before
restarting a daemon with work in flight.

**Persisted — survives:**

- **Pairing/session tokens.** Digests only, in `~/.winkit/sessions.json`
  (mode `0600`), loaded at boot, 30-day TTL. Browsers stay paired across
  restarts. The persistent operator token (`~/.winkit/token`) likewise.
- **Workspace files and VM containers.** Workspaces are bind-mounted from
  `~/.winkit/workspaces/<id>/…`; Docker keeps `winkit-vm-<id>` containers
  running across a *daemon* restart, and the daemon re-inspects/reconciles
  them on demand (`reconcileVm`/`ensureVm`). Per-workspace VNC passwords are
  persisted in the workspace run dir. Warm-pool slots are left running on
  shutdown and adopted/recycled on next boot (`poolBoot`). On a whole-machine
  reboot this all depends on Docker/Colima autostart (see preflight).
- **Run journals.** Every run appends frames synchronously to
  `~/.winkit/runs/<runId>.ndjson` with a `<runId>.meta.json` sidecar.
  After a restart the in-memory ring is empty, so
  `GET /runs/:id/stream?after=<seq>` falls back to disk replay — a client can
  re-read history and catch up by sequence number. Journals are pruned after
  7 days.
- **Autonomous 24/7 supervisors and the scheduler.** State is persisted to
  `~/.winkit/autonomous.json` / `~/.winkit/scheduler.json`; on boot
  `autonomousBoot()` resumes supervisors that were active when the daemon died
  (from their `/workspace/.winkit/autonomous/state.md` handoff) and
  `schedulerBoot()` resumes schedules and queued runs. Unattended loops
  survive; they resume with a fresh cycle, not mid-turn.

**Not persisted — dies with the process:**

- **An in-flight interactive Claude Code run does not resume.** The run is a
  host-side `docker exec … claude -p --output-format stream-json` child owned
  by the daemon process; killing the daemon kills that exec. Its journal meta
  still says `running` on disk, which the daemon then reports as
  `status: "error", note: "daemon restarted while run was active"` (and the
  boot-time pruner finalises stale `running` journals whose PID is dead).
  The turn/tool state at the moment of the kill is lost.
  - Recovery path: the Claude session id was captured into the journal meta
    on the `system/init` frame. Start a **new** run with that `sessionId` and
    the daemon passes `--resume <sessionId>` to Claude Code — this works as
    long as the VM container (and its persisted home under the workspace
    mount) still exists. Re-read the disk journal first so the new run's
    prompt accounts for what the dead run already did.
- **VNC/preview tickets** (30 s, in-memory) and **pairing codes** (2 min,
  in-memory): gone. Clients simply request fresh ones; nobody loses a login.
- Live SSE subscribers to a run stream: dropped; reconnect with
  `?after=<lastSeq>` (or `Last-Event-Id`) and replay continues from disk.

**Operational rule:** before a planned restart, check no interactive run is
active (web UI, or the auth-gated run list). Autonomous/scheduled work will
resume by itself; a hand-driven run will not.

---

## 6. Updating safely

```bash
cd <workdir>                                   # apps/winkit
# 1. Confirm nothing interactive is running (see §5), then:
git pull --ff-only
npm ci                                         # only if package-lock changed; harmless anyway
npm run build                                  # prod web: rebuild BEFORE restarting web
node sprint/08-service.mjs --platform <p> --mode <m> --out ./service-out   # regenerate if node/workdir/user changed
# 2. Install any changed unit files (§2), then restart:
#    macOS:  launchctl kickstart -k gui/$(id -u)/com.winkit.daemon (+ .web)
#    Linux:  sudo systemctl restart winkit-daemon winkit-web
# 3. Verify (§4):
curl -fsS http://127.0.0.1:7777/ping
curl -fsSI http://127.0.0.1:3000/ | head -1
tail -20 ~/.winkit/logs/daemon.err.log         # look for a clean boot banner, no EADDRINUSE
```

Rollback: `git checkout <previous-ref> && npm ci && npm run build`, reinstall
the previous generated units if they changed, restart, re-check health. State
under `~/.winkit/` (`sessions.json`, `runs/`, workspaces) is not touched by a
code update — do not delete it during an upgrade. If a release ever changes
the on-disk formats, it will say so in its own notes; nothing in this service
setup migrates state for you.

Build caveat (prod): `next build` rewrites `.next/` while `next start` may be
serving from it. The sequence above builds before restarting; for zero-risk,
stop the web unit first (`launchctl bootout …` / `systemctl stop winkit-web`),
build, then start it again. The daemon does not need to stop for the web build.

---

## 7. Preflight checklist

Run through this before first install and before every update:

- [ ] `node -v` recorded; the generated units embed this host's `node` path — regenerate after moving node (e.g. nvm upgrade) or changing `--workdir`.
- [ ] `test -f <workdir>/public/winkit.mjs` and `test -f <workdir>/package.json`.
- [ ] Prod: `npm ci` done and `.next/BUILD_ID` exists (fresh `npm run build`).
- [ ] Ports free: `7777` (or `--port`), `3000` (or `--web-port`), `8787` (secret bridge). Nothing else is bound to them.
- [ ] `mkdir -p <home>/logs && chmod 700 <home>` — launchd will not start the job if the log directory is missing; `sessions.json`/vault files are `0600` under it.
- [ ] Docker/Colima up (`docker info`) **and** set to autostart at login/boot; on macOS the agent is per-user, so a logged-in session is required.
- [ ] `.env.local` present with real values where needed (admin seed, `DATABASE_URL`, hosted VPS settings) and `chmod 600 .env.local`. Remember: the daemon reads process env only — hosted flags must reach it via the unit's `Environment=` (generator passthrough / `--set-env`), not `.env.local`.
- [ ] Hosted VPS mode: `WINKIT_HOSTED=1` (+ pool/admin vars as needed) present in the generator's environment (or `--set-env`) **before** generating; regenerate if they change.
- [ ] Bind host deliberate: loopback by default; `0.0.0.0` only behind a proxy/firewall you trust.
- [ ] `plutil -lint` clean (macOS) / `systemd-analyze verify <unit>` clean (Linux).
- [ ] First install: after loading, `curl /ping` green and a fresh log tail shows the boot banner before you walk away; smoke-test one workspace VM start.
- [ ] Update: confirm no interactive run is active (§5), then follow §6.

## 8. Troubleshooting quick hits

| Symptom | Likely cause / fix |
|---|---|
| launchd job exits immediately, empty logs | Log dir missing, or `plutil -lint` failure. `mkdir -p ~/.winkit/logs`, re-lint, check `launchctl print …` exit code. |
| `EADDRINUSE` on 7777/3000 | Something (often a hand-run `npm run dev`) already owns the port. Stop it, then kickstart the service. |
| Daemon up, VM starts fail with `docker: command not found` | `PATH` in the unit lacks Docker. Regenerate on the host (PATH is captured at generation) or add Docker's bin dir with `--set-env PATH=…`. |
| systemd unit in `failed`, `StartLimitBurst` hit | Crash loop stopped on purpose. `journalctl -u <unit> -e`, fix the cause, `systemctl reset-failed <unit>`, start again. |
| Web 404/500 after update | Stale `.next` build. Rebuild (§6) and restart the web unit; confirm `BUILD_ID` changed. |
| Restart during a run → run shows `error` | Expected (§5). Re-read `~/.winkit/runs/<id>.ndjson`, then start a new run with the journal's `sessionId` to `--resume`. |
| Everything fine until reboot, then down | Docker/Colima autostart or (macOS) login session missing; on Linux check `systemctl is-enabled winkit-daemon`. |
