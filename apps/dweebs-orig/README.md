# DWEEBS — Knockout Brawl

Pod at https://yaegerbomb42.github.io/apps/dweebs-orig/ — a physics
knockout brawler in the browser: "emotionally unstable, collectibly
adorable" characters shove each other off the arena.

## How to play

- Open the pod and brawl: move/jump/attack with keyboard (and touch
  controls on mobile); knock opponents out of the arena to score.
- PWA-ready: `manifest.webmanifest` + `sw.js` — installable, offline shell.

## Multiplayer

`dweebs-server` runs on the Oracle VPS (source `server/dweebs/`, internal
`:8787`, also the default upstream for the sslip.io root) and the bundle
ships its own `NetClientApp` chunk + app-shell lobby. On top of that,
`wonder-dweebs.js` adds an **additive WonderMP join layer** over the shared
`/mp` core (`assets/wonder-mp.js`, protocol in `COORDINATION-VNEXT.md`):

- `?room=CODE` auto-joins that room (invite links are shareable).
- No room param: the small **Multiplayer** pill quick-joins on click.
- Lobby/presence: room code, player list (host / ready / you / offline),
  ready toggle, copy-invite, leave, and a tiny chat relay.
- State relay surface for future game code (opt-in, no bundle edits):
  incoming `dweebs:mp-state` / `dweebs:mp-msg` events, outgoing
  `dweebs:mp-state-out` / `dweebs:mp-send`, plus `window.DweebsMP`.
- Offline or VPS-down: the layer reports **Solo** and does nothing else;
  single-player always works.

The bundle itself is not patched, so the in-match view cutover
(`NetClient.update`/`setInput`) remains a re-export task.

## Architecture

- Staged static export (~5.7 MB): `index.html` + hashed `assets/`
  (game bundle, `NetClientApp` netcode chunk, Lilita One/Nunito fonts),
  `manifest.webmanifest`, `sw.js`, `favicon.svg`. No source project
  in-repo — bundle is read-only; fixes come from re-export.
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): `/api/*` →
  `https://147-224-158-118.sslip.io/api`, fetch/XHR/WebSocket wrapping,
  offline fallbacks.
- Backend: `server/dweebs/` → VPS container `dweebs-server`.

## Limits

- **Rapier `.wasm` default file missing** in this copy (QA-LINKS second
  pass) — physics may fall back or fail depending on load path; needs
  re-export with the wasm asset included.
- WonderMP lobby/presence is wired, but the actual brawl still runs on the
  bundle's own netcode/simulation until the in-match cutover is re-exported.
- Bump the service-worker cache version on re-export or installed users
  keep the stale shell.

## Build source

Everything in this folder except this README is generated from **`server/dweebs/`** (Vite client + authoritative server). Do not hand-edit the files here; change the source and restage.

The build uses `base: './'`, so every asset, the manifest and the service worker resolve relative to `/apps/dweebs-orig/`. The staging step puts the canonical `YAEGER_API_BRIDGE` block back as the first thing in `<head>` (the Vite build does not include it).

### Rebuild and stage

```bash
cd server/dweebs
npm ci
npm test                 # vitest
npm run soak             # headless 8-bot soak (must finish with 0 stuck)
npm run build:prod       # = VITE_SERVER_URL=wss://147-224-158-118.sslip.io/ vite build  -> dist/

cd ../..
# Keep the bridge, replace the export with the fresh build (drops old hashed bundles):
python3 - <<'PY'
import re, shutil
from pathlib import Path
app, dist = Path('apps/dweebs-orig'), Path('server/dweebs/dist')
bridge = re.search(r'<!-- YAEGER_API_BRIDGE -->.*?<!-- /YAEGER_API_BRIDGE -->\n?', (app/'index.html').read_text(), re.S).group(0)
html = (dist/'index.html').read_text()
i = html.index('<head>\n') + len('<head>\n')
for c in app.iterdir():
    if c.name != 'README.md':
        shutil.rmtree(c) if c.is_dir() else c.unlink()
for c in dist.iterdir():
    shutil.copytree(c, app/c.name) if c.is_dir() else shutil.copy2(c, app/c.name)
(app/'index.html').write_text(html[:i] + bridge + html[i:])
PY
node ops/scripts/check-bridge.mjs    # must report PASS, dweebs-orig OK
```

Then push `main`; GitHub Pages serves the new export.

## Deploy the multiplayer server

The server source is `server/dweebs/server/` (`index.js` brawl rooms, `warfare.js` Warfare online). Deploy only through the ops CLI, and **only after the owner approves**:

```bash
node ops/scripts/vps.mjs status                 # read-only first
node ops/scripts/vps.mjs logs dweebs-server 200
node ops/scripts/vps.mjs deploy dweebs-server   # rsync server/dweebs -> ~/infra/apps/dweebs, compose up --build
curl -fsS https://147-224-158-118.sslip.io/status
```

Never recreate the sslip.io host in the Nginx Proxy Manager UI (hand-written `55.conf`). See `ops/AGENTS.md`.

Local server for development: `cd server/dweebs && npm run net` (ws://localhost:8787). On localhost the client uses `:8787` automatically; `?server=ws://...` overrides anywhere.

## Play

**Offline / single player** works with no server: pick a game on the Mall, choose players and bots, play. The service worker precaches the build, so after one visit the Mall also works offline.

**Multiplayer** (Knockout brawl rooms and Dweeb Warfare online):

1. On the Mall press **PLAY ONLINE**. The screen connects to the VPS and shows how many dweebs are online.
2. Pick your name, dweeb and colour.
3. Choose one:
   - **PLAY NOW**: drops you into a public room (a fresh quick-play room fills empty seats with bots; humans take seats first).
   - **CREATE ROOM**: opens a private room with a 4-letter code and shows **COPY INVITE**.
   - **JOIN**: type a friend's 4-letter code.
4. Share the invite link. It has the form `https://yaegerbomb42.github.io/apps/dweebs-orig/?room=CODE`; opening it joins that room directly (`#/room/CODE` also works).
5. In the lobby everyone presses **READY**. The host sets stocks, time, items and bots, then **START MATCH**.

**Reconnect:** if the connection drops, the client reconnects on its own with backoff (about 45 seconds of tries, and immediately when the browser comes back online). It rejoins the same room code with its saved reconnect token, so it keeps its seat; the server holds a seat for 20 seconds. If the server restarted, the same code is reopened, so invite links keep working. If the room cannot be recovered you get a message and can rejoin or play offline.

## Known gaps

- Online brawl matches use the lobby/room flow, but the in-match brawl view is not yet driven by the network client (`NetClient.update/setInput` + `syncViewFromState`). Dweeb Warfare online works end to end.
- Opening a lobby (`?room=` invite or after creating a room) logs a Rapier "recursive use of an object" error every frame in headless Chrome. It was already present in the previous export; the lobby still renders and joins.

## Dweebs World (merged builder)

Playable path: **`/apps/dweebs-orig/world/`**
(`https://yaegerbomb42.github.io/apps/dweebs-orig/world/`). This is a voxel
world builder merged with the Infinite Worlds terrain, living alongside the
legacy brawler at `/apps/dweebs-orig/` (the brawler is unchanged).

### What came from Infinite Worlds vs what was reimplemented

Absorbed from Infinite Worlds (`apps/world/`):

- Seeded procedural terrain generation, biomes and climate bands.
- The day cycle.
- Seed share links (`?seed=`).
- `localStorage` persistence.
- WonderMP presence.

Reimplemented from scratch:

- Voxel block place/remove.
- Hotbar and inventory.
- Creative and survival modes.
- Dweeb blob NPCs.

Reason: `apps/world/` ships as a minified bundle with no source project and
no build step in this repo, so there was nothing to import or compile. The
world generation ideas were reimplemented (terrain/biomes/climate bands,
day cycle, seed links, persistence, presence) and building was written new
on top.

### Controls

| Input | Action |
|---|---|
| Click canvas | Capture mouse (pointer lock) |
| `W` `A` `S` `D` | Move |
| `Space` | Jump / fly up |
| `Shift` | Sprint / fly down (in creative fly) |
| `F` | Toggle fly |
| Left mouse button | Mine / remove block |
| Right mouse button | Place block |
| `1`–`9` / mouse wheel | Select hotbar slot |
| `M` | Toggle creative / survival |
| `N` | New world |
| Touch | On-screen joystick and buttons |
| **📤 Export** button | Download the current world as a JSON save file |
| **📥 Import** button | Load a world from a JSON save file (file picker) |

### Modes

- **Creative** (default): free building, fly (`F`), unlimited blocks.
- **Survival**: gather blocks/resources before building them.
- `M` switches modes at any time.

### Saves

Worlds persist in `localStorage`, so a reload keeps your build. Seed share
links (`?seed=`) reproduce a generated world from its seed. For a portable
copy, **📤 Export** downloads the current world as a JSON file (seed + edits
+ mode/inventory/player), and **📥 Import** reloads one from disk.

### Gates (headless verification)

```bash
# deterministic-seed + save/load round-trip + block place/remove tests
node --test apps/dweebs-orig/tests/world-merge.test.mjs

# smoke: pod loads + block place/remove programmatically + perf note
node apps/dweebs-orig/world/smoke/smoke.mjs   # --dump to skip the interactive phase
```

The world model (`worldgen.js`) is pure logic with no DOM, so it runs headless
in Node; the smoke test drives the real pod in headless Chrome (SwiftShader)
and reports a perf note (worldgen ms, avg/p95 frame ms under software WebGL).

### Multiplayer

WonderMP provides presence and build sync, so players in a room see each
other and each other's blocks. Offline or with no room you play solo; the
builder works without a server.

### Related

- Legacy brawler: `/apps/dweebs-orig/` (unchanged link and behavior).
- Infinite Worlds: `apps/world/` is **not retired**; it stays live pending an
  owner decision.
