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

---

## Recovered original source (protocol v1, PR #9)

Two protocols live here after the PR #9 merge: **v2** (`shared/protocol.ts`,
`server/index.ts` + `server/sim.ts`) is the live arena server/pod contract;
**v1** (`shared/protocol-v1.ts`, `server/relay-v1.ts` + `server/rooms.ts`,
client in `src/`) is the recovered original game, preserved and tested but
not deployed and not staged into the pod. The Dockerfile ships only v2 files.

Noir stick-figure roguelite shooter with online co-op for up to 4 players.
Pure Canvas 2D drawing and Web Audio synthesis, no image or sound files.

This folder is the full source: the browser game, the multiplayer relay, and
the protocol they share. The playable pod at https://yaegerbomb42.github.io/apps/stickshot-orig/ is
the hand-built arena client (2026-12-17), NOT a staged build of this source;
see the v1/v2 note below before running `npm run pod`.

| Path | What |
|---|---|
| `index.html`, `src/` | Game client (Vite + TypeScript). `src/game/` engine, `src/net/` online play, `src/main.ts` UI + wiring |
| `shared/protocol-v1.ts` | Wire protocol v1, room codes, relay selection. Used by the recovered client and preserved relay |
| `server/` | `stickshot-mp` Socket.IO relay (Node >= 22.18 runs the `.ts` directly) |
| `deploy/docker-compose.mp.yml` | VPS compose for the relay (deploy with `ops/scripts/vps.mjs`) |
| `tests/` | `node --test` suites: engine sims, protocol, rooms, real relay + clients, relay selection, pod export |
| `scripts/stage-pod.mjs` | Copies `dist/` to `apps/stickshot-orig/` with the repo's API bridge |
| `scripts/live-smoke.mjs` | Two-client smoke test against the production relay |
| `DEPLOY-MP.md` | Relay, proxy route, deploy and rollback |
| `WHY.md` | Design notes |

History: imported 2026-12-16 from the original `yaegerbomb42/stickshot` repo
(branch `fix/relay-existing-cert`, commit `6a90688`, which contains PRs #1 to #4).
That GitHub repo no longer resolves, so this folder is now the source of truth.

## Commands

```bash
cd server/stickshot
npm ci
npm test              # all suites
npm run typecheck     # client + server
npm run dev           # client on http://localhost:5173
npm run mp:server     # local relay on :3790 (localhost pages use it automatically)
npm run pod           # vite build + stage apps/stickshot-orig/
npm run smoke:live    # live 2-player check against the VPS
```

## Online play

Host-authoritative relay: the first player's browser runs the real engine;
guests send controls and render the host's 20 Hz snapshots. The relay owns
rooms (4-character codes, 1 to 4 players), reconnect tokens (30 s grace) and
rate limits, and never simulates the game. `?room=CODE` invite links target a
room; "Join Online" without a code drops you into any open room. If no relay is
reachable, the game says so and solo play keeps running.
