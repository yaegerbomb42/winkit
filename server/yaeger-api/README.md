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

## Shared multiplayer (`/mp`)

`mp.mjs` implements the one-click lobby contract used by `assets/wonder-mp.js`
(`${VPS}/socket.io` namespace `/mp`). Browser clients are untrusted:

| Control | Behaviour |
|---|---|
| Rate limit | Token bucket per socket (48 burst, 24/s refill); create/join cost 6–8, relays cost 1–3. Over-budget events get `mp:error {code:"rate_limited"}` and a failed ack. |
| Payload caps | state snapshot ≤ 32 KB, game message ≤ 8 KB, room metadata ≤ 2 KB, name ≤ 20 chars (control chars + `<>` stripped), codes 4–8 letters/digits (generated codes avoid ambiguous characters). |
| Authority | `mp:state` and `mp:status` only accept events from the room host. Everyone else is rejected (`not_host`) — game code must still treat peer data as hostile. |
| Capacity | 200 rooms total, 60 per game key, 2–8 players per room, 8 reconnect ghosts per room. |
| Lifecycle | Disconnects keep the slot for 30 s (token reconnect); the next live player becomes host immediately (`mp:host-left`), and a newcomer may claim an unused ghost seat. A sweep every 5 s prunes expired ghosts and expires empty/abandoned rooms, emitting `mp:closed`. |
| Origin policy | socket.io handshakes accept the GitHub Pages site, localhost/127.0.0.1, `147-224-158-118.sslip.io`, `*.e2b.app` previews, `Origin: null`, and non-browser clients. Add extras with `MP_ALLOWED_ORIGINS=https://a,https://b`; `MP_ALLOW_ANY_ORIGIN=1` restores the old permissive mode. |

Response shape: `mp:create`/`mp:join` ack
`{ok, code, game, playerId, token, slot, room, state}`; failures are
`{ok:false, error, message}` with `error` one of `bad_code`, `not_found`,
`full`, `closed`, `busy`, `meta_too_large`, `rate_limited`.

Tests (real socket.io server + client, no network):

```bash
cd server/yaeger-api
npm ci
npm test        # 36 tests: /mp + legacy namespaces (authority, caps, floods, reconnect, GC, origin)
```

## Legacy game namespaces

The per-game namespaces (`/`, `/puckoff`, `/stickshot`, `/gamewithfam`, …) share
a safety layer in `legacy-guard.mjs` plus a `safeOn` wrapper in `realtime.mjs`:

| Control | Behaviour |
|---|---|
| Crash-proofing | Every legacy handler is wrapped: null/odd payloads are normalised and handler errors are logged instead of escaping socket.io (an unhandled `TypeError` there used to kill the process). |
| Per-socket budgets | relays 240 burst / 120 per s; chat 8 / 1 per s; LLM routes 3 burst (~6/min sustained); room ops 20 / 2 per s; economy + presence 10 / 1 per s. Over-budget events get `rate_limited` (and a failed ack when the event has one). |
| Relay authority | Position/input/damage/stomp/knockout relays require a live membership in the room, force `playerId` from the socket (clients cannot spoof another id), clamp damage/vectors, and cap payloads (position 2 KB, raid snapshot 16 KB). |
| Room validation | Codes must be 4–8 chars from the room alphabet; rooms are capped (200 puck, 200 fam, 100 raid, 500 stickshot) and puck rooms max 4 players. Join-as-spectator no longer creates a room. |
| Lifecycle | Disconnect removes the player and deletes empty puck/fam/raid rooms (public-room list + `playerUpdate`/`player_left` broadcasts). Chat is capped at 150 chars and 50 messages. |
| Economy/bookkeeping | Anonymous user minting is bounded (5,000 profiles, one per socket), API-key bookkeeping is capped at 500 entries, and the pro reward now enforces its intended 20-hour cooldown. |
| LLM routes | `chat:send`, `generate_ai_game`, `hercules:*` and `llm_test` are throttled and size-capped; failures return an error event instead of an unhandled rejection. |

## Testing & CI

`.github/workflows/yaeger-api-ci.yml` runs on every PR/push touching `server/yaeger-api/**`:

1. `npm ci` (lockfile-pinned), syntax checks on all server modules.
2. `node --test test/*.test.mjs`:
   - `test/mp.test.mjs`, `test/legacy.test.mjs`, `test/client.test.mjs` — /mp protocol, legacy namespace guards, browser client contract.
   - `test/server.test.mjs` — HTTP integration: boots the real `server.mjs` against a stub LiteLLM upstream and verifies health/status truthfulness, security headers, HMAC-signed bridge tokens (tamper rejection), KV round-trips, 400/404/413 handling, per-IP AI rate limits (429 + `Retry-After`), 5xx sanitization, WS ping/pong, socket.io chat relay, per-socket LLM throttling, and graceful SIGTERM shutdown (exit 0).

Failed runs surface the failing assertions plus the last 30 log lines as check annotations.

### New environment variables

See `.env.example`: `AUTH_SECRET` (HMAC secret for bridge tokens), `RATE_GLOBAL_MAX`, `RATE_LLM_MAX` (per-IP per-minute budgets), `DATA_FILE` (state path).
