# server/ — VPS backend sources (deployable truth)

Everything the Oracle VPS runs, as source, in the repo. Deploy with `ops/scripts/vps.mjs deploy <id>` (see `ops/AGENTS.md`). The static Pages export of the Winkit frontend stays under `apps/winkit/` — never deploy a backend from an export.

| Dir | Service | VPS home | Notes |
|---|---|---|---|
| `yaeger-api/` | API + realtime (`/api/`, `/ws`, `/socket.io/`) | `~/yaeger-api` | Monolith `server.mjs`; secrets only in VPS `.env` (see its `.env.example`). |
| `winkit/` | Winkit runner daemon | `~/winkit-runner-src` | Mirror of branch `winkit-source` (root-layout tree). Default deploy uses the branch on the VPS; `--mode repo` deploys this dir. Pages export: `apps/winkit/`. |

Rules: no `.env`/keys/`node_modules`/`dist` in this tree (gitignored). If a backend gains runtime state, document where it lives in its dir + `ops/inventory.md`.
