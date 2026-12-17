# yaeger-api

The VPS API behind `https://147-224-158-118.sslip.io/api` — LLM routing (tiered model aliases over Groq/Mistral/NVIDIA key pools), rooms/realtime (`/ws`, `/socket.io/` via `realtime.mjs`), auth bridge, leaderboard, storage and game APIs used by the Pages apps in `../../apps/`.

- `server.mjs` — the monolith (HTTP API; ~3,000 lines). `realtime.mjs` — WebSocket rooms.
- `docker-compose.yml` — `yaeger-api` (node:22-alpine, sources bind-mounted read-only, `:3099` on `172.17.0.1`) + `litellm` (defined, currently **not run**; health reports `litellm:false`, direct pools serve traffic).
- State: `yaeger_data` docker volume (`/data`). Secrets: VPS `.env` only — see `.env.example` for names.

## Run locally

```bash
cp .env.example .env   # fill what you have; dev works keyless for non-LLM routes
npm ci                 # socket.io + ws
node --env-file=.env server.mjs   # PORT from .env (default 3099)
curl localhost:3099/api/health
```

## Deploy

```bash
make deploy-api    # = node ops/scripts/vps.mjs deploy yaeger-api
```

Rsyncs sources (never `.env`), takes a timestamped `server.mjs.bak.*` on the VPS first, recreates only the `yaeger-api` container, then health-checks `/api/health`. Rollback: restore the newest `.bak` and re-run compose (see `../../ops/AGENTS.md`).

Notes: bridge auth is demo-grade (`/api/auth/me` returns a smoke admin user; Aria RPC issues an ephemeral session token). Treat everything this API serves as public **except** `/api/admin/*`: those routes require `YAEGER_ADMIN_TOKEN` (`x-admin-token` header or `Authorization: Bearer`) and deny everyone when the token is unset (fail-closed). `/api/admin/rooms` stays public (no PII). User-scoped routes (`/api/user/profile/:uid`, `/api/inventory/:email`, `/api/user/saveInventory`, `/api/user/pucks/update`, `/api/user/resetInventory`, `/api/claim-packs`) require the demo `Authorization: Bearer <token>` from `/api/auth/login` and only act on the caller's own uid/email; `/api/kv/*` rejects reserved `__proto__`/`constructor`/`prototype` names.
