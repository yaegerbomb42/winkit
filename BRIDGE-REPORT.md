# BRIDGE-REPORT — per-app bridge / MP / sslip / localhost audit

Generated 2026-12-17 by `node ops/scripts/check-bridge.mjs --report BRIDGE-REPORT.md` (re-run that command to regenerate). Overall exit: **FAIL (1)** (3 failure(s)). Read-only check of `apps/*/index.html` plus loaded `wonder-*.js` companions; no app files were edited.

Canonical bridge: `apps/drive/index.html` sha256[:12]=`0cc225c9d6f4` size=15723 bytes. All-HTML drift scan: 18 ok, 0 drift, 0 missing, 0 broken, 10 skipped exception(s) across 28 HTML files.

## Method (what counts as pass/fail)

- **Bridge**: block between `<!-- YAEGER_API_BRIDGE -->` markers must be byte-identical to canonical. `loop`/`winkit` are known bridge-exempt exceptions.
- **sslip**: hosts in `index.html` must be `147-224-158-118.sslip.io` (or bare dotted IP / `<label>.147.224.158.118.sslip.io` per-game subdomain). Plain `http://…sslip.io` fails.
- **localhost**: `http(s)://localhost…` / `127.0.0.1…` URLs *outside* the bridge block fail. The bridge-internal rewrite regex that maps localhost → VPS origin is masked and not flagged.
- **wonder-mp (games only)**: `<script src="…wonder-mp.js">` or a loaded `wonder-*.js` companion using `WonderMP` = pass-wondermp; a loaded companion handling `?code=`/`?room=` auto-join = pass-own-server; a game with neither = MP gap (failure). Games: drive, dweebs-orig, gamewithfam, puckoff, stickshot-orig. Non-games (MP n/a): curaitor, loop, winkit, world (explorable). Bundle contents are out of scope.
- **legacy hosts outside the bridge** (e.g. an `og:url`): warning only.

## Per-app verdicts

| App | Kind | Bridge | MP (wonder-mp.js) | sslip | localhost (prod, outside bridge) | Verdict |
|---|---|---|---|---|---|---|
| curaitor | non-game | canonical | n/a | ok (147-224-158-118.sslip.io) | clean | **PASS** |
| drive | game | canonical | gap | ok (147-224-158-118.sslip.io) | clean | **FAIL** |
| dweebs-orig | game | canonical | gap | ok (147-224-158-118.sslip.io) | clean | **FAIL** |
| gamewithfam | game | canonical | pass-own-server | ok (147-224-158-118.sslip.io) | clean | **WARN** |
| loop | non-game | exempt | n/a | ok-direct (147-224-158-118.sslip.io) | clean | **PASS** |
| puckoff | game | canonical | gap | ok (147-224-158-118.sslip.io) | clean | **FAIL** |
| stickshot-orig | game | canonical | pass-wondermp | ok (147-224-158-118.sslip.io) | clean | **PASS** |
| winkit | non-game | exempt | n/a | n/a (none in index) | clean | **PASS** |
| world | non-game | canonical | n/a | ok (147-224-158-118.sslip.io) | clean | **PASS** |

Summary: 5 PASS, 1 WARN, 3 FAIL (9 apps).

## Per-app detail

### curaitor — PASS (bridge: canonical; MP: n/a; sslip: ok)

- File: `apps/curaitor/index.html` — “Pulse — Your Personal Feed Curator”; kind: non-game (Pulse feed curator)
- Script srcs in index: `./assets/index-jgoX-sza.js`
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- Problems: none

### drive — FAIL (bridge: canonical; MP: gap; sslip: ok)

- File: `apps/drive/index.html` — “DRIVE — Procedural Mountain Skyway Racer”; kind: game (DRIVE racer)
- Script srcs in index: `./assets/index.src-CoKEa6bS.js`
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- FAIL [mp] game with no wonder-mp.js reference in apps/drive/index.html and no WonderMP/own-server companion loaded by it

### dweebs-orig — FAIL (bridge: canonical; MP: gap; sslip: ok)

- File: `apps/dweebs-orig/index.html` — “DWEEBS — Knockout Brawl”; kind: game (DWEEBS brawl (own NetClient server in bundle; index has no wonder-mp))
- Script srcs in index: `./assets/index-DoNieBIc.js`
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- FAIL [mp] game with no wonder-mp.js reference in apps/dweebs-orig/index.html and no WonderMP/own-server companion loaded by it

### gamewithfam — WARN (bridge: canonical; MP: pass-own-server; sslip: ok)

- File: `apps/gamewithfam/index.html` — “FamGame \| The Ultimate Party Game Engine”; kind: game (party-game hub (own server; wonder-gwf.js ?code= companion))
- Script srcs in index: `./assets/index-CnmiZq1f.js`, `./wonder-gwf.js`
- Companion `./wonder-gwf.js` → `apps/gamewithfam/wonder-gwf.js`: usesWonderMP=false, ownServerEntry=true
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- Legacy hosts outside bridge: famgame.app line 277
- WARN [legacy] legacy host(s) outside bridge at line(s): 277 (famgame.app)

### loop — PASS (bridge: exempt; MP: n/a; sslip: ok-direct)

- File: `apps/loop/index.html` — “Loop — Infinite Video Discovery”; kind: non-game (Loop video discovery; bridge-exempt, direct sslip API const)
- Script srcs in index: (none)
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: false
- localhost in index: 0 production URL(s) outside bridge; 0 mention(s) inside bridge rewrite regex (allowed)
- Problems: none

### puckoff — FAIL (bridge: canonical; MP: gap; sslip: ok)

- File: `apps/puckoff/index.html` — “puckOFF - Ultimate Arena Combat”; kind: game (puckOFF 3D arena combat)
- Script srcs in index: `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1001608230189465`, `./static/js/main.34875941.js`
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- FAIL [mp] game with no wonder-mp.js reference in apps/puckoff/index.html and no WonderMP/own-server companion loaded by it

### stickshot-orig — PASS (bridge: canonical; MP: pass-wondermp; sslip: ok)

- File: `apps/stickshot-orig/index.html` — “StickShot”; kind: game (StickShot co-op (wonder-stickshot.js WonderMP companion))
- Script srcs in index: `./assets/index-jIGjxjXH.js`, `/assets/wonder-mp.js`, `./wonder-stickshot.js`
- wonder-mp.js: direct `/assets/wonder-mp.js`
- Companion `./wonder-stickshot.js` → `apps/stickshot-orig/wonder-stickshot.js`: usesWonderMP=true, ownServerEntry=true
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- Problems: none

### winkit — PASS (bridge: exempt; MP: n/a; sslip: n/a)

- File: `apps/winkit/index.html` — “winkit”; kind: non-game (winkit agent UI; bridge-exempt Next.js export)
- Script srcs in index: `/apps/winkit/_next/static/chunks/39a9-qdn639k-.js`, `/apps/winkit/_next/static/chunks/39_j1bdzreq0m.js`, `/apps/winkit/_next/static/chunks/turbopack-24i2bhc4klb8l.js`, `/apps/winkit/_next/static/chunks/3qfy96eoyh-ek.js`, `/apps/winkit/_next/static/chunks/2sp104neoi_v-.js`, `/apps/winkit/_next/static/chunks/0cz1d0mv5g_q7.js`, `/apps/winkit/_next/static/chunks/0j1we3cwg31qe.js`
- sslip hosts in index: (none); canonical API URL present: false
- localhost in index: 0 production URL(s) outside bridge; 0 mention(s) inside bridge rewrite regex (allowed)
- Problems: none

### world — PASS (bridge: canonical; MP: n/a; sslip: ok)

- File: `apps/world/index.html` — “Infinite Worlds — A Procedural Universe to Explore”; kind: non-game (Infinite Worlds procedural explorable (no opponent/room gameplay))
- Script srcs in index: `./world-enhance.js`
- sslip hosts in index: 147-224-158-118.sslip.io; canonical API URL present: true
- localhost in index: 0 production URL(s) outside bridge; 1 mention(s) inside bridge rewrite regex (allowed)
- Problems: none

## Fixes needed (app owners — not done in this lane)

- **drive**: add a wonder-mp.js reference (and companion) to `apps/drive/index.html`, e.g. `<script src="/assets/wonder-mp.js"></script>` plus a per-game companion, or a loaded companion with a one-click room entry.
- **dweebs-orig**: add a wonder-mp.js reference (and companion) to `apps/dweebs-orig/index.html`, e.g. `<script src="/assets/wonder-mp.js"></script>` plus a per-game companion, or a loaded companion with a one-click room entry.
- **puckoff**: add a wonder-mp.js reference (and companion) to `apps/puckoff/index.html`, e.g. `<script src="/assets/wonder-mp.js"></script>` plus a per-game companion, or a loaded companion with a one-click room entry.
- **gamewithfam**: legacy-host reference outside the bridge (see detail) — update to the sslip.io / GitHub Pages URL as appropriate.

## Re-run

```bash
node ops/scripts/check-bridge.mjs              # drift + per-app audit (exit 1 on MP gaps)
node ops/scripts/check-bridge.mjs --bridge-only  # legacy drift-only gate (exit 0 today)
node ops/scripts/check-bridge.mjs --mp-warn     # downgrade MP gaps to warnings
node ops/scripts/check-bridge.mjs --json        # machine-readable
node ops/scripts/check-bridge.mjs --report BRIDGE-REPORT.md
```
