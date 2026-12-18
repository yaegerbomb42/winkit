Live: <https://yaegerbomb42.github.io/apps/puckoff/> (hub at repo root).

A 3D arena game (React + three.js / react-three-fiber + cannon physics):
rocket-powered cars/pucks, ball physics, bots, online rooms and matchmaking,
accounts with puck/icon inventory and virtual currency ("Zoins").

## Source recovery (read this first)

The live app in this directory (`index.html` + `static/js/main.34875941.js`)
is a Create-React-App production build. Its original source was **not** in
git — until it was recovered from the deleted sourcemap of the previous
build:

* Commit `72a11b1` added `static/js/main.e556a36c.js.map`; commit `c8d1caf`
  deleted the maps. The map's `sourcesContent` contains the full app source
  (14 JS/JSX modules + `index.css`/`App.css` from the CSS map).
* String-level diff of build `e556a36c` vs the shipped `34875941` shows
  exactly one substantive change: the production `SERVER_URL` fallback
  `https://api.puckoff.tech` → `https://147-224-158-118.sslip.io`.
* No other copy exists: checked this repo's history/branches, other local
  checkouts, GitHub (this is the owner's only repo), and the VPS
  (`~/puck-battle-arena` is now only the Nginx Proxy Manager data dir).

The recovered tree lives in **`source/`** (see below). One import,
`utils/puckLeveling` (imported but never called by `AuthContext.jsx`, absent
from the original build), is a documented stub in `source/src/utils/puckLeveling.js`.

> **Do not overwrite the live export with a `source/` build yet.** The live
> `index.html` carries the AdSense script and the injected `YAEGER_API_BRIDGE`
> that the hub tooling put there; a fresh Vite build does not. Publishing a
> rebuilt export is a deliberate, reviewed step (re-inject bridge, re-check
> AdSense head tags, asset paths) — until then, Pages keeps serving the
> proven CRA bundle, and `source/` is the buildable/testable source of truth.

## Recovered source (`source/`)

| Path | Role |
|---|---|
| `src/index.jsx`, `src/App.jsx` | entry + startup animation gate |
| `src/components/RocketArena.jsx` | Canvas, physics world, stadium/car/ball composition |
| `src/components/RocketCar.jsx` / `RocketBall.jsx` / `RocketStadium.jsx` | cannon bodies + meshes |
| `src/components/UI/StartupAnimation.jsx` | intro splash |
| `src/components/ErrorBoundary.jsx` | error boundary (already in the shipped build) |
| `src/contexts/AuthContext.jsx` | auth, profile/inventory sync, socket presence |
| `src/services/socket.js` | shared socket.io client (`SERVER_URL`, default namespace) |
| `src/utils/config.js` | regions + `SERVER_URL` (env override → VPS sslip in prod) |
| `src/utils/leveling.js` | XP curve, ranks, RP tiers, season pass |
| `src/utils/rocketPhysics.js` | physics constants, trajectory prediction, goal detection |
| `src/utils/audio.js` | Web Audio SFX engine |
| `tests/recovery.test.mjs` | node:test unit tests for the pure modules |

The original was CRA; `source/` builds with **Vite** instead (react-scripts 5
no longer installs/builds cleanly on current Node). Adaptations are confined
to: `index.js→index.jsx`/`App.js→App.jsx` renames, `process.env.REACT_APP_*`
→ Vite env equivalents in `config.js` only, and dependency pins in
`package.json`. App logic is otherwise byte-identical to the recovered source.

```bash
cd apps/puckoff/source
npm ci            # lockfile committed; --ignore-scripts also works
npm test          # node --test tests/recovery.test.mjs (leveling + rocketPhysics + config)
npm run build     # vite build -> build-test/ (gitignored)
npm run publish:staging   # stage a publishable export in apps/puckoff/staging/ (gitignored)
npm run dev       # vite dev server
```

`scripts/publish.mjs` stages an export: build output + hand-kept live files
(manifest/favicon/logos/privacy/ads.txt/robots/_headers/images/icons) with
the `YAEGER_API_BRIDGE` block and AdSense tags re-injected verbatim from the
live `index.html`, then verifies every referenced asset exists. It refuses
to target the live app dir without an explicit `--force-live` (realpath
comparison — `/tmp` symlinks bypass naive string checks; learned, tested).
Staging ≠ deploying: publishing still means committing a staged export to
the Pages tree in a reviewed PR.

Verified 2026-12-16: tests 7/7 pass; production build succeeds
(1.93 MB JS vs shipped 1.92 MB) and the rebuilt bundle has exact `/api/*`
endpoint parity with the shipped one.

CI: `.github/workflows/puckoff-ci.yml` runs `npm ci --ignore-scripts`,
`npm test`, and `npm run build` in `apps/puckoff/source/` on changes there.

## Multiplayer / backend audit

* Client: socket.io to `SERVER_URL` (`https://147-224-158-118.sslip.io`),
  default namespace, `registerPresence` after login; REST under
  `/api/auth/{login,register,me}`, `/api/user/{profile,saveInventory,pucks/update,resetInventory,notifications/*}`.
* Server (in this repo): `server/yaeger-api/realtime.mjs` wires puck rooms,
  queue/matchmaking (`matchFound`/`gameStart`), map votes and presence on
  namespace `/` (also `/puckoff`); `server/yaeger-api/server.mjs` serves the
  auth/user REST endpoints and persists state to `/data/state.json` on the
  VPS (the client's "local SQLite" log line is stale wording).
* No leaderboard endpoint/UI exists in the shipped client.
* Offline/guest play works from `localStorage` (`pba_jwt_token`, profile
  defaults in `AuthContext`); the hub-injected API bridge adds offline
  fallbacks for `/api/user/*` and `/api/admin/rooms`.

## Privacy / ads audit (2026-12-16)

`privacy.html` was rewritten to match the shipped build: accounts are
email/password against our own VPS server (Google sign-in is disabled in the
bundle; no Firebase, no Stripe — Zoins are virtual currency only). AdSense
**is** present (`adsbygoogle.js?client=ca-pub-1001608230189465` in
`index.html`, matching `ads.txt`), Google Fonts and a drei HDRI
(`raw.githack.com`, preset `night`) also load third-party resources — all
now disclosed. Note: `ads.txt` sits at `/apps/puckoff/ads.txt`; AdSense
looks for it at the domain root (`/ads.txt` on `yaegerbomb42.github.io`),
which is a hub-level file outside this app's partition — flagged, not fixed here.

## Assets

`icons/` (~155 tier icons) + `images/` were 32.07 MB; optimized in place
(same paths, same dimensions) to 9.28 MB (−71%): palette-quantized PNGs for
true PNGs, JPEG re-encodes for JPEG-content files, and a real multi-size
`favicon.ico` (was an 836 KB JPEG renamed `.ico`). Notes:

* Nothing in the recovered source references `icons/`/`images/` by path
  (skins are `iconId`s from the server profile) — paths preserved anyway.
* All 11 `images/pucks/standard_*.png` (+ `symbiote_preview.png`) had
  byte-identical content — likely placeholders; left in place.
* `icons/_unused/` (3 × 1024px, explicitly unused, unreferenced) was
  deleted in the follow-up commit — recoverable from git history if wanted.

## Remaining todos

* Owner decision: republish live export from `source/` — the staging
  pipeline now exists (`scripts/publish.mjs`, bridge/AdSense re-injection
  verified), so this is: review staging output, browser-smoke it, commit
  as the Pages tree in its own PR. Or stay on the CRA bundle.
* a11y in the live bundle requires that rebuild: canvas labelling and
  keyboard-focus handling (the `source/` tree already gained
  `:focus-visible` + `prefers-reduced-motion` CSS and a Canvas `aria-label`).
* Root `/ads.txt` for AdSense domain verification (hub partition).
* Replace duplicate puck placeholder images (11 identical files).

## Multiplayer companion (`wonder-puckoff.js`)

Main also ships an additive WonderMP lobby companion
(`wonder-puckoff.js`, loaded by `index.html`, tests in
`tests/wonder-puckoff.test.mjs`): create/quick-play/join-by-code rooms,
`?room=CODE` deep links, live presence from `mp:room`, copy-invite,
in-room message relay and a host state relay (`window.WonderPuckoffMP`).
It never edits the shipped bundle; offline it mounts nothing and the
arena keeps running solo. This complements the bundle's own legacy
socket.io namespace (see audit above).
