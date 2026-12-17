# APP-QA-AUDIT — yaegerbomb42.github.io apps + hub

- **Date:** 2026-12-16 · **Branch:** `bot/qa-audit` · **Scope:** 9 pods under `apps/` + hub `index.html`
- **Method:** read-only. Python walk over 929 files / 28 app HTML entries, every relative `src`/`href` resolved on disk, CSS `url()` refs checked, sha256 hashing, secret-pattern grep over `git ls-files`, `node ops/scripts/check-bridge.mjs`, and a headless-Chrome `--dump-dom` smoke of the hub + all 9 app entry pages over a local static server.
- **Rubric:** High = broken/security/user-blocking · Medium = a11y/meta/offline that affects users · Low = polish, size, duplication. Status **OK** = no High/Medium findings for that app.
- **Totals:** 60,687,581 B (~60.7 MB) across the 9 apps; puckoff alone is 34.0 MB (56%). 29 HTML entries total. **0 High**, 10 Medium themes, 10 Low themes. Bridge check **PASS** (18 OK, 0 drift, 10 skipped exceptions).

## Per-app summary

| App | Status | Size | HTML | Bridge | Med | Low | Headline |
|---|---|---|---|---|---|---|---|
| curaitor | ISSUES | 0.76 MB | 1 | PASS | 1 | 3 | no manifest/theme/favicon; no reduced-motion CSS |
| drive | ISSUES | 0.85 MB | 2 | PASS | 5 | 6 | dev entry has broken ref; zoom blocked; unnamed canvas/input _(in progress elsewhere)_ |
| dweebs-orig | ISSUES | 5.86 MB | 1 | PASS | 2 | 1 | 6 unnamed colour-swatch buttons; unnamed canvas |
| gamewithfam | ISSUES | 8.49 MB | 10 | PASS | 6 | 6 | 7 canvases, 7 buttons + 10 inputs unnamed; 7 files block zoom; CDN deps |
| loop | ISSUES | 0.09 MB | 2 | n/a | 1 | 4 | no manifest; duplicated page/sidecar files |
| puckoff | ISSUES | 34.04 MB | 2 | PASS | 2 | 6 | placeholder manifest; 856 KB JPEG named `.ico`; 13.7 MB images; missing maps _(in progress elsewhere)_ |
| stickshot-orig | ISSUES | 0.68 MB | 1 | PASS | 3 | 8 | zoom blocked; unnamed canvas; no meta/icon |
| winkit | ISSUES | 9.07 MB | 8 | n/a | 1 | 8 | generic "winkit" title; no manifest/favicon; hidden file inputs |
| world | OK | 0.85 MB | 1 | PASS | 0 | 3 | only og tags / focus-visible / reduced-motion gaps |
| hub (`index.html`) | ISSUES | 859 B + 508 KB assets | 1 | n/a | 1 | 1 | no description/og/manifest/theme-color/favicon link |

## Structural refs

Only **1 broken relative ref** across all 29 HTML entries; every other `src`/`href` resolves, and all 44 CSS `url()` refs resolve.

- **drive** `apps/drive/index.src.html:318` → `<script type="module" src="/src/main.ts">`; `/src` does not exist in the worktree. `index.src.html` is the Vite dev entry (`package.json:7` `"dev": "vite --open /index.src.html"`), not linked by the built `index.html`. Fix: don't stage the dev entry, or point it at a shipped bundle. _(in progress elsewhere)_
- **stickshot-orig** `apps/stickshot-orig/index.html:325` references root-absolute `/assets/wonder-mp.js`; the file exists at repo-root `assets/wonder-mp.js`, so it works on Pages but the pod is not self-contained. Fix: copy the asset into `apps/stickshot-orig/assets/` and use a relative path.
- **winkit** uses root-absolute `/apps/winkit/_next/...` refs (Next.js `basePath`). All resolve on disk; fine while hosted at that path.

## High

None. No live secrets, no user-blocking broken refs in shipped entries, bridge intact everywhere it is required.

## Medium

1. **drive** — broken dev-entry ref. `apps/drive/index.src.html:318`, `/src/main.ts` missing (see Structural). Fix: stage only built HTML or add the source tree. _(in progress elsewhere)_
2. **puckoff** — placeholder web-app manifest. `apps/puckoff/manifest.json:2-3` `"short_name": "React App"`, `"name": "Create React App Sample"`; theme `#000000`, icons favicon/logo192/logo512. Fix: real name ("puckOFF"), brand colour and maskable icons. _(in progress elsewhere)_
3. **puckoff** — favicon is a JPEG, not an ICO. `apps/puckoff/favicon.ico` = 856,392 B, `file` says “JPEG image data … 1024x1024”; byte-identical to `apps/puckoff/images/logo.png` (sha256 `0bc1de7e9819…`). Fix: export a 16/32/48 px real `.ico` (≤16 KB) or use `<link rel="icon" href="logo.png">`. _(in progress elsewhere)_
4. **Accessible names missing on 11 `<canvas>`** in 10 files: drive x2 (`index.html:273`, `index.src.html:301`), dweebs-orig `index.html:275`, gamewithfam `games/arcane-matrix.html:474`, `autonomous-souls.html:751`, `games/dweebs/index.html:275`, `games/star-rider/index.html:271`, `games/stickshot/index.html:326`, `void-warden.html:555,642`, stickshot-orig `index.html:329`. Fix: `role="img"` + `aria-label`, or fallback text inside the canvas (world already does this correctly: `role="img" aria-label`; winkit’s loading canvas is correctly `aria-hidden="true"`).
5. **Unnamed buttons (13)**: dweebs-orig `index.html:356` and gamewithfam `games/dweebs/index.html:353` each have 6 colour swatches `<button data-v="yellow" style="--s:#ffd23f"></button>` with no text/aria-label; gamewithfam `games/autonomous-souls.html:771` `<button id="send-btn">` is icon-only. Fix: `aria-label="Yellow colour"` / `aria-label="Send message"`.
6. **Unlabelled inputs (12 visible + 2 hidden)**: drive `index.html:280` / `index.src.html:308` (seed text); gamewithfam `games/star-rider/index.html:307,331,332`, `games/void-warden.html:609,613,650` (ranges/text), `games/autonomous-souls.html:729,735,770`, `games/bro-vs-bro.html:660`; winkit `index.html:1` (2 hidden file pickers). Fix: `<label for>` or `aria-label`.
7. **Zoom blocked in 7 HTML files** (`user-scalable=no` / `maximum-scale=1`): drive `index.html` + `index.src.html`, gamewithfam `index.html`, `games/autonomous-souls.html`, `games/stairway-shootout.html`, `games/stickshot/index.html`, stickshot-orig `index.html`. Fix: drop both parameters (WCAG 1.4.4).
8. **gamewithfam** — runtime dependency on third-party CDNs with no local fallback: `games/bro-vs-bro.html:599-600` cdnjs three.js r128 + cdn.socket.io; `games/stairway-shootout.html:494-496` cdnjs three.js + cannon.js + `fam.147.224.158.118.sslip.io/socket.io/socket.io.js`; `games/autonomous-souls.html` imports `esm.sh/matter-js`. Fix: vendor the libs under `apps/gamewithfam/vendor/`.
9. **Missing manifest links on main entries**: curaitor, drive, gamewithfam, loop, stickshot-orig, winkit, hub. Only dweebs-orig, puckoff and world have one. Fix: add a small `manifest.webmanifest` + `<link rel="manifest">` per app.
10. **hub** — the 859 B shell has `<title>` only: no meta description, no og tags, no theme-color, no manifest, no favicon link (root `favicon.ico/svg` exist but are not declared). Fix: add the five head tags.

## Low

- **Social/branding meta gaps:** og tags exist only in curaitor, gamewithfam and puckoff. Missing in drive, dweebs-orig, loop, stickshot-orig, winkit, world and hub. theme-color missing in curaitor, drive, loop, stickshot-orig, hub.
- **Favicon wiring:** curaitor ships `favicon.ico` (20,373 B) but links nothing; drive/stickshot-orig/hub link nothing. Fix: one `<link rel="icon">` each.
- **Motion/focus CSS:** `prefers-reduced-motion` absent in **18 of the 27 app entries that load CSS** (winkit `index.html` has no CSS; the hub is fine); `:focus-visible` absent in 18 (13 have no `:focus` rule at all, 5 have `:focus` only). Files: drive x2, gamewithfam x8, puckoff x2, stickshot-orig, winkit x3, world, curaitor.
- **Missing source maps (3 real refs):** puckoff `static/css/main.f0f670cd.css` → `main.f0f670cd.css.map` and `static/js/main.34875941.js` → `main.34875941.js.map`, both also listed in `asset-manifest.json`; gamewithfam `games/dweebs/assets/index-DtufL2O6.js` → `index-DtufL2O6.js.map`. Fix: ship the maps or strip the `sourceMappingURL` lines + manifest keys.
- **Oversized images:** puckoff 29 files >300 KB totalling **13,743,303 B** (e.g. `icons/_unused/mamba_gold.png` 988,500 B, `images/lobby_background.png` 968,407 B, `favicon.ico` 856,392 B, 26 powerup/zoin images 325–562 KB). gamewithfam `bg-neon.png` 647,338 B is not referenced by any HTML/JS/CSS. Fix: WebP/AVIF + delete unused.
- **Duplicate files:** puckoff `favicon.ico` == `images/logo.png` (856,392 B) and 11 identical puck PNGs at 5,717 B each (~913 KB wasted); loop `index.html` == `watch/index.html` (23,419 B); winkit `404.html` == `404/index.html` == `_not-found/index.html` (8,768 B) plus RSC payload dupes (4,212 + 5,259 B).
- **App weight:** puckoff 34.04 MB / 215 files dominates the 60.7 MB total; loop is the leanest at 90 KB. Fix: compress puckoff images (see above) → roughly halves it.
- **winkit title:** all 4 Next entries use `<title>winkit</title>` (lowercase, no page context; 404 pages also carry a second “404: This page could not be found.” title). Fix: `WINKIT` + page name.
- **External fonts:** hub and gamewithfam load Google Fonts CSS; puckoff CSS `@import`s Google Fonts. No local fallback faces. Fix: `font-display: swap` fallback stack is present in most cases; self-host if offline matters.
- **No page-level offline fallback:** only dweebs-orig (`sw.js`), world (`sw.js`) and gamewithfam/games/dweebs ship a service worker. curaitor, drive, loop, puckoff, stickshot-orig and winkit have none (the shared bridge only caches API responses in localStorage). Fix: a tiny cache-first SW + `offline.html` per app.

## Passed / notes

- **Bridge:** `node ops/scripts/check-bridge.mjs` → `PASS`, 18 OK / 0 drift / 0 missing / 10 skipped (loop, winkit exceptions). Canonical block sha256[:12] `0cc225c9d6f4`, 15,723 B.
- **Secrets:** no live credentials. 16 pattern hits in `apps/winkit` (and 48 repo-wide) are all test fixtures or variable reads, e.g. `tests/chronos-timeline.test.mjs:13` `sk-ant…`, `tests/secrets.test.mjs:75` `ghp_ab…`, `tests/connectors-proxy.test.mjs:9` `xoxb-f…`, `src/app/api/providers/probe/route.ts:31` `apiKey…` (= `getProfileSecret(p)`). No `.env`, `*.pem`, `*.key` tracked.
- **Runtime smoke (headless Chrome, dump-dom):** hub + all 9 app entries returned rendered DOM (e.g. world 838,445 B, dweebs-orig 72,542 B, winkit 59,537 B, drive 20,115 B); no page-load failures. dweebs/hub/world/puckoff/curaitor DOM contains no error text. Console errors were not captured (dump-dom only).
- **Titles:** all 29 entries have a non-empty `<title>`; no “React App”/“Vite” placeholder titles (only puckoff’s manifest is placeholder).

## Could not check

- Live network/API behaviour against `147-224-158-118.sslip.io` (no credentials, read-only task).
- WebGL gameplay/audio beyond initial DOM render; console/runtime exceptions; service-worker offline behaviour.
- Deployment state (nothing pushed or deployed).

## Top 10 fixes by impact

1. **Puckoff weight:** replace the 856 KB JPEG `.ico` and compress the 29 oversized images (13.7 MB) to WebP — biggest single win (34 MB app). _(in progress elsewhere)_
2. **Canvas names:** add `role="img"` + `aria-label` (or fallback text) to the 11 unnamed canvases.
3. **Control labels:** name the 13 icon/swatch buttons and label the 12 visible inputs.
4. **Zoom:** remove `user-scalable=no` / `maximum-scale=1` from the 7 affected HTML files.
5. **Puckoff manifest:** replace “Create React App Sample”/“React App” with real branding and icons. _(in progress elsewhere)_
6. **Drive dev entry:** fix `/src/main.ts` or stop staging `index.src.html`. _(in progress elsewhere)_
7. **Hub head:** add description, og tags, theme-color, manifest and favicon links to the 859 B shell.
8. **Missing meta:** add description/og tags to drive, stickshot-orig, the 7 nested gamewithfam pages.
9. **Motion/focus CSS:** add `prefers-reduced-motion` and `:focus-visible` rules (18 app entries each).
10. **Resilience:** vendor the CDN libs used by gamewithfam games and add a minimal offline fallback for apps without a service worker.
