# QA-LINKS — broken links / assets / index / JS syntax / bridge refs

- **Date:** 2026-12-16 · **Branch:** `wonder/qa-links` (Muse QA worker, per
  `COORDINATION-VNEXT.md` Muse status) · **Base:** `374cf97` (coord: Muse wave 2)
- **Scope read:** `AGENTS.md`, `COORDINATION-VNEXT.md`. **Hard constraint honored:**
  no file under `apps/*/` or `server/` was edited. App findings below are
  report-only, for the owning lanes in `COORDINATION-VNEXT.md`.
- **Method (static, read-only except two trivial hub fixes):** every HTML file
  under `apps/` plus the hub `index.html` was parsed for `src`/`href`/`action`/
  `poster`/`srcset` refs; each local ref was resolved against the repo tree
  (site root = repo root, as on the GitHub Pages user site) and checked for
  existence (file, dir-with-`index.html`, or extensionless `.html` fallback).
  Every `.css` file's `url(...)` refs were checked the same way. Every `.js`/`.mjs`
  file (229) and every inline `<script>` (JSON/importmap types skipped) was
  syntax-checked with `node --check` (retried as `.mjs` for ESM). `#fragment`
  refs were checked against ids in the same file. Manifests were parsed and
  their icons resolved. Bridge state comes from the existing checker
  `ops/scripts/check-bridge.mjs`. External (`http(s)://`) refs were inventoried,
  **not** fetched — no claim is made about off-repo URLs. No browser rendering,
  no VPS/live checks. Audit scripts were kept outside the repo
  (`/tmp/opencode/qa_audit.py`, `qa_links_fast.py`); findings were re-verified
  after the hub fixes by re-running the link pass + `node --check` + bridge check.

## TL;DR

- **Deployed entries are clean:** all 9 app `index.html` files exist, their local
  assets resolve (83 local refs OK post-fix), CSS `url()` refs: **0 broken** anywhere.
- **Exactly 1 broken local ref in the whole tree** — and it is in a non-deployed
  Vite source template, not the served Drive entry (see Drive below).
- **JS syntax: 229/229 files OK, 51/51 inline scripts OK.** No syntax failures anywhere.
- **Bridge: PASS** — `node ops/scripts/check-bridge.mjs` → 18 OK, 0 drift, 0 missing
  (canonical `apps/drive/index.html`, sha256[:12] `0cc225c9d6f4`, 15723 bytes);
  10 skipped exceptions (loop ×2, winkit ×8) by design.
- **Hub slugs ↔ app dirs: 9/9 match** (no slug without a dir, no dir without a slug).
- Remainder are minor/portability notes (absolute paths that only work at the
  Pages root, legacy domains in meta/robots, a CRA-default manifest name,
  missing sourcemaps) — all in app-owned dirs, reported not fixed.

## Trivial hub issues fixed in this lane (hub files only)

1. `index.html` — the hub `<head>` never referenced the root `favicon.ico`,
   `favicon.svg`, or `apple-touch-icon.png` that already exist in the repo
   (browsers fell back to the default `/favicon.ico` request only). Added the
   three `<link rel="icon"…>` / `apple-touch-icon` tags, relative `./…`.
2. `assets/index-oN6gLQ6r.js` (hub bundle, 3 occurrences) — pod iframe src and
   both "open externally" hrefs were absolute `` `/apps/${slug}/…` ``. Changed
   to relative `` `./apps/${slug}/…` `` (identical at the Pages root, correct
   under any subpath or local static serving). String-only change;
   `node --check assets/index-oN6gLQ6r.js` passes after the edit.

No other hub changes. `index.html` otherwise: `./assets/index-oN6gLQ6r.js` and
`./assets/index-CNEGEeu0.css` both exist; 3 external refs are Google Fonts
(preconnect ×2 + stylesheet). Hub JS also fetches
`https://147-224-158-118.sslip.io/api/health` (present in the bundle; live
reachability not tested in this lane).

## Summary table (post hub-fix)

| App | HTML files | Local refs OK | Broken | CSS broken | Inline JS | `.js` files | Bridge | WonderMP |
|---|---|---|---|---|---|---|---|---|
| (hub) `index.html` | 1 | 5 | 0 | 0 | — | 2/2 OK | n/a | lib in `assets/` |
| curaitor | 1 | 2 | 0 | 0 | 1/1 OK | 1/1 OK | OK (canonical-equal) | none found |
| drive | 2 | 1 | **1** (src template only) | 0 | 2/2 OK | 4/4 OK | OK (canonical) | none found |
| dweebs-orig | 1 | 4 | 0 | 0 | 1/1 OK | 3/3 OK | OK | own `?room=` (see below) |
| gamewithfam | 10 | 15 | 0 | 0 | 16/16 OK | 29/29 OK | OK (all 9 subpages) | own `?code=`/`?room=` companion |
| loop | 2 | 2 | 0 | 0 | 2/2 OK | 0 | SKIP (by design; hardcoded API host) | none found |
| puckoff | 2 | 6 | 0 | 0 | 2/2 OK | 1/1 OK | OK | none found |
| stickshot-orig | 1 | 3 | 0 | 0 | 1/1 OK | 2/2 OK | OK | **integrated** (`/assets/wonder-mp.js`) |
| winkit | 8 | 42 | 0 | 0 | 24/24 OK | 185/185 OK | SKIP (Next export) | n/a |
| world | 1 | 3 | 0 | 0 | 2/2 OK | 2/2 OK | OK | none found |
| **Total** | **29** | **83** | **1** | **0** | **51/51** | **229/229** | 18 OK / 0 drift | |

"None found" = no `WonderMP`/`wonder-mp`/`?room=` handling in that app's entry
HTML or non-`_next` JS bundles (grep). Per `COORDINATION-VNEXT.md` those lanes
were still pending at audit time — this is an absence, not a broken link.

## Per-app findings

### Hub (`index.html`, `assets/index-*.js|css`, `assets/wonder-mp.js`)
- All local refs resolve; 9 hub slugs (`drive, puckoff, stickshot-orig,
  gamewithfam, dweebs-orig, world, winkit, loop, curaitor`) each have an
  `index.html`. Pod open-links are `<a aria-label="Open …">` + sandboxed iframe
  `/apps/<slug>/index.html` → now `./apps/<slug>/index.html` (fix #2 above).
- `assets/wonder-mp.js` is syntax-OK and present at the site root — but see
  stickshot: the only app referencing it does so by absolute path.
- Noted, not fixed (not broken): hub `<head>` has no meta description/OG tags.

### curaitor — clean
- `index.html` → 2 local refs OK (bundle assets), inline JS 1/1 OK, JS 1/1 OK,
  bridge canonical-equal. No manifest link, no WonderMP (see TL;DR note).

### drive — 1 broken ref, in the non-deployed source template
- Deployed entry is fine: `apps/drive/index.html` loads
  `./assets/index.src-CoKEa6bS.js` (exists); bridge = canonical copy.
- `apps/drive/index.src.html:318` — `<script type="module" src="/src/main.ts">`
  resolves to repo-root `src/main.ts` (missing). This file is the Vite build
  input (`apps/drive/vite.config.ts` `rollupOptions.input`, `package.json`
  `dev` script), so under `vite dev` serving the app dir it works; but the file
  is also directly reachable on Pages at `/apps/drive/index.src.html`, where
  `/src/main.ts` 404s TS-uncompiled anyway. **Owner (drive lane):** keep it out
  of the served tree or make it non-routable; do not "fix" the path to
  `./src/main.ts` for Pages (browsers can't run TS). No user-facing entry links
  to it (grep: only `package.json`/`vite.config.ts` mention it).

### dweebs-orig — clean, minor manifest note
- Entry + `NetClientApp` chunk + `sw.js` all resolve; bridge canonical-equal;
  JS 3/3, inline 1/1 OK. `?room=CODE` handled in the main bundle via
  `new URLSearchParams(location.search).get('room')`. Service worker is
  registered from the bundle (`navigator.serviceWorker.register('./sw.js')`),
  and `sw.js` exists. Manifest linked and parses.
- Minor: `apps/dweebs-orig/manifest.webmanifest:13` icon `src` is
  `"/favicon.svg"` (absolute). On the Pages root this resolves to the *hub's*
  `/favicon.svg` (exists, so not flagged broken), not the app's own
  `apps/dweebs-orig/favicon.svg`. Owner fix: `"./favicon.svg"` (the copy under
  `apps/gamewithfam/games/dweebs/manifest.webmanifest:13` already does this).

### gamewithfam — clean links, legacy-domain leftovers
- All 10 HTML files (root, `mindgames/`, 8 game subpages) carry the canonical
  bridge; 15 local refs OK, 0 broken; JS 29/29, inline 16/16 OK.
- Multiplayer deep link is its own companion, not WonderMP:
  `apps/gamewithfam/wonder-gwf.js` reads `?code=` (or `?room=`) and auto-joins;
  `apps/gamewithfam/index.html` loads `./wonder-gwf.js` after the bundle.
- Legacy domain outside the bridge (would not be rewritten by it):
  `apps/gamewithfam/index.html:277` `<meta property="og:url" content="https://famgame.app">`
  and `apps/gamewithfam/robots.txt:5` `Sitemap: https://famgame.app/sitemap.xml`.
  Coordinator/owner call whether the legacy domain still resolves.

### loop — no bridge by design; hardcoded API host is the drift risk
- Both HTML files (`index.html`, `watch/index.html`) are bridge-checker SKIP
  exceptions ("self-contained static app") and indeed contain no
  `YAEGER_API_BRIDGE` block. Local refs OK; inline JS 2/2 OK; 0 JS files.
- Both files hardcode the backend instead:
  `apps/loop/index.html:194` and `apps/loop/watch/index.html:194` —
  `const API = "https://147-224-158-118.sslip.io";`
  This is **not** covered by `check-bridge.mjs`, so a future VPS host change
  would silently drift loop. Owner/coordinator note only.
- Minor: favicon is absolute in both files (`index.html:8`,
  `watch/index.html:8` → `/apps/loop/favicon.ico`) — works at Pages root only;
  relative `./favicon.ico` / `../favicon.ico` would be mount-proof.

### puckoff — minor issues only
- Entry (`index.html`) + `privacy.html` resolve all local refs; bridge OK on
  both; JS 1/1, inline 2/2 OK. CRA `asset-manifest.json` entrypoints
  (`static/js/main.34875941.js`, `static/css/main.f0f670cd.css`) exist.
- `apps/puckoff/privacy.html:307` — `<a href="/" class="back-link">← Back to
  puckOFF</a>` sends users to the **hub root**, not the puckoff app. Owner fix:
  `href="./"`.
- `apps/puckoff/manifest.json:2-3` still has CRA defaults
  (`"short_name": "React App"`, `"name": "Create React App Sample"`). Its icons
  (`favicon.ico`, `logo192.png`, `logo512.png`) all exist; cosmetic only.
- Sourcemaps listed in `asset-manifest.json` (`main.34875941.js.map`,
  `main.f0f670cd.css.map`) are not in the repo while the JS/CSS end with
  `sourceMappingURL=` comments (`static/js/main.34875941.js:3`,
  `static/css/main.f0f670cd.css:2`). Devtools-only 404s; runtime unaffected.

### stickshot-orig — WonderMP integrated; absolute lib path is the only fragility
- `apps/stickshot-orig/index.html:325` loads the shared MP lib as
  `<script src="/assets/wonder-mp.js">` — absolute from the site root. It
  resolves on the Pages user site (`/assets/wonder-mp.js` exists) but breaks
  if the app is ever served standalone (own origin, VPS subpath, `file://`).
  The companion `wonder-stickshot.js:37` guards with
  `if (!window.WonderMP) return;`, so failure degrades silently to the shipped
  single-player engine — not a hard break. Owner fix:
  `src="../../assets/wonder-mp.js"`. Bridge canonical-equal; JS 2/2 OK.

### winkit — export resolves in-tree; absolute by design
- 8 HTML files, 42 local refs OK, 0 broken; JS 185/185 and inline 24/24 OK
  (includes `_next/static/chunks/*` and the `scripts/ui/*.html` daemon UI
  fragments, whose `./03-design.css` / `*.js` refs all resolve in-tree).
  4 `#fragment` refs all point at existing ids. No bridge (checker SKIP);
  no external refs from the entry page.
- All 34 asset refs in the boot pages (`index.html`, `404.html`, `404/index.html`,
  `_not-found/index.html`) are absolute `/apps/winkit/_next/…` — correct for
  the Pages-root export (every target exists), but the export is not
  mountable at any other base path. Expected for a Next static export; noted so
  nobody "fixes" it blindly. Daemon-served runtime was not exercised here.

### world — clean
- Entry refs OK (`./manifest.webmanifest`, `./icon.svg` via manifest,
  `./world-enhance.js`); bridge canonical-equal; JS 2/2 + inline 2/2 OK.
  `world-enhance.js:69-71` registers `./sw.js` (exists) on http(s) only, with
  a catch fallback. No WonderMP reference (pending lane, see TL;DR).

## Bridge references (detail)

- `node ops/scripts/check-bridge.mjs` → canonical `apps/drive/index.html`
  sha256[:12]=`0cc225c9d6f4`, 15723 bytes; **18 OK, 0 drift, 0 missing, 0 broken,
  10 skipped** (loop ×2, winkit ×8). Every bridged app's entry and every
  gamewithfam subpage carries the identical block.
- Legacy-origin strings (`swarmconnect.site`, `looper.icu`, `yaeger.info`,
  `famgame.app`, `localhost`) inside bridged files live **inside** the canonical
  bridge block (the rewrite list) — expected, not live links. The only
  outside-bridge legacy refs found are the gamewithfam `og:url`/`robots.txt`
  sitemap noted above.
- `WonderMP` usage today: only stickshot-orig (absolute `/assets/wonder-mp.js`,
  see above). gamewithfam (`?code=`/`?room=` companion) and dweebs-orig
  (`?room=` in bundle) use their own per-game flows, consistent with
  `COORDINATION-VNEXT.md` ("per-game servers keep their authoritative logic").

## Reproduce

```bash
node ops/scripts/check-bridge.mjs            # bridge drift/missing (expect PASS, 18 ok)
node --check assets/index-oN6gLQ6r.js assets/wonder-mp.js   # hub syntax
grep -rn 'src="/src/main.ts"' apps/drive/index.src.html    # the 1 broken local ref
grep -rn 'WonderMP\|wonder-mp' apps/*/index.html           # MP lib integration (stickshot only)
```

## Not covered

Live/external URL liveness, browser rendering, iframe sandbox behavior at
runtime, VPS/`make doctor`, server-side MP pairing, and anything under
`server/` (out of scope for this lane; untouched). Phrase "OK" everywhere above
means *resolves in this repo tree*, nothing stronger.
