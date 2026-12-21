# Winkit ops — VPS, backends, deploys

The operating layer for this repo + its Oracle VPS: one registry
(`services.json`), one CLI (`scripts/vps.mjs`), one dated inventory. Agents
read `AGENTS.md` here first.

## Architecture

```
                        Internet
                           │
   winkit.live (primary)   │  147-224-158-118.sslip.io  (Let's Encrypt, NPM)
   github.io (Pages mirror)│        │
        │                  ▼        │
        │        ┌──────────────────────────────┐
        └───────►│ traffic-controller           │  Nginx Proxy Manager (OpenResty)
                 │  ~/puck-battle-arena/npm-data│  :80/:81/:443 public
                 │  file-managed hosts:        │
                 │  55.conf + 60/61.conf       │
                 │  (fragile — see ops/proxy/) │
                 └──────────────┬───────────────┘
                       172.17.0.1 bind
                       ┌────────▼─────────┐
                       │ winkit-runner    │
                       │ :7777            │
                       │ ~/winkit-runner- │
                       │ src (branch      │
                       │ winkit-source)   │
                       │ server/winkit    │
                       └──────────────────┘
```

Everything runtime is Docker on one Oracle ARM VM (Ubuntu 24.04, 4 OCPU /
23 GiB, 193 GB disk). No systemd app units; `restart: unless-stopped`
everywhere. Detail: `inventory.md`.

## Everyday operations

```bash
make doctor                 # one-command live check (health URLs, containers, disk, TLS days left)
make status                 # docker compose ls + ps on VPS
make deploy-winkit          # winkit: branch flow on VPS → compose build → health
node ops/scripts/vps.mjs logs <service> [lines]
node ops/scripts/vps.mjs restart <service>
node ops/scripts/vps.mjs shell            # ssh yaeger-vps
node ops/scripts/vps.mjs shell --agent    # ssh yaeger-agent (least-privilege)
make inventory                            # refresh the read-only probe
```

Pages (static site) deploys by pushing `main` — separate pipeline, see root
`README.md`. VPS deploys: `.github/workflows/deploy-vps.yml` releases
site+daemon on every push to `main` (verify + auto-rollback + doctor + audit)
once the `production` environment secrets are set — one-time owner setup in
`ops/DEPLOY-AUTOMATION.md`. Before that, push runs warn+skip (not a deploy).

## Repo checks (offline, no VPS needed)

```bash
make check                    # Winkit-only app audit + env/secret audit + storage scan
node ops/scripts/repo.mjs help          # unified CLI: list | check | storage | <vps-cmd> passthrough
node ops/scripts/audit-storage.mjs      # persistence touchpoint scan (see ops/STORAGE-MAP.md)
```

- `ops/scripts/audit-env.mjs` runs a conservative secret tripwire repo-wide (always fatal) plus `.env.example` parity per service (warnings; `--strict` to gate).
- `ops/STORAGE-MAP.md` is the curated map of every persistence system (volumes, JSON state, backups) and what is lost on restart/redeploy/host loss.

## First-time setup on a new machine

1. Append `ssh-config.snippet` to `~/.ssh/config` (aliases `yaeger-vps`, `yaeger-agent`).
2. `ssh yaeger-vps hostname` must succeed without a password prompt.
3. `make doctor` green.

## Backups & secrets

- No provider keys live on the VPS for Winkit: users bring their own key in their browser, or run a local model. Any `.env` on the VPS stays there (mode 600), never in this repo.
- Weekly backup: Sun 04:17 `~/services/backup.sh` → `~/backups/weekly` (pre-existing cron; check with `vps.mjs backup`).
- TLS: nightly certbot renew (`inventory.md` §Cron). `make doctor` warns under 21 days left.

## Known fragile points (read before touching)

1. **NPM sslip host is hand-written `55.conf`**, not in the NPM DB. Recreating it in the UI destroys manual locations (`/winkit/` and any legacy `/api/`/`/ws` locations, CORS injection in `custom/server_proxy.conf`). Treat the file as code; export a copy here when changed.
2. **Winkit daemon source lives on branch `winkit-source`** (root-layout tree); `main` mirrors it at `server/winkit/` and carries the Pages export at `apps/winkit/`. Unifying (drop the branch, deploy from `main/server/winkit`) is a deliberate change with a rollback plan, not a drive-by merge.
3. **Removed backend:** `server/yaeger-api/` and its litellm sidecar were removed from the VPS and this repo on 2026-12-19 (dead, unused; git history preserves them). Legacy `/api/` proxy locations may still answer 502 — expected, not an outage.

## Roadmap (deliberate, one at a time)

- [ ] Unify Winkit: deploy daemon from `main:server/winkit` only; retire `winkit-source` branch flow.
- [ ] Migrate `55.conf` routing into NPM DB (or version the file in `ops/proxy/` with a restore script).
- [ ] Set GitHub `production` environment secrets for `deploy-vps.yml` (`ops/DEPLOY-AUTOMATION.md`); consider branch protection on `winkit-source`.
- [ ] The GitHub Pages mirror serves the whole repo tree, so `ops/` and `server/` are publicly readable at yaegerbomb42.github.io (everything committed is scanned public-safe). If that stops being acceptable, publish Pages from a `docs/` root or a separate repo — deliberate migration, not a quick toggle.
