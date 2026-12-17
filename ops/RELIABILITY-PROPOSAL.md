# VPS reliability proposal — Phase 2 (2026-12-16)

Phase 1/2 output of the VPS reliability mission, keyless edition: public
doctor checks (live, below) + this proposal built from `inventory.md`
(2026-12-16 snapshot), `services.json`, and `DEPLOY-VNEXT.md`.

> **Nothing in Phase 3 executes without (1) owner approval of this plan,
> (2) SSH access (`yaeger-vps` break-glass or a named `yaeger-agent` key),
> (3) a fresh read-only inventory (`make inventory` + `make doctor`), and
> (4) backup awareness** (weekly Sun 04:17 → `~/backups/weekly`; TLS renewal
> nightly 03:17). Hard rules hold throughout: never recreate/edit the sslip
> NPM host in the UI, never touch hand-written `55.conf` without
> `nginx -t` in `traffic-controller` before reload, deploy only via
> `ops/scripts/vps.mjs`, no secrets in the repo.

## Live public doctor (2026-12-16, `doctor --public`, keyless)

16 pass / 2 warn / 1 fail / 3 skip. Hub + all 9 pods HTTP 200; proxy,
yaeger-api, winkit, stickshot-mp health 200; TLS VPS cert 38d left, Pages
cert 71d left; litellm SKIP (not running by design).

- **FAIL gamewithfam-server** — `http://147.224.158.118:3003/` empty-reply
  after ~10s (same for `/socket.io/` polling), despite the inventory
  snapshot listing the container healthy. Either the process is wedged, it
  only speaks WS-upgrade and hangs plain HTTP, or something in front eats
  the reply. Needs SSH: `docker ps`, `make logs S=gamewithfam-server`,
  curl from localhost on the VPS to separate bind vs process.
- **WARN dweebs-server** — public root `/` answers 404. That's the default
  upstream having no root route, not an outage; doctor now says so instead
  of counting 404 as OK. Real liveness is the container healthcheck + WS
  welcome (SSH-only today).
- **WARN exposure:gamewithfam-server** — `0.0.0.0:3003` public, bypasses
  proxy/TLS. Fix is DEPLOY-VNEXT §2 (fam TLS host, then rebind
  `172.17.0.1:3003`).

## DEAD candidates (evidence → Phase 3 action → risk/rollback)

| # | Item | Evidence | Proposed action | Risk / rollback |
|---|---|---|---|---|
| D1 | `unified-server` phantom in `~/infra` compose | inventory: source dir `~/infra/apps/unified/` no longer exists; "do not compose up blindly" | Remove the service block from `~/infra/docker-compose.yml` (keep a dated `.bak` beside it), `docker compose config` to validate | Low. Rollback: restore `.bak`. Prevents an accidental `compose up` building a missing context |
| D2 | `yaeger-edge` docker network | inventory: created, unused by listed containers | `docker network rm yaeger-edge` after `docker network inspect` shows zero containers | Low. Rollback: `docker network create yaeger-edge` |
| D3 | `tailscaled` logged out | inventory: installed, logged out, unused | Owner call: either log in (then it's the private admin path) or `systemctl disable --now tailscaled` | Low either way. Rollback: re-enable / log out |
| D4 | Stale `.bak` compose/nginx files + app archives in `~/infra` (`mynow`, `swarmagents`, …), home-dir `.tgz` backups (`aria-src-backup`, `npm-backup`, …) | inventory flags: not yet pruned, weekly backup is safety net | Inventory with sizes/dates first (`du -sh`, `ls -la`), move — don't delete — to `~/archive/2026-12-cleanup2/` (same pattern as 2026-12-15 cleanup), delete after one weekly backup cycle | Medium (only copy risk). Mitigation: move-not-delete + wait for Sun 04:17 backup + verify archive in backup before deleting |
| D5 | `~/puck-battle-arena` name | It's NPM + `npm-data` (live proxy), dir name is legacy — **not dead** | Rename is cosmetic and touches compose project name + volume/network naming. **Recommend: leave it**, documented in inventory already | Renaming risks proxy downtime for zero functional gain |
| D6 | `~/services/{proxy,winkit,multiplayer}` symlink/index dirs | inventory: symlink layer over real dirs from 2026-12-15 cleanup; `ops/` is now canonical | Keep until one full deploy cycle per service has run via `vps.mjs`, then remove symlinks (targets untouched) | Low. Rollback: recreate symlinks from `~/services/README.md` |
| D7 | Docker build cache 4.0 GB | inventory: marked active, reclaimable 0%, disk 27% used | **Leave alone** unless disk >70%. Then `docker builder prune` (never `system prune -a` blind — it would take stopped containers/images) | Low when needed; rebuilds just get slower |
| D8 | Duplicated server dirs (repo `server/*` vs VPS `~/yaeger-api`, `~/stickshot`, `~/infra/apps/*`, `~/winkit-runner-src`) | By design: repo is source of truth, VPS dirs are deploy targets; winkit daemon source is `winkit-source` branch mirrored at `server/winkit/` | No deletion. Reliability action is drift detection: doctor/inventory note which deploy path each service uses (already in `services.json`); consider a `--dry-run` rsync diff in doctor's SSH section later | Deleting either side breaks deploys. Drift check is read-only |
| D9 | litellm defined-not-running | `services.json` + inventory: direct provider pools serve traffic, `litellm:false` | **Keep defined, keep stopped.** Doctor SKIPs it by design. Only start it as an explicit owner decision with its own health check added to `services.json` first | Starting casually changes provider routing/cost behavior |

## UNRELIABLE items

| # | Item | Evidence | Proposed action | Risk / rollback |
|---|---|---|---|---|
| U1 | gamewithfam `:3003` public + currently empty-replying | Live doctor FAIL + exposure WARN; DEPLOY-VNEXT §2 already specifies the fix | Execute DEPLOY-VNEXT §2 exactly: new hand-written NPM host file (e.g. `56.conf`, do not touch `55.conf`), LE cert for fam host, `nginx -t` + reload, rebind compose to `172.17.0.1:3003:3003`, update `services.json` healthUrl. First diagnose the empty-reply via SSH/logs before rebinding — don't move a wedged process behind TLS and call it fixed | Medium (new cert + proxy host). Rollback: remove `56.conf`, reload, restore `0.0.0.0:3003` bind. Verify socket.io polling + WS upgrade through fam host |
| U2 | Healthchecks uneven | inventory: winkit/stickshot/dweebs/gamewithfam healthy; yaeger-api + traffic-controller not listed with healthchecks | Add compose healthchecks: yaeger-api `wget -qO- localhost:3099/api/health`, traffic-controller `nginx -t` or HTTP probe on :81. Then doctor's SSH section can report `(healthy)` per container | Low. Rollback: remove healthcheck blocks, compose up |
| U3 | Restart policies | inventory: `unless-stopped` on all app containers — good | Verify traffic-controller + any recreated service keeps `unless-stopped` after U1/U2 compose edits; add to doctor SSH section (`docker inspect -f {{.HostConfig.RestartPolicy.Name}}`) | Low, read-only check |
| U4 | Log rotation | No rotation mentioned anywhere; watchdog.log + container json-file logs grow unbounded on a 193 GB disk at 27% | Docker daemon `log-opts` (max-size 10m, max-file 3) in `/etc/docker/daemon.json` (needs docker restart — schedule it, containers restart `unless-stopped`), plus logrotate for `~/infra/watchdog.log`. Per-service compose `logging:` is the no-restart alternative | Medium for daemon.json (brief all-service restart). Per-service logging = low, applies on next recreate. Rollback: remove opts |
| U5 | Disk pressure | 51/193 GB (27%) — healthy today; build cache 4 GB, archives/backups unpruned (D4/D7) | Doctor SSH section already FAILs ≥90%, WARNs ≥80%. Add weekly-backup size to `backup` command output trend; prune per D4/D7 only when thresholds approach | Low |
| U6 | TLS renewal path | Nightly 03:17 certbot renew `sslip-50..54` + NPM reload; cert 38d left at probe — renewal window is open and it hasn't renewed yet (LE renews <30d, so expect action ~Dec 24) | Verify after Dec 24 that days-left jumped; doctor WARNs <21d, FAILs expired/unreachable. If U1 adds fam cert, extend the same cron lineage — one renewal path, not two. Confirm renewal failure would be visible: check cron output destination (mail? log file?) via SSH | Low. A silent cron failure is the real risk; doctor <21d WARN is the tripwire |
| U7 | Demo-grade API auth | inventory: `/api/auth/me` answers smoke-test admin unauthenticated; treat API data as public | Owner decision, out of ops scope to fix unilaterally. Flag stays until yaeger-api auth is real; do not put anything sensitive behind `/api/` meanwhile | Changing auth can break every pod bridge at once — needs its own plan |
| U8 | Dweebs imagery only on VPS | inventory: `~/infra/apps/dweebs/images/` ~18 MB not in repo, survives on VPS + backups only | Decide its home (repo LFS / object storage / accept VPS+backup). Until decided, confirm weekly backup actually includes `~/infra/apps/dweebs/images` (read `backup.sh` via SSH) | Low to verify; data-loss risk if backup excludes it |
| U9 | Watchdog coverage | `*/5` watchdog.sh exists; what it checks/restarts is undocumented in ops/ | Read it via SSH, document in inventory §Cron what it revives; ensure it doesn't fight compose restart policies or revive litellm/unified | Low, read-only first |
| U10 | NPM admin UI :81 public | proxy bind `0.0.0.0:80,81,443`; admin UI reachable from internet | Owner call: restrict :81 to localhost/tailscale (needs D3 decision) or accept + strong password + fail2ban. Doctor exposure check deliberately allows 81 today — revisit if restricted | Medium (lockout risk). Keep break-glass SSH path verified before restricting |

## Phase 3 order (after approval + SSH)

1. Fresh `make inventory` + `make doctor` (full, SSH) — confirm snapshot still true.
2. Diagnose gamewithfam empty-reply (logs, localhost curl) before touching binds.
3. D1, D2 (phantom compose block, unused network) — smallest blast radius first.
4. U1 fam TLS route + rebind (DEPLOY-VNEXT §2 verbatim), update `services.json`.
5. U2 healthchecks, U4 per-service log rotation (avoid daemon restart unless owner okays a window).
6. D4 archive-move (not delete), D6 symlink retirement after a deploy cycle.
7. Re-run doctor full + public; update `inventory.md` with a new dated snapshot; record before/after doctor output in the execution log.

## Doctor changes shipped with this proposal (public portion)

`ops/scripts/vps.mjs doctor [--public] [--require-ssh] [--json]`:
PASS/WARN/FAIL/SKIP table, exit 1 on any FAIL. Public checks run in
parallel: every `services.json` healthUrl (5xx/network = FAIL, unexpected
4xx = WARN reachable, slow >4s = WARN), litellm SKIP-by-design, exposure
WARN for non-proxy `0.0.0.0` binds, hub + all 9 pods strict-200, TLS
days-left for VPS + Pages hosts (WARN <21d). SSH container/disk checks
unchanged in substance, but unreachable alias is now WARN + SKIP with a
note instead of FAIL (FAIL only with `--require-ssh`), so keyless public
doctor is a complete one-command check.
