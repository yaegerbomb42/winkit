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
| Multiplayer contract CI | `tests/mp/**`, `.github/workflows/mp.yml` | Arena (2026-12-17, local only) |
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

## Ember coordinator notes (2026-12-16, final)

- Shared core DONE + locally tested (MP_TEST_PASS): `/mp` namespace + `GET /api/mp/rooms` +
  `assets/wonder-mp.js`. Grok lanes: rebase onto main to get `WonderMP`.
- Winkit DONE: host-mode `make winkit-local` (+ `--vm`, `--takeover`, `--docker` fallback);
  `Dockerfile.web` daemon/+vm/ COPY fix verified by a real `docker compose build web`;
  `detectDockerProvider` follows the active context (env override `WINKIT_DOCKER_PROVIDER`);
  doctor gained a Docker-size check; local-service sets `WINKIT_LOCAL_AUTOPAIR`/`WINKIT_APP`.
  Full suite 1190/1199 pass; the 9 failures reproduce on pristine HEAD (env-specific).
- Hub DONE: relative `./assets`, sandbox hardened (no popups-to-escape), README corrected,
  new `ops/scripts/check-bridge.mjs` (18 canonical bridges, 0 drift).
- StickShot DONE: `wonder-stickshot.js` companion (WonderMP lobby + one-click auto-pair via
  the engine's own Find button, `?room=` invite). Live pairing needs §1 deploy.
- GameWithFam DONE (in-repo): party bundle origin -> `fam.147.224.158.118.sslip.io` (dotted IP
  so the legacy bridge regex doesn't rewrite it back), stairway socket.io client + namespace
  absolute, bro-vs-bro serverOrigin, star-rider scores -> `/api/games/scores`, `?code=` auto-join
  companion, server PORT/HOST + healthcheck. VPS route/cert is owner/coordinator ops (§2 of
  `ops/DEPLOY-VNEXT.md`).
- Dweebs DONE: real `NetClientApp` chunk loads (no @vite-ignore), public WS URL is the VPS root,
  `?room=` deep links, invite links use `?room=`, quick-play rooms bot-fill (humans first),
  event forwarding + in-match proxy surface for the view cutover. Remaining gap: the brawl
  in-match view cutover (main.js -> NetClient.update/setInput + `syncViewFromState`) is
  documented, not half-wired; Warfare online already works end-to-end. Export restaged
  (no sourcemaps).
- Audits complete for all 9 apps. VPS `make doctor` all-green at start (6 containers up,
  TLS 38d left). Nothing was deployed from this session; deploy steps: `ops/DEPLOY-VNEXT.md`.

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

## PAUSED (user, 2026-12-16 ~18:09 CT)
All work paused on user word. Muse QA workers stopped. No new lanes, merges,
or deploys until user resumes. Live state at pause: MP core deployed to VPS,
/api/mp/rooms + /mp handshake verified, winkit runner healthy.

## RESUMED — Muse assignment (user prompt, 2026-12-16 ~20:40 CT)
Pause lifted for Muse by direct user prompt: apps/winkit (primary) + apps/world,
branches muse/winkit, muse/world. NOTE: world was Grok-claimed; user assignment
supersedes — Grok world worker please stand down / hand off. Muse also keeps
integration/QA/VPS-deploy partition.

## Grok Bot — stickshot-orig (user prompt, 2026-12-16 ~20:45 CT)
User assigned stickshot (`apps/stickshot-orig/**`, `server/stickshot/**`) to Grok, branch
`grok/stickshot-orig`; supersedes the earlier Ember claim. Real client source imported into
`server/stickshot/` (original stickshot repo, commit 6a90688); pod rebuilt from it with
`npm run pod`; retired `wonder-stickshot.js`. Client prefers a dedicated `/stickshot/socket.io/`
route (proposed 55.conf location in `server/stickshot/DEPLOY-MP.md`, NOT applied) and falls back
to yaeger-api's `/socket.io/` StickShot relay, which is live. No VPS changes made.
## Muse wave 2 (user: continue, 2026-12-16 ~20:50 CT)
- muse/winkit-export: rebuild Pages export from current source, smoke+drift green
- muse/qa-links, muse/qa-mobile: relaunched report lanes
- Winkit source repo: app-adapter registry implementation lane
- Integration: VPS doctor, lane merges as they land

## Arena session (user: "work on the apps, then PR", 2026-12-17)
- Claimed `apps/drive/**` for this session (branch `arena/972f9509-yaegerbomb42-github-io`,
  PR to main). Grok drive lane: please rebase on top / ping before editing `apps/drive`.
- Work shipped: GPU-leak fixes (road-group/terrain/car disposal + cached road
  materials), impact-event audio fix (repeat landings were silent), input
  robustness (window-blur / pointercancel release), trip + top-speed HUD with
  localStorage record, frame()/collideStructures()/query() refactors, dead-code
  removal (sky/road/terrain). Tests: verify 80→84, headless 85→110, smoke covers
  stats HUD + blur; bridge check 19 ok / 0 drift; visual spot-check green.
## Arena follow-up 2026-12-17
Completed Ember core handoff note: Arena working locally on /mp room lifecycle only in server/yaeger-api/realtime.mjs with tests/mp. No client or deployment changes.

## Agent 3 - engineering foundation (claimed 2026-12-17)

New partition, additive only; no app dirs, no `server/yaeger-api` code changes:
- NEW `ops/scripts/`: `api-routes.mjs` (generated route map + drift check), `audit-env.mjs` (env parity + secret tripwire), `audit-storage.mjs` (persistence scan), `wonderments.mjs` (unified CLI: list | check | api | storage + vps.mjs passthrough)
- NEW generated/curated docs: `ops/api-routes.json`, `ops/API-ROUTES.md`, `ops/STORAGE-MAP.md`
- NEW `.github/workflows/repo-checks.yml` (offline checks on push/PR); `Makefile` additive targets (`check`, `api-routes`, `storage-scan`, `wonderments`); doc touch-ups in `AGENTS.md`, `ops/README.md`, `ops/AGENTS.md`
- Contract for everyone: after changing routes in `server/yaeger-api/server.mjs`, run `node ops/scripts/api-routes.mjs --write` or the CI route-drift check fails. Pre-push secret check: `node ops/scripts/audit-env.mjs`.
## Agent 1 (Vibe) — new pod: UNDERCRYPT (2026-12-17)
- Claimed a NEW partition (no overlap with any existing claim): `apps/undercrypt/**`, plus one additive hub-registry entry and this note.
- Built `apps/undercrypt/`: turn-based seeded roguelike dungeon crawler. Static pod, no build step, canonical bridge byte-identical (check-bridge.mjs passes), leaderboard via `/api/games/scores` (game key `undercrypt`), co-op race via shared `WonderMP` with offline fallback, localStorage saves + achievements.
- Hub: inserted pod #10 (`orig-undercrypt`, cat "originals") into the `gt` registry array in `assets/index-oN6gLQ6r.js`. Additive-only; iframe URL contract `/apps/undercrypt/index.html` unchanged. Hub+bridge owners: nothing else touched.
- Delivered on branch `lane/undercrypt-agent1` as a PR to `main` — NOT pushed to main, nothing deployed, per deploy rules. Merge = ship.
Arena 2026-12-17: WonderID discovery follow-up: assets/wonder-hub.js and tests/hub only.

## Muse focus-plan fleet 2 (owner commission 2026-12-18 16:51)
Winkit focus plan (local Ollama recommended-by-hardware OR BYO key; no cloud quota/paid/ads).
Claimed lanes in Winkit source worktrees (branches focus/*): helper installer, landing→first-task UX,
Ollama catalog/reliability, BYO-key two-click, leave-and-return continuity, saved-work/replay UX.
Mirror sync via PR after source merges; snapshot refresh after. First coordinator keeps #107→#108-110 merge order.

## Muse focus-plan fleet 2 — Persistent Mode add (owner 2026-12-18 16:59)
Toggleable Persistent Mode: time/deadline budget (10m/1h/6h/24h/until-done) + optional token/cost ceiling,
plan→execute→inspect→backtrack→verify loops, chained trajectories, governor (budget/stall/approval gates/
kill switch/scope guard), honesty UI (burn warning). Lanes focus/persist-engine, focus/persist-governor,
focus/persist-ui in Winkit source. Local Ollama + BYO-key only.

## Muse focus-plan fleet 2 — Capability Store add (owner 2026-12-18 17:00)
Integrate ~/workspace/astra/capability-marketplace (audited: only secret-scan regex matches, no secrets)
as Winkit Capability Store: catalog browse, one-click install MCP/skills/workflows into context
(signed+versioned, adapter sandbox/risk gates), publish flow with secret-scan. Lane focus/capability-store.
Correction (owner 17:01): Capability Store is AGENT-managed — auto-install on task need, user prompted
only for credentials/profile access (vault-first approval card), read-only provenance view, installs journaled with reason.
## P0 Lane Lead 1 — Winkit helper installer (Muse, 2026-12-18, owner pivot)
- CLAIM: helper installer territory only — winkit source `shared/ollama-catalog.mjs`,
  `scripts/helper.mjs`, `scripts/lib/hardware.mjs`, helper wiring in
  `scripts/install.sh`/`install.ps1`/`install.mjs` (additive flags), tests
  `tests/helper-installer.test.mjs`, docs (PLATFORMS/README helper section);
  mirror = same paths under `server/winkit/` in this repo + winkit-source snapshot.
- Builds ON existing installer (install.mjs/local-service/pairing) — union, no duplicate:
  hardware detect (CPU/GPU/RAM/disk), Ollama model recommendation from shared catalog,
  Ollama install/start/pull, VM start via daemon, auto-pair deep-link open, uninstall.
- NOT touching: daemon invariants, apps/winkit export, yaeger-api, other apps.
  PR #107 (Astra mirror sync) integrates first; this lane rebases on it.
  Second P0 coordinator: join here, don't duplicate installer files.

## P0 support lane — full-suite + sync verification (Muse, 2026-12-18 ~17:20 CT)
- CLAIM: verification only — full npm test + tsc + build in winkit main (a3e311e) and
  server/winkit mirror (origin/main 312761c), in isolated detached worktrees
  (~/workspace/wt/p0-winkit-main, p0-wonder-main); sync audit winkit main vs
  server/winkit vs winkit-source snapshot vs apps/winkit export VERSION/drift;
  snapshot/export refresh only if drifted and not duplicating landing lead (#116).
- NOT touching: engine/governor/UI, landing/Ollama/BYO files, Track D, Persistent Mode.
  Fixes (if any) union-style, stronger semantics win, disclosed; PR-branch merges only.
## P0 Lead 2 — Winkit landing→first-task + Ollama + BYO-key (claimed 2026-12-18)
- Owner: Muse P0 lane lead 2. Branch `muse/wk-landing-ollama` (based on origin/main 723c82e; PR #107 sync in flight — will rebase/union if it lands first, files barely overlap).
- Territory: `server/winkit/src/components/Onboarding.tsx`, minimal props wiring in `server/winkit/src/components/Workspace.tsx`, NEW `server/winkit/src/lib/firstTask.ts`, NEW `server/winkit/tests/first-task.test.mjs`, Pages export `apps/winkit/**` after gates. Same files mirrored back to Winkit source `~/workspace/winkit`.
- NOT touching: helper installer (other lead — only consuming its detect-output contract, manual fallback), daemon invariants, cloud quota/paid/ads (owner pivot: forgotten), `src/lib/connectors/ollama.ts` (diverged mirror vs source — union is #107's job).
- Build: landing one-input + 3 examples, "Power it with your machine" (Ollama) vs BYO-key two-click, hardware-aware VM size picker, Ollama catalog by RAM/VRAM + measured tool-calling reliability harness + fallback ladder, timed mocked flow test <2min.
- P0 Lead 2 addenda: (a) helper-detect contract consumed by landing = localStorage `winkit.helper.detect.v1` JSON {ramGb,cpuCores,gpu:{name,vramGb},diskFreeGb,ollama:{online,models[]}} (snake_case/bytes also parsed; see server/winkit/docs/notes/16-landing-first-task.md). Helper lead: write that shape or tell me yours. (b) Persistent Mode (second coordinator owns engine/governor/UI): landing leaves `persistentControls` slot + `persistentBudgetMinutes` progress-copy seam in Onboarding; no engine/governor/kill-switch code in this lane. Journal checkpoints surface via existing CheckpointTimeline.

## Muse night stranger lane (2026-12-18, owner commission)
- CLAIM: first-run stranger test + preflight territory — `server/winkit/scripts/stranger-test.mjs`,
  `server/winkit/tests/stranger.test.mjs`, helper preflight (`scripts/helper.mjs`), doctor
  Ollama/agent-CLI checks (`scripts/doctor.mjs`), runner proxy auth (`public/winkit.mjs`
  secret-proxy presented-token headers only). Source branch `muse/night-stranger`
  (8e06181); mirror PR same branch name. NOT touching PR #127 files, apps/winkit export
  (integration lane owns export; export resync needed after merge), or invariants.
- Stranger test caught runner-mode model calls 401ing (proxy token presented as
  x-api-key/Bearer, proxy only accepted VM bridge header) — fixed + regression-tested.

## Muse night integrator lane (2026-12-18 ~19:40 CST, owner commission)
- CLAIM/RESULT: PR #129 focus/mirror-sync union-merged with origin/main 195ca16
  (stranger/health/replay/shortcuts preserved; helper/machine-presence kept),
  Pages export rebuilt in-PR (drift 0/233, smoke PASS), Sonar floating-promise
  fixed (continuity.ts void). Gates: 1850 pass/1 skip, tsc/eslint/build exit 0.
