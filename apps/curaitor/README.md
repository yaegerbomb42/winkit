# Pulse (curaitor) — Your Personal Feed Curator

Pod at https://yaegerbomb42.github.io/apps/curaitor/ — an AI taste engine:
curated content from the domains you care about, surfaced with context and
insight instead of an algorithmic firehose.

## How to use

- Open the pod; the feed loads curated cards (fashion, food, film, games…)
  with imagery and short editorial context.
- Interact with cards to teach it your taste; curation adapts to what you
  engage with. AI-backed features call the yaeger-api backend through the
  injected bridge (below) — no account or API key needed from the user.
- Works as a pure static pod; if the API is unreachable the bridge serves
  local fallbacks and the shell still renders.

## Multiplayer

None — single-user app. No rooms, no join flow (by design; classified
non-game in `BRIDGE-REPORT.md`).

## Architecture

- Staged static export (Vite-style hashed assets in `assets/`, ~764 KB
  total): `index.html` + one JS bundle + one CSS bundle + card images.
  No source project in this repo — treat the bundle as read-only; changes
  come from re-exporting the original project.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` script
  (identical bytes across pods — do not fork it). It sets
  `window.YAEGER_API`, rewrites `/api/*` and legacy/localhost origins to
  `https://147-224-158-118.sslip.io/api`, wraps fetch/XHR/WebSocket, and
  provides localStorage fallbacks offline.
- `robots.txt`, `placeholder.svg`, `favicon.ico` are the only other files.

## Limits

- No source in-repo: UI fixes require the original project + re-export.
- Feed quality/freshness depends on the VPS yaeger-api provider pools.
- No PWA manifest/service worker yet (no offline install).
