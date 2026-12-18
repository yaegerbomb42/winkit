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
directory handles room create/join (`?code=` / `?room=` auto-join).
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
