# puckOFF — Ultimate Arena Combat

Pod at https://yaegerbomb42.github.io/apps/puckoff/ — fast-paced 3D arena
battles: smash, stomp and knockout opponents, collect rare icons, climb
the ranks.

## How to play

- Open the pod: WASD/arrows to move, mouse to aim/camera, attack and
  jump/stomp per the in-game HUD; touch controls on mobile.
- Progression (icons, ranks) persists locally in the browser.

## Multiplayer

Wired through the shared WonderMP lobby (`/mp` namespace on the VPS,
repo-root `assets/wonder-mp.js`) by the additive companion
`wonder-puckoff.js`:

- create room, quick play, join by code, and `?room=CODE` invite links
- live presence (players, host, ready, connected) from `mp:room`
- copy-invite, in-room message relay (`mp:msg`), and a host
  lobby-snapshot relay (`mp:state`)
- `window.WonderPuckoffMP` exposes `send`, `relayState`, `onState`,
  `onMsg` for other scripts

The shipped bundle is untouched and exposes no gameplay state, so the
relay covers lobby/presence plus whatever a future integration pushes
through `relayState`. Offline is intact: if `wonder-mp.js` is missing
nothing mounts, and if the VPS is unreachable the panel reports solo
mode while the arena keeps running. (Historical note: the VPS NPM data
dir is still named `puck-battle-arena` from this game's earlier
deployment — that is proxy config, not this pod; do not rename it
casually.)

## Architecture

- Staged static export (~33 MB — the largest pod): `index.html`,
  `asset-manifest.json`, `icons/`, `images/`, PWA `manifest.json`,
  `privacy.html`, `ads.txt`, `_headers`. CRA-style build output; no
  source project in-repo — bundle read-only, fixes via re-export.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): `/api/*` →
  `https://147-224-158-118.sslip.io/api`, offline fallbacks.

## Limits

- 33 MB payload: slow first load on mobile; top candidate in
  `PERF.md` reduction list (image compression / lazy assets).
- Multiplayer is a lobby/presence layer over the closed bundle (above);
  ranks are local-only, not server leaderboards.
- Manifest still carries CRA-default naming in places (QA-LINKS note).
