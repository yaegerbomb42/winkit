# Self-hosting Winkit

Winkit is two long-running pieces:

- **web app** — a Next.js server (UI, accounts, API routes);
- **daemon / runner** — the agent compute process (jobs, schedules, tools, vault).

They can run on one machine or apart. **A static host cannot run either one**: GitHub Pages serves files only, so it is not a deployment path for the app. The dashboard is not a static site that happens to talk to a daemon.

There are three shapes:

| Shape | Web app | Daemon | Use |
|---|---|---|---|
| Local install | your machine | your machine (VM optional) | one user, full computer-use |
| Runner on a VPS | anywhere (or local) | VPS, headless | 24/7 jobs without a VM |
| Production self-host | server | server | always-on web + runner |

## 1. Local install (one command)

macOS / Linux, Node 22+:

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash
```

From a checkout:

```bash
./scripts/install.sh --dry-run   # plan only: nothing is written
./scripts/install.sh            # install + build + start
```

What it does:

1. checks platform and Node (>= 22);
2. checks Docker **optionally** (only the computer-use VM needs it);
3. installs into `~/.winkit` (`--prefix` to change): `app/` when cloning, `logs/`, `service/`, `bin/winkit`;
4. runs `npm ci` and a production build;
5. starts the daemon (and web app) in the background and waits for health;
6. pairs the browser automatically on the same machine (`~/.winkit/local-pair`), or prints the one-time `/#pair=…` link for a remote machine.

The daemon's `WINKIT_HOME` is the prefix itself, so an existing `~/.winkit` (vault, goals, workspaces) is reused instead of shadowed.

```bash
~/.winkit/bin/winkit status
~/.winkit/bin/winkit logs --follow
~/.winkit/bin/winkit stop
~/.winkit/bin/winkit doctor
```

Headless runner (VPS, no VM): `--runner` alone implies no web build/start
(pass `--web` to override):

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash -s -- --runner
```

The local supervisor (`~/.winkit/bin/winkit`) is a plain background process,
not launchd/systemd: **it does not survive a reboot**. Run
`~/.winkit/bin/winkit start` after rebooting, or use the compose deployment,
whose containers restart with Docker.

## 2. Doctor

```bash
npm run doctor                 # ~/.winkit + http://127.0.0.1:7777
npm run doctor -- --json
npm run doctor -- --dry-run    # local checks only, no network
```

It checks:

- daemon reachable (`/ping`) and its version;
- **runner mode** (`/health`: runner vs VM, VM attach on/off);
- **vault key status only** — how many provider profiles have a key, never a key, value or fingerprint;
- ports (daemon, web);
- disk free at the install root;
- install dir permissions;
- **web/daemon version skew**: `ok` for the same major.minor, `warn` for minor skew, `fail` for a major mismatch, `unknown` when a version cannot be read (never a fake `ok`).

The token is read from `--token`, `$WINKIT_TOKEN` or `<prefix>/token`, is never printed, and is only sent to loopback daemon URLs unless `--allow-remote-token` is passed explicitly. A missing or withheld token shows up as `skip`, not as success.

## 3. Production self-host (web + runner)

See [`deploy/selfhost/README.md`](../deploy/selfhost/README.md) for compose, TLS proxy examples, upgrade/rollback, backups and operations. Short version:

```bash
cd deploy/selfhost
cp .env.example .env
docker compose up -d --build
```

Runner-only VPS deployment is documented in [`deploy/runner/README.md`](../deploy/runner/README.md).

## 4. Portability

Settings, memory, goals and procedures move with workspace bundles (trajectories opt-in, redacted); see [`workspace-bundles.md`](workspace-bundles.md). Secret exclusion is layered — allowlists plus credential-shape scanning — with residual risk documented there.

## Troubleshooting

| Symptom | Check |
|---|---|
| `daemon unreachable` | `~/.winkit/bin/winkit status`, then `logs`; port conflict shows the port |
| `daemon rejected the token` | pair again, or use `<prefix>/token` for local admin checks |
| version skew warning | upgrade both from the same checkout/ref (`install.sh` or `docker compose up -d --build`) |
| web port closed | `~/.winkit/bin/winkit start`; a production build is required for `next start` |
| VM tools unavailable on a runner | expected: runner mode powers no VMs; attach one locally with `WINKIT_RUNNER_VM_ATTACH=1` |
| Docker not found | fine unless you want the computer-use VM; install Docker Desktop/Colima then restart the daemon |
