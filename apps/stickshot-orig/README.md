# StickShot pod (`apps/stickshot-orig/`)

Built output of `server/stickshot/` (the full game + relay source). Do not edit
files here by hand. Change the source and restage.

Live: https://yaegerbomb42.github.io/apps/stickshot-orig/ (also the STICKSHOT pod
in the hub at https://yaegerbomb42.github.io/?app=stickshot).

## Build

```bash
cd server/stickshot
npm ci
npm test && npm run typecheck
npm run pod      # vite build (base ./) -> stage here with the canonical API bridge
node ../../ops/scripts/check-bridge.mjs   # bridge drift check, repo root
```

`npm run pod` replaces only `index.html` and `assets/` here and refuses builds with
root-absolute URLs, so the pod works both standalone and in the hub iframe.
Check it locally from the repo root:

```bash
python3 -m http.server 8765
# http://localhost:8765/apps/stickshot-orig/   (uses a local relay: npm run mp:server)
# http://localhost:8765/?app=stickshot         (hub iframe)
```

## Deploy

- **Game (Pages):** merge to `main`. GitHub Pages serves this folder as-is.
- **Relay (VPS):** `node ops/scripts/vps.mjs deploy stickshot-mp` (rsyncs
  `server/stickshot`, rebuilds the `stickshot-mp` container). Read `ops/AGENTS.md` first,
  and get the owner's OK before production deploys. Proxy route and current
  status: `server/stickshot/DEPLOY-MP.md`.

## Play

- Move A/D or arrows, jump W/Space/Up, aim with the mouse and click (or J) to
  shoot, Shift to dash (a slide on the ground), hold into a wall to wall-slide
  and jump to kick off, weapons 1-5, Q/E or the mouse wheel. Touch controls
  appear on phones.
- **Online:** press **🌐 Play Online** then **Join Online**. You land in an open
  room or start one (up to 4 players). **Copy invite link** shares
  `?room=CODE`. Friends who open it join that room with one click.
- Refreshing or a dropped connection rejoins the same slot within 30 seconds.
- No server? The lobby says so and solo play keeps working.
