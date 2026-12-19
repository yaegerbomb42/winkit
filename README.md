# SWINK

This will be the ultimate project.

Grounded. Engineered. Success bound. Market based. Integrated into all avenues. Single focused. Pruned from my 70 apps, condensed into the most novel creative app that actually took off.

Forged December 10, 2026, 10:14 PM. Authorless.

What it will become is unknown. It will not compete. It will breathe its own air, free of competition.

## Why Swink

The name is built on purpose:

- **Win** — the word is in there, in its psychology.
- **Wink** — instantly memorable, easy to recall.
- **Sink** — rhyming, so it's easy to learn as a new term.
- It sounds like **swim + sink combined** — the sink-or-swim test, replacing fight-or-flight.

Swink is the ultimate test of years of coding and vibe-coding experience. The largest project ever taken on. Engineered so precisely there will be no bugs on day-0 launch. Built on the backs of giants. And it will outperform frontier in all categories, in whatever it becomes.

## Etymology

Swink is an archaic English word, dating back to Old English (*swincan*). As a verb it means "to toil or work hard"; as a noun, "labor / drudgery." It still survives in Scottish dialect and British school slang.

## The name is taken

Swink is taken. The process is documented. So Swink becomes... **Winkit**.

### Visual identity

- A **winking icon**, minimalist.
- The **loading screen is a wink** — a simple ASCII character change, an ASCII-art shader-style animation.

## Runner-first compute

Winkit is the free, open-source, bring-your-own-keys/compute agent system
that runs entirely through the web app. Compute is **runner-first**: a
daemon runner keeps agent activity going 24/7 headless (autonomous cycles,
scheduled jobs, swarm lanes) with shell/file tools and browser-via-proxy
connectors. The live VM — computer-use with the trajectory in the action
log — is an optional tool a runner attaches locally, not the unit of
hosting. Hosted/VPS deployments run runners only and power no VMs.

## Install (macOS / Linux, Node 20+, 22 LTS recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash
```

One command: detects your CPU/RAM/GPU, installs under `~/.winkit`, sets up
local [Ollama](https://ollama.com) user-locally (no sudo; an existing Ollama
is reused), pulls the model your hardware tier recommends (16 GB RAM →
Qwen3 8B class, 32 GB+ → 32B class; catalog in `shared/hardware.mjs`),
creates a hardware-sized VM when Docker is present, builds and starts the
daemon + web app, and opens the pairing link. No API key needed — or pass
`--byo-key` to skip Ollama and bring your own provider key, `--model <id>`
to pick a different model, `--vm-size small|medium|large|none` to size the
VM yourself. Docker is optional (without it the VM size is recorded and the
VM is created on first open once Docker Desktop/Colima/OrbStack exists).
From a checkout: `./scripts/install.sh --dry-run` first (prints the detected
hardware, model and VM plan, changes nothing), or `npm run install:local`.
Re-running is safe: existing Ollama, pulled models and installs are reused.
Uninstall: `./scripts/install.sh --uninstall` (stops services, removes
install artifacts, keeps your data; `--purge --yes` deletes that too).
Models in `~/.ollama` are never deleted. On Windows, `scripts/install.ps1`
guides the WSL2 path, where the same helper runs.

```bash
~/.winkit/bin/winkit status     # health of daemon + web
~/.winkit/bin/winkit doctor     # runner mode, vault key status, ports, disk, version skew
~/.winkit/bin/winkit logs -f
~/.winkit/bin/winkit stop
```

The local supervisor is not a system service: it does not survive a reboot.
Run `~/.winkit/bin/winkit start` again after rebooting (the compose
deployment below does restart with Docker).

### One-command local dev with VM powering

From the repo root (or `npm run local` in `server/winkit`):

```bash
make winkit-local        # daemon :7777 + web :3000, auto-pair, browser opens
make winkit-local-vm     # same, but require the Docker engine up first
make winkit-local-down   # stop the container-mode stack (--docker mode)
```

`winkit-local` runs the daemon and Next dev server as host processes
(`scripts/dev.mjs`) and checks your Docker engine first: if it is up but small
(e.g. Colima at 4 CPU / 4 GiB), it prints the exact resize command instead of
silently clamping your VM. The computer-use VM starts on demand from the UI
(the daemon starts Docker itself if needed). `npm run local -- --docker` is the
container stack (web + runner; it cannot power a local VM by design), and
`--takeover` is the explicit opt-in to kill whatever holds ports 3000/7777.

On this 14-core / 36 GB class of Mac, `colima stop && colima start --cpu 6
--memory 12 --disk 60` (or Docker Desktop → Resources) gives the VM real
headroom. The always-on Oracle VPS runner (hosted mode, admins) is the
alternative when your laptop sleeps.

## Self-host (production web + runner)

```bash
cd deploy/selfhost && cp .env.example .env && docker compose up -d --build
curl http://127.0.0.1:7777/health
```

Web app + headless runner, loopback-only, no Docker socket, no provider keys
in compose or `.env`. TLS terminates in your reverse proxy. See
[`deploy/selfhost/README.md`](deploy/selfhost/README.md) for upgrade/rollback,
backups and proxy examples, and [`docs/self-hosting.md`](docs/self-hosting.md)
for every deployment shape.

Runner-only VPS deployment: [`deploy/runner/README.md`](deploy/runner/README.md).

> A static host (including GitHub Pages) cannot run Winkit: the web app is a
> Next.js server and the daemon is a long-running process. There is no
> "static Pages" deployment of the full app.

## Workspace portability

```bash
npm run workspace:export -- --out ~/winkit-backup.winkit.json
npm run workspace:import -- ~/winkit-backup.winkit.json --dry-run
```

Settings (allowlisted keys), memory, goals and procedures in one checksummed
bundle; trajectories are opt-in and redacted, and secret exclusion is layered
(see the doc for residual risk). See
[`docs/workspace-bundles.md`](docs/workspace-bundles.md).

## Develop

```bash
npm install
npm run dev        # daemon + Next dev server together
npm test           # node:test suite
npm run typecheck
npm run lint
npm run build
```

## Docs

- [`docs/PLATFORMS.md`](docs/PLATFORMS.md) — supported hosts (macOS, Windows/WSL2, Linux, iPhone/Android PWA) and health checks.
- [`docs/self-hosting.md`](docs/self-hosting.md) — every deployment shape, doctor, troubleshooting.
- [`docs/workspace-bundles.md`](docs/workspace-bundles.md) — portable export/import and its secret-exclusion layers.
- [`docs/notes/`](docs/notes/) — implementation notes: 01 compute VM, 02 live catalog, 03 provider onboarding, 04 VM control, 05 persistence/replay, 06 attribute compiler, 07 daemon security, 08 shadow checkpoints, 09 agent-system plan, 10 Astra strategy, 11 desktop gauntlet, 12 app adapters, 13 authority profiles, 14 playbooks, 15 runner queue.
