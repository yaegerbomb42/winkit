# yaegerbomb42.github.io

Live showcase hub: **https://yaegerbomb42.github.io**

A single-page arena hosting **9 pods** (the staged app exports under `apps/`), all loading directly from `https://yaegerbomb42.github.io`.

## Structure

```
index.html          hub shell
assets/             hub JS + CSS bundles
apps/<slug>/        staged apps, self-contained, relative paths (9 app directories on disk in this repo, verified 2026-12-16)
server/<service>/   VPS backend sources (yaeger-api, winkit daemon, multiplayer) — deploy via ops/
ops/                VPS ops: AGENTS.md runbook, services.json registry, scripts/vps.mjs CLI, inventory.md
media/              media/press assets (images, video, PDF)
.github/workflows/  CI workflows (VPS deploy, winkit CI)
AGENTS.md           agent front door — read first
COORDINATION-VNEXT.md  multi-agent partition board for the vNext sprint
Makefile            make doctor / deploy-* shortcuts
.nojekyll           required so GitHub Pages serves Next.js /_next/ and static files verbatim
```

## Zero-Domain VPS Backend + Offline Fallback

Pods needing AI or persistence talk to the Oracle VPS over HTTPS without any custom domain via:

```
https://147-224-158-118.sslip.io/api
```

An injected `YAEGER_API_BRIDGE` in each staged HTML file rewrites `/api/*` and legacy origins (`swarmconnect.site`, `looper.icu`, `yaeger.info`, `famgame.app`, `localhost`) to that `sslip.io` endpoint, with automatic `localStorage` client fallbacks if offline.

Routes include: `/api/health`, `/api/llm/chat`, `/api/chat/completions` (SSE), `/api/generate`, `/api/studio/chat`, `/api/generate-narration`, `/api/vision/detect`, `/api/swarm/*`, `/api/mynow/*`, `/api/3d/generate`, `/api/games/*`, `/api/entries`, `/api/leaderboard`, `/api/feedback`, `/api/bucket`, `/api/notes`, `/api/storage`, `/api/files`, `/api/ai`, `/api/roadmap-analysis`, `/api/challenges/:context`, `/api/complete`, `/api/clipper/process`, `/api/monk/*`, `/api/sphere/content`, `/api/auth/*`, `/api/progress/*`, `/api/dashboard/*`, `/api/curriculum/lessons/*`, `/api/adaptive/*`, `/api/keys`, `/api/models`, `/api/roles`, `/api/router/*`, `/api/explore`, `/api/virality`, `/api/track`, `/api/send-sms`.

## Update & Deploy

- **Pages (this repo):** push `main` (or rebuild a staged app and push its `apps/<slug>/` export).
- **VPS backends:** `make doctor` / `make deploy-api` / `make deploy-winkit` / … — one CLI in `ops/scripts/vps.mjs`, sources in `server/`. Start at `AGENTS.md` → `ops/AGENTS.md`. (Historic `./deploy_all.sh` from `yaeger-hub/` is superseded by this.)

## Notes

- Zero secrets live in this repo. All provider keys stay on the VPS in `/home/ubuntu/yaeger-api/.env` (mode `600`).
- Pods render in lazy-loaded sandboxed iframes; each pod has an icon-only external-link button (aria-label `Open …`) to `/apps/<slug>/`.
