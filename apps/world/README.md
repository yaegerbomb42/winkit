# Infinite Worlds — `apps/world/`

Live: https://yaegerbomb42.github.io/apps/world/

Every visitor receives a unique, explorable, procedurally generated 3D world
with its own geology, climate, ecosystems and ruins. Pure static pod: no
build step, no server dependency for the core experience.

## Controls

| Input | Action |
|---|---|
| Click canvas | Capture mouse (pointer lock) to look around |
| Mouse | Look |
| `W` `A` `S` `D` | Move |
| `Shift` | Sprint |
| `Space` | Jump |
| `G` | Toggle interface (HUD) |
| `M` | Toggle ambient sound |
| Touch | On-screen controls appear automatically on touch devices |

HUD buttons: **New World** (generate a fresh world), **Settings**, **Sound
on/off**, seed display (click to copy/share — `?seed=` style share links are
handled in-app), screenshot/share actions in the settings/profile area.

Settings panel: Quality (low/medium/high + adaptive quality), mouse
sensitivity, "Time flows" (day cycle progression), ambient sound + volume,
enter a custom seed (max 40 chars), world history.

## Features

- Seeded procedural generation: terrain/geology, climate bands, biomes
  (tropical rainforest, volcanic ash fields, giant fungal forest, alpine,
  desert, wetlands, crystal hollows, petrified forest, …), ecosystems,
  weather (mist, overcast, precipitation particles), sky/day cycle, ruins.
- Streaming world generation around the player; adaptive quality scales
  rendering load from measured FPS.
- Ambient procedural sound, mutable (`M`), volume in Settings.
- Persistence: current world + history in `localStorage`
  (`infinite-worlds:v1:current`, `infinite-worlds:v1:history`).
- PWA: `manifest.webmanifest` + `sw.js` (cache-first app shell, versioned
  cache `infinite-worlds-v1`; bump the version in `sw.js` to invalidate).
  Registration is guarded — if it fails, the pod runs exactly as before.
- Accessibility layer (`world-enhance.js`, additive, never touches bundle
  internals): `prefers-reduced-motion` kills CSS transitions/animations,
  `:focus-visible` outlines, aria labels added to controls that lack an
  accessible name, canvas labelled with control summary, screen-reader-only
  controls text.

## Architecture map (read this before editing `index.html`)

`index.html` is **836 KB, 4,414 lines, and almost all of it is a minified
production bundle**. There is no source project in this repo. Structure:

| Region | Approx. lines | What it is |
|---|---|---|
| `<!-- YAEGER_API_BRIDGE -->` script | 4–263 (~15.7 KB) | Injected bridge (see below). Hand-readable. **Do not edit casually** — shared pattern across pods. |
| `<meta>`/`<title>`/manifest links | ~264–270 | Charset, viewport, description, theme-color, PWA manifest/icon. |
| `<script type="module">` bundle | ~271–4408 (~793 KB) | Minified React + Three.js app (Tailwind classes inline). ~1,000 minified functions. This is the entire game: world generation (seed/biome/climate), Three.js renderer + streamer, player controller (pointer lock, WASD, touch), HUD/settings React components, ambient audio. **Treat as a binary artifact** — patch only via the additive layer or by re-exporting from source. |
| `<style>` | ~4409+ (~26 KB) | Compiled Tailwind CSS. |
| `<div id="root">` + `world-enhance.js` | end of body | React mount point; additive a11y/perf/SW-registration script. |

Key bundle internals (minified names change per export; search by string):
engine class holds `renderer/scene/camera`, `quality` (`low|medium|high`,
default `high`), `autoQuality` with `fpsSamples` (adaptive scaling),
`weatherType/weatherIntensity`, `biomeLabel`, chunk `streamer`, player
`controller`. Generation phases surface in UI as e.g. "ESTABLISHING
CLIMATE", "AWAKENING ECOSYSTEM". Keyboard: `KeyW/A/S/D`, `KeyG`, `KeyM`,
Shift sprint, Space jump (search `"KeyW"`).

### YAEGER_API_BRIDGE

The bridge script rewrites legacy/external API URLs (old domains, localhost,
AI-provider endpoints) to the VPS gateway
(`https://147-224-158-118.sslip.io/api`) and provides an offline
`localStorage` fallback when the VPS is unreachable, so the pod degrades
gracefully. It sets `window.YAEGER_API`. The world itself generates locally;
the bridge only matters for any network features. Keep it intact and first
in `<head>`.

## Performance notes

- Single-file payload: 836 KB HTML (793 KB JS bundle + 26 KB CSS + 16 KB
  bridge), no other network assets — one request, then generation is local.
  Gzip/brotli on GitHub Pages cuts transfer substantially.
- Init path: parse bundle → React mount → seed/profile → climate/ecosystem
  generation → first frame. Generation is the long pole; the loading UI
  ("A new world is forming") covers it.
- Runtime budget already in-bundle: adaptive quality (FPS-sampled),
  chunk streaming around the player, capped pixel ratio per quality tier.
  `world-enhance.js` logs `longtask` entries >200 ms to `console.debug`
  for generation-budget visibility; it does not alter scheduling.
- Known cost: bundle parse on low-end mobile. Mitigation if source is
  recovered: code-split Three.js, defer generation phases across frames.

## Develop / verify

```bash
cd apps/world
python3 -m http.server 8931   # then open http://127.0.0.1:8931/
node --check world-enhance.js && node --check sw.js
```

`index.html` loads the shared WonderMP library from `/assets/wonder-mp.js`.
To exercise multiplayer locally, serve the repo root instead
(`python3 -m http.server` from the worktree root) and open
`http://127.0.0.1:8000/apps/world/`; serving only `apps/world/` makes that
request 404, which the code handles by staying solo.

Inline-script syntax check (bridge + bundle) without a browser:

```bash
python3 - <<'EOF'
import re
s = open('index.html').read()
scripts = re.findall(r'<script([^>]*)>(.*?)</script>', s, re.S)
open('/tmp/world-bridge.js','w').write(scripts[0][1])
open('/tmp/world-bundle.mjs','w').write(max(scripts, key=lambda x: len(x[1]))[1])
EOF
node --check /tmp/world-bridge.js && node --check /tmp/world-bundle.mjs
```

## Modular plus layer (`js/`, `css/world-plus.css`)

Additive classic scripts loaded after `world-enhance.js` (no build step, no
dependencies). They never edit the inline bundle; they build their own DOM
(`#iw-ui`, `#iw-panel`, `#iw-welcome`, `#iw-presence`, `#iw-toasts`).

| File | Role |
|---|---|
| `js/util.js` | `window.IW` helpers: DOM, storage, escape, toasts, icons, engine discovery (the bundle keeps its engine in a React ref; util walks the fiber tree to find it) |
| `js/settings.js` | settings panel bindings |
| `js/journal.js` | world journal |
| `js/multiplayer.js` | presence + together play over `/assets/wonder-mp.js`; chat (Together panel) and emotes (keys `1`–`3`: wave/sit/jump) relayed as toasts |
| `js/photo.js` | photo mode |
| `js/gamepad.js` | gamepad input |
| `js/boot.js` | builds the UI shell (panel/welcome/toasts) and boots the rest |

Syntax check: `for f in apps/world/js/*.js; do node --check "$f"; done`.

### Smoke test

`apps/world/smoke/smoke.mjs` (zero dependencies) is the repeatable end-to-end
check. Run it from the repo root:

```bash
node apps/world/smoke/smoke.mjs           # syntax + dump-dom + interactive UI
node apps/world/smoke/smoke.mjs --dump    # skip the interactive (WebGL) phase
```

It serves the repo root on an ephemeral port (so `/assets/wonder-mp.js`
resolves like in production) and drives headless Chrome:

1. `node --check` on every `js/*.js` plus the inline bridge and bundle
   extracted from `index.html`.
2. Two `--dump-dom` passes (3 s / 8 s virtual time) asserting the plus-layer
   shell (`#iw-ui`, `#iw-panel`, `#iw-welcome`, `#iw-presence`, `#iw-toasts`,
   `#iw-dock`), the dock toolbar/`aria-label`, the polite toast live region,
   the labelled hidden panel, its tablist and panes, and no uncaught errors
   on stderr.
3. When Node has a global `WebSocket` (Node 22+), a DevTools-protocol pass
   that exercises the real UI: welcome card, journal/together/menu tabs,
   live settings (FOV, invert look, quality, adaptive), photo mode,
   toasts, ping, journal badge and an empty room-code join. It also fails
   on any uncaught exception.

Chrome is discovered from `$CHROME`, the macOS install path or `PATH`; if no
Chrome is available the browser phases are skipped and the syntax checks
still run. The interactive phase uses SwiftShader for WebGL, so no GPU is
needed; use `--dump` on machines where software WebGL is unavailable.

## Remaining todos

- Recover/locate the original source project and re-export instead of
  patching the bundle (est. unknown; bundle-only until then).
- Reduced-motion: also damp in-world camera/weather motion — needs bundle
  cooperation (`window.__IW_REDUCED_MOTION__` is exposed for that).
- Contrast: HUD hint text uses low-opacity cream (`#efe9dd`/35–60%) over
  bright biomes; raising opacity needs a bundle edit or a backdrop rule —
  test visually before shipping either.
- Real-device pass: pointer-lock exit/re-entry, touch controls, iOS Safari
  PWA install + WebGL context limits.
