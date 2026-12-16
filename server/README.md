# server/ — VPS backend sources (deployable truth)

Everything the Oracle VPS runs, as source, in the repo. Deploy with `ops/scripts/vps.mjs deploy <id>` (see `ops/AGENTS.md`). The static Pages exports of the corresponding frontends stay under `apps/` — never deploy a backend from an export.

| Dir | Service | VPS home | Notes |
|---|---|---|---|
| `yaeger-api/` | API + realtime (`/api/`, `/ws`, `/socket.io/`) | `~/yaeger-api` | Monolith `server.mjs`; secrets only in VPS `.env` (see its `.env.example`). Pulled from VPS 2026-12-16 (was git-less, 18 `.bak` files). |
| `winkit/` | Winkit runner daemon | `~/winkit-runner-src` | Mirror of branch `winkit-source` (root-layout tree). Default deploy uses the branch on the VPS; `--mode repo` deploys this dir. Pages export: `apps/winkit/`. |
| `stickshot/` | StickShot multiplayer relay | `~/stickshot` | Tiny TS server + shared protocol; image `ghcr.io/yaegerbomb42/stickshot-mp`. |
| `dweebs/` | Dweebs authoritative server | `~/infra/apps/dweebs` | Code-only mirror (generated `images/`/`dweeb_images/` stayed on VPS). |
| `gamewithfam/` | GameWithFam server | `~/infra/apps/gamewithfam/server` | Runtime state (`db.json`, `analytics.json`, `.env`) excluded — VPS-only. |

Rules: no `.env`/keys/`node_modules`/`dist` in this tree (gitignored). If a backend gains runtime state, document where it lives in its dir + `ops/inventory.md`.
