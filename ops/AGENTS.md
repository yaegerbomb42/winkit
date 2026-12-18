# Ops runbook for agents (VPS + backends)

Canonical agent manual. Humans: start at `README.md` in this directory. Live truth is `make doctor`; `inventory.md` is a dated snapshot (2026-12-16).

## Access

| Alias | User | Key | Power |
|---|---|---|---|
| `yaeger-vps` | `ubuntu` | `~/.ssh/infra_vps_key` | Admin, passwordless sudo. **Break-glass / owner path.** |
| `yaeger-agent` | `agent` | one named key per agent in `/home/agent/.ssh/authorized_keys` | Least-privilege agent path; member of `docker` group (can run containers — treat as trusted). |

Setup: append `ops/ssh-config.snippet` to `~/.ssh/config`. Verify with `ssh yaeger-vps hostname` → `instance-20260206-2120`.

Add a future agent's key (owner or ubuntu only):

```bash
# append ONE line, comment = agent name, then verify:
echo "ssh-ed25519 AAAA... <agent-name>" | sudo tee -a /home/agent/.ssh/authorized_keys
ssh agent@147.224.158.118 'docker ps --format "{{.Names}}" | head -3'
```

Revoke = delete that agent's line. Never put private keys in this repo.

## Commands (all via the one CLI)

```bash
node ops/scripts/vps.mjs doctor                 # PASS/WARN/FAIL/SKIP: healthUrls + hub/pods + TLS (<21d warn) + exposure; SSH checks skip-with-note if alias unreachable
node ops/scripts/vps.mjs doctor --public        # keyless complete public check (no SSH); --require-ssh makes SSH failure a FAIL; exit 1 on any FAIL
node ops/scripts/vps.mjs status                 # ssh: compose ls + docker ps
node ops/scripts/vps.mjs inventory              # read-only probe (OS, listeners, cron)
node ops/scripts/vps.mjs logs yaeger-api 200    # docker logs --tail
node ops/scripts/vps.mjs restart winkit
node ops/scripts/vps.mjs deploy yaeger-api      # rsync server/ source -> VPS -> compose up -> health check
node ops/scripts/vps.mjs deploy winkit          # git branch flow on VPS (default) — see below
node ops/scripts/vps.mjs shell                  # interactive ssh (adds --agent user option)
node ops/scripts/vps.mjs backup                 # list ~/backups/weekly
```

Offline repo tooling (no VPS needed):

```bash
node ops/scripts/wonderments.mjs check        # bridge integrity + env/secret audit + API-route drift + storage scan
node ops/scripts/wonderments.mjs api mp       # yaeger-api route lookup (generated map: ops/API-ROUTES.md)
node ops/scripts/wonderments.mjs list         # service registry (ops/services.json)
node ops/scripts/audit-env.mjs --strict       # env parity as a hard gate (default: warnings only)
```

After changing routes in `server/yaeger-api/server.mjs`: `node ops/scripts/api-routes.mjs --write`
(regenerates `ops/api-routes.json` + `ops/API-ROUTES.md`; CI fails on drift).

`--dry-run` prints commands without running them. Env overrides: `VPS_SSH_TARGET` (default alias `yaeger-vps`), `VPS_SSH_KEY` (CI).

## Deploy map (source → VPS → public)

Registry of truth: `services.json`. Summary:

| Service | Repo source | VPS dir | Container | Public route (sslip.io) |
|---|---|---|---|---|
| proxy (NPM) | — (config on VPS) | `~/puck-battle-arena` (npm-data) | `traffic-controller` | terminates TLS; host config is hand-written `55.conf` |
| yaeger-api | `server/yaeger-api` | `~/yaeger-api` | `yaeger-api` (:3099, bind `172.17.0.1`) | `/api/`, `/ws`, `/socket.io/` |
| winkit daemon | `server/winkit` (= branch `winkit-source`) | `~/winkit-runner-src` | `winkit-runner` (:7777) | `/winkit/` |
| stickshot-mp | `server/stickshot` | `~/stickshot` | `stickshot-mp` (:3790) | health: `/stickshot-healthz`; game host `stickshot.swarmagents.codes` via NPM |
| dweebs-server | `server/dweebs` | `~/infra/apps/dweebs` (compose `~/infra`) | `dweebs-server` (:8787 internal) | `/` (default upstream in `55.conf`) |
| gamewithfam-server | `server/gamewithfam` | `~/infra/apps/gamewithfam/server` | `gamewithfam-server` | `https://fam.147.224.158.118.sslip.io/` (hand-written `58.conf`, cert `sslip-58`; container binds `172.17.0.1:3003` only since 2026-12-16 cutover) |

## Guardrails

- **Read-only first.** `status`/`inventory`/`doctor` before changing anything. State what you will change before running a deploy.
- **Never edit NPM's sslip host in the UI** and never overwrite `npm-data/.../55.conf` from this repo without reading `inventory.md` §Proxy first. To reload proxy after a manual edit: `docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload`.
- **Never commit** `.env`, `*.pem`, keys, `server.mjs.bak.*`, `node_modules`, `dist`. The deploy rsync excludes `.env` on purpose — VPS `.env` is the only copy of provider keys. `node ops/scripts/audit-env.mjs` runs a secret tripwire over the tree if you want a pre-push check.
- **litellm** (`yaeger-litellm`) runs internally on :4000 and backs `/api/llm/chat`; `/api/health` reports `litellm:true/false`. It crash-looped until 2026-12-16 because its `litellm_config.yaml` bind mount was unreadable to the container's uid 65532 (`chmod 644` fixed it; the file has only `os.environ/` key refs). `deploy yaeger-api` only recreates the `yaeger-api` service — never start/stop litellm as a side effect.
- **winkit:** `deploy winkit` (default) does the proven branch flow on the VPS: `git fetch origin winkit-source && git checkout -B winkit-source origin/winkit-source && docker compose up -d --build` in `deploy/runner`. `--mode repo` rsyncs `server/winkit/` instead (the from-`main` path). `apps/winkit` on `main` is only the Pages export — never deploy the daemon from an export build.
- Rollback yaeger-api: previous `server.mjs` kept as `~/yaeger-api/server.mjs.bak.*` (newest 3) + archives in `~/backups/`; copy back and `docker compose up -d yaeger-api`. Rollback others: re-run deploy at the previous git state / previous image tag (`stickshot-mp` publishes `ghcr.io/yaegerbomb42/stickshot-mp:latest`).
- Backups already scheduled: weekly Sun 04:17 `~/services/backup.sh` → `~/backups/weekly`; cert renewal nightly 03:17. Don't add competing cron jobs without reading `inventory.md` §Cron.

## When something is down

1. `make doctor` — which layer failed (DNS/TLS → proxy → container → app)?
2. `make logs S=<service>` — app errors vs crash loop.
3. `ssh yaeger-vps 'docker ps -a'` — exited containers, restart loops.
4. Proxy suspects: `docker logs traffic-controller --tail 50`; validate `nginx -t` before reload.
5. Re-run the service's health URL (see `services.json`).
