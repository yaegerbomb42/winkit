# QA-LIVE — production live sweep (read-only)

- **Date:** 2026-12-16 ~21:10–21:15 CST (2026-12-17 ~03:10 UTC)
- **Branch / base:** `feat/liveqa` @ `9a2eb59` (main at sweep start)
- **Lane:** Muse Integration/QA per `COORDINATION-VNEXT.md` — report-only for
  app/server lanes; no app dirs or `server/` edited.
- **Method:** plain GETs only (hub, 9 pods, `loop/watch/`, manifest/SW probes,
  VPS health endpoints), redirect chains recorded without auto-follow, served
  HTML byte-compared (sha256) against repo `index.html` at base, TLS cert read
  via `openssl s_client`, static read of `assets/wonder-mp.js` +
  `server/yaeger-api/realtime.mjs` `/mp` section vs MP protocol v1. No deploys,
  no MP rooms created, no API/VPS state written. One socket.io root-namespace
  polling handshake GET (connect only, no room).

## TL;DR

Everything live is up and current: hub + 9/9 pods + `loop/watch/` all HTTP 200,
zero redirects, and **every served `index.html` is byte-identical to repo main
`9a2eb59`** — no Pages deploy lag. The new loop `YAEGER_API_BRIDGE` **is live**
(both `/apps/loop/` and `/apps/loop/watch/`). VPS health surface all 200,
`/api/mp/rooms` live and empty. Top gaps are MP adoption (only StickShot loads
WonderMP) and MP spec drift (client/server agree with each other, not with the
written contract).

## Hub + pods (live)

All `text/html; charset=utf-8`, `Cache-Control: max-age=600`,
`Last-Modified: Thu, 17 Dec 2026 03:09:20–22 GMT` (= 21:09 CST, the `9a2eb59`
push — deploy lag ≈ 0). No redirect chains anywhere (single 200 hop).

| Path | Status | Time | Bytes | Title | Bridge in served HTML | Manifest | SW | Served = repo |
|---|---|---|---|---|---|---|---|---|
| `/` (hub) | 200 | 1.06s | 7,383 | YAEGER // STUDIO — Games, Worlds & AI Pods | no (bundle hardcodes sslip `/api`) | — | — | identical |
| `/apps/curaitor/` | 200 | 0.65s | 17,024 | Pulse — Your Personal Feed Curator | yes | none (404) | none (404) | identical |
| `/apps/drive/` | 200 | 0.58s | 20,119 | DRIVE — Procedural Mountain Skyway Racer | yes | none (404) | none (404) | identical |
| `/apps/dweebs-orig/` | 200 | 0.67s | 56,678 | DWEEBS — Knockout Brawl | yes | `manifest.webmanifest` 200, linked | `sw.js` 200, registered in bundle | identical |
| `/apps/gamewithfam/` | 200 | 0.60s | 17,979 | FamGame \| The Ultimate Party Game Engine | yes | none (404) | none (404) | identical |
| `/apps/loop/` | 200 | 0.77s | 41,832 | Loop — Infinite Video Discovery | **yes (new, live)** | `manifest.webmanifest` 200, linked | `sw.js` 200, registered inline | identical |
| `/apps/loop/watch/` | 200 | 0.94s | 41,832 | Loop — Infinite Video Discovery | **yes (new, live)** | linked | registered inline | identical (same bytes as loop index) |
| `/apps/puckoff/` | 200 | 0.72s | 17,385 | puckOFF - Ultimate Arena Combat | yes | `manifest.json` 200, linked | none (404) | identical |
| `/apps/stickshot-orig/` | 200 | 0.38s | 22,966 | StickShot | yes | none (404) | none (404) | identical |
| `/apps/winkit/` | 200 | 0.70s | 56,776 | winkit | no (bridge-exempt per `BRIDGE-REPORT.md`; no sslip ref in index) | none (404) | none (404) | identical |
| `/apps/world/` | 200 | 1.22s | 836,392 | Infinite Worlds — A Procedural Universe to Explore | yes | `manifest.webmanifest` 200, linked | `sw.js` 200, registered via `world-enhance.js` | identical |

Notes:
- Bridge marker present in served HTML for 8/9 pods (all but winkit) +
  `loop/watch/`. Hub has no bridge block; its JS bundle references
  `147-224-158-118.sslip.io/api` directly.
- Manifest coverage 4/9 (dweebs-orig, loop, puckoff, world); SW coverage 3/9
  (dweebs-orig, loop, world). Puckoff ships a manifest but no SW.
- Slowest: world (1.22s, 836 KB single-file HTML — 15× the next-largest pod),
  then hub (1.06s). Everything else ≤0.94s. No 404/500 on any pod path;
  manifest/SW 404s above are absence probes, not broken links (no pod links a
  manifest that 404s).

## VPS public surface (live, read-only)

| Endpoint | Status | Time | Body summary |
|---|---|---|---|
| `GET /api/health` | 200 | 0.87s | `ok:true`, service `yaeger-api`, `litellm:false` (by design), provider key counts groq 15 / mistral 14 / nvidia 8, rooms 0 |
| `GET /winkit/health` | 200 | 0.67s | `ok:true`, version `0.2.0`, mode `runner`, `vmAttach:false` |
| `GET /stickshot-healthz` | 200 | 0.67s | `ok:true`, service `stickshot-mp`, protocol 1, rooms 0, players 0 |
| `GET /api/mp/rooms` | 200 | 1.12s | `{"rooms":[],"count":0}` — MP lobby endpoint live |
| socket.io polling handshake (root ns) | 200 | 0.88s | sid issued, websocket upgrade offered, pingInterval 15s |

- TLS: Let's Encrypt cert for `147-224-158-118.sslip.io`, expires
  **2027-01-24 19:09 UTC** (~5.5 weeks out; nightly renewal per ops docs).
- `/mp` namespace connect was **not re-verified this run**: the polling probe
  long-polled past its timeout (expected socket.io behavior, not evidence of
  failure). Root handshake + `/api/mp/rooms` are live; `COORDINATION-VNEXT.md`
  records a verified `40/mp` ack earlier on 2026-12-16. A browser-path join
  test remains the real proof (no rooms were created on prod for this sweep).

## MP contract readiness (static, report-only)

`assets/wonder-mp.js` (12,740 B) vs `server/yaeger-api/realtime.mjs` `/mp`
namespace (lines ~863–1083) vs MP protocol v1 in `COORDINATION-VNEXT.md`:

**Client ↔ server: consistent.** Events match on both sides:
`mp:create`, `mp:join`, `mp:leave`, `mp:ready`, `mp:state`, `mp:msg`,
`mp:ping` (ack), plus `mp:status`; server emits `mp:room`, `mp:state`,
`mp:msg`, `mp:host-left`, `mp:closed`. `?room=CODE` auto-join, URL code
reflection, `inviteUrl()`, quick-join-else-create, reconnect token reclaim,
and offline local-mode fallback (`mode:"local"`, `online:false`, synthetic
solo room) are all implemented client-side. Server stores latest `mp:state`
for late joiners and relays `mp:msg` with `from`/`fromName`.

**Written spec ↔ implementation: drifted** (see Finding 2).

**Adoption: 1 of 5 games.** Only `stickshot-orig` references
`wonder-mp`/`WonderMP` in its served page (`wonder-stickshot.js` companion).
Drive, dweebs-orig, and puckoff have no WonderMP reference (matches the 3 FAIL
verdicts in `BRIDGE-REPORT.md`); gamewithfam uses its own server + `?code=`
companion. The `/mp` core is deployed and idle (0 rooms) — the missing piece
is per-game wiring, not server readiness.

## Findings (ranked, with owning lane)

1. **MED — MP one-click entry exists in only 1/5 games.** Drive, dweebs-orig,
   puckoff ship no WonderMP lobby/`?room=` entry (dweebs has its own NetClient
   server in-bundle, but no shared lobby layer per the v1 goal). Server side is
   ready and deployed. Owners: Ember worker (dweebs), Grok lanes (drive,
   puckoff). Report-only from QA.
2. **MED — MP protocol v1 doc no longer matches the wire.** Spec ack is
   `{code,playerId,players,url}`; actual ack is
   `{ok,code,game,playerId,token,slot,room,state}` (no top-level `players`/`url`).
   Spec says `mp:ping` → `mp:pong` event; implementation acks a timestamp.
   `mp:status` (host-only) exists on both sides but is undocumented. Client and
   server agree, so nothing is broken today — but a lane implementing from the
   doc alone would build the wrong shapes. Owner: Ember coordinator (shared MP
   core + `COORDINATION-VNEXT.md`).
3. **LOW-MED — Bad invite code silently drops to solo.** Client: `mp:join`
   `not_found` rejection falls into the same catch as VPS-down →
   `_localFallback`, surfaced only via `onStatus({online:false,reason})`. A
   game that doesn't render that reason leaves the player believing they're
   online alone. Consider distinguishing `not_found`/`full` from offline in
   `wonder-mp.js`. Owner: Ember coordinator (shared MP core).
4. **LOW — Manifest/SW coverage is partial.** 5/9 pods have no manifest
   (curaitor, drive, gamewithfam, stickshot-orig, winkit), 6/9 no SW; puckoff
   has manifest without SW. Installability/offline shell inconsistent across
   the hub. Owners: respective app lanes.
5. **LOW — World pod is an 836 KB single HTML file** and the slowest pod
   (1.22s); hub second at 1.06s despite 7.4 KB HTML (bundle-bound). Owner:
   Grok world lane / Ember hub lane.
6. **LOW — Public `/api/health` discloses provider key counts** (groq 15,
   mistral 14, nvidia 8) and `litellm:false` to unauthenticated callers.
   Minor info disclosure; counts only, no key material. Owner: coordinator
   (`server/yaeger-api/server.mjs`).
7. **INFO — Bridge checker exception list is stale for loop.**
   `BRIDGE-REPORT.md` still classifies loop as bridge-exempt/direct-API, but
   loop now serves the canonical bridge block live. Checker verdict stays PASS;
   exception entry can be retired. Owner: Ember hub/bridge lane
   (`ops/scripts/check-bridge.mjs`).
8. **INFO — No served-vs-repo drift anywhere.** All 11 HTML documents
   byte-identical to main `9a2eb59`; Pages deploy lag ≈ 0 at sweep time.
   Nothing to fix; recorded as the baseline for the next sweep.

## Files

- `QA-LIVE.md` (this report) — only file changed. No app/server/ops edits,
  no deploys, nothing pushed.
