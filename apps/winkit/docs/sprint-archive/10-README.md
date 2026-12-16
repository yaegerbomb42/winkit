# Winkit — README draft (INTEGRATOR-10)

> **Draft, not yet the root README.** This file is written to become
> `apps/winkit/README.md` in the final integration commit
> (see `sprint/10-integrator.md` §6). It replaces the current root README
> (a "SWINK" naming manifesto with no run instructions) once reviewed.
> Commands below were checked against `package.json` and `scripts/*.mjs`
> in this checkout; env vars were harvested by grep — method and honest
> coverage in §7.4.

---

## 1. What Winkit is

Winkit is a **bring-your-own-compute agent workspace** with three moving parts:

- **Docker VM** — a Linux desktop container per workspace
  (`winkit-vm-<id>`, image `ghcr.io/yaegerbomb42/winkit-desktop` by default),
  with a VNC-proxied screen, Chromium, an in-VM control daemon
  (`vm/winkit_daemon.py` over `/run/winkit/vm.sock`), and MCP shims for
  computer/browser/contexts/library/models access.
- **Claude Code daemon** — `public/winkit.mjs` (13,647 lines, no side effects
  on import) running on the host. It owns VM lifecycle, pairing/auth policy,
  the host SecretVault, a multi-protocol provider gateway (it translates
  Anthropic API calls for non-Anthropic models, so OpenAI/Gemini/etc. models
  can drive Claude Code inside the VM), the scheduler, and the 24/7
  autonomous supervisor. Claude Code itself runs **inside** the VM.
- **Next.js dashboard** — `src/` (Next 16, React 19) served by `next dev` /
  `next start`. It pairs with the local daemon (or proxies to a hosted VPS
  daemon for the admin account), and falls back to file/IndexedDB storage
  when Postgres is not configured.

In one sentence: open the dashboard, start a local VM, and an agent with
Claude Code, a real desktop, a browser, and your provider keys (kept in the
host vault, injected via a loopback secret proxy — never baked into the
container) goes to work, resumably, for minutes or 24/7.

> Naming history (why the folder/changelog says SWINK/Winkit): *Swink* —
> win + wink + sink — was taken; the project became **Winkit**. The old
> root README's manifesto is preserved in git history; `WHY.md` remains the
> long-form rationale.

## 2. Prerequisites

| Requirement | Minimum / notes |
|---|---|
| **Node.js** | **≥ 20.9** (Next 16.4.6 `engines`); 22 LTS recommended (`@types/node` 22). The dev machine happened to run Node 26 — any ≥20.9 works. |
| **npm** | Ships with Node; `package-lock.json` is committed — use `npm ci` for reproducible installs. |
| **Docker** | Required **only to run a workspace VM**, not to boot the dashboard: `npm run dev` starts the daemon with `WINKIT_DEFER_DOCKER_START=1`, so Docker/Colima starts on demand in Local VM mode. Any one Docker runtime works — the daemon detects Colima, OrbStack, Docker Desktop, or systemd/Docker (`detectDockerProvider`) and can auto-start it. |
| **Git** | For clones, checkpoints (`~/.winkit/checkpoints`), and workspace repos. |
| **Disk** | VM image (pulled prebuilt unless disabled) + per-workspace disk (default presets up to 40 GB cap, host-fitted) + Colima headroom (+10 GB). Keep ≥10 GB free for a first run. |
| Python etc. | **Not** needed on the host. Python (`mss`, Xlib/xdotool fallbacks) runs inside the VM image. |
| Provider account | Bring your own: add keys in the dashboard Settings (host vault) or `npm run import:keys`. There are no provider keys in env/.env by design. |

Optional: Postgres (`DATABASE_URL`) for multi-user server storage; without
it, accounts use `~/.winkit/auth.json` and browser sessions use IndexedDB.

## 3. Quickstart

```zsh
# from the repo root (/Users/yaeger/Desktop/winkit)
cd apps/winkit
npm ci                      # or: npm install
cp .env.example .env.local  # edit as needed — .env.local is gitignored
npm run preflight           # once the preflight script lands (sprint/10-preflight.md)
npm run dev                 # dashboard + local daemon together
# open http://localhost:3000
```

`npm run dev` (`scripts/dev.mjs`) will:

- start the daemon on `127.0.0.1:7777` if nothing Winkit-like answers `/ping`
  (Docker is **not** started yet);
- start Next on `127.0.0.1:3000` (`PORT` env or `-- --port` to change);
- shut both down on Ctrl+C. Extra args forward to `next dev`
  (`npm run dev -- --port 3001`).

Then, in the dashboard: pair with the local daemon (in dev this is automatic
via `~/.winkit/local-pair` when the browser is on loopback), choose
**Local VM** compute, and start the VM — that first start is when Docker
starts, the image is pulled/built, and Claude Code boots inside it.

Useful first-run commands:

```zsh
npm run seed:admin          # create/update admin from WINKIT_ADMIN_EMAIL/_PASSWORD in .env.local
npm run import:keys         # import provider keys into the host vault (never printed)
npm test                    # 70 test files: node --test tests/*.test.mjs
npm run typecheck && npm run lint
```

## 4. Run modes

| Mode | Command | What you get |
|---|---|---|
| Combined dev (default) | `npm run dev` | Next dev (3000) + daemon (7777), Docker deferred, loopback-only unless `WINKIT_DEV_EXPOSE=1` |
| Web only | `npm run dev:web` | `next dev` alone (daemon must already run, or use Hosted VPS mode) |
| Daemon only | `npm run dev:daemon` | `node public/winkit.mjs [app-url] [--no-open]`; health: `curl http://127.0.0.1:7777/ping` → `{"winkit":true,"version":"0.2.0"}` |
| Server build | `npm run build && npm start` | Production Next server **with** API routes (auth, compute proxy, sessions…) |
| GitHub Pages export | `node scripts/build-pages.mjs` | Static export (`NEXT_EXPORT_PAGES=true`, `basePath /apps/winkit`) for the github.io site. **Not the full app:** API routes are moved aside during this build. Do not use it as a self-hosting mode. |

Ports: web `3000` (`PORT`), daemon `7777` (`WINKIT_PORT`/`WINKIT_DAEMON_PORT`),
in-VM secret bridge `127.0.0.1:8787` (host side; container reaches it via
`host.docker.internal`), Chromium CDP `9222` (inside the VM only).

## 5. Supervisor / OS service — once merged

> **Status: planned, not shipped in this checkout.** A sprint deliverable is
> expected to add an OS-level supervisor/service so the web + daemon survive
> logout/reboot without a terminal. Until it merges (its exact script/unit
> names come from that sprint's spec — see `sprint/10-integrator.md` §2),
> use one of these interim options and treat any unit below as an *example
> to adapt*, not a shipped artifact:

- **Any terminal:** keep `npm run dev` running in a `tmux`/`screen` session.
- **systemd (Linux), example shape:**

  ```ini
  [Service]
  WorkingDirectory=/path/to/apps/winkit
  ExecStart=/usr/bin/npm run dev
  Restart=on-failure
  RestartSec=5
  ```

- **launchd (macOS):** a `LaunchAgent` plist with `ProgramArguments`
  `npm run dev`, `RunAtLoad=true`, `KeepAlive=true`, in the app directory.

Do not confuse this with the daemon's *internal* 24/7 supervisor (§8),
which already exists today and only supervises agent cycles inside a
running daemon. The OS service's job is narrower: keep that daemon process
(and the web server) alive.

## 6. Architecture

```text
┌──────────────────────────── host machine ────────────────────────────┐
│                                                                      │
│  Browser ──► Next.js dashboard  :3000  (src/app, src/components)     │
│                 │  sourceless routes: /api/auth, /api/compute/vps/*, │
│                 │  /api/sessions, /api/catalog, /api/health …        │
│                 │                                                    │
│                 ├─ loopback, Bearer pair-token ─┐                    │
│                 │   (or server-side VPS proxy)  ▼                    │
│                 │        Winkit daemon  127.0.0.1:7777                │
│                 │        public/winkit.mjs                            │
│                 │        ├ VM/container lifecycle (docker CLI)        │
│                 │        ├ SecretVault  ~/.winkit/vault.enc           │
│                 │        ├ secret-proxy bridge 127.0.0.1:8787 ────────┼──► provider APIs
│                 │        ├ provider gateway (Anthropic⇄providers)     │    (keys injected
│                 │        ├ scheduler + 24/7 AutonomousSupervisor      │     per-request)
│                 │        └ journals ~/.winkit/runs/<id>.ndjson        │
│                 │                          │ docker run/pull          │
│  Postgres (optional, DATABASE_URL)         ▼                         │
│  or ~/.winkit/auth.json + IndexedDB    ┌──────────────────────────┐  │
│                                        │ VM container             │  │
│                                        │ winkit-vm-<workspace>    │  │
│                                        │ ├ Claude Code + MCPs     │  │
│                                        │ ├ winkit_daemon.py       │  │
│                                        │ │   /run/winkit/vm.sock  │  │
│                                        │ ├ computer/browser/… .cjs│  │
│                                        │ └ pretool-hook.cjs (HITL)│  │
│                                        │ VNC ◄── ticketed WS proxy│  │
│                                        └──────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

Key facts:

- Daemon↔dashboard is loopback-by-default with pairing codes/session
  tokens (§11). Hosted mode flips this: the Next server proxies to a VPS
  daemon with `WINKIT_VPS_TOKEN` server-side only; non-admin users bring
  their own daemon.
- The VM never sees raw provider keys: the in-VM secret bridge
  (`secretBridge()` in the daemon) calls the host proxy, which injects
  vault secrets per request. Pool/admin hosted containers follow the same
  path.
- In-VM files are authored in `vm/` and embedded into the daemon by
  `scripts/sync-embedded-vm.mjs` — a packaged single-file daemon still works.
- State lives under `WINKIT_HOME` (default `~/.winkit`): `workspaces/`,
  `runs/*.ndjson`, `vault.enc`/`vault.key`, `auth.json`/`auth.secret`,
  `scheduler.json`, checkpoints, `local-pair`. Browser-side sessions fall
  back to IndexedDB; server-side to Postgres when `DATABASE_URL` is set.

## 7. Configuration — environment variables

Read `.env.local` (gitignored) for the web/daemon you launch yourself;
daemon-only hosted knobs (pool, compaction) belong to the machine running
the daemon. **Defaults below are the code defaults when unset.**

### 7.1 Core (host)

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Web dev port (`scripts/dev.mjs` only; or `--port`) |
| `WINKIT_PORT` / `WINKIT_DAEMON_PORT` | `7777` | Daemon listen port; `WINKIT_DAEMON_PORT` wins in web/dev discovery |
| `WINKIT_HOST` | `127.0.0.1` | Daemon bind address. Changing this exposes the daemon — see §11 |
| `WINKIT_APP` | `http://localhost:3000` | App origin the daemon trusts/pairs with (or argv\[2\]) |
| `WINKIT_HOME` | `~/.winkit` | All daemon state (workspaces, vault, runs, auth) |
| `WINKIT_DEV_EXPOSE` | unset | `1` binds `next dev` beyond loopback (dev only) |
| `WINKIT_LOCAL_AUTOPAIR` | dev: `1` | `0` disables silent loopback autopair via `~/.winkit/local-pair`; dev/`NODE_ENV=development` enables it |
| `DATABASE_URL` | unset | Postgres; unset ⇒ file auth + IndexedDB sessions |
| `ALLOW_SIGNUP` | off | Truthy (`1/true/yes/on`) allows public self-registration |
| `WINKIT_REQUIRE_LOGIN` | `auto` | `auto` = login required once accounts exist; `1/true/yes/on` = always; `0/false/no/off` = never |
| `WINKIT_AUTH_SECRET` | unset ⇒ `~/.winkit/auth.secret` (generated) | Cookie-signing secret; set it when sharing one login across instances |
| `WINKIT_ADMIN_EMAIL` / `WINKIT_ADMIN_PASSWORD` | — | Only for `npm run seed:admin` (password ≥ 8 chars, never printed) |
| `WINKIT_VAULT_KEY` | unset ⇒ `~/.winkit/vault.key` (generated, 0600) | Vault master key, hex-64 or base64-32B. Malformed ⇒ daemon refuses. Changing it orphans `vault.enc` |
| `WINKIT_WEBHOOK_TOKEN` | unset ⇒ webhook auth off | Bearer token for `POST /api/sessions/:id/events` (`x-winkit-owner` honoured only with it) |
| `WINKIT_TRUSTED_PROXY` | unset ⇒ direct | CIDR/host list (or `all`) allowed to supply `X-Forwarded-For` for rate limiting |
| `WINKIT_CATALOG_OFFLINE` | unset | `1` disables live MCP-registry catalog fetch (seed snapshot only) |
| `WINKIT_CATALOG_MAX_PAGES` | `50` (clamp 1–500) | Registry sync page ceiling |
| `WINKIT_GAUNTLET_HOME` | `./.winkit` | Gauntlet scoreboard dir (tests usually override) |
| `NEXT_EXPORT_PAGES` | unset | Set internally by `scripts/build-pages.mjs`; do not set by hand in dev |
| `NO_COLOR` | unset | Cosmetic: disables colour in `scripts/dev.mjs` |

### 7.2 Daemon / VM

| Var | Default | Meaning |
|---|---|---|
| `WINKIT_DEFER_DOCKER_START` | unset (`scripts/dev.mjs` sets `1`) | Don't start Docker/Colima at daemon boot; start on first Local VM need |
| `WINKIT_NO_AUTO_DOCKER` | unset | `1` disables auto-starting the Docker runtime entirely |
| `WINKIT_DOCKER_START_TIMEOUT_MS` | `90000` | Docker/Colima start budget |
| `WINKIT_COLIMA_ARGS` | unset | Extra `colima start` args (quote-aware split; `--cpu/--memory/--disk` still appended unless present) |
| `WINKIT_NO_PREBUILT_VM_IMAGE` | unset | `1` builds the VM image locally instead of pulling prebuilt |
| `WINKIT_VM_IMAGE_REPO` | `ghcr.io/yaegerbomb42/winkit-desktop` | Prebuilt VM image repository |
| `WINKIT_IDLE_PAUSE_MS` / `WINKIT_IDLE_STOP_MS` | `900000` (15m) / `3600000` (60m) | Idle VM pause/stop sweeps (supervisor-active and hosted admin workspaces are exempt — §8) |
| `WINKIT_MAX_TOKENS` | `16384` | Daemon token ceiling constant |
| `WINKIT_GATEWAY_HEADER_TIMEOUT_MS` | `90000` | Upstream provider-header timeout in the gateway |
| `WINKIT_DISABLE_SCHEDULER` | unset | `1` stops the run scheduler (`schedulerBoot` becomes a no-op) |
| `WINKIT_SCHEDULER_TICK_MS` | `15000` (min `1000`) | Scheduler tick interval |
| `WINKIT_COMPACT` / `WINKIT_COMPACT_AT` / `WINKIT_COMPACT_KEEP` | enabled / `0.8` (clamp .3–.98) / `8` (clamp 2–50) | Long-session context compaction; `0/false/off` disables |
| `WINKIT_ALLOWED_HOSTS` / `WINKIT_ALLOWED_ORIGINS` | unset | Comma lists extending daemon Host/Origin allowlists |
| `WINKIT_HOST_CORES` / `WINKIT_HOST_MEM_GB` / `WINKIT_HOST_DISK_GB` / `WINKIT_HOST_PLATFORM` | auto-detected | Host fitting overrides for VM presets (containers, tests, odd hosts) |
| `WINKIT_SECRET_PROXY_HOST` / `WINKIT_SECRET_PROXY_PORT` | `host.docker.internal` / run-dir file | In-VM bridge → host secret-proxy endpoint (host writes the port per boot; env is fallback) |

### 7.3 Hosted VPS mode (daemon on the VPS + web proxy)

Web side (`src/lib/server/compute.ts`): hosted compute is **disabled unless
both** are set; the token never reaches the browser.

| Var | Default | Meaning |
|---|---|---|
| `WINKIT_VPS_URL` | unset | Base URL of hosted daemon |
| `WINKIT_VPS_TOKEN` | unset | Operator/session token for that daemon |
| `WINKIT_VPS_MAX_SLOTS_PER_USER` / `WINKIT_VPS_MAX_USERS` | `1` / `10` | Web-side slot quotas |

Daemon side (`.env.example` comments are normative):

| Var | Default | Meaning |
|---|---|---|
| `WINKIT_HOSTED` | unset | `1` marks the hosted daemon |
| `WINKIT_HOSTED_ADMIN_ONLY` | admin-only when hosted | Only explicit `0` restores legacy tenant mode |
| `WINKIT_HOSTED_FREE_SLOTS` | `3` (legacy only) | Max non-admin VMs at once; `0` blocks all with 403 `hosted_admin_only`; overflow ⇒ 429 `hosted_slots_full` |
| `WINKIT_POOL_SIZE` | admin-only/local: `0`; legacy hosted: `2` (max `8`) | Warm standby pool; `0` removes pooled containers |
| `WINKIT_POOL_PRESET` | `admin` / `light` / `recommended` by mode | `light\|recommended\|heavy\|admin` |
| `WINKIT_POOL_TTL_MS` | `21600000` (6h, min 60s) | Recycle idle pooled containers older than this |
| `WINKIT_ADMIN_WORKSPACE` | unset | Workspace id or `prefix*` namespace treated as the persistent admin workspace (idle-pause, never idle-stop) |

### 7.4 In-VM / set-by-the-daemon vars (debugging reference, not host `.env`)

`WINKIT_WORKSPACE=/workspace`, `WINKIT_VM_SOCK=/run/winkit/vm.sock`,
`WINKIT_HITL_LOCK`, `WINKIT_RUN_DIR=/run/winkit`, `WINKIT_CDP_PORT=9222`,
`WINKIT_PLUGIN_DIRS`, `WINKIT_CONTEXTS_FILE`, `WINKIT_CONTEXTS_STATE_FILE`,
`WINKIT_APPROVAL_TIMEOUT_MS=900000` (VM-side defaults). Per run the daemon
also constructs the Claude Code environment (`ANTHROPIC_MODEL`,
`CLAUDE_CODE_SUBAGENT_MODEL`, `ENABLE_TOOL_SEARCH`, `MAX_THINKING_TOKENS`);
`WINKIT_FAKE_CAPTURE` and `TEST_DATABASE_URL` are test-only.

**Coverage honesty.** Harvested by grepping `process.env.<NAME>`,
`env.WINKIT_*`/`e.WINKIT_*` (daemon functions take `env = process.env`
params — a `process.env.`-only grep misses the hosted/pool/compaction
knobs), `process.env[…]` (Slack connector vars, resolved via vault/env),
and `os.environ.get(...)` in `vm/*.py`, across `public/winkit.mjs`, `src/`,
`scripts/`, `vm/`, `shared/` (tests excluded from the host count).
`.env.example` today lists **18 unique** vars and all 18 are read in code.
The tables above list **56 vars** — the 18 plus the host-relevant remainder
that `.env.example` omits (ports/host/home, vault/auth secrets,
idle/scheduler/compaction timers, catalog knobs, host-fitting overrides, …).
A scripted diff at draft time (code = `public/winkit.mjs`, `src/`,
`scripts/`, `vm/`, `shared/`, tests excluded; platform vars `PATH`/`HOME`/
`NODE_ENV`/`DISPLAY`/`VERCEL` and §7.4 in-VM vars excluded) found **no
host-relevant code var missing from the tables and no table var absent
from code**; `.env.example` ⊆ both. Remaining raw grep hits
are platform vars (`PATH`, `HOME`, `NODE_ENV`, `DISPLAY`, `VERCEL`),
test-only vars, in-VM vars (§7.4), and daemon-constructed Claude Code vars.
The integrator re-runs this diff before the docs commit
(`sprint/10-integrator.md` §5) — a new `WINKIT_*` read without an
`.env.example` + table entry is an incomplete change.

## 8. 24/7 operation

Three separate mechanisms — do not conflate them:

1. **Internal 24/7 supervisor (today).** The daemon's
   `AutonomousSupervisor` runs agent cycles with a persistent handoff
   (`state.md`), a stuck-loop circuit breaker, focus/opportunity handling,
   and **boot resume**: `autonomousBoot()` on daemon start resumes
   supervisors that were active when the daemon last died. While active,
   idle auto-pause/stop is suppressed so the VM stays awake between cycles.
2. **Scheduler (today).** Durable schedules/queues in
   `~/.winkit/scheduler.json`, resumed by `schedulerBoot()`; disable with
   `WINKIT_DISABLE_SCHEDULER=1`. Run journals land in
   `~/.winkit/runs/<id>.ndjson` and replay over SSE after a browser refresh.
3. **OS service (once merged, §5).** Keeps the web+daemon processes
   themselves alive across logout/reboot. Until it lands, a terminal/tmux
   session is the honest 24/7 story.

Hosted-admin note: the admin workspace container is persistent —
idle-**paused**, never idle-stopped, unpaused on connect — so a hosted box
can sit idle-safe indefinitely. Locally, expect `WINKIT_IDLE_PAUSE_MS` /
`_STOP_MS` (15m/60m) to reclaim an unattended VM unless a supervisor cycle
is active.

Reality checks for unattended runs: the host must stay powered with sleep
disabled (lid-close on a laptop will suspend Docker and the daemon alike);
Docker Desktop/Colima auto-start settings matter after a reboot; there is
no external dead-man's switch — check `/ping`, `/api/health`, and recent
`runs/*.ndjson` after any gap. Budget caps belong in workspace settings,
not env vars.

## 9. Troubleshooting (first stops)

| Symptom | Check |
|---|---|
| `npm run dev` exits: "Next.js is not installed" | `npm ci` in `apps/winkit` (`scripts/dev.mjs` tests for `node_modules/next/dist/bin/next`) |
| Daemon "did not answer /ping yet; continuing" | `curl http://127.0.0.1:7777/ping`; something else may own 7777 — set `WINKIT_DAEMON_PORT` consistently for web+daemon |
| Dashboard pairs but VM won't start | Docker runtime detected? `docker info`; provider = Colima/OrbStack/Docker Desktop/systemd per §2; check daemon log `[docker]` lines and `WINKIT_COLIMA_ARGS` |
| VM screen black / VNC fails | Workspace must be `running`; VNC is a single-use-ticket WS proxy — reload the screen, don't bookmark the ticket URL |
| Login loops after restart | `WINKIT_AUTH_SECRET` unset is fine locally (file fallback), but mismatched secrets across instances invalidate cookies |
| Vault errors at boot | `WINKIT_VAULT_KEY` must be 32-byte hex/base64; a changed key cannot decrypt the existing `vault.enc` |
| Pages build left `src/app/api` missing | The build restores it in `finally`; if the process was killed, rename `.api-pages-backup` back before doing anything else |

Full gates: `npm test` · `npm run typecheck` · `npm run lint` ·
`npm run build` · `node scripts/build-pages.mjs` (then verify `src/app/api`
was restored) · `npm run gauntlet`.

## 10. Security notes

- Defaults are loopback: daemon `127.0.0.1:7777`, dev web `--hostname
  127.0.0.1` unless `WINKIT_DEV_EXPOSE=1`. Binding wider
  (`WINKIT_HOST`, dev expose) also needs `WINKIT_ALLOWED_HOSTS` /
  `WINKIT_ALLOWED_ORIGINS` and a login policy you have actually read
  (`WINKIT_REQUIRE_LOGIN`, `ALLOW_SIGNUP=false` by default).
- Pairing is rate-limited one-time codes → scoped session tokens/HttpOnly
  cookies; VNC uses 30s single-use tickets; containers run hardened
  (`--cap-drop=ALL`/seccomp per daemon policy). Secrets live in the host
  vault and reach the VM only through the per-request secret proxy.
- `.env.local`, `~/.winkit/vault.key`, `auth.json` are secrets: gitignored
  or `0600` by construction. Never commit them; `WINKIT_VPS_TOKEN` stays
  server-side.
- In-VM, `vm/pretool-hook.cjs` fails closed for mutating tools, denies a
  destructive-command list, and requires human approval for high-stakes
  actions (payments, sends, deletes) — 24/7 mode does not bypass HITL.

## 11. Repo map (for contributors)

```text
apps/winkit/
  public/winkit.mjs     daemon (13,647 lines) — see sprint/10-integrator.md §3
  src/app/ …            Next pages + API routes (api/ vanishes in Pages export)
  src/components/       dashboard UI        src/lib/server/  server-only logic
  src/lib/              client/lib logic    src/db/          optional Postgres
  shared/               .mjs helpers shared daemon↔web (+ .d.mts types)
  vm/                   in-VM sources (MCPs, python daemon, pretool hook)
                        → embedded into the daemon by scripts/sync-embedded-vm.mjs
  scripts/              dev/build-pages/seed-admin/import-keys/preflight/…
  tests/                70 *.test.mjs (npm test)
  docs/notes/01-08-*.md design notes · WHY.md · TODO.md · sprint/ planning specs
```
