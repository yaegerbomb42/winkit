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
npm test        # 90 tests: /mp, legacy, puck authority, REST, sessions, Redis, ops, admin auth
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

## Server-authoritative PuckOff

`puck-authority.mjs` keeps the authoritative copy of health, damage, eliminations
and positions for each PuckOff room. Legacy event names are unchanged, so old
clients keep rendering their own copy while newer ones can adopt the server's:

| Event | Server behaviour |
|---|---|
| `playerPosition` | First update clamped to the arena; later updates speed-limited (40 u/s). Out-of-bounds or teleporting updates are dropped and answered with `positionCorrection {position}`. |
| `playerDamage` | Requires a room member `targetId`. Hits are capped at 25, rate limited to one per 250 ms per attacker, and applied to server HP. Broadcasts `damageUpdate {playerId, targetId, damage, hp, knockedOut}` + `playerHealth {playerId, hp}`. A hit that reaches 0 HP scores the attacker and broadcasts `knockout` with server scores; the victim respawns after 3 s. |
| `reportStomp` | Same health pipeline as `playerDamage` (the old 10 000 damage clamp is now 25). |
| `playerKnockout` | Treated as a ring-out: only for room players, one per victim per 2 s, scored server-side. |
| `reportGameEnd` | `winnerId` and `scores` prefer server eliminations; the client claim is only a fallback. `honors.server` carries server damage/eliminations. |
| `requestRematch` | Resets HP, damage and eliminations before `gameStart`. |

Clients that only send `{damage}` without a `targetId` still get the old relay
(no server HP) so the protocol stays backward compatible.

## REST write guards

`rest-guard.mjs` validates and throttles the HTTP writes that mutate shared state:

- `POST /api/games/scores`: number 0…1e9, game slug (`[a-z0-9_-]`, 32), player
  text ≤24, meta ≤40; per-IP bucket 60 burst + 1/s; invalid → `400`, flood → `429`.
- `PUT /api/progress/nodes/:id`: id `[A-Za-z0-9_-]` ≤64, body ≤8 KB, 2 000 node cap.
- `POST /api/progress/sessions`: body ≤32 KB, newest 1 000 kept.
- `/api/kv/:ns/:key`: namespace `[a-z0-9_-]` ≤32, key `[A-Za-z0-9._:-]` ≤64,
  value ≤64 KB, 2 000 keys/namespace, 200 namespaces, per-IP bucket 120 + 2/s.
- Dashboard stats/analytics/achievements: JSON size caps.

## Operations

- `GET /api/system/metrics` (alias `/metrics`) returns Prometheus text: request
  counts, socket handshakes/rejections, legacy + `/mp` rate limits, puck
  rejections/knockouts/respawns, REST rejections, plus gauges for rooms,
  players, ghost seats, live sockets, state size, uptime and memory. Set
  `METRICS_TOKEN` to require `Authorization: Bearer <token>` (or `?token=`).
- `MP_MAX_CONNECTIONS_PER_IP` (default 24) caps Engine.IO connections per source
  IP, checked in `allowRequest` before any namespace is attached.
- `LOG_LEVEL=debug|info|warn|error` controls structured JSON logs
  (`log.mjs`): one object per line with `t`, `level`, `event` and small fields.
- `YAEGER_STATE_FILE` overrides `/data/state.json` (used by integration tests).

### Scaling limit

The room registry is still in-process. Running more than one API instance
requires sticky sessions (or a shared pub/sub adapter) so a room's members land
on the same process; a Redis-backed hub is not implemented yet.

## Sessions for REST writes

`POST /api/session {userId?, username?}` returns an HMAC-SHA256 token
(`token`, `sub`, `expiresAtMs`). Send it as `Authorization: Bearer <token>` on
scores / progress / KV writes. No database lookup, no cookies.

- `REST_AUTH_MODE=off|warn|enforce` (default **warn**): warn accepts the write but
  replies `X-REST-Auth: missing|invalid`, counts it, and gives clients a safe
  rollout window; enforce returns `401 {code:"auth_required"}`.
- `REST_SESSION_SECRET` (>=16 chars) must match across instances. Unset =
  random per boot (dev only); the server logs a warning.
- Tokens expire after 12 h; the gateway rejects tampered, expired, or
  over-long-lived claims. `assets/wonder-auth.js` caches/refreshes the token;
  Star Rider uses it for score posts.
- Per-identity budgets: when a token is present the REST buckets are keyed by
  `sub` instead of IP.

## Shared limits with Redis (optional)

Set `REDIS_URL=redis://host:6379` (or `rediss://`) to move REST rate limits to
fixed one-minute windows via atomic `INCR`/`PEXPIRE`
(`redis-rate-limit.mjs`, `redis-client.mjs` — a dependency-free RESP client).
If Redis is unavailable every request falls back to the local token bucket, the
failure is logged once per 30 s, and `/readyz` reports `redis: down`.

Room state remains in-process: multi-instance `/mp` still needs sticky sessions.
The Redis client is also the building block for a future room/pub-sub adapter.

## Health, readiness and the deploy gate

- `GET /healthz` — liveness only.
- `GET /readyz` — `{checks:{state:"ok|read-only", redis:"off|connecting|up|down"}}`,
  `503` when Redis was configured but is down.
- `GET /api/system/metrics` — Prometheus text (`METRICS_TOKEN` optional).
- `X-Request-Id` is echoed (sanitized) or generated and included in error logs.
- `SIGTERM`/`SIGINT` close socket.io, flush `state.json`, then exit 0.
- `make check-api API_URL=http://127.0.0.1:3099` runs `ops/scripts/check-api.mjs`:
  ping, healthz, readyz, metrics, MP lobby, session, score validation/write and
  request-id echo. Exit code 1 on any FAIL.

### Score plausibility ceilings

Known games have per-run ceilings (`star-rider` 5M, `stickshot` 1M, `puckoff`
100K, duels/hexgrid 250K). Values above the ceiling are rejected before they
reach the leaderboard; unknown games still use the global 1e9 cap.

See `PROTOCOL.md` for the full event/endpoint contract.
