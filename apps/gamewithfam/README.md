# FamGame (gamewithfam) — Party Game Engine

Pod at https://yaegerbomb42.github.io/apps/gamewithfam/ — host and play
family party games online: multiplayer, AI-powered prompts, instant join.

## How to play

- Open the pod, pick a game, host a room and share the code/link;
  family joins from their own devices — no installs, no accounts.
- Bundled games in `games/`: arcane-matrix, autonomous-souls, bro-vs-bro,
  dweebs, stairway-shootout, star-rider, stickshot, void-warden, plus
  `mindgames/` (brain-training set).
- AI prompts/content come from the yaeger-api backend via the bridge.

## Multiplayer

**Own server** (`pass-own-server` in `BRIDGE-REPORT.md`): the pod talks to
`gamewithfam-server` on the Oracle VPS (source `server/gamewithfam/` in
this repo, deployed via `ops/scripts/vps.mjs`). `wonder-gwf.js` in this
directory handles room create/join (`?code=` / `?room=` auto-join, 4-char
codes) and adds a Copy-invite control once the code field has 4 characters.
Client calls that need the party server use
`https://fam.147.224.158.118.sslip.io` (TLS) — that host is not live until
the owner applies the proxy change below. The shared Wonderments API stays
on `https://147-224-158-118.sslip.io`.
Known wart: the server still publishes `:3003` publicly, bypassing the
TLS proxy — flagged in `ops/inventory.md`; clients should use the
sslip.io origin.

## Architecture

- Staged static export (~8.3 MB): `index.html` + hashed `assets/`, game
  sub-pods under `games/` and `mindgames/`, `wonder-gwf.js` room layer.
  No app source project in-repo for the shell; treat bundles as read-only.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): rewrites `/api/*` to
  `https://147-224-158-118.sslip.io/api`, wraps fetch/XHR/WebSocket,
  localStorage fallbacks offline.
- Backend: `server/gamewithfam/` (VPS container `gamewithfam-server`).

## Limits

- The embedded `games/dweebs` copy is missing its `NetClientApp` chunk
  (found by QA-LINKS second pass) — that sub-game's netcode may fail to
  load until re-exported.
- Shell fixes need the original project + re-export.
- Room play requires the VPS server; offline is menu/browsing only.

## Server (do not deploy without the owner)

```bash
cd server/gamewithfam
npm install
npm test
npm run build
```

`GET /health` returns `{ ok, service, rooms, uptime }`.

Rooms already reap on a 5-minute sweep (`SocketManager`): empty after 60s idle, any room after 60 minutes. The rule is `src/roomPolicy.ts`.

### Proposed VPS change (not applied)

Today `gamewithfam-server` publishes `0.0.0.0:3003`. To put it behind TLS:

1. Add a new NPM site file (not `55.conf`) for `fam.147.224.158.118.sslip.io` → `172.17.0.1:3003`, with WebSocket headers. Issue a cert for that name.
2. Change the compose publish to `172.17.0.1:3003:3003`.
3. Set `HOST=172.17.0.1` only if the process should refuse non-docker interfaces; the container can keep `HOST=0.0.0.0` while Docker publishes just the bridge IP.
4. `node ops/scripts/vps.mjs deploy` for this service only after the owner says yes.
5. Point `ops/services.json` `healthUrl` at `https://fam.147.224.158.118.sslip.io/health`.

`PORT` defaults to 3000 in code and is overridden in compose (live port 3003).
