# StickShot arena server

Server-authoritative persistent open 2D arena (protocol v2). Replaces the
old host-authoritative 4-player room relay: there are no rooms, codes, or
hosts — click Start, you're in the fight.

## Model

- **One global world** (3200×1200 side-view map: ground, hazard pits,
  central tower/high ground, flank keeps, cover walls, bounce pads,
  one-way platforms). An overflow shard opens only past 24 humans in the
  main arena and closes when empty.
- **Bots fill the world** to ~8 total combatants (8 bots when empty,
  leaving as humans join, 0 bots at ≥8 humans). Bots use the exact same
  rules/inputs as humans; skill tiers vary reaction time, aim error, and
  aggression. They navigate platforms (wall-hop, double jump, bounce
  pads), strafe at combat range, dodge/shield incoming fire, lob bombs,
  and retreat for health when hurt.
- **Combat**: HP 100, 3 s respawn away from enemies + 2 s spawn shield.
  Move, jump, double jump, dodge/dash (i-frames), frontal shield (meter),
  melee, gun (12-round magazine, reload), throw bomb (arc, AoE).
  Items spawn at fixed points: health, shield cell (overshield),
  rapid-fire, triple-shot, big bomb, speed boots. Endless drop-in/out;
  kills/deaths tracked per player, kill feed via snapshot events.

## Protocol v2 (`shared/protocol.ts`)

DOM/Node-free, type-stripping safe; the client inlines it verbatim.
Terrain is shared data (`WORLD`): server collides, client renders
identical geometry. Coordinates: x right, y down; player x/y is center.

| Direction | Event | Payload |
|---|---|---|
| C→S | `join` | `{v: 2, name}` → ack `{ok, playerId, arena, world, tickHz, snapshotHz}` or `{ok:false, error, message}` |
| C→S | `input` | `{seq, left, right, jump, dodge, shield, attack, fire, bomb, aimAngle}` ~30 Hz, held-state booleans, aim in radians |
| S→C | `snap` | 20 Hz volatile `{tick, time, arena, humans, bots, players[], projectiles[], bombs[], items[], events[]}` |
| C→S | `leave` / `ping` | acked |

Events inside snapshots: `kill` (kill feed), `join`, `leave`, `respawn`,
`pickup`, `explosion`, `hit`. All client input is sanitised
(`sanitizeArenaInput`) and rate-limited per socket; the server never
trusts client positions.

## Run / test

```bash
cd server/stickshot/server
npm ci
npm start          # PORT=3790 HOST=0.0.0.0 ALLOWED_ORIGINS=... MAX_ARENAS=8
npm test           # node --test ../tests/*.test.mjs (sim + protocol + bots)
npm run smoke      # boots server, 2 socket.io clients join/fight, healthz
```

`GET /healthz` → `{ok, service, protocol, arenas, players, bots}`
(the `stickshot-healthz` proxy route depends on this).

## Deploy

Coordinator only, via `node ops/scripts/vps.mjs deploy stickshot`
(see `ops/AGENTS.md`). Container `stickshot-mp`, bind `172.17.0.1:3790`,
image built from `server/Dockerfile` (context = `server/stickshot/`).
Note: protocol v2 is a breaking change — old clients get a clean
`version` error telling them to refresh; ship client + server together.
