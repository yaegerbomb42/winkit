# Winkit self-host (production)

Two containers, one host:

| Service | What it is | Port (loopback) |
|---|---|---|
| `web` | The Winkit web app (Next.js server) | `127.0.0.1:3000` |
| `runner` | Headless daemon runner: durable jobs, schedules, autonomous cycles, swarm lanes, shell/file tools, browser-via-proxy connectors | `127.0.0.1:7777` |

The runner **powers no VMs** here. Computer-use is an optional tool a runner attaches on a machine where you deliberately provide a VM/Docker socket — never on this server. No Docker socket is mounted, provider keys never appear in compose or `.env`, and both services drop all capabilities.

> GitHub Pages (or any static host) **cannot** run this app. The web app is a Next.js server, and the daemon is a long-running process. Static hosting is not a deployment path for Winkit.

## Quick start

```bash
cd deploy/selfhost
cp .env.example .env        # optional knobs; no secrets required to boot
docker compose up -d --build
curl http://127.0.0.1:7777/health
# {"ok":true,"version":"0.2.0","mode":"runner","runner":true,"vmAttach":false}
curl http://127.0.0.1:3000/api/health
# {"ok":true,"database":"offline"}
open http://127.0.0.1:3000
```

First boot creates runner state inside the `winkit-data` volume (vault, workspaces, job queue, run journals) and web auth state (`auth.json`, unless `DATABASE_URL` is set) inside the separate `winkit-web-data` volume, so accounts survive container recreation. Provider keys are added in the web app → they go to the runner vault and reach agents only through the secret proxy.

## First admin

There is no admin env bootstrap in compose. Create the first admin with the
seed script inside the web container (it writes to the web volume, or to
Postgres when `DATABASE_URL` is set). Read the password without echoing it:

```bash
read -rp "admin email: " WINKIT_ADMIN_EMAIL
read -rsp "admin password: " WINKIT_ADMIN_PASSWORD; echo
docker compose exec -e WINKIT_ADMIN_EMAIL -e WINKIT_ADMIN_PASSWORD web node scripts/seed-admin.mjs
unset WINKIT_ADMIN_PASSWORD
```

Then sign in at http://127.0.0.1:3000. Public sign-up stays off unless
`ALLOW_SIGNUP=true` in `.env`.

## Pairing the browser

Two supported paths:

1. **Direct (simplest, same machine/VPN):** the runner is published on `127.0.0.1:7777`. There is no automatic pairing across containers — paste the one-time `/#pair=…` link the daemon prints (`docker compose logs runner`; codes expire in ~2 minutes, restart the runner for a fresh one) into the web app.
2. **Server-side proxy (remote web, no exposed daemon):** set `WINKIT_VPS_TOKEN` in `.env` to the runner operator token and restart the web service. The web server forwards allowed daemon calls to `http://runner:7777`; the browser never sees the token.

Read the token once, server-side:

```bash
docker compose exec runner cat /data/.winkit/token
```

Do not paste it into chats, issues or logs. The web app's proxy adds it to upstream requests only.

## TLS

Terminate TLS in a reverse proxy; keep the containers on loopback.

Caddy:

```caddyfile
winkit.example.com {
  reverse_proxy 127.0.0.1:3000
}
# only if browsers must reach the daemon directly:
daemon.example.com {
  reverse_proxy 127.0.0.1:7777
}
```

nginx:

```nginx
server {
  listen 443 ssl http2;
  server_name winkit.example.com;
  ssl_certificate     /etc/letsencrypt/live/winkit.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/winkit.example.com/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Port 443;
  }
}
```

If you expose the daemon through a proxy, forward `X-Forwarded-Proto/Host/Port` (the daemon validates Host) and keep the pairing link private.

## Upgrade / rollback

State lives in the named volume, so both directions are safe:

```bash
# upgrade
git pull
docker compose up -d --build
docker compose logs -f web runner

# rollback (images are rebuilt from the checkout)
git checkout <known-good-ref>
docker compose up -d --build
```

Before an upgrade, take a workspace bundle. The daemon state lives in the
runner volume, not `~/.winkit` on the host, so export inside the runner and
copy the file out (trajectories are opt-in; add `--trajectories 20` to include
redacted run journals):

```bash
docker compose exec runner node scripts/workspace-bundle.mjs export --home /data/.winkit --out /data/winkit-backup.winkit.json
docker compose cp runner:/data/winkit-backup.winkit.json ./winkit-backup.winkit.json
```

After upgrading, compare versions honestly:

```bash
curl -s http://127.0.0.1:7777/ping      # daemon version
# from a checkout on the host; token goes only to the loopback daemon URL
WINKIT_TOKEN=$(docker compose exec -T runner cat /data/.winkit/token) \
  npm run doctor -- --daemon-url http://127.0.0.1:7777 --web-url http://127.0.0.1:3000
```

The doctor warns on minor skew and fails on a major mismatch. It reports vault keys as configured/not configured only.

## Operations

```bash
docker compose ps
docker compose logs -f runner
# /runner requires auth: use the operator token inside the container (never printed)
docker compose exec runner sh -c 'curl -s -H "Authorization: Bearer $(cat /data/.winkit/token)" http://127.0.0.1:7777/runner'
docker compose restart
```

- **Pause everything:** `POST /runner/pause-all` (from the web UI or an authorized client).
- **Disk:** workspaces, checkpoints and run journals live in the volume. Watch `docker system df` and the doctor's disk check.
- **Backups:** the volumes (`docker run --rm -v winkit_winkit-data:/data ... tar`, plus `winkit_winkit-web-data` for accounts) or workspace bundles for portable exports with layered secret exclusion. A volume backup contains the vault and is a secret: treat it like one.

## Resource notes

The runner is light (Node + agent CLI); the web app is a normal Next.js server. 2 vCPU / 2 GB is enough to start; agent concurrency is capped by `WINKIT_RUNNER_MAX_CONCURRENT`.
