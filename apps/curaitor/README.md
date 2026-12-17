# Pulse (curaitor)

Personal feed curator. No account. Source lives in `source/` and builds into this folder with base `/apps/curaitor/`.

## Build

```bash
cd apps/curaitor/source
npm install
npm test
npm run build
```

`npm run build` typechecks, runs Vite, and copies `index.html` plus `assets/` here. The staged page keeps `<!-- YAEGER_API_BRIDGE -->`.

## Use

Open `/apps/curaitor/`. Pick interests, search, save, or hide. Bookmarks stay in `localStorage`.

- `?board=` is a URL-encoded collection (bookmarks, or the current top of the feed).
- Share room uses `assets/wonder-mp.js` with game key `curaitor`. If the VPS is down, the feed stays solo.
- Live items come from Hacker News (Algolia), DEV, and Wikipedia. If those fail, starter cards still render.

## Deploy

Push `main` so GitHub Pages serves `apps/curaitor/`. Do not deploy the VPS for this app.
