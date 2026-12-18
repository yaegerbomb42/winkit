# vNext deploy runbook (coordinator / owner only)

Everything here follows `ops/AGENTS.md`. `make doctor` is the live truth; run it
before and after. **Never commit secrets; never recreate the sslip.io host in the
NPM UI.** Sub-domain hosts are NEW hand-written NPM config files, they do not
touch `55.conf`.

## 1. yaeger-api (shared `/mp` multiplayer core + MP lobby REST)

```bash
make deploy-api        # rsync server/yaeger-api -> VPS -> compose up -> health
```

Verify: `curl -s https://147-224-158-118.sslip.io/api/health` (200) and
`curl -s https://147-224-158-118.sslip.io/api/mp/rooms` → `{"rooms":[],"count":0}`.
Socket namespace `/mp` reaches the same service via `/socket.io/` (already proxied).

Rollback: previous `server.mjs` is kept on the VPS as `server.mjs.bak.*` (see
`ops/AGENTS.md`).

## 2. GameWithFam TLS route for the party server (DONE 2026-12-16)

Executed with owner approval: `58.conf` (fam host → `172.17.0.1:3003`), cert
`sslip-58` added to the nightly renew cron, compose publish rebound to
`172.17.0.1:3003:3003`, `ops/services.json` updated (health = `/healthz`).
Verified: HTTPS handshake + socket.io room create + `/bro-vs-bro` connect
over the fam host; direct `:3003` connection times out. Rollback: restore
`0.0.0.0:3003:3003` from `~/infra/docker-compose.yml.bak-pre-fam58`.

Goal: `https://fam.147.224.158.118.sslip.io` → `172.17.0.1:3003`, so the HTTPS
Pages bundle can reach its own server (today it's plain HTTP on a public port).
The dotted-IP host is deliberate: the legacy `YAEGER_API_BRIDGE` rewrites any
`*.147-224-158-118.sslip.io` URL to the apex, but its regex only matches the
dashed form, so the dotted form passes through untouched. `sslip.io` resolves any
label before the IP.

1. Add an NPM proxy host **config file** alongside `55.conf` (e.g. `56.conf`),
   server_name `fam.147.224.158.118.sslip.io`, proxy_pass `http://172.17.0.1:3003`
   with WebSocket upgrade headers for `/socket.io/`. Read `ops/inventory.md`
   §Proxy first; do not touch `55.conf`.
2. Certificate: the current cert is single-name (`147-224-158-118.sslip.io`).
   Issue a new Let's Encrypt cert for the fam host with the existing certbot
   pattern (`sslip-5x` lineage), HTTP-01 through port 80/NPM, and add it to the
   host config. Extend the nightly renew cron entry (see `ops/inventory.md` §Cron).
3. `docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload`
4. On the VPS, change the gamewithfam publish in `~/infra/docker-compose.yml`
   from `0.0.0.0:3003:3003` to `172.17.0.1:3003:3003` (no longer public), then
   `make deploy-gamewithfam` (or compose up in `~/infra`).
5. Update `ops/services.json` gamewithfam `publicPath`/`healthUrl` to the fam host.

Verify from your Mac:
```bash
curl -sI https://fam.147.224.158.118.sslip.io/ | head -1          # 200
curl -s https://fam.147.224.158.118.sslip.io/socket.io/?EIO=4\&transport=polling | head -c 80
```

## 3. Stickshot (`/mp` invite layer)

No server change needed beyond §1. The companion (`apps/stickshot-orig/wonder-stickshot.js`)
talks to the `/mp` namespace for presence and drives the engine's own Find Co-Op
relay for the actual pairing. Push Pages after the app changes.

## 4. Dweebs

- Server: `make deploy-dweebs` (rsync + compose in `~/infra`).
- Client export: rebuild + stage (see `server/dweebs` build output). Deploy only
  when the built-bundle smoke passes (no `NetClientApp.js` 404, real `welcome`
  from `wss://147-224-158-118.sslip.io/`).

## 5. Winkit

- VPS runner (always-on 24/7 half): `make deploy-winkit` (branch flow).
- Local VM powering: `make winkit-local` on your Mac (host daemon + web; VM starts
  on demand). `make winkit-local-vm` requires Docker up first; resize Colima with
  the printed `colima start --cpu 6 --memory 12 --disk 60` when it warns.

## 6. Pages

Push `main` (GitHub Pages serves the repo tree). `ops/scripts/check-bridge.mjs`
must pass (canonical bridge hash) before pushing app HTML changes.
