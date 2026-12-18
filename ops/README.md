# Wonderments ops — VPS, backends, deploys

The durable operating system for this repo + its Oracle VPS: one registry (`services.json`), one CLI (`scripts/vps.mjs`), one dated inventory. Agents read `AGENTS.md` here first.

## Architecture

```
                        Internet
                           │
   yaegerbomb42.github.io  │  147-224-158-118.sslip.io  (Let's Encrypt, NPM)
   (GitHub Pages, static)  │        │
        │                  ▼        │
        │        ┌──────────────────────────────┐
        └───────►│ traffic-controller           │  Nginx Proxy Manager (OpenResty)
          /api/* │  ~/puck-battle-arena/npm-data│  :80/:81/:443 public
          /ws    │  sslip host = hand-written   │
                 │  55.conf  (fragile — see ops)│
                 └──────┬───────────────┬───────┘
              172.17.0.1│ bind          │ docker nets / 172.17.0.1
        ┌───────────────▼──┐   ┌────────▼─────────┐   ┌────────────────────┐
        │ yaeger-api :3099 │   │ winkit-runner    │   │ stickshot-mp :3790 │
        │ ~/yaeger-api     │   │ :7777            │   │ ~/stickshot        │
        │ server/yaeger-api│   │ ~/winkit-runner- │   │ server/stickshot   │
        └───────┬──────────┘   │ src (branch      │   └────────────────────┘
                │              │  winkit-source)  │   ┌────────────────────┐
                │              │ server/winkit    │   │ dweebs-server :8787│  ← " / " default
                │              └──────────────────┘   │ gamewithfam :3003  │  ← direct :3003 (!)
                ▼                                     └────────────────────┘
        provider key pools (.env on VPS only)       ~/infra compose (legacy dir)

  Browser apps (apps/* on Pages) inject YAEGER_API_BRIDGE → https://…sslip.io/api (+ /ws, /socket.io)
```

Everything runtime is Docker on one Oracle ARM VM (Ubuntu 24.04, 4 OCPU / 23 GiB — free-tier A1 shape, 193 GB disk, up 145 days at inventory time). No systemd app units; `restart: unless-stopped` everywhere. Detail: `inventory.md`.

## Everyday operations

```bash
make doctor                 # one-command live check (health URLs, containers, disk, TLS days left)
make status                 # docker compose ls + ps on VPS
make deploy-api             # yaeger-api: rsync server/yaeger-api → ~/yaeger-api → compose up → health
make deploy-winkit          # winkit: branch flow on VPS → compose build → health
make deploy-stickshot       # stickshot-mp
make deploy-dweebs          # dweebs-server (via ~/infra compose)
make deploy-gamewithfam     # gamewithfam-server (via ~/infra compose)
node ops/scripts/vps.mjs logs <service> [lines]
node ops/scripts/vps.mjs restart <service>
node ops/scripts/vps.mjs shell            # ssh yaeger-vps
node ops/scripts/vps.mjs shell --agent    # ssh yaeger-agent (least-privilege)
make inventory                            # refresh the read-only probe
```

Pages (static site) deploys by pushing `main` — separate pipeline, see root `README.md`. CI deploys of backends: `.github/workflows/deploy-vps.yml` is manual-dispatch and needs repo secrets `VPS_SSH_KEY` + `VPS_HOST` (owner action, one time).

## Repo checks (offline, no VPS needed)

```bash
make check                    # bridge integrity + env/secret audit + API-route drift + storage scan
node ops/scripts/wonderments.mjs help   # unified CLI: list | check | api <filter> | storage | <vps-cmd> passthrough
node ops/scripts/api-routes.mjs --write # regenerate ops/api-routes.json + ops/API-ROUTES.md after route changes
node ops/scripts/audit-storage.mjs      # persistence touchpoint scan (see ops/STORAGE-MAP.md)
```

- `ops/api-routes.json` / `ops/API-ROUTES.md` are **generated** from `server/yaeger-api/server.mjs`; `.github/workflows/repo-checks.yml` fails on drift.
- `ops/scripts/audit-env.mjs` runs a conservative secret tripwire repo-wide (always fatal) plus `.env.example` parity per service (warnings; `--strict` to gate).
- `ops/STORAGE-MAP.md` is the curated map of every persistence system (volumes, JSON state, browser fallbacks, backups) and what is lost on restart/redeploy/host loss.

## First-time setup on a new machine

1. Append `ssh-config.snippet` to `~/.ssh/config` (aliases `yaeger-vps`, `yaeger-agent`).
2. `ssh yaeger-vps hostname` must succeed without a password prompt.
3. `make doctor` green.

## Backups & secrets

- Provider keys exist **only** in `~/yaeger-api/.env` (mode 600) on the VPS. The repo carries `.env.example` (names only). Losing that file = re-issuing 37 provider keys — it's in the weekly backup.
- Weekly backup: Sun 04:17 `~/services/backup.sh` → `~/backups/weekly` (pre-existing cron; check with `vps.mjs backup`).
- TLS: nightly certbot renew for `sslip-50..54` certs (`inventory.md` §Cron). `make doctor` fails loudly at <14 days left.

## Known fragile points (read before touching)

1. **NPM sslip host is hand-written `55.conf`**, not in the NPM DB. Recreating it in the UI destroys manual locations (`/api/`, `/ws`, `/winkit/`, `/stickshot-healthz`, CORS injection in `custom/server_proxy.conf`). Treat the file as code; export a copy here when changed.
2. **winkit daemon source lives on branch `winkit-source`** (root-layout tree); `main` mirrors it at `server/winkit/` and carries the Pages export at `apps/winkit/`. Unifying (drop the branch, deploy from `main/server/winkit`) is the top roadmap item — do it as one deliberate change with a rollback plan, not a drive-by merge (trees diverge by ~1,088 files).
3. **gamewithfam-server publishes `:3003` on all interfaces**, bypassing the proxy. Move behind NPM or bind `172.17.0.1` when next touched.
4. **litellm defined, not running.** `yaeger-api` health reports `litellm:false`; the API falls back to direct provider pools. Starting it changes routing/cost — separate decision.
5. **`~/infra` is legacy sprawl** (many `.bak` compose files, phantom `unified-server` whose source dir no longer exists, bots, watchdog cron). Its two live services (dweebs, gamewithfam) now have clean sources in `server/`; migrating them to first-class dirs like the others is roadmap work.
6. **Demo-grade auth in yaeger-api bridge endpoints** (`/api/auth/me` returns a smoke admin user; Aria RPC token is a demo constant, now env-overridable: `ARIA_SESSION_TOKEN`). Fine for the showcase hub; do not expose genuinely private data through these APIs.

## Roadmap (deliberate, one at a time)

- [ ] Unify winkit: deploy daemon from `main:server/winkit` only; retire `winkit-source` branch flow.
- [ ] First-class VPS dirs: `~/srv/dweebs`, `~/srv/gamewithfam` out of `~/infra`; delete phantom `unified-server`.
- [ ] Migrate `55.conf` routing into NPM DB (or version the file in `ops/proxy/` with a restore script).
- [ ] Bind gamewithfam `:3003` to `172.17.0.1` + NPM route.
- [ ] Decide litellm: run it properly or remove from compose.
- [ ] Set GitHub repo secrets for `deploy-vps.yml`; consider branch protection on `winkit-source`.
- [ ] Pages serves the whole repo tree, so `ops/` and `server/` are publicly readable at yaegerbomb42.github.io (everything committed is scanned public-safe). If that stops being acceptable, publish Pages from a `docs/` root or a separate repo — deliberate migration, not a quick toggle.
