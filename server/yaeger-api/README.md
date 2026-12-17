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

Notes: bridge auth is demo-grade (`/api/auth/me` returns a smoke admin user; Aria RPC session token via `ARIA_SESSION_TOKEN`). Treat everything this API serves as public.

## Testing & CI

`npm install && npm test` runs an integration suite (`test/server.test.mjs`, node:test) that boots the real server against a stub LiteLLM upstream and verifies real behavior:

- `/api/health` + `/api/status` truthfulness (real litellm probe, uptime/memory/error metrics)
- security headers, HMAC-signed bridge auth tokens (tamper rejected)
- KV round-trip, 404, malformed-JSON 400, oversized-payload 413 (proper response, no connection reset)
- 5xx sanitization (upstream error text never leaks to clients)
- per-IP rate limits on AI routes (429 + Retry-After)
- `/ws` hello/ping, socket.io chat relay, per-socket LLM rate limits, `llm_test` crash regression, graceful SIGTERM shutdown

CI: `.github/workflows/yaeger-api-ci.yml` (syntax check + suite on every push/PR touching `server/yaeger-api/`).

Env knobs added by the hardening pass (see `.env.example`): `AUTH_SECRET`, `RATE_GLOBAL_MAX`, `RATE_LLM_MAX`, `DATA_FILE`.
