# DWEEBS — Knockout Brawl

Pod at https://yaegerbomb42.github.io/apps/dweebs-orig/ — a physics
knockout brawler in the browser: "emotionally unstable, collectibly
adorable" characters shove each other off the arena.

## How to play

- Open the pod and brawl: move/jump/attack with keyboard (and touch
  controls on mobile); knock opponents out of the arena to score.
- PWA-ready: `manifest.webmanifest` + `sw.js` — installable, offline shell.

## Multiplayer

`dweebs-server` runs on the Oracle VPS (source `server/dweebs/`, internal
`:8787`, also the default upstream for the sslip.io root) and the bundle
ships its own `NetClientApp` chunk + app-shell lobby. On top of that,
`wonder-dweebs.js` adds an **additive WonderMP join layer** over the shared
`/mp` core (`assets/wonder-mp.js`, protocol in `COORDINATION-VNEXT.md`):

- `?room=CODE` auto-joins that room (invite links are shareable).
- No room param: the small **Multiplayer** pill quick-joins on click.
- Lobby/presence: room code, player list (host / ready / you / offline),
  ready toggle, copy-invite, leave, and a tiny chat relay.
- State relay surface for future game code (opt-in, no bundle edits):
  incoming `dweebs:mp-state` / `dweebs:mp-msg` events, outgoing
  `dweebs:mp-state-out` / `dweebs:mp-send`, plus `window.DweebsMP`.
- Offline or VPS-down: the layer reports **Solo** and does nothing else;
  single-player always works.

The bundle itself is not patched, so the in-match view cutover
(`NetClient.update`/`setInput`) remains a re-export task.

## Architecture

- Staged static export (~5.7 MB): `index.html` + hashed `assets/`
  (game bundle, `NetClientApp` netcode chunk, Lilita One/Nunito fonts),
  `manifest.webmanifest`, `sw.js`, `favicon.svg`. No source project
  in-repo — bundle is read-only; fixes come from re-export.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): `/api/*` →
  `https://147-224-158-118.sslip.io/api`, fetch/XHR/WebSocket wrapping,
  offline fallbacks.
- Backend: `server/dweebs/` → VPS container `dweebs-server`.

## Limits

- **Rapier `.wasm` default file missing** in this copy (QA-LINKS second
  pass) — physics may fall back or fail depending on load path; needs
  re-export with the wasm asset included.
- WonderMP lobby/presence is wired, but the actual brawl still runs on the
  bundle's own netcode/simulation until the in-match cutover is re-exported.
- Bump the service-worker cache version on re-export or installed users
  keep the stale shell.
