# StickShot Arena

Pod at https://yaegerbomb42.github.io/apps/stickshot-orig/ — open 2D
stick-figure arena. **Zero clicks: opening the page joins and fights**
online players immediately, with bots filling the arena when few humans
are on. Optional `?room=CODE` invite links group friends in one arena.

## Join flow

- **Landing joins automatically** (connecting overlay, then fighting).
  No name prompt: a saved name is reused, otherwise a `Stick-XXXX`
  handle is generated and saved to `localStorage` (`stickshot_name`).
- `?menu=1` shows the menu/settings screen instead of auto-joining.
  There the name is editable (saved on start), along with
  **START FIGHTING**, **Practice vs bots (offline)** and
  **🔒 Private room with friends** (generates a code and rewrites the
  URL to `?room=CODE`).
- `?practice=1` or `?offline=1` goes straight into the offline bot sim.
- `?room=CODE` (uppercase `A-Z0-9-`, 3-12 chars) joins that named room;
  invalid or absent codes join the global open arena. The 🔗 HUD button
  copies the current invite link (room code included when in a room,
  plain URL in the global arena).
- Leaving with ✕ returns to the menu and does **not** auto-rejoin;
  START rejoins (the URL's room if still present).
- If the first online join fails (routes down, refused, timeout), the
  game starts offline practice immediately with a banner instead of
  stranding the player on a menu.

## How to play

- Move `A`/`D`, jump/double-jump `W`/`Space`, aim with mouse,
  fire left-click/`J`, melee `Q`/`F`, bomb `E`/middle-click,
  shield right-click/`L`, dodge roll `Shift`/`S`, scoreboard `Tab`,
  help `H`. Touch: left joystick + buttons (auto-aim at nearest enemy).
- Items (heal/shield/rapid/bombs/speed), bounce pads, lava hazard,
  cover platforms. Death → ~1s respawn (server `respawnIn` when
  present; the local sim also respawns in 1s). Most kills tops the
  scoreboard.
- **Practice vs bots (offline)** runs a local simulation (7 bots) with
  the same renderer — also the automatic fallback if the first online
  join fails. It never pretends to be online.
- Transient disconnects (network switch, tab sleep, server restart)
  auto-reconnect with exponential backoff (0.8s→8s cap, ±25% jitter,
  6 attempts) behind an in-game banner. The join ack issues a session
  token (kept in `sessionStorage`); sending it back rejoins the same
  room and restores kills/deaths within the server's 60s grace window.
  Leave/Practice cancel a pending reconnect immediately, and held
  keys/mouse/touch are cleared on blur/hide/disconnect so controls
  never stick on.
- The generated name is editable mid-fight: the ✏️ HUD button opens a
  rename bar; the server updates the display name live (`rename`
  event) without a reconnect.
- A visible count pill at the top centre shows how many fighters are in
  the arena now (humans + bots). The bottom-left HUD also shows your
  name and, in a private room, the room code.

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
  `join {v:2, name, room?, session?}` → ack `{ok, playerId, arena, room,
  world, tickHz, snapshotHz}` (the protocol version is required by
  the v2 server; `room` is `string|null`); `input {seq,left,right,
  jump,dodge,shield,attack,fire,bomb,aimAngle}` ~30Hz;
  `snap` 20Hz `{tick,players,projectiles,bombs,items,events}` (players
  may carry `respawnIn` seconds). Client tolerates missing fields and
  both array/object flag shapes.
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

`node --test "apps/stickshot-orig/tests/*.test.mjs"` — pure logic (interpolation,
input shaping, camera, flags, name cleaning, room parsing, name/room
generation, v2 join payload, boot mode, respawn seconds, invite URLs)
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
