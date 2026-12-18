# VPS inventory — snapshot 2026-12-16

Dated snapshot from read-only probes (`ops/scripts/vps.mjs inventory` / `doctor` reproduce the live version). **This file drifts** — trust `make doctor` for current state.

## Host

| | |
|---|---|
| Provider / shape | Oracle Cloud, ARM `aarch64` (A1-style), hostname `instance-20260206-2120` |
| OS | Ubuntu 24.04.4 LTS, kernel `6.17.0-1018-oracle` |
| CPU / RAM | 4 cores / 23 GiB (idle load ~0.08) |
| Disk | 193 GB root, 51 GB used, 143 GB free (27%) |
| Uptime at probe | 145 days |
| Public IP / DNS | `147.224.158.118`; wildcard-friendly `147-224-158-118.sslip.io` (Let's Encrypt, TLS 1.3) |
| SSH | port 22, key-only. `ubuntu` (admin, passwordless sudo) via `~/.ssh/infra_vps_key`; `agent` (docker group, key-only, one named key per agent — `muse` registered at probe time) |
| Extras | `fail2ban`, `unattended-upgrades`, Oracle Cloud Agent, unified monitoring; `tailscaled` installed but **logged out** (unused) |

## Docker (the whole runtime)

`docker system df`: 7 images (4.8 GB), 6 containers, build cache 4.0 GB. Restart policy `unless-stopped` on all app containers; no systemd app units.

| Compose project | File (VPS) | Containers | Bind |
|---|---|---|---|
| `puck-battle-arena` | `~/puck-battle-arena/docker-compose.yml` | `traffic-controller` (jc21/nginx-proxy-manager) | `0.0.0.0:80,81,443` |
| `yaeger-api` | `~/yaeger-api/docker-compose.yml` | `yaeger-api` (node:22-alpine, bind-mounted `server.mjs`+`realtime.mjs`) | `172.17.0.1:3099` |
| `runner` | `~/winkit-runner-src/deploy/runner/docker-compose.yml` | `winkit-runner` (healthy) | `172.17.0.1:7777` |
| `stickshot-mp` | `~/stickshot/deploy/docker-compose.mp.yml` | `stickshot-mp` (ghcr.io image, healthy, 3 wks) | `172.17.0.1:3790` |
| `infra` | `~/infra/docker-compose.yml` | `dweebs-server` (healthy), `gamewithfam-server` (healthy) | dweebs internal :8787; gamewithfam **`0.0.0.0:3003` public** |

Volumes: `yaeger-api_yaeger_data`, `runner_winkit-data`. Networks: one default bridge per project + `yaeger-edge` (created, currently unused by listed containers).

Defined-but-not-running: `yaeger-litellm` (in `yaeger-api` compose; `/api/health` → `litellm:false`, direct provider pools serve traffic). Phantom: `unified-server` in `~/infra` compose — source dir `~/infra/apps/unified/` no longer exists; do not `compose up` blindly.

## Proxy routing (the fragile part)

NPM data lives in `~/puck-battle-arena/npm-data` (the dir name is legacy). The sslip.io host is **hand-written** `npm-data/nginx/proxy_host/55.conf` (98 lines, **not in the NPM DB** — recreating it in the UI wipes manual locations):

| Location | Upstream |
|---|---|
| `/` (default) | `dweebs-server:8787` (+ permissive CORS headers) |
| `/api/` | `172.17.0.1:3099/api/` (buffering off) |
| `/api/socket.io/`, `/socket.io/` | `172.17.0.1:3099/socket.io/` (WS upgrade) |
| `/ws` | `172.17.0.1:3099/ws` (WS) |
| `/stickshot-healthz` | `172.17.0.1:3790/healthz` |
| `/winkit/` | `172.17.0.1:7777/` (WS, 3600s timeouts, forwarded proto/port) |

Plus `npm-data/nginx/custom/server_proxy.conf`: injects `Access-Control-Allow-Origin: https://yaegerbomb42.github.io` (credentials, fixed header list) server-wide — this is what lets Pages call the API. Reload after manual edits: `docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload`. NPM admin UI on `:81`.

Operator note from 2026-12-15 cleanup (`~/services/README.md`): `~/services/{proxy,winkit,multiplayer}` are symlink/index dirs over the real dirs above; archive of that cleanup in `~/archive/2026-12-15-cleanup/`. This repo's `ops/` is now the canonical layer over the same layout.

## yaeger-api specifics

- Source (now mirrored in repo `server/yaeger-api/`): `server.mjs` (~119 KB monolith), `realtime.mjs` (~41 KB), deps `socket.io` + `ws` only. Served routes per root `README.md` (`/api/health|models|keys|leaderboard|…`, `/ws`, `/socket.io/`).
- `/api/health` probe: tiers `smart-fast|smart-code|smart-reasoning|smart-creative`; provider pools groq 15 / mistral 14 / nvidia 8 keys; `rooms: 0`.
- `/api/keys` returns **masked** keys only (`gsk_••••7nKE` style) — 37 pool slots (groq `_1.._14` + base, mistral `_1.._11` + base, nvidia `_1.._8`). Env names: see `server/yaeger-api/.env.example`. **Values exist only in `~/yaeger-api/.env` (600).**
- Demo-grade auth: `/api/auth/me` answers a smoke-test admin user unauthenticated; Aria RPC uses a demo session token (repo copy now reads `ARIA_SESSION_TOKEN`, random per boot if unset). Treat API data as public.
- Housekeeping 2026-12-16: `server.mjs.bak.*` rotations tarred to `~/backups/server-mjs-archive-<date>.tar.gz`, newest 3 kept beside `server.mjs`. Deploy script appends a timestamped copy before each rsync going forward.

## Cron (ubuntu)

| Schedule | Job |
|---|---|
| `*/5 * * * *` | `~/infra/scripts/watchdog.sh` → `~/infra/watchdog.log` |
| `17 3 * * *` | certbot renew `sslip-50..54` + NPM reload |
| `17 4 * * 0` | `~/services/backup.sh` → `~/backups/weekly` (weekly backups) |
| `0 9,21 * *` | `~/infra/bots/harambe-facebook` run (owner's bot; untouched by ops work) |

## Flags / unknowns (honest list)

- gamewithfam `:3003` published on `0.0.0.0` — bypasses proxy/TLS. Fix queued in `ops/README.md` roadmap.
- `yaeger-edge` docker network exists unused; stickshot game traffic beyond `/stickshot-healthz` rides its `stickshot.swarmagents.codes` NPM host (DB-managed, separate from `55.conf`) — verify in NPM UI before changing stickshot routing.
- `~/infra` contains many stale `.bak` compose/nginx files and app archives (`mynow`, `swarmagents`, backups as `.tgz` in home: `aria-src-backup`, `npm-backup`, …). Not yet pruned; weekly backup is the safety net.
- Dweebs generated imagery (`~/infra/apps/dweebs/images/`, `dweeb_images/`, ~18 MB) was **not** pulled into the repo (code-only mirror in `server/dweebs/`); it survives only on the VPS + backups until someone decides its home.
- Winkit test fixtures on the `winkit-source` branch contain fake-pattern keys (`gsk_fa…`, `sk-ant…xyz`) — already public on that branch; harmless, flagged so future secret-scanners don't chase them.
- Docker build cache 4.0 GB marked active/reclaimable 0% — leave alone unless disk tightens.

## Public doctor addendum — 2026-12-16 (keyless)

`node ops/scripts/vps.mjs doctor --public`: 16 pass / 2 warn / 1 fail / 3 skip.
Hub + 9 pods 200; proxy/yaeger-api/winkit/stickshot-mp health 200; TLS VPS 38d,
Pages 71d; litellm skip-by-design. Drift vs snapshot above: gamewithfam
`:3003` empty-replies (~10s) on `/` and `/socket.io/` polling despite the
container listing healthy here — needs SSH diagnosis. Dweebs public root
answers 404 (no root route; doctor WARN). Proposal: `RELIABILITY-PROPOSAL.md`.
