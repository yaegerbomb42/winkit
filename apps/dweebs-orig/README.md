# DWEEBS: Knockout Brawl (dweebs-orig)

Staged GitHub Pages export of **DWEEBS**, a physics knockout brawler (The Dweeb Mall: Knockout Arena, Expedition & Dynasty, Escape Rooms, Mimic & Mutate, Dweeb Warfare).

- Live pod: https://yaegerbomb42.github.io/apps/dweebs-orig/
- Hub: https://yaegerbomb42.github.io (Play DWEEBS opens it in the hub iframe; the "Open DWEEBS" button opens the pod standalone)
- Multiplayer server: `wss://147-224-158-118.sslip.io/` (Oracle VPS container `dweebs-server`, plain WebSocket with a binary codec, **not** socket.io)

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
