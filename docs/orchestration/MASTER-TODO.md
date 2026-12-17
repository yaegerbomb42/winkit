# Master TODO — 9 apps to a completed state

> Author: SubQ (Savant 1.4 Free) · Written 2026-12-16 · Snapshot of `main` @ `ada2adb` ("coord: PAUSED on user word")
> Companion files: `WORKER-BRIEFS.md` (agent prompts) · `apps.status.json` (machine-readable state)
> Authority order: live repo > `COORDINATION-VNEXT.md` (ownership) > `ops/AGENTS.md` (VPS rules) > this doc.
> This doc is read-only analysis. It changes nothing in any claimed partition.

---

## 0. Ground truth (verified this session)

| Fact | Value |
|---|---|
| GitHub repo | `yaegerbomb42/yaegerbomb42.github.io`, default branch `main` |
| Live hub | https://yaegerbomb42.github.io (HTTP 200) |
| Pod base | `https://yaegerbomb42.github.io/apps/<slug>/` — all 9 returned HTTP 200 |
| VPS | Oracle, `147.224.158.118` (`instance-20260206-2120`), public base `https://147-224-158-118.sslip.io` |
| VPS access | `yaeger-vps` (ubuntu, admin, break-glass) · `yaeger-agent` (agent user, least privilege) |
| Deploy CLI | `node ops/scripts/vps.mjs` / `make deploy-*` — nothing else |
| Sprint state | **PAUSED by owner at ~18:09 CT**. No lanes, merges or deploys until resumed. |
| Multiplayer contract | socket.io namespace `/mp` on yaeger-api via `wss://147-224-158-118.sslip.io/mp`, client lib `assets/wonder-mp.js` (`window.WonderMP`) |
| Backend sources | `server/yaeger-api` · `server/winkit` · `server/dweebs` · `server/gamewithfam` · `server/stickshot` |
| Hub rule | pods are lazy-loaded sandboxed iframes; each has an icon-only external-link button to `/apps/<slug>/` |

Ownership lanes (from `COORDINATION-VNEXT.md`, authoritative):
Ember coordinator session → MP core, hub+bridge, winkit local VM, dweebs, gamewithfam, stickshot, winkit web/daemon.
Grok Bot → puckoff, drive, loop, world, curaitor. Muse → integration/QA/VPS deploy.

Maturity legend used below: **[E]** staged export only · **[S]** real source in repo · **[B]** backend/server source in repo · **[D]** deployed/running on VPS · **[T]** has tests.

---

## 1. `apps/curaitor` — Pulse, personal feed curator

- Lane owner: Grok Bot (`lane/curaitor-grok`) · Maturity: **[E]**
- What it is: AI taste engine / curated content feed ("Curated content from every domain you care about, surfaced with context and insight").
- Current state: Lovable-generated Vite export. `index-*.js` 452 K minified + `index-*.css` 64 K + 6 hero JPGs (~24–56 K each) + `placeholder.svg` + `robots.txt` + favicon. API bridge injected. **No source, no README, no tests, no manifest/service worker.** OG tags still say "Lovable App / Lovable Generated Project".
- Where it should go: a real, maintainable app with source in the monorepo, working AI curation against yaeger-api, offline fallback, PWA, and tests.

### Master TODO
**Source & build**
- [ ] Recover the Lovable source (owner account) or reconstruct from the bundle; land it at `apps/curaitor/src/` with `package.json`, lockfile, Vite config.
- [ ] Add `build` script that stages the export into `apps/curaitor/` (same shape as `apps/drive` via `scripts/publish.mjs`).
- [ ] Keep the current export until the rebuilt pod passes smoke (no live breakage).
- [ ] Verify the bridge hash with `node ops/scripts/check-bridge.mjs` after any HTML change.

**Branding & polish**
- [ ] Replace OG/meta tags ("Lovable App") with Pulse branding; add `theme-color`, proper favicon, remove `placeholder.svg`.
- [ ] Add `manifest.webmanifest` + icons; add a service worker (offline shell).

**Features & logic**
- [ ] Real curation flow: topic onboarding, taste profile, save/like/dismiss, feed ranking, item detail view.
- [ ] AI calls through yaeger-api (`/api/llm/chat`) with graceful degradation when VPS/offline (localStorage fallback).
- [ ] Loading / empty / error states for every async surface; retry affordances.
- [ ] Persistence (IndexedDB or localStorage) of taste profile + saved items.
- [ ] Shareable feed/deep links.

**Quality**
- [ ] Accessibility pass: keyboard nav, focus order, contrast, alt text, reduced motion.
- [ ] Responsive pass (mobile 375 px → desktop) and image lazy-loading.
- [ ] Lighthouse ≥ 90 on perf/a11y/best-practices; zero console errors.
- [ ] Unit tests for ranking/taste logic + one Playwright smoke (pod loads, feed renders, offline fallback).

**Ops & docs**
- [ ] README: what it is, dev/build/deploy, architecture.
- [ ] Confirm hub tile/icon and external link work; redeploy via Pages push.

---

## 2. `apps/drive` — DRIVE, procedural mountain skyway racer

- Lane owner: Grok Bot (`lane/drive-grok`) · Maturity: **[S] [T]**
- What it is: Three.js racing game on procedural mountain roads.
- Current state: full TypeScript source (`src/` 9 modules, ~2 146 lines: main, audio, cameras, road, noise, car, sky, vehicle, terrain). Vite + three. Scripts: `test` (verify), `test:runtime` (headless), `test:app` (smoke), `test:visual` (shots), `build` = `tsc --noEmit && vite build && node scripts/publish.mjs`. `index.src.html` is the dev entry; `index.html` is the staged export. **No README, no CI, no multiplayer, no PWA.**
- Where it should go: a polished racer with documented architecture, CI-enforced tests, mobile controls, and MP time-trial/head-to-head through the shared `/mp` contract.

### Master TODO
**Build & tests**
- [ ] `npm ci && npm run verify` in a clean worktree; record failures; fix until green.
- [ ] Add `.github/workflows/drive-ci.yml` (typecheck + tests + upload visual shots as artifact).
- [ ] Guard the publish step: refuse to stage if `tsc` or tests fail.

**Features & logic**
- [ ] Touch controls (throttle/brake/steer) + gamepad support; pause/resume; restart.
- [ ] Settings (graphics quality, audio mute persisted), high-score board (localStorage + `/api/games/scores` when online).
- [ ] Multiplayer: ghost/head-to-head lobby via `WonderMP` (`?room=CODE` auto-join); bots when offline; never break single-player.
- [ ] Checkpoint/lap logic review; deterministic seed per track + share seed.

**Quality**
- [ ] Perf pass: draw-call count, `devicePixelRatio` cap, mobile frame budget.
- [ ] A11y: keyboard driving, reduced motion, focus states on menus.
- [ ] Audio: mute toggle + persistence; no autoplay violation.

**Ops & docs**
- [ ] README: controls, architecture, test commands, publish flow.
- [ ] Bridge check after HTML changes; hub QA; monthly rebuild note.

---

## 3. `apps/dweebs-orig` — DWEEBS knockout brawl

- Lane owner: Ember coordinator worker · Maturity: **[E] [B] [D]**
- What it is: "emotionally unstable. Collectibly adorable." physics knockout brawler.
- Current state: staged export (PWA with `manifest.webmanifest` + `sw.js`, socket.io MP, bridge injected). **The export is older than the source**: `server/dweebs/` is a full Vite+Vitest project (with soak tests, `server/index.js`, `warfare.js`, `WHY.md`, `COORDINATION.md`). VPS runs `dweebs-server` (:8787 internal, default upstream `/`).
- Board status: "Dweebs DONE: real NetClientApp chunk loads, public WS URL is VPS root, `?room=` deep links, invite links, quick-play bot fill, event forwarding + in-match proxy surface. **Remaining gap: brawl in-match view cutover** (main.js → NetClient.update/setInput + syncViewFromState) documented, not half-wired. Export restaged (no sourcemaps)."
- Where it should go: pod rebuilt from current source, in-match view cutover completed, online brawl fully playable end-to-end.

### Master TODO
**Source & build**
- [ ] Rebuild the pod from `server/dweebs` with `VITE_SERVER_URL=https://147-224-158-118.sslip.io/`; stage into `apps/dweebs-orig/` (or rename to `apps/dweebs` and archive the old export with a dated note).
- [ ] Document the one export pipeline in the app README; never hand-edit the staged bundle.

**Multiplayer (finish the gap)**
- [ ] Complete the in-match view cutover: `main.js` → `NetClient.update/setInput` + `syncViewFromState`.
- [ ] End-to-end matrix: create room, join via `?room=`, reconnect after drop, host migration, bot fill, leave/close.
- [ ] Verify `welcome` from `wss://147-224-158-118.sslip.io/` on the live pod (no `NetClientApp.js` 404).

**Quality**
- [ ] `npm test` (vitest) + soak test green; add a Playwright smoke (pod loads, quick play starts).
- [ ] Service worker cache versioning + update flow; manifest icons/sizes correct.
- [ ] Mobile controls/performance pass.

**Ops & docs**
- [ ] README: how to build, stage, deploy client (Pages) and server (`make deploy-dweebs`).
- [ ] Server deploy only after owner approval; update `ops/services.json` if routes change.

---

## 4. `apps/gamewithfam` — FamGame party engine

- Lane owner: Ember coordinator worker · Maturity: **[E] [B] [D]**
- What it is: family party-game engine with 8 sub-games + mindgames.
- Current state: `index.html` + minified `assets/index-*.js` (892 K) + `index-*.css` (108 K), `wonder-gwf.js` bridge, fonts from Google. Sub-games: `games/` arcane-matrix, autonomous-souls, bro-vs-bro, dweebs/, stairway-shootout, star-rider/, stickshot/, void-warden; plus `mindgames/` (vanilla JS). Socket.io MP. Server: `server/gamewithfam` (TS), container `gamewithfam-server` published **publicly on 0.0.0.0:3003** (flagged in inventory — bypasses the proxy).
- Board status: bundle origin moved to `fam.147.224.158.118.sslip.io` (dotted IP survives the legacy bridge regex), stairway socket.io namespace absolute, bro-vs-bro serverOrigin, star-rider scores → `/api/games/scores`, `?code=` auto-join, server PORT/HOST + healthcheck done **in repo**. **VPS route/cert is pending (§2 of `ops/DEPLOY-VNEXT.md`)**.
- Where it should go: one-click party (create room → share code/link → friend joins on any device), all sub-games working online, server behind TLS, no public port.

### Master TODO
**Deploy (blocked on owner/coordinator)**
- [ ] Execute `ops/DEPLOY-VNEXT.md` §2: add `56.conf` NPM host for `fam.147.224.158.118.sslip.io` → `172.17.0.1:3003` (WS upgrade headers), issue cert, reload proxy after `nginx -t`.
- [ ] Change compose publish `0.0.0.0:3003` → `172.17.0.1:3003`; redeploy server.
- [ ] Update `ops/services.json` publicPath/healthUrl; verify `curl -sI https://fam.147.224.158.118.sslip.io/` → 200 and socket.io polling handshake.

**Source & build**
- [ ] Recover/rebuild the main bundle from source; document the sub-games' build model.
- [ ] Bundle diet: 892 K JS → lazy-load each sub-game; drop unused deps.

**Features & logic**
- [ ] Unified lobby: room code, copy link, `?code=`/`?room=` auto-join, player presence/ready, host controls.
- [ ] Decide per game: authoritative per-game server vs shared `/mp` contract (avoid split-brain); document which uses what.
- [ ] QA matrix for all 8 games + mindgames: solo, 2-player online, mobile, reconnect, end-of-game.

**Quality**
- [ ] Integration test for the socket server (join/leave/state) + Playwright smoke per game.
- [ ] A11y + responsive pass on lobby and each game.
- [ ] Error states when the VPS is down (offline fallback).

**Ops & docs**
- [ ] README: games list, how to run locally, deploy both halves.
- [ ] Monitor `/socket.io/` via the fam host; remove the public :3003 exposure.

---

## 5. `apps/loop` — Loop, infinite video discovery

- Lane owner: Grok Bot (`lane/loop-grok`) · Maturity: **[E]**
- What it is: "Infinite discovery across YouTube and the adult tube engines — search, scroll, watch."
- Current state: Next.js static export: hub `index.html` + `watch/` sub-app (`__next.*` payload files). **No `YAEGER_API_BRIDGE` injection** (the only pod besides winkit without it), no manifest, no service worker, no README.
- Where it is: static export only; deep link `/apps/loop/watch/` needs verification under the `/apps/loop/` base path.
- Where it should go: a self-contained pod with the same bridge/offline guarantees as the others, age-gating, robust embed error handling, PWA, and tests.

### Master TODO
**Bridge & offline**
- [ ] Do **not** inject the bridge: `apps/loop` is a canonical exception (`ops/scripts/check-bridge.mjs`) because both `index.html` and `watch/index.html` call the VPS API directly (`const API = "https://147-224-158-118.sslip.io"`). Document this design in the README instead.
- [ ] Offline fallback: cached shell + clear message instead of blank screen (VPS unreachable today means empty feed).

**Routing & build**
- [ ] Verify `watch/` works from `/apps/loop/watch/` on Pages (basePath/assetPrefix/relative assets); fix `_next` asset paths if broken.
- [ ] Document the export pipeline (Next config, export command) and add a rebuild script.

**Features & logic**
- [ ] Age gate / content notice + remember choice; privacy note.
- [ ] Provider search with graceful fallbacks when embeds are blocked/offline; error cards with retry.
- [ ] Watch history/favorites (local persistence), share link.

**Quality**
- [ ] Manifest + service worker (PWA installable).
- [ ] A11y: keyboard navigation, focus trap in player, reduced motion.
- [ ] Perf: lazy thumbnails, image sizing, no layout shift.
- [ ] Playwright smoke: hub + watch deep link; zero console errors.

**Ops & docs**
- [ ] README (incl. content policy note); hub tile/icon QA.

---

## 6. `apps/puckoff` — puckOFF arena combat

- Lane owner: Grok Bot (`lane/puckoff-grok`) · Maturity: **[E] [D]**
- What it is: 3D arena combat ("Smash, stomp, and knockout opponents… collect rare icons, climb the ranks").
- Current state: CRA production build only (`static/js/main.*.js` minified 1.9 M total + css + LICENSE), `manifest.json`, `privacy.html`, `ads.txt`, `_headers` (Netlify-style file that GitHub Pages ignores), socket.io MP, bridge injected. **33 MB total: ~19 MB icons + ~11 MB images + 1.9 MB code.** No source in repo. Server stack appears to be the puck-battle-arena NPM data dir on the VPS.
- Where it should go: reproducible source, an asset budget under ~5 MB, working multiplayer rooms, valid privacy/ads compliance, tests, README.

### Master TODO
**Source & build**
- [ ] Recover the original CRA source (owner) → `apps/puckoff/src/`; reproduce the build; keep the current export as fallback.
- [ ] Add build script + lockfile; document staging into `apps/puckoff/`.

**Assets (biggest win)**
- [ ] 30 MB → <5 MB: convert icons/images to WebP/AVIF at needed sizes, delete duplicates, lazy-load.
- [ ] Review `_headers` (ignored by Pages): either remove or convert intent into a Pages-compatible mechanism; add CSP notes.

**Multiplayer**
- [ ] Verify the authoritative server path and room/matchmaking flow; reconnect + host migration; `?room=` invites.
- [ ] Prefer the shared `/mp` lobby contract where the per-game server isn't authoritative.

**Compliance & quality**
- [ ] Update `privacy.html` (current stack, cookies/ads), validate `ads.txt`, add contact page if required.
- [ ] PWA manifest/icon consistency; offline shell.
- [ ] Tests: unit (game logic if source recovered) + Playwright smoke (menu → match start).
- [ ] A11y basics on menus/HUD; mobile perf pass.

**Ops & docs**
- [ ] README: source, build, deploy, server topology; note the NPM data dir dependency.

---

## 7. `apps/stickshot-orig` — StickShot

- Lane owner: Ember coordinator worker · Maturity: **[E] [B] [D]**
- What it is: stick-figure shooter with co-op multiplayer.
- Current state: only 3 staged files (`index.html` 24 K, `assets/` 636 K, `wonder-stickshot.js` 8 K companion). Relay server source `server/stickshot/` (server/, shared/, deploy/), container `stickshot-mp` (:3790), health `/stickshot-healthz`, game host `stickshot.swarmagents.codes` via NPM.
- Board status: "StickShot DONE: `wonder-stickshot.js` companion (WonderMP lobby + one-click auto-pair via the engine's own Find button, `?room=` invite). **Live pairing needs §1 deploy.**"
- Where it should go: client source recovered and in the monorepo, rebuilt pod, pairing verified live, README + tests.

### Master TODO
**Source & build**
- [ ] Recover the client source (Wonder build origin; owner may have it) → monorepo, rebuild, stage.
- [ ] Keep `wonder-stickshot.js` companion documented; don't hand-edit the minified assets.

**Multiplayer**
- [ ] After §1 deploy: verify one-click pairing and `?room=` invite live, two devices.
- [ ] Reconnect/leave room; offline bot mode intact.

**Quality**
- [ ] Manifest/PWA; mobile controls; perf.
- [ ] Playwright smoke (pod loads, Find Co-Op visible).
- [ ] README: source, build, relay deploy (`make deploy-stickshot`), NPM host note.

**Ops**
- [ ] Validate relay health `/stickshot-healthz`; cert/renewal for `stickshot.swarmagents.codes` covered by NPM.

---

## 8. `apps/winkit` + `server/winkit` — Winkit agent-VM platform

- Lane owner: Ember coordinator session/worker · Maturity: **[S] [B] [D] [T]**
- What it is: "Agents with their own computer." VM-backed agent platform with daemon, web UI, providers, persistence, catalog, computer-use.
- Current state: `apps/winkit/` is the Next.js static export (555 files) and carries its own `AGENTS.md`, `WHY.md`, `TODO.md`. **TODO: 48 checked / 1 open** (pluggable user/company app adapters; `winkit-plugins` meta-MCP shipped, general adapter frame open). Daemon source lives on `winkit-source` branch, mirrored at `server/winkit/` (full Next.js project + `vm/`, `daemon/`, `tests/`, `deploy/`). VPS runner `winkit-runner` (:7777) healthy at `/winkit/health`. Board: host-mode `make winkit-local` shipped; `Dockerfile.web` fix verified by a real compose build; `detectDockerProvider` follows active context; doctor gained Docker-size check. **Full suite 1190/1199 pass; 9 failures reproduce on pristine HEAD (env-specific).** CI: `.github/workflows/winkit-ci.yml`.
- Where it should go: deterministic green test suite, the last TODO designed and implemented, export/source parity enforced, security reviewed, one-command local VM + 24/7 runner documented.

### Master TODO
**Tests & CI**
- [ ] Triage the 9 env-specific failures: fix or explicitly skip with reason + issue link; suite must be deterministic in CI.
- [ ] Ensure `winkit-ci.yml` runs lint, typecheck, tests, catchgate; make it required.

**Features**
- [ ] Last TODO: design note for pluggable app adapters (GUI vision / browser DOM / native code), then a scoped implementation with the `winkit-plugins` meta-MCP.
- [ ] End-to-end auth/pairing: sign-in, session cookies, `/auth/pair`, VM screen takeover/approval.
- [ ] Compute lifecycle: dual-ceiling clamp, hot-update vs recreate, VPS proxy mode (`/api/compute/*`).

**Security**
- [ ] Audit `ALLOWED_HOSTS`/`ALLOWED_ORIGINS`, cookie flags, seccomp/`--cap-drop=ALL`, secret vault (`npm run vaultaudit`), dependency scan (`catchgate`).
- [ ] Confirm no provider keys ever leave the host vault.

**Persistence**
- [ ] Drizzle migrations checked in; Postgres optional path tested; IndexedDB fallback tested; daemon journal ring-buffer/retention (`npm run retention`).

**Parity & quality**
- [ ] `pagesguard` in CI: `apps/winkit` export must match a build of `server/winkit`.
- [ ] Fix `package.json` name (`nextjs-postgresql-template` → `winkit`).
- [ ] UI smoke (`npm run smoke:ui`) + gauntlet green.

**Ops & docs**
- [ ] README: quickstart (`make winkit-local`), deploy (`make deploy-winkit`, branch flow), architecture.
- [ ] Deploy runner only with owner approval; verify `/winkit/health` after.

---

## 9. `apps/world` — Infinite Worlds

- Lane owner: Grok Bot (`lane/world-grok`) · Maturity: **[E]**
- What it is: "Every visitor receives a unique, explorable procedurally generated world with its own geology, climate, ecosystems and ruins."
- Current state: **one 836 KB `index.html`** (inline JS/CSS) + injected bridge. No source project, no README, no tests, no manifest/service worker. Live.
- Where it should go: maintainable source modules, deterministic seeds, share/save worlds, PWA, performance budget, documented.

### Master TODO
**Source & build**
- [ ] Extract the inline code into `src/` modules (rng, geology, climate, biomes, ruins, renderer) with a build that emits the single-file pod (keep it deployable as one file if desired).
- [ ] Document the generator algorithm and data model.

**Features & logic**
- [ ] Seed in URL (`?seed=`) + share link; deterministic generation test for the same seed.
- [ ] Save/visited-worlds list (local persistence); regenerate button.
- [ ] Optional: minimap/legend, biome info panel.

**Quality**
- [ ] Perf budget: generation time, LOD/chunking, mobile FPS; cap devicePixelRatio.
- [ ] A11y: keyboard controls, reduced motion, readable contrast.
- [ ] Manifest + service worker (offline generation works fully offline).
- [ ] Tests: seed determinism, generation invariants (no NaN, bounds).

**Ops & docs**
- [ ] README: controls, algorithm, build/deploy.
- [ ] Bridge check; hub QA.

---

## 10. Cross-cutting workstreams

### 10.1 Shared multiplayer core (`/mp`) — Ember coordinator owns
- [x] `/mp` namespace + `GET /api/mp/rooms` deployed and handshake-verified over public HTTPS polling.
- [ ] Browser-path verification from a real device/browser (the VM egress proxy prevented Node client verification).
- [ ] `assets/wonder-mp.js` API docs + offline/bot fallback tests.
- [ ] Adopt `/mp` lobby in every game that lacks an authoritative server (drive, world?, party games where appropriate) via `?room=CODE`.
- [ ] Presence/ready/host-migration/reconnect test matrix.

### 10.2 Hub + bridge
- [x] Relative `./assets`, sandbox hardened, README corrected, `check-bridge.mjs` (18 canonical bridges, 0 drift).
- [ ] Hub tile QA for all 9 (icon, title, external link, lazy iframe).
- [ ] Run `check-bridge.mjs` in CI on every HTML change.

### 10.3 VPS reliability & cleanup (owner-approved workstream, read-only first)
- [ ] Baseline: `make doctor`, `status`, `inventory`; capture disk/containers/timers.
- [ ] Inventory every container/image/volume/cron/listener and map it to `ops/services.json`; mark dead vs live.
- [ ] Remove dead containers/images/volumes and orphaned directories **only after owner approval** (weekly backups exist: Sun 04:17 → `~/backups/weekly`).
- [ ] Reliability: restart policies, healthchecks, log rotation, disk alerts, TLS renewal path verified (nightly 03:17).
- [ ] Close the public `0.0.0.0:3003` exposure (§4 gamewithfam).
- [ ] Keep the hand-written `55.conf` intact; never recreate the sslip host in the NPM UI.
- [ ] Update `ops/inventory.md` + `ops/services.json` after changes.

### 10.4 CI/QA
- [ ] Per-app build+test matrix (drive, dweebs, winkit, gamewithfam server, stickshot relay).
- [ ] Link/console smoke over the 9 live pods (Playwright).
- [ ] Weekly `make doctor` report artifact.

### 10.5 Docs & hygiene
- [ ] One README per app (all 9) + `docs/orchestration/` index.
- [ ] Archive clearly the "*-orig" apps (rename or document why the suffix stays).
- [ ] Keep `COORDINATION-VNEXT.md` as the single ownership board; link this doc from it.

---

## 11. Suggested sequencing (dependency-aware)

1. **Unblock infra** (§2 fam host, then `make doctor` all green) — without it, party-game MP can't be fully verified.
2. **Green builds for apps that already have source**: drive (`npm run verify`), dweebs (vitest+soak), winkit (9 failing tests → deterministic).
3. **Finish one MP game end-to-end** (dweebs in-match cutover) as the reference implementation for the `/mp` contract.
4. **Recover missing sources** (puckoff, stickshot client, gamewithfam bundle, curaitor, loop build) in parallel lanes.
5. **Feature/polish passes** per app while sources are recovered.
6. **QA matrix** (desktop + mobile + offline + two-device MP) per app; then PWA/perf passes.
7. **Launch review**: privacy, ads, age gates, READMEs, hub links, monitoring.

## 12. Done definition (applies to every app)
Build/serve passes locally · full functionality works (not a stub) · online path works against the VPS or a local stand-in · offline fallback intact · no secrets · tests pass with output pasted · README updated · report = files changed + exact commands/output.
