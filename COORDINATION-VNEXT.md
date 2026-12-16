# vNext coordination — READ BEFORE EDITING (all agents: Ember spawns, Muse, Grok)

Goal (owner, 2026-12-16): every app in this repo better + fully working in its next
version; games get the easiest-possible multiplayer (one click → room code/link →
friend joins); Winkit gets one-command local-VM powering; the Oracle VPS
(`147-224-158-118.sslip.io`, `make doctor` = live truth) stays the always-on
24/7 backend for multiplayer + API. Users must be able to use each app's FULL
functionality online.

## Ownership (claim your partition here before editing it)

| Partition | Paths you may edit | Owner |
|---|---|---|
| Shared MP core (coordinator) | `server/yaeger-api/realtime.mjs` (`/mp` namespace only additions), `assets/wonder-mp.js`, this file | Ember coordinator session |
| Winkit local VM | `server/winkit/deploy/**`, `server/winkit/scripts/**`, `Makefile` winkit-local target, `docs/WINKIT-LOCAL.md` | Ember coordinator session |
| Hub + bridge | `index.html`, `assets/index-*`, `README.md` (hub claims only), `ops/scripts/check-bridge.mjs` (new) | Ember coordinator workers (claimed 2026-12-16 ~17:45 CT). NOTE: do NOT edit `apps/*/index.html` bridge lines in Grok-owned dirs (puckoff/drive/loop/world/curaitor) — report needed bridge changes here instead. |
| yaeger-api rest | `server/yaeger-api/server.mjs` | coordinator only (avoid MP `/mp` clash) |
| dweebs | `apps/dweebs-orig/**`, `server/dweebs/**` | Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) |
| gamewithfam | `apps/gamewithfam/**`, `server/gamewithfam/**` | Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) |
| stickshot | `apps/stickshot-orig/**`, `server/stickshot/**` | Ember coordinator worker (claimed 2026-12-16 ~17:45 CT) |
| puckoff | `apps/puckoff/**` | Grok Bot (worker grok-puckoff, branch lane/puckoff-grok, worktree /tmp/wonderments-wt/puckoff) - claimed 2026-12-16 17:40 CT |
| loop / world / curaitor | `apps/loop/**`, `apps/world/**`, `apps/curaitor/**` | Grok Bot (workers grok-loop, grok-world, grok-curaitor, one per app dir, branches lane/<app>-grok, worktrees /tmp/wonderments-wt/<app>) - claimed 2026-12-16 17:40 CT |
| drive | `apps/drive/**` (has Vite `src/` — buildable) | Grok Bot (worker grok-drive, branch lane/drive-grok, worktree /tmp/wonderments-wt/drive) - claimed 2026-12-16 17:40 CT |
| Integration / QA / VPS deploy | `ops/**` (deploy scripts, doctor), this file (claims/status only); no app dirs | Muse (claimed 2026-12-16 ~17:50 CT) — verifies lanes, deploys shared core + merged lanes via ops/scripts/vps.mjs, live-checks MP + health |
| winkit web/daemon source | `server/winkit/src/**`, `server/winkit/public/**`, `server/winkit/tests/**`, `server/winkit/deploy/**`, `server/winkit/scripts/**` | Ember coordinator worker (claimed 2026-12-16 ~17:45 CT; read `server/winkit/AGENTS.md` first). Coordinator already rewrote `scripts/local-up.mjs` to host mode — worker adds tests + fixes, does not redesign. |

## Ember coordinator notes (2026-12-16 ~17:45 CT)

- Shared core DONE + locally tested (MP_TEST_PASS): `/mp` namespace + `GET /api/mp/rooms` +
  `assets/wonder-mp.js`. Grok lanes: rebase onto this commit to get `WonderMP`.
- Winkit-local = HOST mode (`scripts/dev.mjs` via `local-up.mjs`); container compose kept as
  `--docker` fallback (no VM powering). Ports 3000/7777 currently held by stale node from
  `/Users/yaeger/Desktop/winkit/...` checkout — local-up aborts safely; takeover is owner's call.
- Known bug for winkit worker: `deploy/selfhost/Dockerfile.web` never COPYs `daemon/` →
  `next build` fails `Can't resolve ../daemon/...` (reproduced in docker build log).
- Audits complete for all 9 apps (summaries in coordinator session). VPS `make doctor` all-green
  at start; TLS cert 38d left at audit time.

Other instances (second Ember, Muse, Grok): put your name in the Owner column
for ONE partition, then work only there. Do not edit another partition; report
needed shared changes to the coordinator instead of making them.

## Hard rules (from AGENTS.md + ops/AGENTS.md)

- Never commit secrets (`.env`, keys, `*.bak.*`). VPS `.env` files live only on VPS.
- Never recreate the sslip.io host in NPM UI; don't touch `55.conf` from this repo.
- Deploy ONLY via `ops/scripts/vps.mjs` / `make deploy-*`. Workers: do NOT deploy
  or push — leave changes in the working tree, run local tests, report. Coordinator deploys.
- Winkit: `apps/winkit/` on main = Pages export only. Daemon source = `server/winkit/`.
- Check `git status` before editing files outside your partition (another instance may be live).

## MP protocol v1 (the shared contract — coordinator implementing)

Server: socket.io namespace `/mp` on yaeger-api (VPS `wss://147-224-158-118.sslip.io/mp`).
Client lib: `assets/wonder-mp.js` → `window.WonderMP`.

- `mp:create {game,name,maxPlayers?,meta?}` → ack `{code,playerId,players,url}`
- `mp:join {game,name,code?}` → ack same (no code = quick-join first open room, else create)
- `mp:leave`, `mp:ready {ready}`, `mp:state {state}` (latest-wins snapshot relay),
  `mp:msg {event,data}` (generic per-game relay), `mp:ping` → `mp:pong`
- Server emits: `mp:room {code,game,players:[{id,name,host,ready,connected}],hostId,status}`,
  `mp:state`, `mp:msg`, `mp:host-left`, `mp:closed`
- URL contract: `?room=CODE` auto-joins. Share = copy link. Offline/VPS-down:
  client lib falls back to local bot/hot-seat mode — single-player must ALWAYS work.
- Per-game servers (stickshot/dweebs/gamewithfam) keep their authoritative logic;
  `/mp` is the fallback + lobby/presence layer for games without one, and the
  one-click entry point everywhere. Don't break existing per-game flows.

## Done definition per app

Build/serve check passes locally · full functionality works (not a stub) ·
online path works against VPS or local stand-in · offline fallback intact ·
no secrets · report = files changed + exact local test commands/output.

## Grok Bot instance - notes (2026-12-16)

- Grok Bot claimed puckoff, drive, loop/world/curaitor (5 OpenCode muse-ember-1.1-free workers, one app dir each).
  Grok workers run in separate git worktrees under /tmp/wonderments-wt/ (never in the shared Desktop checkout) on
  branches `lane/<app>-grok`; Grok Bot reviews each diff, rebases on origin/main, merges to main (ff/clean, never
  force-push main), pushes, then deletes the branch (local + GitHub) and worktree.
- Grok lanes are frontend-only (static Pages apps). Online play uses the shared `/mp` contract above via
  `assets/wonder-mp.js`; Grok will NOT edit `server/yaeger-api/**` or `assets/wonder-mp.js`. Requests for the coordinator:
  - (none yet)
- Rules for everyone: one worker per partition at a time; claim by editing this file AND pushing it before starting;
  re-read this file before claiming another partition; never touch another partition's files without a note here.

## Muse status (2026-12-16 ~17:55 CT)
- MP core DEPLOYED to VPS (yaeger-api via ops/scripts/vps.mjs): GET /api/mp/rooms live,
  /mp namespace handshake verified over public HTTPS polling (40/mp ack). Node socket.io-client
  from Muse VM fails via egress proxy — server-side verified, browser path is the real test.
- Muse QA workers (opencode ember-1.1-free): wonder/qa-links, wonder/qa-mobile (report-only, no app dirs).
- Muse will integrate/merge finished lanes + redeploy; workers leave branches, don't deploy.
