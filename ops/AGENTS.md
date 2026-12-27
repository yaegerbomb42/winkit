# Ops runbook for agents (VPS + backends)

Canonical agent manual. Humans: start at `README.md` in this directory. Live truth is `make doctor`; `inventory.md` is a dated snapshot (2026-12-16).

## Access

| Alias | User | Key | Power |
|---|---|---|---|
| `yaeger-vps` | `ubuntu` | `~/.ssh/infra_vps_key` | Admin, passwordless sudo. **Break-glass / owner path.** |
| `yaeger-agent` | `agent` | one named key per agent in `/home/agent/.ssh/authorized_keys` | Least-privilege agent path; member of `docker` group (can run containers — treat as trusted). |

The server is an Oracle Cloud ARM machine at `147.224.158.118`. Connect in three steps: add the snippet below, run `ssh yaeger-vps hostname`, then run `node ops/scripts/vps.mjs status` before changing anything. If SSH is refused, ask James for access; never look for, copy or print a private key.

**What should be running:** `traffic-controller` (proxy), `winkit-runner`, `litellm-pool`, and the Winkit desktop containers (`winkit-computer-cs-*`, `winkit-egress-proxy`, `winkit-screen-cs-*`). Plus the SERTH game server (see below): container `serth-serth-1`, image `serth-serth`, proxy host `63.conf`. `vps.mjs audit` fails on anything extra.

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
node ops/scripts/vps.mjs doctor                 # PASS/WARN/FAIL/SKIP: healthUrls + site/app + TLS (<21d warn) + exposure + daemon commit lag vs main/winkit-source + root VM-UI markers + og/mission 404s; SSH checks skip-with-note if alias unreachable
node ops/scripts/vps.mjs verify --expect-commit main   # read-only release proof: health=main, root markers, llms/og 200, mission-workspace, VM/Claude routes (ops/REDEPLOY.md)
node ops/scripts/vps.mjs release --mode repo --auto-rollback   # one-operator locked site+daemon deploy + verify
node ops/scripts/vps.mjs rollback [--dry-run]   # restore recorded previous site+daemon, verify --profile rollback
node ops/scripts/vps.mjs doctor --public        # keyless complete public check (no SSH); --require-ssh makes SSH failure a FAIL; exit 1 on any FAIL
node ops/scripts/vps.mjs status                 # ssh: compose ls + docker ps
node ops/scripts/vps.mjs inventory              # read-only probe (OS, listeners, cron)
node ops/scripts/vps.mjs audit                  # read-only Winkit-only audit (containers/listeners/cron/proxy/disk), report-first; cleanup deliberate
node ops/scripts/vps.mjs logs winkit 200        # docker logs --tail
node ops/scripts/vps.mjs restart winkit
node ops/scripts/vps.mjs deploy winkit          # git branch flow on VPS (default) — see below
node ops/scripts/vps.mjs shell                  # interactive ssh (adds --agent user option)
node ops/scripts/vps.mjs backup                 # list ~/backups/weekly
```

Offline repo tooling (no VPS needed):

```bash
node ops/scripts/repo.mjs check        # Winkit-only app audit + env/secret audit + storage scan
node ops/scripts/repo.mjs list         # service registry (ops/services.json)
node ops/scripts/audit-env.mjs --strict       # env parity as a hard gate (default: warnings only)
```

`--dry-run` prints commands without running them. Env overrides: `VPS_SSH_TARGET` (default alias `yaeger-vps`), `VPS_SSH_KEY` (CI), `VPS_SSH_KNOWN_HOSTS` (pin host key). Deploys are automated on push to `main` once the `production` environment secrets exist — see `ops/DEPLOY-AUTOMATION.md`; until then push runs warn+skip and a Mac operator is still required.

## Deploy map (source → VPS → public)

Registry of truth: `services.json`. Summary:

| Service | Repo source | VPS dir | Container | Public route (canonical / fallback) |
|---|---|---|---|---|
| proxy (NPM) | — (config on VPS) | `~/puck-battle-arena` (npm-data) | `traffic-controller` | terminates TLS; host configs are file-managed `55.conf` (sslip) + `60/61.conf` (winkit.live, sources in `ops/proxy/`) |
| site (static) | repo root (explicit static paths) | `~/puck-battle-arena/npm-data/site` | `traffic-controller` (no extra port) | `https://winkit.live/` / mirror `https://yaegerbomb42.github.io/` |
| winkit daemon | `server/winkit` (= branch `winkit-source`) | `~/winkit-runner-src` | `winkit-runner` (:7777) | `https://winkit.live/winkit/`, `https://api.winkit.live/` / fallback `/winkit/` on sslip |

| litellm pool | — (config and provider keys on VPS only) | not recorded; find it with `docker inspect litellm-pool` | `litellm-pool` (no public port) | `https://litellm.winkit.live/v1` via `62.conf` |

Canonical public base is `https://winkit.live`; the sslip.io origin and GitHub Pages remain direct fallbacks.

## Guardrails

- **Read-only first.** `status`/`inventory`/`doctor` before changing anything. State what you will change before running a deploy.
- **Never edit NPM's sslip host in the UI** and never overwrite `npm-data/.../55.conf` from this repo without reading `inventory.md` §Proxy first. The winkit.live hosts are file-managed too: restore them from `ops/proxy/` (`60.conf`, `61.conf`). To reload proxy after a manual edit: `docker exec traffic-controller nginx -t && docker exec traffic-controller nginx -s reload`.
- **Never commit** `.env`, `*.pem`, keys, `server.mjs.bak.*`, `node_modules`, `dist`. The deploy rsync excludes `.env` on purpose — any VPS `.env` stays only on the VPS. `node ops/scripts/audit-env.mjs` runs a secret tripwire over the tree if you want a pre-push check.
- **Removed backend:** `server/yaeger-api/` (and its old litellm sidecar, not the current `litellm-pool`) was removed from the VPS and then from this repo on 2026-12-19 — dead and unused. Git history preserves it; restore only by deliberate decision (`git checkout <pre-removal-sha> -- server/yaeger-api`). `/api/health` answering 502 through the proxy is expected.
- **winkit:** `deploy winkit` (default) does the proven branch flow on the VPS: `git fetch origin winkit-source && git checkout -B winkit-source origin/winkit-source && docker compose up -d --build` in `deploy/runner`. `--mode repo` rsyncs `server/winkit/` instead (the from-`main` path). `apps/winkit` on `main` is only the Pages export — never deploy the daemon from an export build.
- Rollback: `vps.mjs rollback` (recorded snapshot + previous commit). Full one-operator checklist + exact Mac prompt: `ops/REDEPLOY.md`. Do not re-run `release` after a failed verify without rolling back first — the snapshot would record the broken site as previous.
- Backups already scheduled: weekly Sun 04:17 `~/services/backup.sh` → `~/backups/weekly`; cert renewal nightly 03:17 (sslip) + 03:27 (winkit.live). Don't add competing cron jobs without reading `inventory.md` §Cron.

## SERTH multiplayer game (deployed 2026-12-27)

- SERTH (github.com/yaegerbomb42/Serth) runs from `~/Serth` on the VPS as compose project `serth`, container `serth-serth-1`, image `serth-serth`.
- It listens on `127.0.0.1:2567` and `172.17.0.1:2567` only (the bridge binding comes from the untracked `~/Serth/docker-compose.override.yml`). No public port was opened.
- Players reach it through the proxy at `https://serth.147-224-158-118.sslip.io`, via file-managed `npm-data/nginx/proxy_host/63.conf` (not in the NPM DB) with its own Let's Encrypt cert. The web page is `https://yaegerbomb42.github.io/Serth/`.
- Cert renewal: cron `37 3 * * *` tagged `# serth-renew`.
- `vps.mjs audit` treats `serth-serth-1`, `serth-serth` and `63.conf` as known optional infra. Anything else extra is still flagged.

## Adding another multiplayer game (reserved)

- Files in `~/game`, one compose project named `game`, container `game-server`, state on a named volume.
- Bind to `172.17.0.1:3200` only. Players connect through the proxy at `wss://game.winkit.live`, configured in a new proxy host conf copied from `61.conf` (it already handles WebSockets). `63.conf` is now used by SERTH, so pick the next free number. Needs a DNS A record and a certificate first.
- Set `cpus: 2` and `mem_limit: 6g` so the game and Winkit cannot starve each other.
- In the same PR, add `game-server` and its proxy conf to the allowlists in `ops/scripts/lib/vps-audit-core.mjs` and an entry in `services.json`. Otherwise the audit step of every Winkit deploy fails.
- WebSockets need no new open port. UDP or WebRTC would need one in both the Oracle security list and the host firewall; ask James first.

## When something is down

1. `make doctor` — which layer failed (DNS/TLS → proxy → container → app)?
2. `make logs S=<service>` — app errors vs crash loop.
3. `ssh yaeger-vps 'docker ps -a'` — exited containers, restart loops.
4. Proxy suspects: `docker logs traffic-controller --tail 50`; validate `nginx -t` before reload.
5. Re-run the service's health URL (see `services.json`).
