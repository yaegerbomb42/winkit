# puckOFF — Ultimate Arena Combat

Pod at https://yaegerbomb42.github.io/apps/puckoff/ — fast-paced 3D arena
battles: smash, stomp and knockout opponents, collect rare icons, climb
the ranks.

## How to play

- Open the pod: WASD/arrows to move, mouse to aim/camera, attack and
  jump/stomp per the in-game HUD; touch controls on mobile.
- Progression (icons, ranks) persists locally in the browser.

## Multiplayer

**Not yet wired in the pod.** `BRIDGE-REPORT.md` flags puckoff as an MP
gap: no wonder-mp/room-code join in `index.html`. The shared `/mp` room
core is live on the VPS (`wss://147-224-158-118.sslip.io/mp`,
repo-root `assets/wonder-mp.js`) and stickshot-orig is the reference
join implementation to copy. Solo arena play works today; online rooms
are the planned next step. (Historical note: the VPS NPM data dir is
still named `puck-battle-arena` from this game's earlier deployment —
that is proxy config, not this pod; do not rename it casually.)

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
- No multiplayer join yet (above); ranks are local-only, not server
  leaderboards.
- Manifest still carries CRA-default naming in places (QA-LINKS note).
