# DWEEBS — Knockout Brawl

Pod at https://yaegerbomb42.github.io/apps/dweebs-orig/ — a physics
knockout brawler in the browser: "emotionally unstable, collectibly
adorable" characters shove each other off the arena.

## How to play

- Open the pod and brawl: move/jump/attack with keyboard (and touch
  controls on mobile); knock opponents out of the arena to score.
- PWA-ready: `manifest.webmanifest` + `sw.js` — installable, offline shell.

## Multiplayer

**Server exists, pod join not yet wired.** `dweebs-server` runs on the
Oracle VPS (source `server/dweebs/`, internal `:8787`, also the default
upstream for the sslip.io root) and the bundle ships a `NetClientApp`
chunk, but `BRIDGE-REPORT.md` flags the pod as an MP gap: no
wonder-mp/room-code join in `index.html` yet. Planned path: WonderMP
one-click room code/link over the shared `/mp` core, keeping the
authoritative dweebs server for gameplay. Solo/local play works today.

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
- No room-code join in the pod yet (above).
- Bump the service-worker cache version on re-export or installed users
  keep the stale shell.
