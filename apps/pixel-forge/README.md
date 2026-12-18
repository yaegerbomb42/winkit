# Pixel Forge

A zero-dependency pixel art & sprite animation studio for the browser. Draw on
8×8, 16×16 or 32×32 canvases, animate multi-frame sprites with onion skinning,
export crisp PNGs and spritesheets, and share a whole sprite as a URL hash —
no uploads, no build step, no dependencies (browser APIs only).

Open it from the hub at `/apps/pixel-forge/`, or serve the repo root statically
(e.g. `python3 -m http.server`) and visit
`http://127.0.0.1:8000/apps/pixel-forge/`.

## Features

- **Canvas sizes** 8×8, 16×16, 32×32. Resizing crops/pads every frame and keeps
  the overlapping pixels.
- **Tools**: pencil, eraser, fill bucket (iterative 4-way flood fill), line
  (Bresenham, with live preview), eyedropper. Pointer events cover mouse,
  touch and pen, and fast strokes are interpolated between samples.
- **Mirror drawing**: horizontal, vertical, or both axes — cycles with the
  Mirror button or `M`.
- **Undo/redo**: per-document history (100 steps). One stroke = one step;
  frame add/duplicate/delete/reorder, clear, resize and imports are also
  undoable. A new edit clears the redo stack.
- **Animation**: multi-frame timeline with thumbnails — add, duplicate, delete
  and reorder frames. Onion skinning shows the previous frame translucent.
  Playback preview at 1–24 FPS.
- **Palettes**: PICO-8, Game Boy, Endesga-32 style, Grayscale and Sweetie-16,
  plus a custom color picker, a transparent swatch, and recent colors.
- **Zoom & grid**: zoomable crisp view (smoothing off, pixelated rendering),
  a grid toggle, a Fit button, and a checkerboard behind transparency.
- **Autosave**: the document autosaves to `localStorage`. UI preferences
  (zoom, grid, onion skin, last palette, FPS, mirror, recent colors) sync via
  WonderID settings when signed in (`pixel-forge` app) and always mirror
  locally, so the studio works fully offline.
- **First export** earns the WonderID achievement `first-export` (offline-safe).

## Keyboard shortcuts

| Key | Action |
|---|---|
| `B` / `E` / `G` / `L` / `I` | Pencil / Eraser / Fill / Line / Eyedropper |
| `M` | Cycle mirror (off → horizontal → vertical → both) |
| `H` / `O` | Toggle grid / onion skin |
| `Ctrl`/`⌘` + `Z` | Undo |
| `Ctrl`/`⌘` + `Shift` + `Z`, or `Ctrl` + `Y` | Redo |
| `[` / `]` | Previous / next frame |
| `Space` (canvas focused) | Play / pause preview |
| `Alt` + click | Pick a color with any tool |

## Export formats

- **PNG — current frame** at 1× / 4× / 8× / 16× (nearest-neighbour, crisp).
- **PNG — spritesheet**: all frames side-by-side in one horizontal sheet.
- **JSON document**: `{ width, height, fps, palette, frames }` where `palette`
  is the used-color list (index 0 = transparent) and each frame is a compact
  base64url RLE string of palette indices. JSON can be re-imported with
  **Import JSON…** (the import is undoable).

## Share links

**Copy share link** encodes the entire document — dimensions, FPS, palette and
every frame (palette-indexed → run-length encoded → base64url) — into the URL
hash (`#pf1.…`) and copies the link. Opening a link with that hash restores
the sprite exactly; no server is involved.

## Collaboration (optional)

**Collab room** (or opening a `?room=CODE` invite link) joins a WonderMP room
(`pixel-forge`, up to 4 artists). Individual pixel edits are broadcast live as
`px` messages (`{f, i, c}` = frame, pixel index, color); the host shares the
full document via `setState` to newcomers. If the multiplayer server is
unreachable the studio simply stays in solo mode — drawing, autosave and
exports keep working, and a toast says so. WonderMP is only contacted after a
button click or when the URL already contains `?room=`.

## Architecture

```
apps/pixel-forge/
  index.html          Page shell (canonical YAEGER_API_BRIDGE, wonder-mp/id scripts)
  package.json        {"type": "module", test script}
  src/
    palettes.js       Curated palettes + hex<->RGBA helpers (pure)
    doc.js            Document model: frames, resize (crop/pad), frame ops (pure)
    tools.js          Bresenham, mirror stamps, iterative flood fill, eyedropper (pure)
    history.js        Bounded undo/redo stack (pure)
    codec.js          Palette building, RLE, base64url, share hash, JSON in/out (pure)
    sheet.js          Spritesheet layout + RGBA compositing (pure)
    main.js           DOM/canvas wiring: pointer drawing, timeline, export,
                      share links, WonderID prefs, WonderMP collab
  tests/
    logic.test.js     Tools, flood fill, mirror, history, doc ops
    codec.test.js     RLE/base64url, encode + hash + JSON round-trips, sheets
```

Pure logic modules never touch the DOM, so they are unit-tested directly in
Node. `main.js` is the only file that touches `document`, `localStorage`,
WonderID or WonderMP.

## Run & test

```bash
cd apps/pixel-forge
node --test tests/*.test.js   # all tests (node:test, no dependencies)
node --check src/*.js         # syntax-check every module
```

From the repo root, the shared bridge audit must pass:

```bash
node ops/scripts/check-bridge.mjs --bridge-only
```
