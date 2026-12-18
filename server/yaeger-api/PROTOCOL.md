# yaeger-api protocol reference

Short contract for the pieces a game client can depend on. All browser input
is untrusted; the server clamps, validates, rate limits and may drop events.

## `/mp` namespace (shared one-click multiplayer)

| Client → server | Payload | Ack |
|---|---|---|
| `mp:create` | `{game, maxPlayers?, name?, meta?}` | `{ok, code, game, playerId, token, slot, room, state}` |
| `mp:join` | `{game?, code?, token?, playerId?, name?}` | same as create; retries are idempotent |
| `mp:leave` | — | `{ok}` |
| `mp:ready` | `{ready}` | — |
| `mp:msg` | any JSON ≤8 KB | — |
| `mp:state` | any JSON ≤32 KB (**host only**) | `{ok}` / `{ok:false, error}` |
| `mp:status` | `{status}` (**host only**) | — |
| `mp:ping` | timestamp | server timestamp |

Server → client: `mp:room`, `mp:state`, `mp:msg`, `mp:host-left {newHostId}`,
`mp:closed {reason}`, `mp:error {code}`.

Limits: 200 rooms / 60 per game / 2–8 players / 8 ghost seats, 30 s reconnect
seat, host migrates immediately, sweep every 5 s. Codes are 4–8 letters/digits;
generated codes avoid ambiguous characters.

## PuckOff legacy namespace (`/puckoff`, `/`)

| Event | Server behaviour |
|---|---|
| `createRoom` / `joinRoom` / `quickJoin` / `joinAsSpectator` | room codes validated, caps enforced; spectator joins never create rooms |
| `playerPosition {position}` | arena-clamped; first update free, later speed-limited; bad moves dropped + `positionCorrection {position}` |
| `playerDamage {targetId, damage}` | target must be a room member; ≤25 per hit, 250 ms cooldown; `damageUpdate {playerId, targetId, damage, hp, knockedOut}`, `playerHealth {playerId, hp}` |
| `reportStomp {targetId, damage}` | same health pipeline → `stomp {attackerId, targetId, damage, hp}` |
| `playerKnockout {knockedOutId}` | ring-out; one per victim per 2 s; `knockout {scorerId, knockedOutId, scores}` |
| `reportGameEnd {winnerId?, scores?}` | server winner/scores preferred; `gameOver {winnerId, scores, honors.server, authoritative}` |
| `requestRematch` | resets HP/damage/eliminations, emits `playerHealth` + `gameStart` |

Health: 100 HP, 3 s respawn. Payloads without `targetId` keep the legacy relay
so older clients still work, but do not get server arbitration.

## REST

| Endpoint | Write rules |
|---|---|
| `POST /api/session` | rate limited (30 burst); returns an HMAC bearer token |
| `POST /api/games/scores` | validated score/game/player/meta; per-game ceiling; bearer required in `enforce` |
| `PUT /api/progress/nodes/:id`, `POST /api/progress/sessions` | id/pattern + size caps + bearer in enforce |
| `/api/kv/:ns/:key` | namespace/key patterns, 64 KB values, capacity caps + bearer in enforce |
| `GET /healthz`, `/readyz`, `/api/system/metrics`, `/api/mp/rooms` | read-only |

`REST_AUTH_MODE=warn` is the safe default; `X-REST-Auth` tells a client whether
its token was `ok`, `missing`, `invalid`, `expired` or `disabled`.
