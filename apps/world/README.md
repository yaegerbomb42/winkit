# WORLD

Shared hills you can walk with friends. Maintainable source lives in `source/`. `npm run build` rewrites `index.html` (base `/apps/world/`). The API bridge is loaded from Drive's published page so this pod does not keep a second copy.

## Play

- https://yaegerbomb42.github.io/apps/world/
- WASD or the on-screen stick to walk. Keys 1–3 emote (wave, sit, jump), 4 clears.
- **Play** quick-joins game key `world`. **New room** mints a code and writes `?room=` so a link brings someone into the same place. Chat is the bottom field.
- If the multiplayer VPS is unreachable the world still loads solo.

## Build

```bash
cd apps/world/source
npm install
npm test
npm run build
```

The build keeps `<!-- YAEGER_API_BRIDGE -->` and writes `apps/world/index.html` plus `apps/world/assets/`. Three.js loads from jsDelivr (`three@0.187.0`). Do not commit `node_modules/`.
