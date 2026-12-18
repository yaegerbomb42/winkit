# Loop — Infinite Video Discovery

Live: <https://yaegerbomb42.github.io/apps/loop/>

Self-contained static app (no build step): infinite-scroll video discovery
across YouTube (SFW by default) with search, categories, favorites/history
library (localStorage), and **Watch Together** rooms over the shared
WonderMP `/mp` contract (host-authoritative playback snapshots in
`party.js`; selection sync works even for embeds with no playback API via a
"ready, go" countdown).

| File | Role |
|---|---|
| `index.html` | shell + inline loop-api origin shim (see below) |
| `app.js` | feed, search, player, library, settings, watch-together UI |
| `app.css` | all styles |
| `party.js` | WonderMP watch-together transport (`window.LoopParty`) |
| `watch/index.html` | legacy `/apps/loop/watch/?id=…` deep-link redirect to `../?id=…` |

## Notes

- **Bridge:** Loop carries the canonical `YAEGER_API_BRIDGE` (byte-identical
  to sibling pods, verified by `ops/scripts/check-bridge.mjs` and
  `tests/loop.test.mjs`), including on the legacy `watch/` redirect page.
  The app also defaults its API origin to
  `https://147-224-158-118.sslip.io` (`YAEGER_API_ORIGIN` / `?api=` override).
- **PWA:** `manifest.webmanifest` + `sw.js` (pod-scoped, network-first shell;
  `app.js`/`app.css`/`party.js` are in the shell cache list).
- **Offline:** if the video service is unreachable the app shows an error
  state and the rest of the UI (library, settings, lobby) keeps working.
- **Adult content:** off by default behind an 18+ gate in Settings;
  Discover stays SFW unless explicitly enabled.
- This export replaced the previous Next.js export (including its stray
  `watch/__next*.txt` router payload files) — the vanilla app is the
  maintained implementation now. Legacy `watch/` links still resolve.

## Verify

```bash
node --check apps/loop/app.js && node --check apps/loop/party.js
cd apps/loop && npm test             # loop + party transport tests
node ops/scripts/check-bridge.mjs   # from repo root — must PASS
```

Serve the repo root (`python3 -m http.server`) and open `/apps/loop/`.

## Shared watch rooms (history)

An earlier shared-queue implementation (`loop-core.mjs` queue/play/pause/
index state + `loop-app.mjs` shell, with `/apps/loop/watch/` as a second
copy of the shell) was superseded by the modular app above: `party.js`
host-authoritative snapshots carry video + playing + position over the
same WonderMP `?room=` contract, and `watch/` is now just the legacy
deep-link redirect (`?v=`/`?id=` plus `room`/`q`/`api` forwarded). Solo
mode needs no room; if the video service fails the UI shows an error
state and the library/lobby keep working.

## Deploy

Push `main`. This app does not need a VPS deploy.
