# GameWithFam (FamGame)

Live: https://yaegerbomb42.github.io/apps/gamewithfam/ · Hub pod: `gamewithfam`
("Host Party" on the TV/tablet, phones join with a 4-letter room code —
`?code=ABCD` deep links auto-join via `wonder-gwf.js`.)

## How to play

- Open the pod, pick a game, host a room and share the code/link;
  family joins from their own devices — no installs, no accounts.
- AI prompts/content come from the yaeger-api backend via the bridge.
- Multiplayer is an **own-server** pod (`pass-own-server` in
  `BRIDGE-REPORT.md`): the client talks to `gamewithfam-server` on the
  Oracle VPS over the fam TLS host (see the truth table + cutover record
  below).

## Multiplayer

**Own server** (`pass-own-server` in `BRIDGE-REPORT.md`): the pod talks to
`gamewithfam-server` on the Oracle VPS (source `server/gamewithfam/` in
this repo, deployed via `ops/scripts/vps.mjs`). `wonder-gwf.js` in this
directory handles room create/join (`?code=` / `?room=` auto-join, 4-char
codes) and adds a Copy-invite control once the code field has 4 characters.
Client calls that need the party server use
`https://fam.147.224.158.118.sslip.io` (TLS) — that host is not live until
the owner applies the proxy change below. The shared Wonderments API stays
on `https://147-224-158-118.sslip.io`.
Known wart: the server still publishes `:3003` publicly, bypassing the
TLS proxy — flagged in `ops/inventory.md`; clients should use the
sslip.io origin.

## Architecture
## Architecture notes

- Staged static export (~8.3 MB): `index.html` + hashed `assets/`, game
  sub-pods under `games/` and `mindgames/`, `wonder-gwf.js` room layer.
  Treat bundles as read-only except for the surgical patches documented
  under "Source recovery status".
- `index.html` starts with the injected `YAEGER_API_BRIDGE` (identical
  bytes across pods — do not fork): rewrites `/api/*` to
  `https://147-224-158-118.sslip.io/api`, wraps fetch/XHR/WebSocket,
  localStorage fallbacks offline. The fam host's dotted-ip label is
  deliberately not rewritten (see truth table).
- Room play requires the VPS server; offline is menu/browsing only
  (plus the solo sub-games).

## Layout

- The embedded `games/dweebs` copy is missing its `NetClientApp` chunk
  (found by QA-LINKS second pass) — that sub-game's netcode may fail to
  load until re-exported.
- Shell fixes need the original project + re-export.
- Room play requires the VPS server; offline is menu/browsing only.

## Server (do not deploy without the owner)

```bash
cd server/gamewithfam
npm install
npm test
npm run build
```

`GET /health` returns `{ ok, service, rooms, uptime }`.

Rooms already reap on a 5-minute sweep (`SocketManager`): empty after 60s idle, any room after 60 minutes. The rule is `src/roomPolicy.ts`.

### Proposed VPS change (not applied)

Today `gamewithfam-server` publishes `0.0.0.0:3003`. To put it behind TLS:

1. Add a new NPM site file (not `55.conf`) for `fam.147.224.158.118.sslip.io` → `172.17.0.1:3003`, with WebSocket headers. Issue a cert for that name.
2. Change the compose publish to `172.17.0.1:3003:3003`.
3. Set `HOST=172.17.0.1` only if the process should refuse non-docker interfaces; the container can keep `HOST=0.0.0.0` while Docker publishes just the bridge IP.
4. `node ops/scripts/vps.mjs deploy` for this service only after the owner says yes.
5. Point `ops/services.json` `healthUrl` at `https://fam.147.224.158.118.sslip.io/health`.

`PORT` defaults to 3000 in code and is overridden in compose (live port 3003).
| Path | What it is |
|---|---|
| `index.html` + `assets/index-*.js` (892K) | Main lobby bundle ("FamGame \| The Ultimate Party Game Engine"). **No source in this repo** — see "Source recovery" below. |
| `wonder-gwf.js` | Additive deep-link auto-join companion (drives the app's own join UI; never touches the bundle). |
| `games/` | 8 sub-games, each its own HTML page (table below). `games/index.html` is a static hub linking all of them. |
| `mindgames/` | Vanilla-JS cognitive tests (matrix, n-back, stroop, cipher, …) with source + `js/test.mjs`. |
| `../../server/gamewithfam/` | Party-server source (TypeScript/Express/socket.io, port 3003): rooms, 17 party games, `/bro-vs-bro`, `/stairway-shootout`, stickshot matchmaking. Deploy via `make deploy-gamewithfam` after reading `ops/AGENTS.md`. |

## Sub-games & multiplayer truth table (verified 2026-12-16)

All MP socket traffic targets the **fam host**
`https://fam.147.224.158.118.sslip.io` (dotted-ip sslip label — deliberately
*not* rewritten to the apex by the YAEGER_API_BRIDGE; see `ops/DEPLOY-VNEXT.md` §2).

| Game | Entry | Transport | Status |
|---|---|---|---|
| Party lobby (17 games) | `index.html` | socket.io default ns → fam host (`createRoom`/`joinRoom`/`gameState`) | OK once fam host is up |
| Bro vs Bro | `games/bro-vs-bro.html` | socket.io `/bro-vs-bro` → fam host; client lib from CDN | OK (host-dependent) |
| Stairway Shootout | `games/stairway-shootout.html` | socket.io `/stairway-shootout` → fam host; client lib now CDN (was fam origin — broke MP whenever origin/TLS bad) | Fixed 2026-12-16 |
| StickShot (in GWF) | `games/stickshot/` | socket.io default ns `stickshot:find_match` → fam host (bundle origin patched from `location.origin`/`localhost:3000`) | Fixed 2026-12-16 |
| Autonomous Souls | `games/autonomous-souls.html` | socket.io default ns party rooms → fam host (was bare `io()` = Pages origin) | Fixed 2026-12-16 |
| DWEEBS | `games/dweebs/` | real NetClient chunk (`NetClientApp-*.js`) → `wss://147-224-158-118.sslip.io/` (dweebs-server); offline vs bots always works | OK — restaged 2026-12-16 from `server/dweebs` build |
| Star-Rider | `games/star-rider/` | solo, vanilla JS + own test harness (`test/run.js`, currently 2–3 flaky failures of ~274) | OK solo |
| Mind Games | `mindgames/` | solo vanilla JS | OK (`js/test.mjs` green) |
| Arcane Matrix | `games/arcane-matrix.html` | solo single-file | OK solo; not linked from lobby bundle |
| Void Warden | `games/void-warden.html` | solo single-file | OK solo; not linked from lobby bundle |

The main bundle's arcade catalog links only DWEEBS, Bro vs Bro, StickShot,
Star-Rider, Mind Games, Stairway. Arcane Matrix / Autonomous Souls / Void
Warden were unreachable from the UI; `games/index.html` now links everything.

Known upstream dweebs issue (pre-dates this repo's staging, reproduces on the
live `apps/dweebs-orig` too): the bundle's shell logs repeated
`CT.getElapsedTime is not a function` errors. It does not block the hub menu,
the online lobby ("Connected to the server"), or offline play; it belongs to
the dweebs source lane (`server/dweebs`), not this staging.

## Source recovery status

- **Server: source is in-repo** (`server/gamewithfam`, builds clean:
  `npm ci && npm test`). The root `server/gamewithfam/index.ts` is a legacy
  duplicate — entrypoint is `src/index.ts` (marked in-file).
- **Main lobby + stickshot + dweebs client bundles: no source in repo.**
  Rebuilding the lobby requires recovering the original Vite/React source
  from the owner (or a decompile, not recommended). Until then, client fixes
  are surgical string patches to the minified bundle (see stickshot) or
  additive companions (`wonder-gwf.js` pattern) — keep them exact-string,
  uniquely matched, and covered by `test/smoke.mjs` invariants.
- DWEEBS client source lives in `server/dweebs` (maintained export under
  `apps/dweebs-orig/`); it was restaged here on 2026-12-16 (`npm run build` →
  `dist/` copied over `games/dweebs/` + canonical bridge re-injected).

## The :3003 exposure & fam host (cutover record)

Was: `gamewithfam-server` published `0.0.0.0:3003` (plain HTTP, bypasses the
TLS proxy) while the HTTPS Pages bundle already pointed socket.io at
`fam.147…sslip.io`, which had **no NPM host/cert** — cross-device MP from the
live site was broken (TLS `unrecognized name`), and mixed-content rules block
the HTTP fallback anyway.

Cutover **done 2026-12-16** (owner-approved; `ops/DEPLOY-VNEXT.md` §2):
hand-written NPM host `58.conf` for `fam.147.224.158.118.sslip.io` →
`172.17.0.1:3003` (WS upgrade; `55.conf` untouched), LE cert `sslip-58`
(added to the nightly renew cron), compose rebound to
`172.17.0.1:3003:3003`. Verified after the flip: `/healthz` 200, socket.io
handshake + room create + `/bro-vs-bro` connect over HTTPS, direct `:3003`
times out, `make doctor` green on the new health URL. Rollback = restore
`0.0.0.0:3003:3003` (backup: `~/infra/docker-compose.yml.bak-pre-fam58`) and
`docker compose up -d gamewithfam-server` in `~/infra`.

## Tests

```bash
node apps/gamewithfam/test/smoke.mjs          # static-serve every page + wiring invariants (2 tracked XFAILs)
node apps/gamewithfam/mindgames/js/test.mjs   # cognitive generators
node apps/gamewithfam/games/star-rider/test/run.js   # star-rider harness (known flaky failures, see table)
cd server/gamewithfam && npm ci && npm test   # build + 7 integration tests (rooms, namespaces, stickshot pairing, catalog)
node ops/scripts/check-bridge.mjs             # YAEGER_API_BRIDGE canonical-hash check (all apps)
```

## Hub integration QA checklist

- Pod iframe: hub loads `/apps/gamewithfam/index.html` sandboxed (scripts +
  same-origin + forms/popups/pointer-lock) — lobby, party rooms and the
  in-lobby arcade iframes work under it; `?code=` deep link tested via bundle.
- External-link button: `/apps/gamewithfam/` (full page) — required for
  microphone/camera-free full-screen play and for keyboard-heavy sub-games.
- Both surfaces verified 200 (GitHub Pages) 2026-12-16; MP itself depends on
  the fam host above.
