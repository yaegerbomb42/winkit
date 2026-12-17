# StickShot (source)

Noir stick-figure roguelite shooter with online co-op for up to 4 players.
Pure Canvas 2D drawing and Web Audio synthesis, no image or sound files.

This folder is the full source: the browser game, the multiplayer relay, and
the protocol they share. The playable build is staged to
`apps/stickshot-orig/` and served at https://yaegerbomb42.github.io/apps/stickshot-orig/.

| Path | What |
|---|---|
| `index.html`, `src/` | Game client (Vite + TypeScript). `src/game/` engine, `src/net/` online play, `src/main.ts` UI + wiring |
| `shared/protocol.ts` | Wire protocol, room codes, relay selection. Used by client and server |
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
