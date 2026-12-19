# Apps inventory

Snapshot 2026-12-16 on branch `bot/docs-inventory`, built from what is on disk
(`apps/`, `index.html`, `assets/`, `server/`, `ops/services.json`, package
manifests and READMEs). The hub is https://yaegerbomb42.github.io.

**Count: 9 app directories under `apps/` at snapshot time** (2026-12-16; the
hub briefly grew to 14 apps, then the owner cut it back on 2026-12-18 to
exactly five — `stickshot-orig`, `gamewithfam`, `dweebs-orig`, `world`,
`winkit` — removing the nine Dec-18 additions and, earlier that day,
`curaitor`/`drive`/`loop`/`puckoff`). The current registry is `assets/apps-registry.json`; keep
it and `WONDER_APPS` in sync with `apps/`.

## Hub (`index.html` + `assets/`)

`index.html` is the hub shell (`YAEGER // STUDIO`, 9-pod wheel). It loads the
compiled hub bundle plus the shared WonderID/WonderHub scripts:

| Path | Size | Role |
|---|---|---|
| `index.html` | 7,591 B | Hub shell, meta/OG tags, schema.org list of the 9 pods |
| `assets/index-oN6gLQ6r.js` | 249,180 B | Compiled React hub bundle |
| `assets/index-CNEGEeu0.css` | 252,808 B | Compiled hub styles |
| `assets/wonder-id.js` | 23,160 B | `window.WonderID` client (identity, settings, achievements, friends) |
| `assets/wonder-hub.js` | 22,009 B | `window.WonderHub` (Ctrl/Cmd+K palette, favorites, recents, deep links) |
| `assets/wonder-mp.js` | 17,412 B | Shared multiplayer client (`window.WonderMP`) over the `/mp` namespace |
| `assets/apps-registry.json` | 2,816 B | 9-pod registry (slug, name, category, taglines, deep links) |

The registry exists twice and must stay in sync: `assets/apps-registry.json`
and `WONDER_APPS` in `server/yaeger-api/wonderid.mjs`. Hub tests:
`tests/hub/discovery.cjs` (needs `playwright-core` + a Chromium binary) and
`test/hub-harness.js` (sandbox harness) — see `docs/TESTING.md`.

## Apps

### `apps/curaitor/` — Pulse

- **Title:** Pulse — Your Personal Feed Curator (`index.html`, no manifest)
- **What:** AI taste engine / feed curator. Curated cards from chosen domains,
  adapts to engagement; backend calls go through the injected bridge.
- **Source:** bundle-only static export (hashed Vite-style `assets/`). No
  `package.json`, no source project in the repo; changes require re-export.
- **Size:** 768K
- **Bridge:** present, canonical.
- **Tests:** none in the pod.
- **Live:** https://yaegerbomb42.github.io/apps/curaitor/
- **Owner lane:** Grok Bot (`grok-curaitor`, branch `lane/curaitor-grok`) per
  `COORDINATION-VNEXT.md`.

### `apps/drive/` — DRIVE

- **Title:** DRIVE — Procedural Mountain Skyway Racer (`index.html`, no manifest)
- **What:** Endless, seedable procedural mountain-skyway racer (terrain, road,
  sky, vehicle physics generated in code).
- **Source:** **real source in repo** (`src/*.ts`, Vite + three). Build:
  `npm install && npm run build` (`tsc --noEmit && vite build && node
  scripts/publish.mjs`); dev: `npm run dev`.
- **Size:** 888K
- **Bridge:** present, canonical. `apps/drive/index.html` is the checker's
  canonical bridge reference.
- **Tests:** `npm test`, `npm run test:runtime`, `npm run test:app`,
  `npm run test:visual`, `npm run verify` (after `npm install`; see
  `docs/TESTING.md`).
- **Live:** https://yaegerbomb42.github.io/apps/drive/
- **Owner lane:** Grok Bot (`grok-drive`, branch `lane/drive-grok`) per
  `COORDINATION-VNEXT.md`.

### `apps/dweebs-orig/` — DWEEBS

- **Title:** DWEEBS — Knockout Brawl (`index.html`; manifest name `DWEEBS`)
- **What:** Physics knockout brawler; PWA with offline shell. The bundle
  ships a `NetClientApp` netcode chunk, but the pod has no room-code join yet.
- **Source:** bundle-only static export (hashed `assets/`, `manifest.webmanifest`,
  `sw.js`). No `package.json` in the pod. The authoritative server has real
  source at `server/dweebs/` (Vite + Node; `npm run build`, `npm test`).
- **Size:** 5.7M
- **Bridge:** present, canonical.
- **Tests:** none in the pod; `server/dweebs` has a vitest suite.
- **Live:** https://yaegerbomb42.github.io/apps/dweebs-orig/
- **Owner lane:** Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) per
  `COORDINATION-VNEXT.md`.

### `apps/gamewithfam/` — FamGame

- **Title:** FamGame | The Ultimate Party Game Engine (`index.html`, no manifest)
- **What:** Host/join family party games; bundled games under `games/` and
  `mindgames/`; `wonder-gwf.js` handles room create/join and `?code=`/`?room=`
  auto-join.
- **Source:** bundle-only shell export + hand-maintained `wonder-gwf.js`.
  Backend source: `server/gamewithfam/` (TypeScript; `npm run build`, `npm start`).
- **Size:** 8.2M
- **Bridge:** present, canonical.
- **Tests:** none in the pod; the server has no test script.
- **Live:** https://yaegerbomb42.github.io/apps/gamewithfam/
- **Owner lane:** Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) per
  `COORDINATION-VNEXT.md`.

### `apps/loop/` — Loop

- **Title:** Loop — Infinite Video Discovery (`index.html`; manifest `Loop`)
- **What:** Infinite-scroll video discovery across YouTube and adult tube
  engines (18+ gate); streams are embedded, nothing is hosted here.
- **Source:** hand-written single-file app (`index.html`, markup + CSS + JS).
  No build step. `watch/index.html` must stay a byte-identical copy of
  `index.html`.
- **Size:** 176K
- **Bridge:** present, canonical.
- **Tests:** `node --test apps/loop/tests/loop.test.mjs` (6 tests, currently
  passing: bridge injection, age gate, manifest, service-worker scope).
- **Live:** https://yaegerbomb42.github.io/apps/loop/
- **Owner lane:** Grok Bot (`grok-loop`, branch `lane/loop-grok`) per
  `COORDINATION-VNEXT.md`.

### `apps/puckoff/` — puckOFF

- **Title:** puckOFF - Ultimate Arena Combat (`index.html`; `manifest.json`
  still says `Create React App Sample`)
- **What:** Fast 3D arena combat (smash/stomp/knockout, collectible icons,
  rank progression persisted locally).
- **Source:** bundle-only CRA build output (`asset-manifest.json`, `static/`,
  `images/`, `icons/`). No `package.json`, no source project in the repo;
  re-export from the original project for fixes.
- **Size:** 33M (largest pod)
- **Bridge:** present, canonical.
- **Tests:** none in the repo (no source, no test script).
- **Live:** https://yaegerbomb42.github.io/apps/puckoff/
- **Owner lane:** Grok Bot (`grok-puckoff`, branch `lane/puckoff-grok`) per
  `COORDINATION-VNEXT.md`.

### `apps/stickshot-orig/` — StickShot

- **Title:** StickShot (`index.html`, no manifest)
- **What:** Stick-figure arena shooter. Reference join UX: create a room for a
  code/link, join by code, `?room=CODE` auto-join.
- **Source:** bundle-only game export + hand-maintained `wonder-stickshot.js`
  room layer. Relay source: `server/stickshot/` (TypeScript; `npm start`).
- **Size:** 672K
- **Bridge:** present, canonical.
- **Tests:** none in the pod; the relay has no test script.
- **Live:** https://yaegerbomb42.github.io/apps/stickshot-orig/
- **Owner lane:** Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) per
  `COORDINATION-VNEXT.md`.

### `apps/winkit/` — winkit

- **Title:** winkit (`index.html`, no manifest)
- **What:** Agent UI / computer-use product for the Winkit runner daemon.
  Pages serves the Next.js static export.
- **Source:** Next.js static export (`index.html`, `_next/`, `404.html`) plus a
  source snapshot in the same directory (`package.json`, `src/`, `tests/`).
  Treated as the Pages export for deploys (never deploy the daemon from here).
  Daemon/web source mirror: `server/winkit/`. Build: `npm install && npm run
  build`, or `node scripts/build-pages.mjs` for the Pages export.
- **Size:** 12M
- **Bridge:** **absent by design** (bridge-exempt: daemon-served Next.js
  export; listed in `KNOWN_EXCEPTIONS` / `BRIDGE_EXEMPT_SLUGS` in
  `ops/scripts/check-bridge.mjs`).
- **Tests:** `npm test` (needs `npm ci`), `npm run typecheck`, `npm run lint`;
  no-dependency smoke checks `node apps/winkit/smoke/smoke.mjs` and
  `node apps/winkit/smoke/check-drift.mjs` (currently IN SYNC). See
  `docs/TESTING.md`.
- **Live:** https://yaegerbomb42.github.io/apps/winkit/
- **Owner lane:** Ember coordinator worker for winkit web/daemon source (claimed
  2026-12-16 ~17:45 CT); Muse has a `muse/winkit-export` lane (2026-12-16 ~20:50
  CT) per `COORDINATION-VNEXT.md`.

### `apps/world/` — Infinite Worlds

- **Title:** Infinite Worlds — A Procedural Universe to Explore (`index.html`;
  manifest `Infinite Worlds`)
- **What:** Every visitor gets a unique explorable procedural 3D world
  (geology, climate, ecosystems, ruins), with a seed/share flow.
- **Source:** bundle-only. `index.html` is an 836 KB minified production bundle;
  `world-enhance.js` is an additive a11y/perf/service-worker layer. No source
  project in the repo and no build step.
- **Size:** 844K
- **Bridge:** present, canonical.
- **Tests:** no test script; only `node --check world-enhance.js` and
  `node --check sw.js`.
- **Live:** https://yaegerbomb42.github.io/apps/world/
- **Owner lane:** Grok Bot claimed `world`; a Muse assignment (`muse/world`,
  2026-12-16 ~20:40 CT) supersedes it per `COORDINATION-VNEXT.md`.

## Server + ops

Services from `ops/services.json` (registry of truth) and `ops/AGENTS.md`:

| Service id | Repo path | Deploy |
|---|---|---|
| `proxy` (Nginx Proxy Manager) | none — VPS config | manual. Never recreate the sslip.io host in the NPM UI; reload with `docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload` |
| `yaeger-api` | `server/yaeger-api/` | `node ops/scripts/vps.mjs deploy yaeger-api` (`make deploy-api`) |
| `winkit` | `server/winkit/` | `node ops/scripts/vps.mjs deploy winkit` — branch flow by default; `--mode repo` rsyncs this dir (`make deploy-winkit`) |
| `stickshot-mp` | `server/stickshot/` | `node ops/scripts/vps.mjs deploy stickshot-mp` (`make deploy-stickshot`) |
| `dweebs-server` | `server/dweebs/` | `node ops/scripts/vps.mjs deploy dweebs-server` (`make deploy-dweebs`) |
| `gamewithfam-server` | `server/gamewithfam/` | `node ops/scripts/vps.mjs deploy gamewithfam-server` (`make deploy-gamewithfam`) |
| `litellm` | `server/yaeger-api/litellm_config.yaml` | manual; defined but **not running** (`/api/health` reports `litellm:false`) |

Ops tooling:

| Path | What |
|---|---|
| `ops/scripts/vps.mjs` | One CLI: `doctor`, `health`, `status`, `inventory`, `backup`, `logs`, `restart`, `deploy`, `shell` |
| `ops/scripts/check-bridge.mjs` | Bridge drift + sslip/localhost/MP audit of `apps/**/*.html` |
| `ops/scripts/perf-budget.mjs` | First-visit payload budget per pod |
| `ops/services.json` | Service registry (host, public base, services) |
| `ops/AGENTS.md` | Agent runbook for VPS work |
| `ops/inventory.md` | Dated VPS snapshot (drifts; `make doctor` is live truth) |
| `ops/DEPLOY-VNEXT.md` | vNext deploy plan |
| `ops/README.md` | Human ops entry point |

## How to add a new app

1. **Directory layout:** create `apps/<slug>/` with a self-contained static
   export and an `index.html` at its root (the checker only audits directories
   that contain `index.html`). Use relative paths (`./assets/...`) because the
   pod is served from `/apps/<slug>/`. Keep it self-contained; add a
   `README.md` and, optionally, a PWA `manifest` + `sw.js`.
2. **Bridge requirement:** insert the canonical `YAEGER_API_BRIDGE` block
   (between `<!-- YAEGER_API_BRIDGE -->` and `<!-- /YAEGER_API_BRIDGE -->`)
   copied byte-for-byte from `apps/drive/index.html`. Then run
   `node ops/scripts/check-bridge.mjs` and fix until it exits 0. Games must
   also reference `wonder-mp.js` (plus a `wonder-<game>.js` companion) or ship
   a companion with `?room=`/`?code=` own-server entry; otherwise the checker
   reports an MP gap (use `--mp-warn` only while work is in progress). New
   slugs also need classifying in `APP_KIND` inside the checker.
3. **Registry:** add the app to `assets/apps-registry.json` (slug, name,
   category, tagline, emoji, colors, `href`/`direct`) and to `WONDER_APPS` in
   `server/yaeger-api/wonderid.mjs`. Keep slugs in sync with the `apps/`
   directory name.
4. **Backend (optional):** add `server/<name>/`, register the service in
   `ops/services.json`, and deploy via `node ops/scripts/vps.mjs deploy <id>`.
   Never commit `.env` files or keys; VPS-only secrets stay on the VPS.
