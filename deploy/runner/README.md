# Winkit runner deployment

Runner-first compute: this host runs **daemon runners** that keep agent
activity going 24/7 (autonomous cycles, scheduled one-offs, swarm lanes).
It does **not** power VMs — including for the admin account. The VM is an
optional tool a runner attaches locally for computer-use + live view.

## Run it

```bash
cp .env.example .env
docker compose up -d --build
curl http://127.0.0.1:7777/health
# {"ok":true,"mode":"runner","runner":true,"vmAttach":false}
```

Put your TLS reverse proxy in front of `127.0.0.1:7777`, then point the
Winkit web app at it and pair. API keys are bring-your-own: they live in
the daemon vault and reach agents only through the secret proxy — zero raw
keys in agent env.

## What runs without a VM

- Headless agent runs: shell + file tools, browser-via-proxy connectors
  (e.g. Browser Use MCP through the host secret proxy).
- 24/7 autonomous supervisor (gradient scoreboard commands run on the host).
- Durable job queue (`/jobs`): priorities, pause/resume/cancel, pause-all
  kill switch, daily token/spend caps, resume-after-crash.
- Computer-use/GUI automation is cleanly unavailable (`capabilities`
  flags say so) until a VM is attached.

## Env

| Var | Meaning |
|---|---|
| `WINKIT_RUNNER=1` | Runner is the daemon default compute mode |
| `WINKIT_RUNNER_VM_ATTACH=1` | Allow `/vm/start` (local VM as a tool; needs Docker socket — deliberate) |
| `WINKIT_RUNNER_MAX_CONCURRENT` | Job concurrency cap (default 3) |
| `WINKIT_RUNNER_DAILY_TOKEN_CAP` | Daily token cap across jobs (0 = unlimited) |
| `WINKIT_RUNNER_DAILY_SPEND_CAP_USD` | Daily spend cap across jobs (0 = unlimited) |
| `WINKIT_CLAUDE_BIN` | Agent CLI path (default `claude`) |
| `WINKIT_HOME` | Daemon state dir (queue, journals, vault, workspaces) |

State persists in the `winkit-data` volume: job queue, run journals,
autonomous state, and workspaces survive container restarts; interrupted
jobs requeue automatically.
