# QA-LINKS — broken links / assets / index / JS syntax / bridge refs

- **Date:** 2026-12-16 · **Branch:** `wonder/qa-links` (Muse QA worker, per
  `COORDINATION-VNEXT.md` Muse status) · **Base:** `374cf97` (coord: Muse wave 2)
- **Amendment (second pass, same day):** an independent re-audit of bundle-internal
  refs (quoted path strings / dynamic `import()` in served JS) found 2 additional
  broken runtime file refs the HTML-level pass cannot see (§JS-internal below),
  plus missing directory indexes. Original findings verified unchanged; the
  51 inline scripts and 83-ref counts were re-run and match. The two trivial hub
  fixes below were already committed (`9411b91`) when this pass ran.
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
  Vite source template, not the served Drive entry (see Drive below). (HTML/CSS/
  manifest refs only; see next bullet for JS-internal refs.)
- **JS-internal refs (second pass): 2 more broken runtime file targets** —
  Rapier `.wasm` default missing in both Dweebs copies, and the
  `NetClientApp` chunk missing in the gamewithfam Dweebs copy (see §JS-internal).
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
Table counts are HTML/CSS/manifest refs; JS-internal string refs are audited
separately in §JS-internal below (2 confirmed broken targets there).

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

### dweebs-orig — HTML-level clean; Rapier wasm broken (JS-internal)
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
- **Broken (JS-internal, second pass): Rapier physics `.wasm` is not served.**
  The bundle calls Rapier `init()` with no argument
  (`await C_.init()`), so wasm-bindgen falls back to
  ``new URL(`rapier_wasm3d_bg.wasm`, `<deleted>`)`` — the base is the literal
  string `<deleted>`, so URL construction itself throws, and no
  `rapier_wasm3d_bg.wasm` exists anywhere under `apps/`+`assets/` (`find …
  -name '*.wasm'` → 0). `Physics.step()` guards on `!this.initialized`, so the
  failure is confined to the Rapier/Warfare path rather than crashing the
  shell — but that path cannot initialize as shipped. Same defect in the
  gamewithfam Dweebs copy. Owner (dweebs lane): serve the `.wasm` and pass its
  URL explicitly to `init({ module_or_path })`, or inline it; confirm in a
  browser console (expected today: `TypeError: Invalid base URL` /
  failed wasm fetch).

### gamewithfam — HTML links clean; stale nested Dweebs, absolute anchors
- All 10 HTML files (root, `mindgames/`, 8 game subpages) carry the canonical
  bridge; 15 local refs OK, 0 broken; JS 29/29, inline 16/16 OK.
- Multiplayer deep link is its own companion, not WonderMP:
  `apps/gamewithfam/wonder-gwf.js` reads `?code=` (or `?room=`) and auto-joins;
  `apps/gamewithfam/index.html` loads `./wonder-gwf.js` after the bundle.
  (Second pass: the bundle's own room-list JOIN link is
  `` href:`/?code=${c.code}` `` and the admin button is plain
  `<a href:"/admin">` — both absolute from the site root. They work only when
  the app is served at its own origin root (fam sslip host); on the Pages
  export they navigate to the site-root hub (`/?code=…` ignored there) or to
  `/admin`, which exists nowhere in this tree (no root or app `admin`, no
  root `404.html`), even though the in-app state router has an `/admin`
  view (`pathname === "/admin"` check) that a full navigation never reaches
  intact. Owner fix: relative `./?code=…` / in-app navigation.)
- **Broken (JS-internal, second pass): the nested Dweebs copy is stale.**
  `apps/gamewithfam/games/dweebs/assets/index-DtufL2O6.js` dynamically imports
  `` `../net/NetClientApp.js` `` (in a try/catch that returns `null` on
  failure → NetClient never constructs), but no `NetClientApp*` file exists
  anywhere under `apps/gamewithfam/`. Contrast `apps/dweebs-orig`, whose
  bundle imports the real chunk `` `./NetClientApp-FZIBlG-c.js` `` (exists,
  precached by its `sw.js`). The stale copy also has no `?room=` handling
  (`get('room')` absent; dweebs-orig has it) and its `sw.js` gates cache-first
  on `url.pathname.startsWith('/assets/')`, which never matches under the
  `/apps/gamewithfam/games/dweebs/assets/` subpath (dweebs-orig already uses
  `includes('/assets/')` for exactly this Pages reason; the stale copy falls
  through to stale-while-revalidate — degraded caching, not fatal). It shares
  the Rapier `.wasm` defect above. Owner (gamewithfam/dweebs lanes): restage
  `games/dweebs/` from the current dweebs-orig export.
- Subgame links in the bundle (exact quoted `.html` paths) all resolve:
  `games/bro-vs-bro.html`, `games/star-rider/index.html`,
  `games/stickshot/index.html`, `games/dweebs/index.html`,
  `games/stairway-shootout.html`, `mindgames/index.html`. Not linked from the
  bundle (direct-URL only, all self-contained): `games/arcane-matrix.html`,
  `games/autonomous-souls.html`, `games/void-warden.html`. (Beware substring
  false positive: `games/index.html` matches inside `mindgames/index.html`;
  there is no bare `games/index.html` link — and no such file, see missing
  indexes.) Per-game sockets are own-origin by design: bro-vs-bro falls back
  to `https://fam.147.224.158.118.sslip.io` (+ `/bro-vs-bro` namespace,
  localhost:3003 only when `isLocal`), stairway-shootout loads
  `https://fam.147…sslip.io/socket.io/socket.io.js` directly.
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

## Missing `index.html` (second pass)

Top-level: **none missing** — all 9 `apps/<slug>/index.html` exist (hub 9/9
above). Subdirectories that contain HTML but have no `index.html` (a direct
visit to the directory URL 404s on Pages; direct file URLs still work, and
nothing links to the bare directories):

| Directory | HTML inside | Linked anywhere? |
|---|---|---|
| `apps/gamewithfam/games/` | 5 single-file games (`.html`) + 3 sub-apps with own indexes | No — bundle links explicit files only |
| `apps/winkit/scripts/ui/` | `journal/portal/report/tail.html` (daemon UI fragments) | No (dev UI, direct URL only) |

All other HTML-bearing subdirs have an index: `apps/loop/watch/`,
`apps/gamewithfam/mindgames/`, `apps/gamewithfam/games/{dweebs,star-rider,stickshot}/`,
`apps/winkit/404/`, `apps/winkit/_not-found/`.

## JS-internal refs (second pass)

Method: served bundles/companions only (hub bundle, each app's entry bundle +
`wonder-*.js`/`world-enhance.js`/`sw.js`, mindgames + star-rider modules,
winkit `_next` chunks) were scanned for quoted multi-segment path strings and
dynamic `import()` targets; each candidate was resolved against the JS file's
dir, the owning app/page dir, and the repo root. 55 unique multi-segment
candidates; after excluding the false positives below, **2 confirmed broken
file targets**:

1. `rapier_wasm3d_bg.wasm` — both Dweebs bundles (see dweebs-orig above).
2. `../net/NetClientApp.js` — gamewithfam Dweebs copy only (see gamewithfam
   above). The dweebs-orig dynamic import
   `` `./NetClientApp-FZIBlG-c.js` `` resolves correctly.

Investigated and excluded (not broken):

- `"./rapier_wasm3d_bg.js"` — wasm-bindgen import-object *key*, never fetched.
- `"/socket.io/socket.io.js"` in `assets/wonder-mp.js` — constructed as
  `ORIGIN + "/socket.io/socket.io.js"` where `ORIGIN` is the VPS origin at
  runtime (local origin only for localhost pages); not a repo file.
- puckOFF bundle `"/px.png"`…`"/nz.png"` — drei `Environment` library default
  cube-map filenames; no evidence the app triggers the default-files path.
- winkit chunk `"pasted.png"` / `".skill.json"` — upload/download filename
  fallbacks, not URLs.
- world inline `href="'+vn(e)+'"` — React DOM property helper strings inside
  the bundle, not asset URLs.
- All `localhost` hits in served bundles are socket.io library defaults or
  hostname-guarded dev branches (listen only when `hostname === 'localhost'`);
  production paths resolve to the VPS sslip hosts.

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
grep -rn 'src="/src/main.ts"' apps/drive/index.src.html    # the 1 broken HTML local ref
grep -rn 'WonderMP\|wonder-mp' apps/*/index.html           # MP lib integration (stickshot only)
find apps assets -name '*.wasm'                            # JS-internal #1: expect 0 (Rapier wasm missing)
grep -o 'import(`../net/NetClientApp.js`)' apps/gamewithfam/games/dweebs/assets/index-DtufL2O6.js   # JS-internal #2
grep -o 'href:"/admin"' apps/gamewithfam/assets/index-CnmiZq1f.js   # absolute-root anchor (Pages only)
```

## Not covered

Live/external URL liveness, browser rendering, iframe sandbox behavior at
runtime, VPS/`make doctor`, server-side MP pairing, and anything under
`server/` (out of scope for this lane; untouched). Phrase "OK" everywhere above
means *resolves in this repo tree*, nothing stronger. In particular the Rapier
`.wasm` impact (confined to the physics path by its `initialized` guard) and
the stale gamewithfam Dweebs copy's online behavior need a browser-console
confirmation by the owning lanes — static evidence says both inits/imports
fail as shipped, runtime fallbacks were not exercised here.

---

## Third pass — 2026-12-16 (Muse QA partition, base `9a2eb59`)

Re-ran the methodology above on current main (hub + `apps/*/index.html` +
`watch/`, CSS `url()`, `node --check` all `.js`/`.mjs` + inline scripts,
manifest icons, bridge checker). Loop pod changed since pass 2 (canonical
bridge injected, manifest/SW/README added, age-gate fix); winkit export was
rebuilt. No `apps/*/` or `server/` files edited in this pass.

### Counts

- HTML files: 30 (hub + 29 under `apps/`). Local refs OK: 108. Broken: 1 real
  (`apps/drive/index.src.html` → `/src/main.ts`, unchanged, drive lane) +
  investigated non-breaks below. External refs inventoried, not fetched: 21.
  `#fragment` bad: 0.
- CSS `url()`: 44 OK, 0 broken. JS syntax: 240/240 files OK (was 229),
  52/52 inline scripts OK (was 51).
- Manifests: 5 apps (dweebs-orig, gamewithfam dweebs copy, loop, puckoff,
  world); every icon resolves. Loop manifest scope/start `/apps/loop/`, icons
  `icon-256.png` + `favicon.ico` OK.
- Bridge: **18 OK, 0 drift, 0 missing, 2 BROKEN, 9 skipped** (winkit only).
  Per-app audit: 4 PASS, 1 WARN (gamewithfam legacy), 4 FAIL (loop bridge
  markers; MP gaps drive/dweebs-orig/puckoff — unchanged, owning lanes).

### New since pass 2

1. **Loop bridge closing marker missing (loop lane).** Both
   `apps/loop/index.html` and `apps/loop/watch/index.html` carry the canonical
   bridge script byte-identical to `apps/drive/index.html` (15723 bytes,
   sha256[:12] `0cc225c9d6f4`, verified to first `</script>`), but the
   `<!-- /YAEGER_API_BRIDGE -->` closing comment was not injected, so
   `check-bridge.mjs` reports BROKEN (unterminated markers) for both files.
   Runtime behavior is unaffected (script is complete); drift detection for
   loop is blind until the marker lands. Fix: add the closing comment after
   the bridge `</script>` in both files. Owner: loop lane (Grok-claimed;
   Muse touched loop 2026-12-16 per user assignment).
2. **Checker updated in this pass (`ops/scripts/check-bridge.mjs`, Muse
   partition):** loop removed from `KNOWN_EXCEPTIONS`/`BRIDGE_EXEMPT_SLUGS`
   and the loop-only sslip branch deleted — loop (incl. `watch/` copy) is now
   bridge-checked like every other pod, which is what surfaces finding 1.
   Per-app audit gained informational `pwa=` presence (manifest/SW):
   dweebs-orig/loop/world `manifest+sw`, puckoff `manifest`, rest `none`.
3. Loop tests present and green: `node --test apps/loop/tests/loop.test.mjs`
   6/6. Loop local refs 6 OK / 0 broken; inline scripts 6/6 OK.
4. Hub meta description/OG now present (pass-2 note resolved). Hub local
   refs 14 OK. Winkit export: 54 local refs OK, 21 inline OK, 0 broken
   (counts shifted with the rebuilt export; absolute `/apps/winkit/_next/…`
   by design, unchanged).

### Fixed since pass 2

- Loop: bridge present (was SKIP/hardcoded-host-only), manifest + SW +
  README added, favicon/manifest refs resolve. (Closing-marker defect above
  is the one regression in that change.)
- Hub meta description/OG tags.

### Remaining (unchanged from pass 2, owning lane named)

- drive: `index.src.html` `/src/main.ts` reachable-but-broken on Pages (Grok drive).
- dweebs-orig + gamewithfam copy: Rapier `rapier_wasm3d_bg.wasm` still absent
  tree-wide (`find apps assets -name '*.wasm'` → 0); gamewithfam nested
  Dweebs still imports missing `../net/NetClientApp.js`, no `?room=`, stale
  `sw.js` path gate (Ember dweebs/gamewithfam lanes).
- gamewithfam: bundle `href:"/admin"` + `/?code=` absolute-root anchors;
  `og:url`/`robots.txt` legacy `famgame.app` (checker WARN line 277).
- puckoff: `privacy.html` back-link `href="/"` → hub; CRA-default manifest
  name; sourcemaps referenced but absent (Grok puckoff).
- stickshot-orig: absolute `/assets/wonder-mp.js` (works at Pages root only).
- dweebs-orig manifest icon `"/favicon.svg"` absolute (resolves to hub icon).
- Missing directory indexes: `apps/gamewithfam/games/`,
  `apps/winkit/scripts/ui/` (direct-URL only, nothing links bare dirs).
- MP gaps (checker FAIL, by design until lanes land): drive, dweebs-orig,
  puckoff have no wonder-mp/companion in index.

### Investigated, not broken

- `apps/world/index.html` `href="'+vn(e)+'"` ×6 — React DOM helper strings
  (same false positive as pass 2).
- `apps/gamewithfam/games/{bro-vs-bro,autonomous-souls}.html`
  `s.src = '/socket.io/socket.io.js'` — CDN-fallback script load; bridge
  rewrite list covers `/socket.io` paths. Not a repo file; primary is CDN.
- Legacy hosts inside bridge blocks — expected rewrite list, as before.

### Reproduce

```bash
node ops/scripts/check-bridge.mjs   # expect 18 ok, 2 broken (loop markers), exit 1
node --test apps/loop/tests/loop.test.mjs   # 6/6
grep -c '/YAEGER_API_BRIDGE' apps/loop/index.html apps/loop/watch/index.html  # expect 0/0 until fixed
```
