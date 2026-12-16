# Wonderment next-version push — coordination (2026-12-16)

Goal (user): every app better, fully working, multiplayer for games with
easiest-possible play, professional quality, VPS (Oracle, always-on) handles
multiplayer servers + Winkit 24/7 runner. Winkit local-VM powering easier.

## Rules for all fleets (Muse / Ember / Grok)
- Read `AGENTS.md` + `ops/AGENTS.md` first. Never commit secrets. Never
  recreate sslip host in NPM UI. Deploy only via `ops/scripts/vps.mjs`.
- One lane = one branch `wonder/<lane>`, one app/territory. Do not touch
  another lane's files. Rebase on latest `main` before pushing.
- Claim your lane by editing this file in your first commit (name + branch).
  If a lane is claimed, take an unclaimed one or ask the user.
- Verify: app loads, core loop works, multiplayer create/join by code works
  against https://147-224-158-118.sslip.io where applicable. Report evidence.
- Multiplayer standard: ONE shared room protocol on yaeger-api
  (create/join by short code, lobby, host-authoritative relay, reconnect).
  Games use thin per-game messages over it. No new per-game servers unless
  the game already has one (stickshot/dweebs/gamewithfam keep theirs,
  aligned to the same join UX).

## Lanes
| Lane | Territory | Owner | Branch |
|---|---|---|---|
| mp-core | server/yaeger-api realtime rooms + shared client snippet | Muse fleet | wonder/mp-core |
| winkit-vm | Winkit repo: local VM attach/powering ease | Muse fleet | (winkit repo) |
| puckoff | apps/puckoff multiplayer + polish | Muse fleet (opencode) | wonder/puckoff |
| stickshot | apps/stickshot-orig + server/stickshot join UX | Muse fleet (opencode) | wonder/stickshot |
| dweebs | apps/dweebs-orig + server/dweebs | Muse fleet | wonder/dweebs |
| gamewithfam | apps/gamewithfam + server/gamewithfam | Muse fleet (opencode) | wonder/gamewithfam |
| small-apps | apps/curaitor, loop, world, drive audit+fix | Muse fleet | wonder/small-apps |
| hub | index.html hub discovery/polish | Muse fleet (opencode) | wonder/hub |
| (open) | Ember fleet: claim here | | |
| (open) | Grok fleet: claim here | | |

Ember/Grok: preferred unclaimed work if lanes above are taken — per-app QA
passes (broken links, mobile layout, console errors), accessibility,
performance, docs/README per app, VPS doctor/monitoring improvements.
