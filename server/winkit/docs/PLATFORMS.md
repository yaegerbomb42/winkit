# Platforms

Winkit is two pieces, and it helps to know which one you are installing:

| Piece | What it is | Where it runs |
|---|---|---|
| Web app | The Next.js UI you open in a browser or install as a PWA | A machine that can serve Next.js (your computer or a hosted server) |
| Daemon | A long-running runner that executes agent work, keeps state and serves the API | The same machine, or a VPS runner for 24/7 work |
| Computer-use VM | Optional sandbox for computer-use tools | Needs a Docker engine on the daemon's host |

The browser/PWA is a client. It can be hosted on the web while the daemon runs
somewhere else (a laptop, a home server or a VPS). A static host such as GitHub
Pages cannot run Winkit by itself: the web app is a server and the daemon is a
long-running process. The iPhone and Android sections below are about the PWA
client, not about running a daemon on the phone.

## Helper installer (first run, all platforms)

One command from landing to a working local agent — no API keys:

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash -s -- --helper
# preview first (read-only):  ... | bash -s -- --helper --dry-run
```

The helper (`scripts/helper.mjs`) detects CPU/GPU/RAM/disk, recommends an
Ollama model and VM size from `shared/ollama-catalog.mjs` (the same catalog
data the web app imports, so installer and UI cannot disagree), installs
Ollama if missing (official script on Linux, Homebrew on macOS, winget on
Windows — otherwise it stops and links the official download), starts it,
pulls the model, installs/starts Winkit via the existing installer,
creates/starts the VM through the daemon, and opens the web app at a
one-time `/#pair=` deep link. Every step is idempotent; a failure names the
step and re-running resumes. `--model <id>`, `--no-vm`, `--no-open` adjust
it; `node scripts/helper.mjs --uninstall` removes the install keeping your
data (`--purge` deletes the prefix; Ollama/models are shared software and
are left alone). Catalog sizes/RAM floors are planning numbers, not measured
tool-calling reliability. Real Ollama installs and VM boots happen on your
hardware — `--dry-run` shows the exact plan before anything changes.

## macOS

macOS is a first-class host for both the daemon and the web app.

1. Install Node.js 22 LTS or newer from <https://nodejs.org> (the bootstrap
   script accepts Node 20+ and recommends 22).
2. Optional: install Docker Desktop, Colima or OrbStack if you want the
   computer-use VM. Runner-only use never needs Docker.
3. From a checkout:

   ```bash
   ./scripts/install.sh --check     # OS/arch, Node, Docker providers, next steps
   ./scripts/install.sh --dry-run   # full install plan, changes nothing
   ./scripts/install.sh             # install under ~/.winkit and start
   ```

   Or the one-command install:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash
   ```

4. Health check:

   ```bash
   ~/.winkit/bin/winkit status
   ~/.winkit/bin/winkit doctor
   ```

Apple silicon and Intel Macs are both detected. The local supervisor is not a
system service, so run `~/.winkit/bin/winkit start` again after a reboot.

## Windows (WSL2 + Docker Desktop)

Windows 10/11 is supported through WSL2, not natively: the daemon is a Linux
process. Docker Desktop is optional and only needed for the computer-use VM.

1. In PowerShell:

   ```powershell
   .\scripts\install.ps1 -Check
   ```

   `install.ps1` only reads the environment and prints instructions. It never
   installs software or changes Windows settings. The one exception is
   `-Helper`, which you opt into explicitly: it detects hardware, installs
   Ollama via winget, pulls the RAM-matched model, and prints the WSL2
   command that finishes Winkit + VM + auto-pair (`-Helper -DryRun` previews).
2. Install WSL2 with a Linux distro (once, then reboot if asked):

   ```powershell
   wsl --install -d Ubuntu
   ```
3. Run the Linux installer inside WSL2:

   ```powershell
   wsl bash -lc "curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash"
   ```
4. Optional: install Docker Desktop and enable
   Settings > Resources > WSL Integration for your distro.
5. Health check from Windows:

   ```powershell
   wsl bash -lc "~/.winkit/bin/winkit status"
   ```

Use `-DryRun` to print the plan without doing anything:

```powershell
.\scripts\install.ps1 -DryRun
```

## Linux

Linux is a first-class host for the daemon, including headless VPS runners.

1. Install Node.js 22 LTS or newer (Node 20+ bootstraps), `git` and `curl`.
2. Optional: Docker Engine or Podman for the computer-use VM.
3. From a checkout:

   ```bash
   ./scripts/install.sh --check
   ./scripts/install.sh --dry-run
   ./scripts/install.sh
   ```

   Headless runner (no web app, no VM):

   ```bash
   ./scripts/install.sh --runner
   ```

4. Health check:

   ```bash
   ~/.winkit/bin/winkit status
   ~/.winkit/bin/winkit doctor
   ```

The installer writes only under `~/.winkit` (or `--prefix`), uses no elevated
privileges, and does not modify system packages.

## iPhone (PWA)

There is no iPhone daemon. You can install the web app as a home-screen PWA and
pair it with a daemon running on a computer or VPS.

1. Open the Winkit web app URL in Safari. It must be reachable from the phone
   (a hosted deployment, or your machine's LAN address); HTTPS is required for
   full PWA behavior.
2. Tap Share, then **Add to Home Screen**.
3. Open it from the home screen and pair with your daemon.

Limits are real: iOS may suspend background activity, there is no local shell
or Docker on the phone, and the PWA is a client only. Keep the daemon on a
machine that stays awake if you want long-running work.

## Android (PWA)

Android is also a client through the PWA; the daemon runs elsewhere.

1. Open the Winkit web app URL in Chrome.
2. Use the menu and choose **Install app** (or **Add to Home screen**).
3. Launch it from the launcher and pair with your daemon.

As on iPhone, the PWA has no local daemon, shell or Docker. Point it at a
daemon on your computer, home server or VPS for real work.

## Health checks

| Host | Command |
|---|---|
| macOS / Linux | `~/.winkit/bin/winkit status` |
| macOS / Linux | `~/.winkit/bin/winkit doctor` |
| Windows (WSL2) | `wsl bash -lc "~/.winkit/bin/winkit status"` |
| Daemon HTTP | `curl -fsS http://127.0.0.1:7777/health` |

`--check` is read-only and safe in CI. Docker is reported as optional: only the
computer-use VM requires it.
