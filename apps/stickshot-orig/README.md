# StickShot Arena

Pod at https://yaegerbomb42.github.io/apps/stickshot-orig/ — open 2D
stick-figure arena. **One click Start → instantly fighting** online
players, with bots filling the arena when few humans are on. No rooms,
codes, or lobby.

## How to play

- Enter a name (persisted), hit **START FIGHTING**.
- Move `A`/`D`, jump/double-jump `W`/`Space`, aim with mouse,
  fire left-click/`J`, melee `Q`/`F`, bomb `E`/middle-click,
  shield right-click/`L`, dodge roll `Shift`/`S`, scoreboard `Tab`,
  help `H`. Touch: left joystick + buttons (auto-aim at nearest enemy).
- Items (heal/shield/rapid/bombs/speed), bounce pads, lava hazard,
  cover platforms. Death → 3s respawn. Most kills tops the scoreboard.
- **Practice vs bots (offline)** runs a local simulation (7 bots) with
  the same renderer — also the fallback offered if the server is down.
  It never pretends to be online.
- Transient disconnects (network switch, tab sleep, server restart)
  auto-reconnect with exponential backoff (0.8s→8s cap, ±25% jitter,
  6 attempts) and rejoin under the same name behind an in-game banner;
  the server issues a fresh player, so score may reset. Leave/Practice
  cancel a pending reconnect immediately, and held keys/mouse/touch are
  cleared on blur/hide/disconnect so controls never stick on.

## Architecture

- Hand-built single-file client: `index.html` (canvas, procedural
  stick animation, interpolation ~110ms behind snaps, camera
  lookahead + shake, particles, minimap, kill feed). No build step,
  no external assets; socket.io client loads from the VPS origin
  (CDN fallback). `manifest.webmanifest` + `sw.js` (scope
  `/apps/stickshot-orig/`, modeled on loop pod) + `icon-256.png`.
- Server-authoritative contract with `stickshot-mp`
  (source `server/stickshot/`, bind `172.17.0.1:3790`, health
  https://147-224-158-118.sslip.io/stickshot-healthz):
  `join {name}` → ack `{playerId, world}`; `input {seq,left,right,
  jump,dodge,shield,attack,fire,bomb,aimAngle}` ~30Hz;
  `snap` 20Hz `{tick,players,projectiles,bombs,items,events}`.
  Client tolerates missing fields and both array/object flag shapes.
- Route: socket.io to `https://147-224-158-118.sslip.io` first
  (same origin as wonder-mp; the legacy `stickshot.swarmagents.codes`
  host did not answer when checked 2026-12-16), legacy host as
  fallback, `http://localhost:3790` when served from localhost.
- `index.html` starts with the injected `YAEGER_API_BRIDGE`
  (byte-identical across pods — do not fork; `ops/scripts/check-bridge.mjs`
  enforces). Note: that checker still expects a wonder-mp reference
  and reports an MP "gap" for this pod — the arena talks to its own
  game server directly, so the checker rule needs an own-server
  exemption (ops lane), and it counts the `localhost:3790` dev route
  strings. Bridge itself: canonical, 0 drift.
- The old staged export bundle and `wonder-stickshot.js` room layer
  were removed in the arena overhaul; gameplay changes now happen
  directly in `index.html`.
- Backend deploy: `node ops/scripts/vps.mjs deploy stickshot`
  (see `ops/AGENTS.md`); never hand-copy to the VPS.

## Tests

`node --test apps/stickshot-orig/tests/stickshot.test.mjs` — pure
logic (interpolation, input shaping, camera, flags, name cleaning)
extracted from the page, bridge byte-parity vs sibling pod,
manifest/SW scope, inline-script syntax.

## Limits

- No client-side prediction: local player renders freshest server
  state with smoothing; remote players interpolate. High-latency
  play will feel the round trip on movement.
- Single arena instance on one VPS; capacity bounded by it.
- PWA icon is 256px only (install prompts may vary by platform).

## Recovered original client source (PR #9)

The original StickShot client source recovered in PR #9 lives in
`server/stickshot/src/` (protocol v1, host-authoritative rooms; see
`server/stickshot/shared/protocol-v1.ts`). It is preserved and tested
but NOT staged into this pod: the hand-built arena client above
superseded the staged bundle on 2026-12-17. Do not run
`npm run pod` in `server/stickshot/` without an explicit decision to
replace the arena pod — it overwrites `index.html` and `assets/`.
