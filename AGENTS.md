# Wonderments — start here (agents)

This repo is two things in one tree:

| Part | Path | What it is |
|---|---|---|
| GitHub Pages site (live) | `index.html`, `assets/`, `apps/<slug>/` | Static hub + staged app exports, served at https://yaegerbomb42.github.io |
| Backends (VPS source of truth) | `server/` | `yaeger-api`, multiplayer servers (stickshot/dweebs/gamewithfam), winkit daemon — deployed to the Oracle VPS |
| Ops | `ops/` | **Read `ops/AGENTS.md` before any VPS/deploy work.** Service registry, deploy/doctor scripts, dated inventory |

## Hard rules

1. **Never commit secrets.** No `.env`, keys, tokens, or `*.bak.*` files. Check `git status` / staged diff before every commit. Server `.env` files live only on the VPS (mode `600`). `node ops/scripts/audit-env.mjs` runs a secret tripwire over the tree — run it before pushing if unsure.
2. **Never recreate the sslip.io host in the Nginx Proxy Manager UI.** Its routing is a hand-written config (`55.conf`, see `ops/inventory.md`) — recreating it in the UI wipes the manual locations.
3. **Winkit has two homes.** `apps/winkit/` on `main` is the Pages static export. The deployable daemon source is the `winkit-source` branch, mirrored at `server/winkit/`. Deploy via `ops/scripts/vps.mjs deploy winkit`.
4. **Deploy only through `ops/scripts/vps.mjs`** (or `make deploy-*`), which rsyncs `server/` sources and runs compose on the VPS. Do not hand-copy files over SSH anymore.
5. Editing `apps/winkit` web code? That app carries its own agent rules — read `apps/winkit/AGENTS.md` (Next.js version warnings) before writing code there.

## Quick commands

```bash
make doctor            # live health of every service (HTTPS + SSH + TLS)
make status            # docker ps on the VPS via ssh alias `yaeger-vps`
make inventory         # read-only VPS inventory probe
make deploy-api        # deploy yaeger-api from server/yaeger-api
make deploy-winkit     # deploy winkit daemon (branch flow)
make logs S=yaeger-api # last 100 log lines of a service
make check             # offline repo checks (bridge, env+secrets, API-route drift, storage scan)
```

Repo tooling (offline, no VPS needed): `node ops/scripts/wonderments.mjs help` —
`list | check | api <filter> | storage`, plus passthrough to every `vps.mjs`
command. Generated API contract: `ops/API-ROUTES.md` (+ `ops/api-routes.json`);
persistence map: `ops/STORAGE-MAP.md`.

First time on a new machine: add the SSH alias from `ops/ssh-config.snippet` to `~/.ssh/config`, then `ssh yaeger-vps` must work password-free.

Key docs: `ops/README.md` (humans + architecture), `ops/AGENTS.md` (agent runbook), `ops/inventory.md` (dated snapshot — `make doctor` is the live truth), `ops/services.json` (machine-readable registry), `README.md` (site/API-bridge notes).
