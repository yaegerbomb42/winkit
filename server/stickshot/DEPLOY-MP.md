> **Superseded for production (2026-12-17):** this doc describes the
> protocol-v1 relay deploy. The live `stickshot-mp` runs the protocol-v2
> arena server (`server/index.ts`); deploy only via
> `node ops/scripts/vps.mjs deploy stickshot` (see `ops/AGENTS.md`).
> Do not apply the proxy/`55.conf` changes below without the owner's go.

# StickShot multiplayer: relay + proxy

The game is static and served only from GitHub Pages
(https://yaegerbomb42.github.io/apps/stickshot-orig/). The Oracle VPS runs just the
small Socket.IO relay in this folder (`server/index.ts` + `server/rooms.ts` +
`shared/protocol.ts`), behind the existing TLS host `https://147-224-158-118.sslip.io`.

Repo rules first: `AGENTS.md` and `ops/AGENTS.md` at the repo root. Deploy only with
`ops/scripts/vps.mjs`. Never recreate or edit the sslip host in the Nginx Proxy
Manager UI (its routing is the hand-written `55.conf`).

## What runs where (verified 2026-12-16)

| Piece | Where | Status |
|---|---|---|
| `stickshot-mp` relay (this source) | container `stickshot-mp`, `~/stickshot`, bound `172.17.0.1:3790` | healthy; public health at `/stickshot-healthz` |
| Dedicated game route `/stickshot/socket.io/` -> `:3790` | `55.conf` | **not present yet** (path falls to the default upstream, 404) |
| Compatible StickShot room relay | `yaeger-api` (`server/yaeger-api/realtime.mjs`), public `/socket.io/` | live; this is what players use today |
| `stickshot.swarmagents.codes` host | NPM DB host | not serving (TLS handshake fails); abandoned |

## How the client picks a relay

`shared/protocol.ts` `resolveServerEndpoints()`:

1. `?mp=<url>` on the page URL (testing). Origin plus optional Socket.IO path, for
   example `?mp=https://147-224-158-118.sslip.io/stickshot/socket.io/`.
2. `VITE_MP_SERVER_URL` at build time (same format).
3. `http://localhost:3790` when the page is on localhost (`npm run mp:server`).
4. Production: `https://147-224-158-118.sslip.io` at `/stickshot/socket.io/` (dedicated relay), then
   `/socket.io/` (yaeger-api's compatible relay).

With several candidates, `src/net/endpoint.ts` sends a quick Engine.IO polling
handshake to each and uses the first that answers. A blind WebSocket attempt is
not used for this, because the host's default upstream accepts upgrades on any
path and never answers, so the socket would hang until its timeout. If nothing
answers, the lobby shows the offline message and solo play keeps running.

So the moment the proxy route below exists, every client switches to the
dedicated relay with no rebuild.

## Proposed proxy change (needs the owner's OK; not applied)

Add one location to the sslip host's hand-written `55.conf`
(`~/puck-battle-arena/npm-data/nginx/proxy_host/55.conf`), next to the existing
`/stickshot-healthz` location. Edit the file, not the NPM UI.

```nginx
  # StickShot game relay (stickshot-mp :3790). Prefix is stripped: the relay
  # serves Socket.IO at its default /socket.io/ path.
  location /stickshot/socket.io/ {
    proxy_pass http://172.17.0.1:3790/socket.io/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
  }
```

Then validate and reload, and check it:

```bash
ssh yaeger-vps 'cp ~/puck-battle-arena/npm-data/nginx/proxy_host/55.conf ~/backups/55.conf.$(date +%F-%H%M)   && docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload'
curl -sS -H 'Origin: https://yaegerbomb42.github.io'   'https://147-224-158-118.sslip.io/stickshot/socket.io/?EIO=4&transport=polling'   # 0{"sid":...}
cd server/stickshot && npm run smoke:live                                           # "using stickshot-mp"
```

Check the polling response carries exactly one `Access-Control-Allow-Origin` header
(the relay and the server-wide proxy include both set one). If browsers report a
duplicate header, add `proxy_hide_header Access-Control-Allow-Origin;` to the
location. Until then the client simply keeps using the compatible relay.

No relay redeploy is required for this: the running `stickshot-mp` image already
speaks protocol v1 with auto-join, reconnect tokens and rate limits.

## Deploying the relay itself

```bash
node ops/scripts/vps.mjs status                     # read-only first
node ops/scripts/vps.mjs logs stickshot-mp 100
node ops/scripts/vps.mjs deploy stickshot-mp --dry-run
node ops/scripts/vps.mjs deploy stickshot-mp        # rsync server/stickshot -> ~/stickshot, compose up --build
curl -fsS https://147-224-158-118.sslip.io/stickshot-healthz
```

The image only contains `server/` and `shared/protocol.ts` (see `server/Dockerfile`);
client sources in this folder never reach the container. Compose: project and
container `stickshot-mp`, `restart: unless-stopped`, 256 MB / 0.5 CPU, read-only
FS, no capabilities, health check on `/healthz`,
`ALLOWED_ORIGINS=https://yaegerbomb42.github.io` (plus `http://localhost:*`).
Rollback: re-run the deploy from the previous git state, or use the previous
`ghcr.io/yaegerbomb42/stickshot-mp` image tag.

## Two-client live verification (v2 arena)

`scripts/live-two-client.mjs` is the production proof for the v2 arena server
(not the v1 relay that `smoke:live` covers). It prints the health endpoint,
joins two clients with distinct names, drives them for ~2.5 s (A right + fire,
B left + jump + fire), and asserts: both joins ack ok in the same room/arena,
each client sees the other in `snap`, more than 20 snapshots each, A actually
moved, projectiles appeared, and bots are present while only two humans are
connected. It ends with `TWO-CLIENT PASS` or `TWO-CLIENT FAIL: <reason>` and
exits 0/1; a hard 20 s cap means it never hangs. It joins a throwaway room and
disconnects, so it leaves no state behind.

```bash
cd server/stickshot
npm run smoke:two                             # random room, production endpoint
npm run smoke:two -- --global                 # the open arena
npm run smoke:two -- --room ABCD              # explicit room code
npm run smoke:two -- --url http://localhost:3790 --path /socket.io
```

If `https_proxy`/`HTTPS_PROXY` is set it uses `https-proxy-agent` when that
optional module happens to be installed, and otherwise says so and connects
directly. The module is deliberately not a dependency.
