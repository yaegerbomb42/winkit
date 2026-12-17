# QA-MOBILE — mobile viewport / touch / overflow / alt+labels / contrast / manifest

| Field | Value |
|---|---|
| Date / branch | 2026-12-16, `wonder/qa-mobile` (Muse QA worker) |
| Scope | Report-only for `apps/*/` and `server/` — **no app or server files edited**. Only hub `<head>` meta in root `index.html` fixed (see §Hub). |
| Apps audited | Hub + `curaitor`, `drive`, `dweebs-orig`, `gamewithfam`, `loop`, `puckoff`, `stickshot-orig`, `winkit`, `world` |
| Method | Static source audit of each served `index.html` + top-level CSS/JS (depth ≤3, `node_modules` excluded): viewport/theme/manifest meta, `<img>`/`alt`, `<input>`/`<label>` association, icon-only buttons, `touch-action`/pointer handlers, fixed widths/breakpoints/`100vw`, CSS colour vars vs backgrounds (WCAG contrast computed, not eyeballed). |
| Limitation | **No browser in this VM** (`chromium`/`google-chrome`/`firefox`: not found), so no rendered 360px screenshots or runtime DOM inspection. Verdicts below are code-based predictions; anything marked UNVERIFIED needs a real-device / DevTools pass. React/Next apps render `<img>`/labels from JS, so static `<img>` counts alone do not prove a fail. |

Standards used: WCAG 2.2 AA — 1.4.3 contrast ≥4.5:1 normal text (≥3:1 large), 2.5.8 target size ≥24px (AA
minimum; 44px Apple HIG / WCAG 2.5.5 AAA used as the "good" bar), zoom must not be disabled
(1.4.4/1.4.10 intent), PWA installability (manifest + 192px/512px PNG icons).

## Summary

| App | Viewport (zoom) | Touch | Overflow @360px | Alt / labels | Contrast (checked pairs) | Manifest |
|---|---|---|---|---|---|---|
| **Hub** (`index.html`) | PASS — zoom allowed | RISK — 32px icon buttons (`h-8 w-8` ×6) | UNVERIFIED — wheel layout, no render | PASS-ish — iframe `title`, `Open <name>` aria-labels | PASS — body 18.3:1 | **FAIL→fixed meta¹** — no link/theme/description |
| curaitor | PASS — zoom allowed | UNVERIFIED — React feed, pointer handlers present | LOW — Tailwind 640/768 breakpoints | UNVERIFIED — 0 static `<img>`/inputs (JS-rendered) | UNVERIFIED — opacity-muted text risk | **FAIL — none** |
| drive | **FAIL — zoom blocked** | PASS — 64px touch pad on `pointer:coarse` | LOW — `overflow:hidden`, `92vw` panels | RISK — seed input + glyph buttons unlabelled | PASS — 16.9:1 body | **FAIL — none** |
| dweebs-orig | PASS — zoom allowed | OK — pointer-driven canvas | LOW — `min(560px,94vw)` panels | **FAIL — colour swatches have no name** | PASS — ink/sky 11.1:1 | PARTIAL — SVG-only icon, absolute `/favicon.svg` |
| gamewithfam | **FAIL — zoom blocked** (main) | OK — `touch-action:manipulation` | RISK — `100vw`, small text | RISK — sliders/send btn unlabelled | PASS — muted 7.0:1, text 17.7:1 | **FAIL — none on main app** (nested copy only) |
| loop | PASS — zoom allowed, `viewport-fit=cover` | UNVERIFIED — no canvas handlers found | LOW — `auto-fill minmax()` grid, chip rail scrolls by design | PASS (static) — labelled inputs, named buttons | **RISK — `--ink3` 3.9:1 (large-text only)** | **FAIL — none** |
| puckoff | PASS — zoom allowed | UNVERIFIED — pointer+touch in bundle, scheme unclear | LOW — no ≥360px fixed widths | UNVERIFIED — all UI in JS bundle/WebGL | **RISK — muted text 3.8:1 (large only)** | PARTIAL — boilerplate name/short_name |
| stickshot-orig | **FAIL — zoom blocked** | OK — `touch-action:none` canvas aiming | LOW — capped layout, 720px breakpoint | OK (static) — text buttons; canvas unnamed | UNVERIFIED — no colour vars in static CSS | **FAIL — none** |
| winkit | PASS — zoom allowed | PASS-ish — explicit 44px targets, safe-area + `dvh` | LOW — dedicated ≤1024px mobile shell | PASS (static) — 53 aria-labels, named buttons | PASS — text 17.9:1; <12px font risk | **FAIL — none** |
| world | PASS — zoom allowed | OK — `touch-action:none`, resize handler | LOW — fullscreen canvas by design | PARTIAL — runtime `world-enhance.js` adds 5 aria-labels | PASS (theme) — white/black; 10–11px text ×2 | PARTIAL — SVG-only icon |

¹ Hub fix applied in this commit: `theme-color`, `description`, `color-scheme` meta only. Manifest/icon
`<link>`s deliberately **not** added — a root `manifest.webmanifest` is a new file + coordinator-owned
hub/bridge partition work, reported in §Hub instead of silently created under a "meta only" brief.

## Hub (`index.html`, assets `index-CNEGEeu0.css` / `index-oN6gLQ6r.js`)

- **Viewport:** `width=device-width, initial-scale=1.0` — present, zoom allowed. PASS. No
  `viewport-fit=cover`/safe-area handling found in hub CSS (wheel UI is centred; notch overlap risk low but unverified).
- **Touch:** Interactive icon buttons are `h-8 w-8` = **32×32px** (×6 in bundle: Reload, Close,
  Play, Open…), status dot `h-7 w-7` (non-interactive `<span>`, fine). 32px clears WCAG 2.5.8 AA
  (24px) but misses the 44px platform guideline — mis-tap risk on the primary Play/Open actions. RISK.
- **Overflow:** Body has `overflow-x:hidden`; wheel selector is `overflow-visible`. Whether the
  circular wheel + side rail reflow cleanly at 360px **cannot be confirmed without a render** — UNVERIFIED.
- **Alt/labels:** Good bones: pod `<iframe title=<name>>`, external links `aria-label="Open <name>"`,
  wheel slices `role=button tabindex=0` with descriptive aria-labels, status `aria-label="Online|Connecting"`.
  No static `<img>` tags. PASS (static).
- **Contrast:** Body text `#f1f5f9` on `#06080d` = **18.3:1 PASS**. Caution: any slate-500 (`#64748b`)
  secondary text on `#06080d` computes **4.2:1 — large-text only**; slate-400 is 7.8:1 PASS. Audit
  muted/opacity text in the bundle before shipping small print.
- **Manifest/meta (before fix):** No `theme-color`, no `description`, no manifest link, and the repo-root
  `favicon.svg`/`favicon.ico`/`apple-touch-icon.png` are **not linked** from hub `<head>`. FAIL → meta fixed (below).

### Hub fix applied (this commit, meta only)

```html
<meta name="theme-color" content="#06080d" />
<meta name="description" content="YAEGER // STUDIO — a single-page arena of 9 playable pods: browser games and agents." />
<meta name="color-scheme" content="dark" />
```

Still recommended for the hub owner (not done here — beyond "meta only"): link the existing
`favicon.svg`/`apple-touch-icon.png`, add a root `manifest.webmanifest` if the hub should be
installable, and bump `h-8 w-8` actions to 44px on coarse pointers.

## curaitor (`apps/curaitor/`, "Pulse — Your Personal Feed Curator")

- **Viewport:** `width=device-width, initial-scale=1.0`, zoom allowed, `lang="en"`, description present.
  No `theme-color`. PASS/RISK.
- **Touch:** Pointer handlers in bundle (62 pointer + 13 touch substrings in served JS/CSS scan);
  `touch-action:none` is only the Tailwind `.touch-none` utility definition — actual applied usage
  unverified. Feed scrolling is native. UNVERIFIED.
- **Overflow:** Tailwind breakpoints 640/768, `overflow-x` guard present, no fixed ≥360px widths. LOW risk.
- **Alt/labels:** 0 static `<img>`/`<input>`/`<button>` — fully React-rendered (`index-jgoX-sza.js`).
  Avatar/thumbnail `alt` and form labels **must be checked in the live DOM**; static scan can neither
  pass nor fail it. UNVERIFIED. (Bundle contains only 4 `aria-label` occurrences — thin cover if coverage relies on them.)
- **Contrast:** Theme colours are CSS-variable driven; no hex fg/bg pair extractable statically.
  `opacity:.5` appears 6× in CSS — if applied to text, effective contrast halves toward the background
  and commonly drops below 4.5:1. UNVERIFIED + risk.
- **Manifest:** No `<link rel=manifest>`, no manifest file. FAIL (installability only; no functional impact).

## drive (`apps/drive/`, Vite/Three racer; served `index.html` + `assets/index.src-*.js`)

- **Viewport:** `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no` —
  **zoom blocked: FAIL** (WCAG zoom intent; low-vision users cannot enlarge menus/text). No `theme-color`,
  no `viewport-fit=cover`.
- **Touch:** Best game touch story in the set: `#touch` pad with **64×64px** round buttons, shown only
  `@media (pointer:coarse)`, `pointerdown` + `preventDefault` in `src/main.ts`. PASS.
- **Overflow:** `html,body{overflow:hidden;height:100%}`; panels use `max-width:min(760px,92vw)`. LOW risk.
  (Fixed `width:220px` seed field sits inside the capped panel.)
- **Alt/labels:** Canvas ×2 with no `role`/`aria-label` (game canvas — needs at least an accessible name).
  Seed `<input id="seed">` has no `<label for>`/`aria-label` (value-only field). Touch buttons ◀ ▶ ▲ ▼ are
  glyph-only with no accessible name. RISK/FAIL (small surface).
- **Contrast:** Body `#e8ecf1` on `#06080d` = **16.9:1 PASS**.
- **Manifest:** None. FAIL (installability only).

## dweebs-orig (`apps/dweebs-orig/`, "DWEEBS — Knockout Brawl")

- **Viewport:** `width=device-width, initial-scale=1.0`, zoom allowed + `theme-color #1f2342`. PASS.
- **Touch:** Canvas brawler driven by pointer events (17 pointer substrings, 0 touchstart — unified
  Pointer Events, good). No on-screen joystick found statically — confirm move/attack affordances are
  thumb-reachable in a device pass. OK/UNVERIFIED.
- **Overflow:** No ≥360px fixed widths; panels `min-width:min(560px,94vw)`, `min-width:200px`. LOW risk.
- **Alt/labels:** Name/code inputs (`#app-name`, `#app-code`) have no statically associated
  `<label for>`/`aria-label` (3 `<label>` tags exist without `for` — if they wrap visually, screen-reader
  association still needs checking). **Colour-swatch buttons are empty with no accessible name**
  (`<button data-v="yellow" style="--s:#ffd23f">` × pink/blue/…): concrete FAIL, needs
  `aria-label="Yellow"` etc. Canvas unnamed.
- **Contrast:** `--ink #1b1030` on body sky `#8fd3ff` = **11.1:1 PASS**. 11px font declarations ×3 — small-text risk only.
- **Manifest:** Present, valid JSON, `display:standalone`, landscape, theme colours set. Weaknesses:
  single icon `{"src":"/favicon.svg","sizes":"any"}` — absolute-path + SVG-only, so Chrome's
  192/512px PNG installability bar is not met and it breaks under non-root serving. PARTIAL.

## gamewithfam (`apps/gamewithfam/`, "FamGame" + 9 sub-games)

- **Viewport:** Main page locks zoom (`maximum-scale=1.0, user-scalable=no`) but has
  `viewport-fit=cover`, `theme-color #0a0518`, `apple-mobile-web-app-capable`, black-translucent status
  bar. Zoom lock = FAIL a11y; fit-cover = PASS notch handling. **Sub-pages are inconsistent** — e.g.
  `games/bro-vs-bro.html`, `void-warden.html`, `star-rider/`, `dweebs/` allow zoom and lack
  `viewport-fit=cover`; `autonomous-souls`, `stickshot/` lock zoom. Normalise across sub-games.
- **Touch:** `touch-action:manipulation` (kills double-tap-zoom delay), pointer+touch handlers,
  one explicit `min-width:44px`. OK.
- **Overflow:** `100vw` ×12 (classic scrollbar-overflow source when any vertical scrollbar paints;
  mitigated if body is `overflow:hidden` — verify per sub-game). `w-[360px]/w-[450px]/w-[500px]` are
  Tailwind utility *definitions* — only a problem where actually applied at small widths; star-rider
  panel is `min-width:280px;max-width:360px` (safe). 10–11px font declarations ×13 = mobile readability risk.
- **Alt/labels:** 13/17 inputs lack label/`aria-label` statically (volume/shake sliders, console input);
  SVG-only send button (`#send-btn`) has no accessible name. Same empty colour-swatch pattern as dweebs.
  RISK/FAIL for those controls. 7 canvases unnamed.
- **Contrast:** `--text #eef0ff` on `--bg #07070d` **17.7:1 PASS**; muted `--muted #9097b8` **7.0:1 PASS**.
- **Manifest:** Main app has **no manifest link/file** (only a nested `games/dweebs/manifest.webmanifest`
  copy for that sub-game). FAIL for the FamGame entry point.

## loop (`apps/loop/`, "Loop — Infinite Video Discovery")

- **Viewport:** `width=device-width, initial-scale=1, viewport-fit=cover`, zoom allowed, `100dvh` used. PASS (modern).
  No `theme-color`.
- **Touch:** No canvas/custom gesture code — native scroll/tap app (thumbnail grid). UNVERIFIED beyond that; nothing blocking.
- **Overflow:** Grid `repeat(auto-fill,minmax(245px,1fr))` (158px variant) reflows at any width;
  chip rail `overflow-x:auto` is intentional horizontal scroll. LOW risk. PASS/RISK.
- **Alt/labels:** Static best-in-set with winkit: both inputs labelled/aria'd, all 20 buttons named,
  10 `aria-label` occurrences. Thumbnails are created via `new Image()` in JS — runtime `alt` (ideally
  video title) unverifiable statically. PASS (static) / alt UNVERIFIED.
- **Contrast:** `--ink #f4f4f8` and `--ink2 #a7a7b8` on `--bg #0b0b0f`: **8.3:1 PASS** for ink2.
  Tertiary `--ink3 #6e6e82` = **3.9:1 — fails normal text**, passes large only. If ink3 is used for
  timestamps/meta at small sizes: FAIL; reserve for large/decorative text or lighten it.
- **Manifest:** None. FAIL (installability only).

## puckoff (`apps/puckoff/`, "puckOFF — Ultimate Arena Combat", CRA bundle)

- **Viewport:** `width=device-width,initial-scale=1`, zoom allowed; `theme-color` dark-scheme only
  (`media=(prefers-color-scheme: dark)` — light-scheme browser chrome gets none). PASS/RISK.
- **Touch:** Bundle has both `touchstart` (×4) and `pointerdown` (×5); no joystick implementation found
  by name. Control scheme (drag-orbit? virtual buttons?) UNVERIFIED — needs device playtest; arena
  fighters live or die on thumb controls.
- **Overflow:** No ≥360px fixed widths; `min-width:120px/80px` chips; one `100vw` ×3. LOW risk.
- **Alt/labels:** All UI is in `static/js/main.34875941.js`/WebGL: 0 static inputs/buttons/images.
  Accessible names for HUD buttons cannot be confirmed statically. UNVERIFIED. (201 PNGs are in-world
  sprites/textures — `alt` N/A inside canvas.)
- **Contrast:** `--primary-pink #ff006e` on `--bg-dark #0a0a0f` = **5.2:1 PASS** (even as text).
  Muted text `--text-muted:#fff6` (white @40% alpha) blends to ≈#6c6c6f = **3.8:1 — large-text only:
  FAIL for small muted labels/prices**. Raise alpha or size.
- **Manifest:** Valid JSON, icons exist (ico + logo192/512 PNG — installability sizes met), but identity
  is untouched boilerplate: `"name":"Create React App Sample"`, `"short_name":"React App"`,
  `theme_color/background_color #000/#fff` mismatched with the dark app. PARTIAL (cosmetic, 2-min fix for owner).

## stickshot-orig (`apps/stickshot-orig/`, "StickShot")

- **Viewport:** `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no` —
  **zoom blocked: FAIL**. No `theme-color`, no `viewport-fit=cover`.
- **Touch:** `touch-action:none` on the play surface (correct for drag-aim slingshot — page won't
  scroll mid-shot), pointer-driven. PASS for gameplay; ensure menus remain tappable (they are DOM buttons).
- **Overflow:** `body{overflow:hidden}`, single 720px breakpoint. LOW risk at phone widths (landscape
  prompting behaviour unverified — slingshot games usually want landscape).
- **Alt/labels:** All 9 static buttons have text. Canvas game surface has no `aria-label`/`role` —
  screen-reader users get nothing describing the game. RISK (genre-typical, still a gap).
- **Contrast:** No CSS colour vars / fg-bg pair extractable statically (dark body `#0d0f18`, JS-rendered
  foregrounds). UNVERIFIED — check HUD text in device pass.
- **Manifest:** None. FAIL (installability only).

## winkit (`apps/winkit/`, Next.js Pages export, "winkit")

- **Viewport:** `width=device-width, initial-scale=1`, zoom allowed, `theme-color #08090b`,
  `mobile-web-app-capable`, black-translucent status bar. PASS. (404 page carries the same viewport.)
- **Touch:** Most mature mobile shell in the set: `env(safe-area-inset-*)`, `dvh` units, explicit
  `min-height:44px` (×2) / `min-width:44px` targets, ≤1024px media query switches to a scrolling
  mobile layout (1100px JS/Tailwind mismatch already documented in-source). PASS-ish.
- **Overflow:** Desktop grid collapses under max-width:1024px with `body{overflow:auto}`. LOW risk.
- **Alt/labels:** Strongest static showing: 53 `aria-label` occurrences, 0 text-less buttons among 69
  static buttons, labels `for=` wired for most inputs. Remaining static flags are benign: hidden
  file inputs (triggered via labelled buttons, presumably) and `#rawToggle` checkbox relying on
  adjacent text — verify its `<label>` association in DOM. PASS (static).
- **Contrast:** `--text #f1f3f6` on `--bg #08090b` = **17.9:1 PASS**. Risk is density, not ratio:
  <12px font declarations ×21 — fine on desktop, strained on a 360px phone even in the mobile shell.
- **Manifest:** None (no link, no file in the export). FAIL (installability only).
  Note per repo rules: daemon source of truth is `server/winkit/` — any manifest fix belongs with the
  winkit owner/export rebuild, not a hand-edit of the Pages export.

## world (`apps/world/`, "Infinite Worlds — A Procedural Universe to Explore")

- **Viewport:** `width=device-width, initial-scale=1.0`, zoom allowed, `theme-color #0a0b0e`. PASS.
  No `viewport-fit=cover`/safe-area usage found.
- **Touch:** `touch-action:none` + touch handlers + resize listener (fullscreen explore canvas). PASS for
  the canvas interaction model; HUD button sizes unverifiable statically (0 static buttons).
- **Overflow:** Fullscreen-canvas app, `100vh` (not `dvh`) ×3 — on mobile browsers with collapsing URL
  bars this can letterbox/jump on scroll; `100dvh` would be steadier. LOW/RISK.
- **Alt/labels:** 0 static inputs/buttons/images (single-file inline app). Mitigation exists and is real:
  `world-enhance.js` injects 5 `aria-label`s + 1 `role` at runtime (muse/world a11y layer), and a
  service worker ships (`sw.js`). Canvas/explore surface itself still has no statically verifiable
  accessible name/description. PARTIAL.
- **Contrast:** Tailwind black/white theme; no failing fg/bg pair found. 10–11px text ×2 (minor).
  PASS/UNVERIFIED for canvas-rendered text.
- **Manifest:** Present + linked, `display:standalone`, relative `start_url`/`scope`, description set.
  Same installability caveat as dweebs: single SVG icon (`icon.svg`, `sizes:any`) — add 192/512 PNGs
  for Chrome install criteria. PARTIAL.

## Cross-cutting recommendations (for partition owners — not fixed here)

Priority order, cheapest first. Owners per `COORDINATION-VNEXT.md` partitions.

1. **P1 — Unblock zoom** in `drive`, `stickshot-orig`, `gamewithfam`: drop `maximum-scale=1.0,
   user-scalable=no` (keep `touch-action` tricks — they already prevent scroll/zoom-delay issues
   without locking scale). Affects low-vision users on every menu/screen, not just gameplay.
2. **P1 — Name the empty buttons**: colour swatches in `dweebs-orig`/`gamewithfam`
   (`data-v=yellow|pink|blue…`) and drive's ◀▶▲▼ pad need `aria-label`s. Minutes of work, concrete WCAG 4.1.2 fail today.
3. **P1 — Hub touch targets**: raise hub `h-8 w-8` (32px) Play/Open/Reload/Close to 44px on coarse
   pointers (`media (pointer:coarse)` or `h-11`).
4. **P2 — Muted-text contrast**: `loop --ink3` (3.9:1), `puckoff --text-muted` (3.8:1), and any
   slate-500 small text in hub/curaitor — lighten one step or restrict to large text.
5. **P2 — Manifests**: add missing manifests (`curaitor`, `drive`, `gamewithfam` main, `loop`,
   `stickshot-orig`, `winkit` export); fix `puckoff` boilerplate name/theme; add 192/512 PNG icons to
   `dweebs-orig` + `world` (SVG-only won't reliably install); switch dweebs icon src to relative `./favicon.svg`.
6. **P2 — Canvas accessible names**: `drive`, `puckoff`, `stickshot-orig`, `dweebs-orig`,
   `gamewithfam` sub-games, `world` surfaces expose no `aria-label`/`role` statically — add a
   one-line label per canvas (e.g. `role="img" aria-label="StickShot game — drag to aim"`).
7. **P3 — Small text on phones**: `gamewithfam` (×13 <12px) and `winkit` (×21) — audit smallest
   sizes in the mobile layout; 11px metadata is common but hostile at 360px.
8. **P3 — Device pass still required**: every UNVERIFIED above (curaitor/winkit runtime alt+labels,
   puckoff touch scheme, hub wheel at 360px, stickshot landscape prompt). This audit had no browser;
   a 30-minute DevTools pass at 360×740 + one real phone covers all of it.

## Verification (reproduce this audit)

```bash
git -C /tmp/wonder-qa-mobile status            # wonder/qa-mobile, clean at start
ls apps/                                       # 9 apps listed in scope
# per app: grep viewport/theme-color/manifest in apps/<slug>/index.html;
# parse apps/*/manifest.* JSON + icon existence;
# static counts of <img>/<input>/<label>/<button>, touch-action, fixed widths, breakpoints;
# WCAG relative-luminance ratios computed in python3 for extracted fg/bg pairs (values cited inline)
python3 -c "import re;print(re.search(r'name=.viewport.[^>]*', open('index.html').read()).group(0))"
```
