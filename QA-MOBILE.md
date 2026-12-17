# QA-MOBILE — mobile viewport / touch / overflow / alt+labels / contrast / manifest

| Field | Value |
|---|---|
| Date / branch | 2026-12-16, `wonder/qa-mobile` (Muse QA worker) |
| Scope | Report-only for `apps/*/` and `server/` — **no app or server files edited**. Only hub `<head>` meta in root `index.html` fixed (see §Hub; landed in `591b564`, verified unchanged by this pass). |
| Apps audited | Hub + `curaitor`, `drive`, `dweebs-orig`, `gamewithfam` (+6 sub-games rendered), `loop`, `puckoff`, `stickshot-orig`, `winkit`, `world` |
| Method | **Rendered audit** in headless Chromium 153 (CDP, `/home/hatch/.cache/ms-playwright/chromium-1243`) at 390×844, deviceScaleFactor 2, mobile + touch emulation (`maxTouchPoints=5`), 8s settle per page, served by `python3 -m http.server` on 127.0.0.1. Per page: `scrollWidth−clientWidth`, elements past the right edge, visible interactive-element sizes, accessible names / input labelling, and WCAG contrast computed from computed styles (alpha-composited solid backgrounds; gradient/image backgrounds skipped and counted). Manifest/meta facts are from the served `index.html` heads (same in DOM). This supersedes the static-only first pass in `591b564`, which had no browser; `STATIC` below marks source-only findings the render could not reach (in-game menus behind play). |
| Limitations | Single portrait viewport (390px); landscape-only flows (dweebs manifest is landscape) not exercised. Canvas-drawn text/controls are not contrast/label-checked. Leaf-text sampling capped at 600/page. Sandbox egress is proxied/blocked for some externals: puckoff's HDR fetch and loop's video API failed here (noted per app — retest on a real network before calling them dead). |

Standards used: WCAG 2.2 AA — 1.4.3 contrast ≥4.5:1 normal text (≥3:1 large), 2.5.8 target
≥24px (AA minimum; 44px platform guideline as the "good" bar), zoom must not be disabled,
PWA installability (manifest + 192/512px PNG icons).

## Summary (rendered @390px unless marked STATIC)

| App | Viewport (zoom) | Touch targets | Overflow @390 | Alt / labels | Contrast fails (checked / skipped) | Manifest |
|---|---|---|---|---|---|---|
| **Hub** | PASS — zoom allowed | RISK — 18× 32×32px Play/Open buttons (≥24, <44) | PASS — 0px doc overflow; 1 decorative SVG past edge, clipped | PASS — 30 aria-labels, 0 unnamed buttons/links | 0/10 (0 skipped) | **None** — meta fixed¹ |
| curaitor | PASS — zoom allowed | **BLOCKED — entry renders 404** (see below); its link is 17px high | n/a (404 screen) | n/a (404 screen) | 1/3 on the 404 screen | **None** |
| drive | **FAIL — zoom blocked** | RISK — input 39px, START 40px, NEW WORLD 42px; touch pads large but overlap status text | PASS — 0px (`overflow:hidden`) | RISK — seed input unlabelled, 0 aria-labels | 0/11 (14 skipped over 3D) | **None** |
| dweebs-orig | PASS — zoom allowed | PASS (hub) — 9 buttons, min 45px | PASS — 0px | PASS (hub rendered); STATIC fail — in-game colour swatches unnamed | 4/29 — 10–11px card eyebrows 2.4–3.1:1 | PARTIAL — SVG-only, absolute `/favicon.svg` STATIC |
| gamewithfam | **FAIL — zoom blocked** (main) | RISK — PLAY NOW 32px ×6+, min 32px | PASS — 0px doc; 1 decorative blob offscreen-right | RISK — 0 aria-labels/labels on landing (buttons text-named) | 4/79 (86 skipped gradients); 37 texts <12px | **None** on main |
| loop | PASS — zoom allowed, `viewport-fit=cover` | RISK — nav/chips 30–33px | PASS — 0px; chip row is an intentional scroll rail (STATIC CSS) | PASS — input labelled, 0 unnamed | 3/20 — buttons 3.59:1, footer 3.94:1 | **None** |
| puckoff | PASS — zoom allowed | **BLOCKED in sandbox — crash screen** (external HDR fetch failed); crash buttons ≥82px | PASS — 0px | n/a in crash state; game UNVERIFIED | 1/5 on crash screen (error text 2.29:1) | PARTIAL — boilerplate identity, PNG sizes OK STATIC |
| stickshot-orig | **FAIL — zoom blocked** | PASS — 7 buttons, min 48px | PASS — 0px | PARTIAL — buttons text-named, 0 aria; canvas unnamed STATIC | 1/20 — 10.4px kicker 3.19:1 | **None** |
| winkit | PASS — zoom allowed | **FAIL vs 44px — 18 targets <44 both dims; min height 14px, Retry 20px** | PASS — 0px | RISK — 27 aria-labels, 0 unnamed buttons, but 2 `<select>` unlabelled | 1/4 (9 skipped); sparse solid-bg sample | **None** |
| world | PASS — zoom allowed | RISK — seed-copy button 15px high; NEW WORLD/SETTINGS/SOUND 30px | PASS — 0px | PASS-ish — 8 aria-labels, 0 unnamed | 1/13 — seed button 3.64:1 @10px | PARTIAL — SVG-only STATIC |

¹ Hub meta (`theme-color`, `description`, `color-scheme`) landed in `591b564`. No hub manifest
was created — that is a new file + coordinator-owned hub work, reported in §Hub.

**Blockers found only by rendering** (static pass missed all three): curaitor entry = 404 page;
void-warden fixed 960px stage (below); puckoff entry = crash screen when its HDR CDN is
unreachable. Sub-game detail is in §gamewithfam.

## Hub (`index.html`)

- **Viewport:** `width=device-width, initial-scale=1.0`, zoom allowed; after fix also
  `theme-color #06080d` (= body `bg-[#06080d]`), `description`, `color-scheme: dark`. No
  `viewport-fit=cover`/safe-area use found — wheel UI is centred, risk low.
- **Touch:** 37 visible interactives; the 18 Play/Open icon buttons are **32×32px** (`h-8 w-8`).
  Passes WCAG 2.5.8 (24px), misses the 44px guideline on the primary actions. RISK.
- **Overflow:** 0px document overflow at 390px (screenshot-checked: wheel + list reflow cleanly).
  One decorative spinning SVG circle extends past the right edge, clipped by `body{overflow-x:hidden}`.
- **Alt/labels:** PASS rendered — 30 `aria-label`s, every button/link has an accessible name
  (`Play DRIVE`, `Open DRIVE`, …), no inputs/images.
- **Contrast:** 0 fails in 10 solid-bg leaf texts checked. Wheel-slice labels sit on gradients
  (skipped by the checker) — eyeball-only risk remaining.
- **Manifest/meta:** meta fixed (above). Still missing, for the hub owner: no `<link>` to the
  existing root `favicon.svg`/`apple-touch-icon.png`, and no root `manifest.webmanifest` if the
  hub should be installable.

### Hub fix applied (meta only, in `591b564`, verified present)

```html
<meta name="theme-color" content="#06080d" />
<meta name="description" content="YAEGER // STUDIO — a single-page arena of 9 playable pods: browser games and agents." />
<meta name="color-scheme" content="dark" />
```

## curaitor (`apps/curaitor/`, "Pulse") — BLOCKER

- **Rendered entry is the app's 404 screen**: at `/apps/curaitor/` the React router (default
  basename `/`, catch-all route) renders "404 / Oops! Page not found / Return to Home" and its
  home link is `href="/"` — i.e. it exits the app to the site root. Whatever the hub links to
  (`./apps/curaitor/`), a phone user lands on a dead end. Fix is the app owner's
  (Grok loop/world/curaitor partition): set the router basename / relative routes for subpath
  serving, and make the 404 home link relative.
- Metrics below are of that 404 screen only; the real feed is **UNVERIFIED** until routing works.
- **Viewport:** `width=device-width, initial-scale=1.0`, zoom allowed, description present, no `theme-color`.
- **Touch:** the sole link is 113×**17px**. **Contrast:** 1 fail — "Oops!" muted
  `rgb(117,124,138)` on dark = **3.76:1** at 20px. **Manifest:** none.

## drive (`apps/drive/`, Vite/Three racer)

- **Viewport:** `maximum-scale=1.0, user-scalable=no` — **zoom blocked: FAIL**. No `theme-color`, no description.
- **Touch:** screenshot shows the coarse-pointer pads (◀ ▶ ▼ ▲ large circles) — good — but the
  left pad cluster overlaps the "READY — FOOTHILLS" status text, and the DOM controls measure
  below 44px: seed input 39px, START DRIVING 40px, NEW WORLD 42px. RISK.
- **Overflow:** 0px (`overflow:hidden`); menu reflows at 390px (screenshot).
- **Alt/labels:** seed `<input>` has no label/aria/title (only control, FAIL); pads are glyph-only
  (STATIC: no accessible name); both canvases unnamed.
- **Contrast:** 0/11 checked (14 texts over the 3D scene skipped). **Manifest:** none.

## dweebs-orig (`apps/dweebs-orig/`, "DWEEBS — Knockout Brawl")

- **Viewport:** zoom allowed, `theme-color #1f2342`, description present. PASS.
- **Touch:** rendered hub is the best in the set: 9 visible buttons, min height **45px**.
  In-game move/attack affordances are canvas/pointer-driven (STATIC) — device playtest still advised.
- **Overflow:** 0px at 390px portrait (hub). Manifest declares `orientation: landscape` —
  landscape gameplay unverified.
- **Alt/labels:** hub rendered PASS (12 aria-labels, 6 `<label>`s, 0 unnamed). STATIC fail remains
  in the in-game menus: empty colour-swatch buttons (`<button data-v="yellow" style="--s:#ffd23f">` …)
  have no accessible name, and `#app-name`/`#app-code` lack associated labels.
- **Contrast:** 4/29 fails, all on hub cards — 11px cream eyebrows on saturated card colours
  (**2.39–3.08:1**) and ENTER LAB white @18px = 3.2:1. 5 leaf texts <12px.
- **Manifest:** present/linked, `display:standalone`, but single SVG icon with absolute
  `src:"/favicon.svg"` (STATIC; the nested copy under `gamewithfam/games/dweebs/` correctly uses
  `./favicon.svg`) — no 192/512px PNGs for Chrome installability.

## gamewithfam (`apps/gamewithfam/`, "FamGame" + sub-games)

Main page rendered:

- **Viewport:** zoom blocked (`maximum-scale=1.0, user-scalable=no`) **FAIL**, but
  `viewport-fit=cover` + `theme-color #0a0518` present. Sub-games are inconsistent (below).
- **Touch:** 20 interactives, min 32px — PLAY NOW buttons 32px high, PUBLIC/PRIVATE EVENT 39px,
  HOST SIGN IN 41px. ≥24px AA pass, <44 guideline risk.
- **Overflow:** 0px document overflow; one decorative fixed blob sits offscreen-right (clipped).
- **Alt/labels:** landing buttons are text-named (0 unnamed) but the page has **0 aria-labels and
  0 `<label>`s** — fine until a form/icon button appears; STATIC scan found unlabelled
  sliders/inputs and an SVG-only send button in sub-flows.
- **Contrast:** 4/79 fails (86 gradient texts skipped): PUBLIC EVENT **2.43:1** @10px, and
  white@40% texts (HOST SIGN IN, tagline) **3.8:1**. **37 leaf texts <12px** — the densest small
  text in the set.
- **Manifest:** none on the main app (only the nested dweebs copy has one).

Sub-games rendered @390px (each also lacks `theme-color`/description/manifest unless noted):

| Sub-game | Viewport | Touch / labels | Overflow | Contrast |
|---|---|---|---|---|
| `arcane-matrix.html` | PASS zoom | 1 button 94px; canvas unnamed, 0 aria | 0px | 0/17 |
| `autonomous-souls.html` | **FAIL zoom blocked** | 3 inputs 28px, placeholder-only labels (YOUR NAME / ROOM CODE / orders); 1 icon button 20×36px with **no accessible name** | 0px | 0/4 |
| `bro-vs-bro.html` | PASS zoom | CALLSIGN input placeholder-only, unlabelled; button 60px | 0px | 0/2 |
| `stairway-shootout.html` | **FAIL `user-scalable=no`** | 1 button 62px; status badge clipped off the right edge (right≈477 > 390, hidden by `overflow:hidden`) | clipped content | 4/21 — tagline 2.46:1 @11px on light card; 12 texts <12px |
| `star-rider/` | PASS zoom | seed-mode buttons **24px** high (= AA floor), SIGN IN 28px; 7 `<label>`s, 0 unlabelled inputs | 0px | 0/26 |
| `void-warden.html` | PASS zoom | range inputs **16px** high, unlabelled ×2; buttons 36px | **BLOCKER — fixed 960×600 `#gameContainer`, no media query/scale: canvas right edge = 962px @390, PAUSE/RECORDS HUD offscreen** | 1/21 (UNLOCKING DATABASE 4.19:1 @12.8px, marginal) |

## loop (`apps/loop/`, "Loop — Infinite Video Discovery")

- **Viewport:** `width=device-width, initial-scale=1, viewport-fit=cover`, zoom allowed. PASS. No `theme-color`.
- **Touch:** 18 interactives, min 30px (nav tabs + category chips 30–33px high). ≥24 pass, <44 risk.
- **Overflow:** 0px document overflow. The 6 "offscreen" chips belong to `.chips{overflow-x:auto}`
  (STATIC CSS) — an intentional, scrollable rail, not page overflow. In this sandbox the video API
  was unreachable, so the rendered state was the error screen ("Couldn't load videos…" + Retry) —
  which itself is labelled and usable; retest feed layout on a real network.
- **Alt/labels:** PASS rendered — search input labelled, 0 unnamed buttons, 5 aria-labels.
  JS-created thumbnail `alt` unverified (feed didn't load here).
- **Contrast:** 3/20 fails — Search/Retry white text **3.59:1** @14px, footer `--ink3` **3.94:1**
  @12.5px (matches STATIC pair). **Manifest:** none.

## puckoff (`apps/puckoff/`, CRA bundle) — entry BLOCKED in sandbox

- **Rendered entry is the crash boundary**: "⚠️ GAME CRASHED … Could not load
  `dikhololo_night_1k.hdr`: Failed to fetch". The bundle loads HDRI presets from
  `https://raw.githack.com/pmndrs/drei-assets/…/hdri/` (STATIC, bundle string) — a third-party
  CDN; sandboxed/blocked egress (and any offline phone) gets a dead game instead of a fallback
  sky. Gameplay/touch on mobile is therefore **UNVERIFIED** here; retest on a real network.
  Owner should vendor one HDR locally or fall back to a gradient sky on load error.
- Crash screen itself: Reload/Clear-data buttons ≥82px PASS; its error-location text is
  **2.29:1** @12px (1/5 checked). **Viewport:** zoom allowed, `width=device-width,initial-scale=1`;
  STATIC: `theme-color` meta is dark-scheme-only.
- **Manifest (STATIC):** icons include 192/512 PNGs (installability sizes met) but identity is
  untouched boilerplate — `"name":"Create React App Sample"`, `"short_name":"React App"`,
  `theme_color #000000` / `background_color #ffffff` against the dark app. 2-minute owner fix.

## stickshot-orig (`apps/stickshot-orig/`, "StickShot")

- **Viewport:** `maximum-scale=1.0, user-scalable=no` — **zoom blocked: FAIL**. No theme/description.
- **Touch:** PASS rendered — 7 menu buttons, min **48px**; `#touch-bar` exists in the DOM and the
  canvas surface is `touch-action:none` (STATIC) so drag-aim won't scroll the page.
- **Overflow:** 0px. **Alt/labels:** buttons text-named, 0 unnamed; 0 aria-labels; canvas has no
  accessible name (STATIC).
- **Contrast:** 1/20 — the 10.4px "64 OPERATIONS · FRACTURE PROTOCOL" kicker in `#666` = **3.19:1**.
- **Manifest:** none.

## winkit (`apps/winkit/`, Next.js Pages export)

- **Viewport:** zoom allowed, `theme-color #08090b`, description present. PASS.
- **Touch:** weakest rendered targets in the set despite the polished mobile shell (safe-area +
  `dvh` STATIC): 55 interactives, **18 smaller than 44px in both dims**, min height **14px**
  ("Auto · budget"), Retry 20px, Simple/Full segmented + FILES/MD/JSON + icon buttons 24–25px,
  model selector 28px. Several are below even the 24px WCAG 2.5.8 floor. Bump toolbar/segmented
  controls to ≥44px tall on coarse pointers (they already have a ≤1024px mobile layout to hang it on).
- **Overflow:** 0px at 390px; mobile shell otherwise renders cleanly, daemon-unconnected state included.
- **Alt/labels:** strong naming (27 aria-labels rendered, 0 unnamed buttons) but **2 `<select>`s
  have no label/aria-label/title**. **Contrast:** only 4 solid-bg leaf texts on the landing state
  (9 skipped over images/gradients); 1 fail — inactive "Simple view" white@38% @11px = **3.49:1**.
  Landing-state sample is thin; audit logged-in/settings states too.
- **Manifest:** none in the export. Per repo rules any fix belongs to `server/winkit/` source +
  export rebuild (winkit owner), not a hand-edit here.

## world (`apps/world/`, "Infinite Worlds")

- **Viewport:** zoom allowed, `theme-color #0a0b0e`, description present. PASS.
- **Touch:** 8 interactives; the mono "SEED …" copy button is **156×15px** (10px text), and
  NEW WORLD / SETTINGS / SOUND OFF pills are 30px high. <44 guideline risk throughout the HUD.
- **Overflow:** 0px (the 900×380 minimap canvas stays inside the layout). `touch-action:none` on
  the explore surface (STATIC) is correct for drag-look.
- **Alt/labels:** PASS-ish rendered — 8 aria-labels (`Copy world seed`, `Settings`, …), 0 unnamed
  buttons, 0 inputs. Canvas explore surface still has no accessible name/description (STATIC).
- **Contrast:** 1/13 — the seed button itself: white@45% @10px = **3.64:1**. 10 leaf texts <12px.
- **Manifest:** present/linked (STATIC: relative `start_url`/`scope`, `display:standalone`) but a
  single `sizes:"any"` SVG icon — add 192/512 PNGs. (`sw.js` ships; not re-tested here.)

## Cross-cutting recommendations (for partition owners — not fixed here)

Priority order, cheapest first. Owners per `COORDINATION-VNEXT.md` partitions.

1. **P0 — curaitor routing**: router basename/relative links so `/apps/curaitor/` renders the app,
   not its 404 (Grok loop/world/curaitor partition).
2. **P0 — void-warden scale-to-fit**: `width:min(960px,100vw)` + canvas/container aspect scaling and
   a coarse-pointer media query; today the game is clipped to the left ~40% on phones
   (gamewithfam partition).
3. **P0 — puckoff HDR dependency**: vendor the night HDRI locally or degrade to a gradient sky —
   a CDN hiccup currently hard-crashes the whole app (puckoff partition).
4. **P1 — Unblock zoom**: drop `maximum-scale`/`user-scalable=no` in drive, stickshot-orig,
   gamewithfam main, autonomous-souls, stairway-shootout. `touch-action` already prevents the
   scroll/zoom interference games care about.
5. **P1 — Touch targets <44px**: hub Play/Open (32px), winkit toolbar (14–28px, worst),
   loop tabs/chips (30–33px), world HUD (15–30px), gamewithfam PLAY NOW (32px), drive menu
   controls (39–42px), star-rider seed modes (24px), void-warden buttons (36px). One coarse-pointer
   rule (`@media (pointer:coarse){ … min-height:44px }`) per app fixes most.
6. **P1 — Name the unlabelled controls**: placeholder-only inputs (autonomous-souls ×3,
   bro-vs-bro CALLSIGN, drive seed), winkit `<select>`s ×2, void-warden range inputs ×2,
   autonomous-souls icon button, drive ◀▶▲▼ glyphs, and the STATIC in-game colour swatches in
   dweebs/gamewithfam. `aria-label` suffices where no visible label exists.
7. **P2 — Contrast (rendered fails)**: dweebs card eyebrows (2.4–3.1:1), gamewithfam PUBLIC EVENT
   (2.43:1) + white@40% small text (3.8:1), loop ink3/buttons (3.6–3.9:1), stickshot kicker
   (3.19:1), world seed (3.64:1), curaitor 404 muted (3.76:1), stairway tagline (2.46:1).
   Lighten one step or bump size/weight.
8. **P2 — Manifests**: add for hub, curaitor, drive, gamewithfam main, loop, stickshot-orig,
   winkit (source-side); fix puckoff boilerplate name/theme; add 192/512 PNGs to dweebs + world;
   make dweebs-orig's icon src relative (`./favicon.svg`).
9. **P3 — Small text**: gamewithfam landing (37 leaf texts <12px), world (10), winkit (density) —
   raise the floor to ~12px on mobile layouts.
10. **P3 — Canvas names + landscape pass**: one-line `role="img" aria-label` per game canvas
    (drive, puckoff, stickshot, dweebs, gwf sub-games, world), and a real landscape-phone pass
    for dweebs/stickshot/void-warden once they reflow.

## Verification (reproduce this audit)

```bash
git -C /tmp/wonder-qa-mobile status            # wonder/qa-mobile; apps/* and server/ untouched
git -C /tmp/wonder-qa-mobile show --stat HEAD~1   # 591b564: QA-MOBILE.md v1 + hub meta only
python3 -m http.server 8911 --bind 127.0.0.1 &   # serve repo root (in the worktree)
# Chromium (playwright cache build) via CDP: Emulation 390x844/dsf2 + touch, navigate each entry,
# wait 8s, Runtime.evaluate collector for: scrollWidth-clientWidth, offscreen-right elements,
# interactive rects <44/<24, accessible names, aria-label/label counts,
# alpha-composited contrast of leaf texts (gradient/image bgs skipped+counted).
# Entries: /index.html, /apps/{curaitor,drive,dweebs-orig,gamewithfam,loop,puckoff,
# stickshot-orig,winkit,world}/, /apps/gamewithfam/games/{arcane-matrix,autonomous-souls,
# bro-vs-bro,stairway-shootout,void-warden}.html, /apps/gamewithfam/games/star-rider/
curl -s http://127.0.0.1:8911/index.html | grep -o 'theme-color[^>]*'   # hub meta fix present
```
