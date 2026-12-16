# yaegerbomb42.github.io

Live showcase hub: **https://yaegerbomb42.github.io**

A single-page arena hosting **65 live pods** (9 unified Arena/AI/media pods + 56 original/adapted source apps recovered across `yaegerbomb42/monolith`, `backup-20261120`, Oracle VPS archives, and local Mac archives), all loading directly from `https://yaegerbomb42.github.io`.

## Structure

```
index.html          hub shell
assets/             hub JS + CSS bundles
apps/<slug>/        staged apps, self-contained, relative paths (9 app directories on disk in this repo, verified 2026-12-15)
.nojekyll           required so GitHub Pages serves Next.js /_next/ and static files verbatim
```

## Zero-Domain VPS Backend + Offline Fallback

Pods needing AI or persistence talk to the Oracle VPS over HTTPS without any custom domain via:

```
https://147-224-158-118.sslip.io/api
```

An injected `YAEGER_API_BRIDGE` in each staged HTML file rewrites `/api/*` and legacy origins (`swarmconnect.site`, `looper.icu`, `yaeger.info`, `famgame.app`, `localhost`) to that `sslip.io` endpoint, with automatic `localStorage` client fallbacks if offline.

Routes include: `/api/health`, `/api/llm/chat`, `/api/chat/completions` (SSE), `/api/generate`, `/api/studio/chat`, `/api/generate-narration`, `/api/vision/detect`, `/api/swarm/*`, `/api/mynow/*`, `/api/3d/generate`, `/api/games/*`, `/api/entries`, `/api/leaderboard`, `/api/feedback`, `/api/bucket`, `/api/notes`, `/api/storage`, `/api/files`, `/api/ai`, `/api/roadmap-analysis`, `/api/challenges/:context`, `/api/complete`, `/api/clipper/process`, `/api/monk/*`, `/api/sphere/content`, `/api/auth/*`, `/api/progress/*`, `/api/dashboard/*`, `/api/curriculum/lessons/*`, `/api/adaptive/*`, `/api/keys`, `/api/models`, `/api/roles`, `/api/router/*`, `/api/explore`, `/api/virality`, `/api/track`, `/api/send-sms`.

## One-Command Update & Deploy

From `yaeger-hub/`:

```bash
./deploy_all.sh            # Stage apps, sanitize secrets, build Arena, push github.io & deploy VPS API
./deploy_all.sh --pages    # Build & push github.io only
./deploy_all.sh --vps      # Deploy vps-api/server.mjs to Oracle VPS only
```

## Notes

- Zero secrets live in this repo. All provider keys stay on the VPS in `/home/ubuntu/yaeger-api/.env` (mode `600`).
- Pods render in lazy-loaded sandboxed iframes with direct `OPEN ↗` links to `/apps/<slug>/`.
