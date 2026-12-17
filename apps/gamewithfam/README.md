# GameWithFam

Party-game client in this folder (`index.html`, `games/`, `mindgames/`). The socket server source is `server/gamewithfam/`.

## Play

Open `/apps/gamewithfam/` on the hub. Room codes are 4 characters. A link with `?room=ABCD` or `?code=ABCD` fills the lobby and hits Connect (`wonder-gwf.js`). The invite chip copies that link once the code field has four characters.

Client calls that need the party server use `https://fam.147.224.158.118.sslip.io` (TLS). That host is not live until the owner applies the proxy change below. The shared Wonderments API stays on `https://147-224-158-118.sslip.io`.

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
