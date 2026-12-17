# StickShot

Pod at https://yaegerbomb42.github.io/apps/stickshot-orig/ — fast
stick-figure arena shooter.

## How to play

- Open the pod: move/aim/shoot with keyboard+mouse (touch on mobile).
- **Multiplayer**: create a room to get a code/link, or join with a
  friend's code; `?room=CODE` links auto-join. One click from pod to
  lobby — this is the reference implementation for the shared join UX.

## Multiplayer

**Live, two layers:**
- Join/lobby via WonderMP (`wonder-stickshot.js` in this directory +
  repo-root `assets/wonder-mp.js`) over the shared `/mp` namespace on
  yaeger-api (`wss://147-224-158-118.sslip.io/mp`) — `pass-wondermp`
  in `BRIDGE-REPORT.md`.
- Authoritative game server `stickshot-mp` on the Oracle VPS
  (source `server/stickshot/`, bind `172.17.0.1:3790`, health at
  https://147-224-158-118.sslip.io/stickshot-healthz).
- Offline/VPS-down: single-player fallback must always work.

## Architecture

- Staged static export (~668 KB): `index.html` + hashed `assets/` bundle
  + `wonder-stickshot.js` (room layer, hand-maintained in-repo).
  Game bundle is read-only; re-export from the original project for
  gameplay changes.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): `/api/*` →
  `https://147-224-158-118.sslip.io/api`, offline fallbacks.
- Backend deploy: `node ops/scripts/vps.mjs deploy stickshot` (see
  `ops/AGENTS.md`); never hand-copy to the VPS.

## Limits

- No PWA manifest/service worker yet.
- Room capacity/latency bounded by the single VPS game server.
