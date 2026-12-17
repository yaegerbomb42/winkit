# DRIVE

Procedural highway driving pod. Source is this folder; GitHub Pages serves the built `index.html` and `assets/`.

## Play

- Hub: https://yaegerbomb42.github.io/apps/drive/
- WASD / arrows drive, Space or the HB touch button handbrake, Shift boost, C camera, R recover, T time of day.
- **Play with Friends** joins game key `drive` through `/assets/wonder-mp.js` (`wss://147-224-158-118.sslip.io/mp`). A `?room=` link auto-joins. If the VPS is down the same button falls back to solo.
- Race mode times a 2 km loop on the main road and shares a host leaderboard.

## Build

```bash
cd apps/drive
npm install
npm test
npm run build
```

`npm run build` typechecks, bundles with base `/apps/drive/`, and publishes `dist/` onto `apps/drive/index.html` + `assets/`. Three.js loads from jsDelivr (`three@0.187.0`) so the Pages bundle stays the game code. The `<!-- YAEGER_API_BRIDGE -->` block stays in `index.src.html`.

Do not commit `node_modules/`. Production VPS deploys are separate and need the owner.
