# Puckoff

Arena hockey (v2). Source lives in `source/` and builds into this folder with base `/apps/puckoff/`.

## Build

```bash
cd apps/puckoff/source
npm install
npm test
npm run build
```

`vite build` writes `index.html` and `static/` here and does not empty the directory, so `images/` stays. After a green build, the old CRA `static/js` bundle and `asset-manifest.json` are removed.

## Play

- Solo: you (left, green) vs AI. WASD or arrows, a gamepad, or the on-screen stick.
- 1v1 / 2v2: **Create room** talks to WonderMP (`wss://147-224-158-118.sslip.io/mp`, game key `puckoff`). Copy the `?room=` link. If the VPS is down the match stays solo.
- Host simulates; guests send inputs and render snapshots. Rematch resets the rink. Audio toggle is local.

## Deploy

GitHub Pages serves this directory. No VPS service for the rink itself.
