# Winkit

**Open the website, pick a model your machine can run, type a task — an
agent works on it in a private VM on your own computer, with the live VM,
full trajectory, saved work, and replays in view. Two clicks to first task.
No API key, no account, no config files.**

Try it: <https://winkit.live/apps/winkit/> — or install the
helper below and it opens the app already paired.

## Two clicks to your first task

**1. Power it with your machine (recommended, free, no key).** One command
detects your CPU/GPU/RAM/disk, recommends an Ollama model that fits,
installs/starts Ollama and pulls the model if needed, installs Winkit
under `~/.winkit`, creates a hardware-matched VM, and opens the web app
already paired:

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --helper
```

Prefer to see the plan first? Add `--dry-run` — it prints exactly what
would happen and changes nothing. The installer is idempotent: re-run it
to resume or repair. On Windows, `.\scripts\install.ps1 -Helper` (from a
checkout) does hardware + Ollama + model natively and hands off to WSL2
for the daemon/VM/pairing.

**2. Type a task.** "Organize these files", "build me a landing page",
"research X and write a brief" — the agent runs in the VM while you watch
the trajectory; multiple contexts run as tabs, and every run is saved for
replay.

**Or bring your own key.** Already have a provider key? Skip the local
model: paste the key (or a whole `.env`) into the landing page's
"Bring your own key" lane — the provider is detected automatically, the
key is validated, then saved to the host vault, never inside the VM. You
pay your provider directly; Winkit adds nothing.

## What fits your machine

The helper and the web app share one catalog
([`shared/ollama-catalog.mjs`](shared/ollama-catalog.mjs)) — these are the
actual recommendation floors, not marketing numbers. Download is the
one-time model pull; budget disk for the download plus ~5 GB working room.

| Your RAM | Recommended model | Download | VM size it pairs with |
| --- | --- | --- | --- |
| 8 GB | Llama 3.2 3B | 2.0 GB | Small — 2 CPU / 2 GB / 10 GB disk |
| 16 GB | Qwen3 8B | 5.2 GB | Medium — 4 CPU / 4 GB / 20 GB disk |
| 24 GB | Qwen3 14B | 9.3 GB | Medium–Large |
| 32 GB+ | Qwen3 32B | 20 GB | Large — 6 CPU / 8 GB / 40 GB disk |

A discrete GPU can raise the pick (the model then runs from VRAM; see
`recommendModel` in `shared/hardware.mjs`). Below the smallest tier's RAM
floor the helper says so plainly and points you at bring-your-own-key
instead of pretending. The VM presets are `small` (2 CPU / 2 GB / 10 GB),
`medium` (4 CPU / 4 GB / 20 GB) and `large` (6 CPU / 8 GB / 40 GB disk).

## Honest requirements and limits

- **Node.js 22+** (22 LTS or newer) to run the installer; **git** is only
  needed for the default clone path (the installer plan checks and tells
  you what's missing). macOS and Linux natively; Windows via WSL2.
- **Docker is optional** — only the computer-use VM needs it. Without it
  the agent still runs headless with shell/file tools.
- **First-run downloads are real:** the model pull above plus the Winkit
  install. On a fast connection that's minutes; the <2-minute goal is
  landing→agent-working once the model is present, and first pull time
  depends on your bandwidth and the model size your hardware earns.
- **Local model quality varies.** Tool-calling ratings in the catalog are
  estimates from each model family's function-calling support, not yet
  measured per-model reliability. Bigger model = better agent; that's the
  trade the table makes explicit.
- **Not yet live-verified on a clean stranger machine:** real Ollama
  install/pull and VM boot end-to-end. The dry-run plan, catalog, pairing,
  and landing flow are tested; the
  [5-person stranger test](docs/stranger-test-p0.md) is how we prove the
  rest. If you hit a wall, that's exactly the bug report we want.
- The local supervisor is not a system service: it does not survive a
  reboot. Run `~/.winkit/bin/winkit start` after rebooting.

Remove everything with `node ~/.winkit/app/scripts/helper.mjs --uninstall`
(keeps your data; `--purge` deletes it). From a checkout, the same command
is `node scripts/helper.mjs --uninstall`.

## Runner-first compute

Winkit is the free, open-source, bring-your-own-keys/compute agent system
that runs entirely through the web app. Compute is **runner-first**: a
daemon runner keeps agent activity going 24/7 headless (autonomous cycles,
scheduled jobs, swarm lanes) with shell/file tools and browser-via-proxy
connectors. The live VM — computer-use with the trajectory in the action
log — is an optional tool a runner attaches locally, not the unit of
hosting. Hosted/VPS deployments run runners only and power no VMs.

## Install options in detail (macOS / Linux, Node 22+)

Local install (Ollama/model/VM by default; `--no-ollama`/`--byo-key` opts
out of the helper lane). The `--runner` variant is headless (VPS):

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash
```

One command: detects your CPU/RAM/GPU, installs under `~/.winkit`, sets up
local [Ollama](https://ollama.com) user-locally (no sudo; an existing Ollama
is reused), pulls the model your hardware tier recommends (16 GB RAM →
Qwen3 8B class, 32 GB+ → 32B class; catalog in `shared/hardware.mjs`),
creates a hardware-sized VM when Docker is present, builds and starts the
daemon + web app, and opens the pairing link. No API key needed — or pass
`--byo-key` to skip Ollama and bring your own provider key, `--model <id>`
to pick a different model, `--vm-size auto|small|medium|large|none` (alias
`--no-vm`) to size the VM yourself. Docker is optional (without it the VM
size is recorded and the VM is created on first open once Docker Desktop/Colima/OrbStack exists).
From a checkout: `./scripts/install.sh --dry-run` first (prints the detected
hardware, model and VM plan, changes nothing), or `npm run install:local`.
Re-running is safe: existing Ollama, pulled models and installs are reused.
Uninstall: `./scripts/install.sh --uninstall` (stops services, removes
install artifacts, keeps your data; `--purge --yes` deletes that too).
Ollama installed under the prefix (`<prefix>/ollama`) is removed with
`--uninstall`; any system-wide Ollama is left untouched. On Windows,
`scripts/install.ps1` guides the WSL2 path, where the same helper runs.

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

> The GitHub Pages site is a static shell of the web app: it cannot run
> the daemon, so on its own it can only connect to a daemon you (or the
> helper) already started. The full app is a Next.js server plus the
> long-running daemon — that's what the installer sets up locally.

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

- [`docs/stranger-test-p0.md`](docs/stranger-test-p0.md) — the 5-person P0 test: timed landing→first-task script, pass/fail criteria.
- [`docs/PLATFORMS.md`](docs/PLATFORMS.md) — supported hosts (macOS, Windows/WSL2, Linux, iPhone/Android PWA) and health checks.
- [`docs/self-hosting.md`](docs/self-hosting.md) — every deployment shape, doctor, troubleshooting.
- [`docs/workspace-bundles.md`](docs/workspace-bundles.md) — portable export/import and its secret-exclusion layers.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — dev setup, gates, and hard rules.
- [`SECURITY.md`](SECURITY.md) — private vulnerability reporting.
- [`CHANGELOG.md`](CHANGELOG.md) — notable changes and release notes.
- [`LICENSE`](LICENSE) — MIT.
- [`docs/notes/`](docs/notes/) — implementation notes: 01 compute VM, 02 live catalog, 03 provider onboarding, 04 VM control, 05 persistence/replay, 06 attribute compiler, 07 daemon security, 08 shadow checkpoints, 09 agent-system plan, 10 Astra strategy, 11 desktop gauntlet, 12 app adapters, 13 authority profiles, 14 playbooks, 15 runner queue, 16 landing/first-task.

## Origin of the name

Winkit started as "Swink" — **Win** + **Wink**, rhyming with sink
(swim + sink, the sink-or-swim test); *swink* is also an archaic English
word for toil. The name was taken, so Swink became Winkit: a winking icon,
and a loading screen that is itself a wink. Forged December 10, 2026.
