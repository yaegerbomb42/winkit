# SCOUT-01 (Runner) — How WINKIT Runs Today

**Scope:** `/Users/yaeger/Desktop/winkit/apps/winkit` only (Next 16 app + `winkit.mjs` daemon). Other `apps/` ignored per brief.
**Method (read-only):** read `AGENTS.md`, `package.json`, `scripts/dev.mjs`, `public/winkit.mjs` (structure/exports/entry), `scripts/gauntlet.mjs`, `docs/notes/*` headings, `.env.example`, `next.config.ts`, `.gitignore`; ran `node --check` on the daemon + all `scripts/*.mjs` + `shared/*.mjs` + `vm/*.cjs`, `python3 -m py_compile vm/winkit_daemon.py`; grepped TODO/FIXME, ports, `process.env.*`; one read-only `GET /ping` + `GET /` probe. **No `npm install` by this scout, no source edits.** Node on this host: `v26.12.0`, npm `11.20.0` (verified by execution).

> **⚠ Concurrent-change caveat (load-bearing):** the tree changed *during* this audit. At first read: `node_modules/` absent, no `public/` dir, daemon at app-root `winkit.mjs` (13,647 lines / 760,331 B). At final verification: `node_modules/` present (Next `16.4.6`, matching `package.json:21`), and `git status` shows **`R apps/winkit/winkit.mjs -> apps/winkit/public/winkit.mjs`** (staged rename, mtime 20:50). Another agent (QA/runner) apparently installed deps and moved the daemon mid-audit. Everything below describes the **final verified state**; the initial state is recorded in §2.1 because it explains the breakage that the move fixes. Re-verify `public/winkit.mjs` + `node_modules` before acting on this report.

## TL;DR verdict

- The **only combined runner is the dev launcher** (`npm run dev` → `scripts/dev.mjs`): it spawns the daemon and `next dev`, streams prefixed stdout, and kills both on Ctrl+C or on either child's exit. There is **no production runner, no supervisor unit (launchd/systemd/pm2/Procfile/compose — none exist in the app), no restart policy, no log rotation, and no `/health` endpoint** (only `GET /ping`).
- Canonical daemon path is **`public/winkit.mjs`** (every script/test/import expects it). The mid-audit move root→`public/` fixes both the path and the daemon's `../shared/…` + `../vm` relative resolution, which were broken from the app root.
- All syntax checks pass on the final layout (daemon, 11 scripts, shared, vm shims, python VM daemon).
- For 24/7 operation the daemon is a **single monolithic Node process** (13,647 lines, ~406 `^export` lines) whose only supervision today is “dev.mjs exits if a child exits, and nothing restarts anything.” Restart-resume exists *inside* the daemon (autonomous supervisors + scheduler, §3) but nothing outside ever relaunches the daemon itself.
- Nothing was listening on 7777/3000 at probe time (`curl` connection refused on both; `lsof` empty).

---

## 1. Exact current run commands and what each does

Versions: `next 16.4.6`, `react 19.2.6` (`package.json:21-24`). Per `AGENTS.md:3-5` this is **not** the Next.js from training data — read `node_modules/next/dist/docs/` before writing Next code. That docs tree was absent at audit start and present at final check (`node_modules/next/dist/docs/{01-app,02-pages,03-architecture,04-community}`; `node_modules/next/package.json` = 16.4.6 verified).

### 1.1 `package.json` scripts (`package.json:4-16`) — the complete official surface

| Command | Exact expansion | What it actually does |
|---|---|---|
| `npm run dev` | `node scripts/dev.mjs` | Combined dev launcher. Details §1.2. **The only “start everything” command.** |
| `npm run dev:web` | `next dev` | Web only, raw. No daemon, no loopback pinning, no autopair env. Default port 3000 (or `PORT`). |
| `npm run dev:daemon` | `node public/winkit.mjs` | Daemon only. No app-url arg → defaults `http://localhost:3000` (`public/winkit.mjs:38`); **without `--no-open` it tries to open the pairing URL in a browser** (`:39`, `:12609-12612`). Binds `127.0.0.1:7777` by default (`:36-37`). |
| `npm run build` | `next build` | Production web build only. **Does not start, check, or bundle the daemon.** With `NEXT_EXPORT_PAGES=true` it becomes a static export (`basePath: "/apps/winkit"`) — see `next.config.ts:5-14`; with `cacheComponents: true` otherwise. |
| `npm run start` | `next start` | Production web only. **Daemon is not started.** A prod web server alone has no compute daemon behind it (see §2.4). |
| `npm run lint` | `eslint .` | ESLint over the app (`eslint.config.mjs`). |
| `npm run typecheck` | `tsc --noEmit` | TypeScript check (`tsconfig.json`). |
| `npm test` | `node --import ./tests/register-ts-loader.mjs --test tests/*.test.mjs` | Node test runner over `tests/*.test.mjs` (76 files at audit). Many tests `await import("../public/winkit.mjs")` and spawn `public/winkit.mjs` on ephemeral ports — **cwd must be the app root** (§2.5). |
| `npm run seed:admin` | `node scripts/seed-admin.mjs` | Idempotent admin create/update (`role=admin, tier=paid`) from `WINKIT_ADMIN_EMAIL`/`WINKIT_ADMIN_PASSWORD` (`scripts/seed-admin.mjs:23-24,87`), state in `~/.winkit`. |
| `npm run import:keys` | `node scripts/import-provider-keys.mjs` | Imports provider API keys into the host SecretVault; never prints keys (`scripts/import-provider-keys.mjs:3-5,190-196`). Exits 1/2 on missing vault key/file. |
| `npm run gauntlet` | `node --import ./tests/register-ts-loader.mjs scripts/gauntlet.mjs` | 10-task torture benchmark CLI (§1.4). |

**Not in `package.json` at all** (must be invoked by path; easy to miss in runbooks): `scripts/build-pages.mjs`, `scripts/bench-context.mjs`, `scripts/bench-jit.mjs`, `scripts/export-vm-context.mjs`, `scripts/probe-profiles.mjs`, `scripts/sync-embedded-vm.mjs`, `scripts/tournament.mjs`. See §1.5.

### 1.2 `npm run dev` — `scripts/dev.mjs` (209 lines, read in full)

Flow (`scripts/dev.mjs:171-204`):

1. **Preflight:** if `node_modules/next/dist/bin/next` is missing, log `Next.js is not installed; run npm install first` and `exit 1` (`:172-175`). (At audit start this gate would have failed; after QA's install it passes.)
2. **Ports:** web = `--port/-p` arg ‖ `PORT` ‖ 3000 (`:68`); daemon = `WINKIT_DAEMON_PORT` ‖ `WINKIT_PORT` ‖ 7777 from process env or `.env*` files via a minimal loader matching Next precedence (`.env.development.local` > `.env.local` > `.env.development` > `.env`, `:28-53,69`).
3. **Daemon reuse-or-spawn:** `GET http://127.0.0.1:<daemonPort>/ping` must return `winkit === true` (`:86-94`). If alive → leave it alone (`:186-187`). If port open but not Winkit → start nothing (`:188-189`). Else spawn `node public/winkit.mjs <appOrigin> --no-open` with `WINKIT_PORT`, `WINKIT_APP`, and **`WINKIT_DEFER_DOCKER_START=1`** (`:177-192`) — so dev boot does **not** start Docker/Colima; Docker/VM start on demand in Local VM mode (`:7-9`). Then poll `/ping` for up to 15 s; log-and-continue if it never answers (`:193-195`).
4. **Web spawn:** `node <next-bin> dev <passthrough…>`, plus `--hostname 127.0.0.1` unless `--hostname/-H` given or `WINKIT_DEV_EXPOSE=1` (`:198-200`), with `WINKIT_LOCAL_AUTOPAIR=1` defaulted (`:201`). Extra args forward, e.g. `npm run dev -- --port 3001` (`:11`).
5. **Supervision (dev-grade only):** children tracked in a `Map` of *only processes this launcher started* (`:115`). **Any child exit → shut everything down** with that child's code (or 1) (`:128-137`). SIGINT/SIGTERM/SIGHUP → `shutdown(0)` (`:169`): SIGTERM to process groups (`detached: true` + `kill(-pid)`, `:123,141-151`), 5 s grace, then SIGKILL (`:153-167`). **No restart, no backoff, no log files** — both children's stdout/stderr are line-prefixed (`[daemon]`/`[web]`) and written to the launcher's stdout (`:96-113`).
6. **Orphan caveat (by design, `:115`):** a pre-existing daemon (§1.2.3 first branch) is *not* owned by the launcher and survives `npm run dev` shutdown.

### 1.3 Daemon direct — `node public/winkit.mjs [app-url] [--no-open]`

- Header/usage: `public/winkit.mjs:21-22` — “Usage: `node winkit.mjs [app-url]`” (**stale path**, see §2.2) and “Importing this module (tests) has no side effects; the daemon only starts when executed directly.”
- Entry gate: `IS_MAIN` compares `realpath(argv[1])` to the module URL (`:59-65`); final line `if (IS_MAIN) startDaemon();` (`:13647`). `startDaemon()` is also exported (`:13611`) for tests.
- `startDaemon()` (`:13611-13645`): creates `~/.winkit/{image,run,checkpoints,workspaces,runs}` private dirs (`:13612`), prunes run journals + `setInterval(pruneRunJournals, 6h).unref()` (`:13613-13614`), loads/creates operator token `~/.winkit/token` mode 0600 (`:13599-13609,13615`), writes the local-pair secret (`:13616`, §3), builds the VM image context + seccomp profile (`:13617-13618`), creates the `default` workspace (`:13619`), starts 1 s CPU sampler, `tick()`, `autoStartDockerOnBoot()`, `poolBoot()`, 15 s host-heartbeat + 30 s idle-sweep intervals, **`autonomousBoot()`** (resume 24/7 app supervisors) and **`schedulerBoot()`** (resume durable schedules), `thermalPoll()` (`:13621-13637`), then `server.listen(PORT, HOST)` and prints a one-time pairing link (`:13639-13642`, link built at `:12604-12608`). Listen errors: `console.error` + `process.exit(1)` (`:13643`) — no retry.
- **Docker auto-start on boot is conditional:** `autoStartDockerOnBoot()` returns immediately if `WINKIT_NO_AUTO_DOCKER=1` or `WINKIT_DEFER_DOCKER_START=1` (`:2196-2206,2424-2429`); otherwise `ensureDockerRunning()` (90 s default timeout, `:2395`) fires in the background and only logs failures. On-demand VM starts call `ensureDockerForVm()` which throws 503 if Docker can't start (`:2436-2453`).
- **Signal handling is minimal:** the only daemon-level handlers are registered inside `writeLocalPairSecret()` — `process.once("exit")` + SIGINT/SIGTERM/SIGHUP → delete the local-pair file → `process.exit(0)` immediately (`:12570-12581`). No drain of in-flight runs/VMs, no server close, no scheduler flush.
- **Health endpoint:** `GET /ping` → `200 { winkit: true, version }` (`:13151`), but it sits *behind* Host/Origin/PNA validation (`validateRequest` at `:13145-13146`, policy `:111-170,1649-1655`). There is **no `/health` route** anywhere (`grep` verified).
- **Exports:** ~406 `^export` lines (pure functions/classes for tests: security policy, pairing/sessions, compute clamping, checkpoints, secret proxy, scheduler, autonomous/sculptor/gradient engines, preview bridge, gauntlet seams). Tests import the daemon as a library — the file is both the server binary and the shared logic module.

### 1.4 Gauntlet — `npm run gauntlet`

`scripts/gauntlet.mjs` (74 lines): imports `runGauntlet` etc. from `src/lib/gauntlet.ts:18`; options `--home` (default `~/.winkit`, `src/lib/gauntlet.ts:1084`), `--tasks a,b,c`, `--json`, `--no-delta`, `--live` (`:12-17,29-35`). Persists timestamped JSON to `<home>/gauntlet/<runId>.json` (`src/lib/gauntlet.ts:1082`) and diffs vs. previous baseline (`:40-42,62-74`). Fast-mode cold-boot **spawns a real daemon subprocess**: `spawn(node, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], { cwd: REPO_ROOT, env: { WINKIT_HOME, WINKIT_PORT: <ephemeral>, WINKIT_NO_AUTO_DOCKER=1, WINKIT_DEFER_DOCKER_START=1 } })` (`src/lib/gauntlet.ts:194-216`), then polls `/ping` up to 15 s (`:218-224`). This is a second, independent daemon-launch implementation — a runner must not assume dev.mjs is the only spawner.

### 1.5 Scripts with no `package.json` entry (run-by-path only)

| Script | Invocation | Purpose / runner relevance |
|---|---|---|
| `scripts/build-pages.mjs` (35 L) | `node scripts/build-pages.mjs` | Static Pages export: renames `src/app/api` → `.api-pages-backup`, deletes `.next/{dev/,}types`, runs `npx next build` with `NEXT_EXPORT_PAGES=true`, restores API dir in `finally` (`:9-35`). **If hard-killed mid-run, `src/app/api` is stranded** under the backup name. Backup-exists guard at `:9-11`. |
| `scripts/export-vm-context.mjs` (13 L) | `node scripts/export-vm-context.mjs <out-dir>` | Materializes VM image build context from the daemon's embedded files; imports `exportVmContext` from `../public/winkit.mjs` (`:9`). CI `docker buildx` feed. |
| `scripts/sync-embedded-vm.mjs` (48 L) | `node scripts/sync-embedded-vm.mjs` | **Mutating:** rewrites the `EMBEDDED_VM_FILES` literal inside `public/winkit.mjs` from `vm/` sources (`:14,35-45`). Required after any `vm/*` edit or the fallback copies drift; `npm test` asserts they match (`:4-7`). A runner preflight should run the *test*, never this script blindly. |
| `scripts/probe-profiles.mjs` (28 L) | `node scripts/probe-profiles.mjs` | Sends a 4-token request per configured provider profile in `~/.winkit/providers.json`; prints status only. Read-only-ish health probe for providers (not for the daemon). |
| `scripts/bench-context.mjs` (74 L) / `bench-jit.mjs` (62 L) | `node --import ./tests/register-ts-loader.mjs scripts/bench-*.mjs` | Deterministic perf benchmarks (p50/p95); need the TS loader. Not run-paths. |
| `scripts/tournament.mjs` (29 L) | `node scripts/tournament.mjs [pack <file>\|cleanup]` | **Stub-grade:** `pack` parses JSON then prints `{"bets":5}` and exits (`:15-20`); `cleanup` deletes `<cwd>/.winkit/worktrees` (`:22-28`); root = `process.cwd()` (`:9`), so it is cwd-sensitive and easy to aim at the wrong tree. No package entry. |

### 1.6 Ports — who binds what

| Port | Owner | Evidence |
|---|---|---|
| **7777** (default) | Daemon HTTP+WS | `PORT = Number(process.env.WINKIT_PORT \|\| 7777)` (`public/winkit.mjs:36`); `HOST` default `127.0.0.1` (`:37`); also `src/lib/machines.ts:32`, `src/lib/settings.ts:77`. |
| **3000** (default) | Next web | `dev.mjs:68`; daemon default app origin `http://localhost:3000` (`winkit.mjs:38`); daemon security policy always allows `http://localhost:3000` + `http://127.0.0.1:3000` even for other web ports (`:119`), plus the configured `APP` origin (`:120-121`). |
| **8787** | **In-VM only** — secret-proxy bridge *inside* the guest VM (`127.0.0.1:8787`), not a host listener | `SECRET_BRIDGE_PORT = 8787` (`:49`); bridge `server.listen(8787, "127.0.0.1")` in the embedded entrypoint text (`:1589`); `PREVIEW_INFRA_PORTS` includes 8787 (`:12831`). Do not health-check 8787 on the host. |
| Ephemeral TCP **or** Unix socket | Host secret proxy per workspace | Linux: `~/.winkit/run/<id>/secret-proxy.sock` (`:2018-2027`); macOS/Windows/WSL: `server.listen(0, "127.0.0.1")` → per-workspace loopback port persisted for the VM bridge (`:2029-2036`). |
| 5900 / 6080 / 9222 / 22 / 53… | VM-internal services (VNC/noVNC/CDP/SSH/DNS), excluded from preview relay | `PREVIEW_INFRA_PORTS` (`:12831`), `src/lib/preview.ts:26`. |

### 1.7 Environment variables that affect running (verified by grep)

**Daemon** (`process.env.WINKIT_*` in `public/winkit.mjs`): `WINKIT_PORT` (7777), `WINKIT_HOST`, `WINKIT_APP` (else CLI arg 2, else `http://localhost:3000`), `WINKIT_HOME` (default `~/.winkit`, `:40`), `WINKIT_MAX_TOKENS`, `WINKIT_IDLE_PAUSE_MS` (15 min), `WINKIT_IDLE_STOP_MS` (60 min) (`:56-57`), `WINKIT_ALLOWED_HOSTS`, `WINKIT_ALLOWED_ORIGINS` (`:1653-1654`), `WINKIT_NO_AUTO_DOCKER`, `WINKIT_DEFER_DOCKER_START`, `WINKIT_DOCKER_START_TIMEOUT_MS`, `WINKIT_COLIMA_ARGS`, `WINKIT_NO_PREBUILT_VM_IMAGE`, `WINKIT_VM_IMAGE_REPO`, host-capacity hints `WINKIT_HOST_{CORES,MEM_GB,DISK_GB,PLATFORM}`, hosted/pool: `WINKIT_HOSTED`, `WINKIT_HOSTED_ADMIN_ONLY`, `WINKIT_HOSTED_FREE_SLOTS`, `WINKIT_POOL_{SIZE,PRESET,TTL_MS}`, `WINKIT_ADMIN_WORKSPACE` (`:2907-2971`; pool defaults: hosted-legacy 2, else 0, max 8), compaction `WINKIT_COMPACT{,_AT,_KEEP}` (`:11787-11794`), `WINKIT_DISABLE_SCHEDULER` (`:9009`), `WINKIT_SCHEDULER_TICK_MS`, `WINKIT_GATEWAY_HEADER_TIMEOUT_MS`, `WINKIT_PLUGIN_DIRS`, `WINKIT_VAULT_KEY`, `WINKIT_CDP_PORT`, `WINKIT_SECRET_PROXY_{HOST,PORT}`, `WINKIT_VM_SOCK`, `WINKIT_RUN_DIR`, `WINKIT_APPROVAL_TIMEOUT_MS`, `WINKIT_CONTEXTS{,_STATE}_FILE`.

**Web/launcher side:** `PORT` (web, `dev.mjs:68`), `WINKIT_DAEMON_PORT` (launcher + web autopair only, `dev.mjs:69`, `src/lib/server/local-pair.ts:29` — **the daemon itself never reads it**, §2.3), `WINKIT_DEV_EXPOSE` (`dev.mjs:200`), `WINKIT_LOCAL_AUTOPAIR` (`dev.mjs:201`; gate logic `local-pair.ts:33-36`), `DATABASE_URL` (optional Postgres; unset → `~/.winkit/auth.json` + IndexedDB, `.env.example:1-2`), `WINKIT_ADMIN_{EMAIL,PASSWORD}`, `ALLOW_SIGNUP`, `WINKIT_VPS_{URL,TOKEN,MAX_SLOTS_PER_USER,MAX_USERS}` (`.env.example:5-16`), `WINKIT_HOME` (shared with daemon), `WINKIT_VAULT_KEY`, `WINKIT_AUTH_SECRET`, `WINKIT_REQUIRE_LOGIN`, `WINKIT_TRUSTED_PROXY`, `NEXT_EXPORT_PAGES`.

**Files:** only `.env.example` exists in the app dir — **no `.env`/`.env.local` present** at audit. `dev.mjs` hand-loads `.env*` for its own vars; Next loads its own for the web process; the daemon reads **process env only** (no dotenv in the daemon despite `dotenv` being a dependency, `package.json:18` — used web-side). A runner must therefore inject env into the daemon explicitly; copying `.env.local` next to it does nothing for the daemon unless the launcher passes it through (`dev.mjs:177-184` does: `{...fileEnv, ...process.env}`).

---

## 2. Verified breakages / mismatches

### 2.1 `public/winkit.mjs` missing at audit start → moved mid-audit (now fixed, uncommitted risk)
- At first read: **no `public/` directory existed**; the daemon sat at app-root `winkit.mjs`. Every canonical consumer pointed at `public/winkit.mjs`: `package.json:7`, `scripts/dev.mjs:21`, `scripts/sync-embedded-vm.mjs:14`, `scripts/export-vm-context.mjs:9`, `scripts/probe-profiles.mjs:6`, `src/lib/gauntlet.ts:58,197`, `tests/helpers.mjs:10` (+ ~20 test files), `tests/local-dev.test.mjs:173`. `npm run dev`, `npm run dev:daemon`, `npm run gauntlet`, and `npm test` would all have failed to find it.
- Worse, root placement broke the daemon's own relative imports: `from "../shared/tool-risk.mjs"` / `from "../shared/contexts.mjs"` (`public/winkit.mjs:32-33`) resolve to `apps/shared/…` (**absent**) from the root, but to `apps/winkit/shared/…` (present) from `public/`. Same for `VM_DIR = …/dirname(daemon)/../vm` (`:9023`) → `apps/vm` (absent) vs `apps/winkit/vm` (present). `node --check` passes either way (it does not resolve imports), so syntax checking alone would **not** have caught this.
- At final verification the file is at `public/winkit.mjs` (13,647 lines, unchanged count), `git status` shows the staged rename `R winkit.mjs -> public/winkit.mjs`. **Action for the owning agent:** ensure the rename is committed/deployed atomically with nothing else still expecting the root path, and re-run `npm test` from the app root (QA owns install/tests).

### 2.2 Stale usage string in the daemon header
`public/winkit.mjs:21` still says `Usage: node winkit.mjs [app-url]`. Harmless at runtime, guaranteed to mislead an operator following the file's own docs. (Docs/notes and `WHY.md`/`TODO.md` consistently say `public/winkit.mjs`.)

### 2.3 `WINKIT_DAEMON_PORT` is honoured by everyone *except* the daemon
Launcher (`dev.mjs:69`), web autopair (`local-pair.ts:29`), and tests (`local-dev.test.mjs:32`) prefer `WINKIT_DAEMON_PORT`; the daemon reads only `WINKIT_PORT` (`winkit.mjs:36`). The launcher masks this by setting `WINKIT_PORT` for its child (`dev.mjs:180`). But `WINKIT_DAEMON_PORT=9999 npm run dev:daemon` silently listens on **7777** while the web side dials 9999. Runner must set `WINKIT_PORT` (and keep the two in sync), or the daemon should grow the alias — flag for the daemon owner; do not paper over it in the runner alone.

### 2.4 Production = web-only; there is no combined prod command
`build`/`start` (`package.json:8-9`) never touch the daemon. `next start` on a fresh host yields a web UI with no local compute daemon to pair with (manual pairing code flow only, and in prod the local-autopair route requires sign-in, `local-pair.ts:81-84`). The Pages static export (`build-pages.mjs` + `NEXT_EXPORT_PAGES`) is a *fourth* topology (no API routes at all) that likewise assumes a separately-running daemon. Any 24/7 deployment today is hand-assembled from ≥2 commands in ≥2 terminals.

### 2.5 cwd sensitivity (relative daemon spawns)
Robust launchers resolve from their own file location: `dev.mjs:19-21`, `sync-embedded-vm.mjs:13-14`, `gauntlet.ts:194-198` (explicit `cwd: REPO_ROOT`). **Not robust:** tests spawn `["public/winkit.mjs", …]` with inherited cwd (`tests/local-dev.test.mjs:35`, `tests/daemon-http.test.mjs:27`, `tests/scheduler.test.mjs:176`) and `tournament.mjs:9` uses `process.cwd()` as root. Running tests/tools from anywhere but the app root fails confusingly. The runner must `cd` to the app root (or use absolute paths) — never rely on inherited cwd.

### 2.6 No supervisor / service definitions anywhere
Verified absent in the app (maxdepth 2 + grep): no `*.plist` (launchd), no `*.service` (systemd), no `docker-compose*`, no `Procfile`, no `ecosystem.*` (pm2). The word “supervisor” in the tree means the in-daemon `AutonomousSupervisor` app-level engine (`winkit.mjs:6485`, `src/lib/autonomous.ts:5`), **not** a process supervisor — a naming collision the runner docs must disambiguate.

### 2.7 No `/health`, and `/ping` is policy-gated
Only `GET /ping` exists (`winkit.mjs:13151`), after Host/Origin validation (`:13145`). A naive TCP or wrong-Host probe gets 421/403, not a health signal. Healthchecks must send a loopback `Host: 127.0.0.1:<port>` (dev.mjs's probe at `:88` relies on fetch defaults) and assert `winkit === true` in JSON — process-alive ≠ daemon-healthy is otherwise unknowable; there is no readiness detail (Docker state, scheduler lag) on `/ping`.

### 2.8 Minor verified mismatches
- **No Node version pin:** no `engines` in `package.json`, no `.nvmrc`/`.node-version`. Host node here is v26; the daemon uses modern APIs (`AbortSignal.timeout`, `import.meta.dirname` in `build-pages.mjs:5`). Pin it in the runner.
- **`.env*` absent** (only `.env.example`): fresh checkout boots with defaults (file-backed auth, no admin, signup off) — fine, but a runner must surface “no admin seeded” as a preflight warning, not discover it at first login.
- **`public/` placement side effect:** Next statically serves `public/*`, so on the final layout the 760 KB daemon source is also web-reachable at `/winkit.mjs` when serving via Next. (Inferred from Next's public-dir convention; not live-probed — web was down.) Moving the daemon out of `public/` means updating ~30 import/spawn sites; that is an owner decision, **not** a runner-drive-by. Flagged here so the runner owner doesn't “fix” it unilaterally.
- **Zero TODO/FIXME/HACK in runner-relevant code:** grep over `winkit.mjs` + `scripts/*.mjs` + `shared/*.mjs` + `gauntlet.ts` found only two *prompt-string* mentions of TODO (`winkit.mjs:6964,6985`). `TODO.md` is a completed-phase roadmap (Phases A–D checked), not an open defect list for the runner.

### 2.9 Read-only check results (final layout, all by execution)
- `node --check`: **OK** — `public/winkit.mjs`, all 11 `scripts/*.mjs`, `tests/register-ts-loader.mjs`, `shared/contexts.mjs`, `shared/tool-risk.mjs`, all 7 `vm/*.cjs`.
- `python3 -m py_compile vm/winkit_daemon.py`: **OK**.
- Ports 7777/3000: **nothing listening** (`lsof` empty; curl refused). 8787 correctly not a host listener.
- State dir `~/.winkit` exists, ~107 MB, contains (names only, contents not read): `auth.json`, `auth.secret`, `campaigns.json`, `checkpoints/`, `connectors.json`, `dev.log` (210 KB, last write Dec 12 — an external stdout redirect artifact; **nothing in the repo writes `dev.log`**), `gauntlet/`, `image/`, `providers.json`, `run/`, `runs/`, `seccomp-winkit.json`, `sessions.json`, `token`, `vault.enc`, `vault.key`, `workspaces/`. Note `scheduler.json`/`verify.json` are created by the daemon at runtime (`winkit.mjs:8590,8348`) and may be absent until first boot.

---

## 3. Single points of failure for 24/7 operation

1. **The daemon process itself.** One Node process holds: the HTTP/WS server, all workspace VM lifecycles, the secret proxy, the provider gateway, the scheduler timer, autonomous supervisors, and the warm pool (`startDaemon`, `:13611-13645`). A crash, hang, or `EADDRINUSE` (`:13643` → `exit(1)`) loses: in-flight agent runs (their Claude Code child processes in VMs are orphaned/killed depending on container state), SSE listeners, pairing codes (2-min TTL, `:52`), VNC tickets (30 s, `:55`), and in-memory claims — hosted slot claims (`hostedClaims`, `:2949-2952` comment: race-safe *within one process*) and pool slot state are process-local and rebuilt from Docker inspection on boot. **Nothing outside the process restarts it.** dev.mjs is the only “supervisor” and it *exits* rather than restarts (`dev.mjs:128-133`), and it is a dev tool (loopback-only web, autopair on, `next dev`).
2. **The web process, coupled only by convention.** Web and daemon share state only via `~/.winkit` files + the daemon port env. If the daemon dies, the web UI stays up and fails per-request; if the web dies, the daemon (and any 24/7 autonomous/scheduler work) keeps running headless — arguably fine, but nobody notices either failure without an external probe. The local-autopair secret is deleted on daemon exit (`:12570-12581`), so a daemon restart silently breaks browser pairing until the web re-exchanges it.
3. **`~/.winkit` as a single, unbacked-up state root** (`WINKIT_HOME`, `:40`). Tokens (`token`, `auth.secret`, `vault.key`/`vault.enc`), accounts (`auth.json` or Postgres), sessions, provider profiles, campaigns, checkpoints, run journals, workspaces, and the Docker build context all live there (107 MB observed, growing with workspaces/runs). Corruption, a bad `chmod`, disk-full, or an accidental `rm -rf` is total: pairing, vault keys, and scheduler/autonomous state (`scheduler.json`, autonomous store read at `:8307`) are gone. The daemon does have *resume* logic — `autonomousBoot()` restarts active supervisors (`:8306-8334`) and `schedulerBoot()` resumes schedules/queues (`:9008-9018`), both called on every boot (`:13635-13636`) — but resume only helps if something relaunches the process **and** the state dir survived.
4. **Docker/Colima.** Local/hosted VM compute depends on a Docker runtime the daemon tries to auto-start (`:2424-2429`) with a 90 s timeout, or on-demand per VM start (`:2436-2453`). Colima/Docker Desktop dying, `host.docker.internal` routing (secret proxy + preview bridge depend on it, `:2029,1485-1486`), or image-pull failure degrades the daemon to a very expensive pairing page. The warm pool (`poolBoot`, `:3457-3460`) and idle sweeper (30 s, `:13634`; pause 15 min / stop 60 min, `:56-57`) also assume Docker answers; their failures are swallowed (`.catch(() => {})`) — silent degradation by design.
5. **Logs have no home and no rotation.** Daemon output is `console.*` to stdout (pairing link with live code printed at `:12608` — 2-min TTL, but treat stdout as sensitive). dev.mjs prefixes to *its* stdout (`dev.mjs:96-113`). There is no file logging, no rotation, no `logrotate/newsyslog` config in the repo. The one existing artifact, `~/.winkit/dev.log` (210 KB), is from an external redirect and already stale — evidence someone ran it with `> dev.log` and walked away. Run journals *do* self-prune: 7-day retention (`RUN_RETENTION_MS`, `:10234`), stale-“running” finalization (`:10438-10466`), swept at boot + every 6 h (`:13613-13614`) — but those are per-run `.ndjson` journals in `~/.winkit/runs/`, not process logs.
6. **Shutdown is abrupt.** SIGTERM/SIGINT/SIGHUP → delete local-pair file → `process.exit(0)` (`:12575-12581`). No server drain, no “finish current turn”, no flush coordination beyond whatever atomic file writes already happened. A supervisor restart during an active run will strand that run (it will be finalized as `error` on next boot by the stale-journal pruner, `:10447-10456` — better than a zombie, but the work is lost).
7. **Port/env drift (§2.3, §1.6).** Three port sources (`WINKIT_PORT`, `WINKIT_DAEMON_PORT`, CLI/`PORT` for web) and a hardcoded `:3000` origin allowance (`:119`) mean a misconfigured runner can produce a system that *looks* up (200s from Next) while pairing/compute silently target a dead port.

---

## 4. Recommended runner architecture (24/7)

Principle: **supervise the two processes from outside themselves, with the OS supervisor as the restart owner.** Keep `scripts/dev.mjs` for development only; do not promote it to production duty (it runs `next dev`, forces loopback+autopair, and exits instead of restarting).

### 4.1 Two units, one shared env contract
Define two services (launchd on this macOS host; systemd on a Linux VPS — same contents, different spelling):

- **`winkit-daemon`**: `WorkingDirectory=<app>`, `ExecStart=/path/to/node public/winkit.mjs http://127.0.0.1:3000 --no-open`, env-file with explicitly: `WINKIT_HOME`, `WINKIT_PORT=7777`, `WINKIT_HOST=127.0.0.1`, `WINKIT_APP=http://127.0.0.1:3000`, plus mode flags as intended (`WINKIT_DEFER_DOCKER_START` **off** for a dedicated compute host, or on for a laptop; `WINKIT_HOSTED*`/`WINKIT_POOL_*` only on the VPS). `--no-open` is mandatory headless (else it spawns `open`/`xdg-open`, `:12609-12612`).
- **`winkit-web`** (prod): after `npm run build`, `ExecStart=/path/to/node node_modules/next/dist/bin/next start --port 3000 --hostname 127.0.0.1`, same `WINKIT_HOME`, `DATABASE_URL` if used, and **`WINKIT_PORT=7777` mirrored** (not `WINKIT_DAEMON_PORT` — or set both identically until §2.3 is fixed daemon-side). Do **not** set `WINKIT_LOCAL_AUTOPAIR=1` in prod unless single-user-local is the explicit intent (`local-pair.ts:81-84` then requires sign-in).
- Order: start daemon first, gate web start on daemon readiness (§4.2). Web-before-daemon is survivable but pairing/autopair will flap.

### 4.2 Healthchecks (external, loopback, Host-aware)
- Daemon: every 15–30 s `GET http://127.0.0.1:7777/ping` with `Host: 127.0.0.1:7777`; healthy iff HTTP 200 **and** JSON `winkit === true` (`:13151`). 3 consecutive failures → restart the unit (supervisor-level, §4.3) and alert. TCP-connect alone is insufficient (policy can 421 a live-but-misconfigured daemon).
- Web: every 30 s `GET http://127.0.0.1:3000/` expects 200 (or a dedicated lightweight route if one is added later — do not invent `/health` semantics into Next without checking the Next 16 docs per `AGENTS.md`).
- Docker (informational, **never auto-restarted by the probe**): record `dockerreachable` failures from daemon state/logs; alerting only — Colima starts are slow (90 s budget) and flapping restarts make them worse. The daemon already self-heals on-demand (`ensureDockerForVm`, `:2436-2453`).
- Provider probes: `scripts/probe-profiles.mjs` on a slow cadence (e.g. hourly, off-peak) as a *reporting* check only.

### 4.3 Restart policy
- `Restart=on-failure` (systemd) / `KeepAlive`+`ThrottleInterval` (launchd): backoff 5 s → 10 s → 30 s → 60 s…, **max 5 restarts / 10 min, then stop and page a human** (crash-loop on `EADDRINUSE`/corrupt state helps no one).
- Graceful stop: send SIGTERM, allow **15 s** (daemon exits immediately today, `:12575-12581`, so this is generous headroom for in-flight file writes), then SIGKILL. On web unit, same.
- **Preflight before (re)start** (cheap, fail-fast, mirrors existing gates): pinned Node version check; `node --check public/winkit.mjs` (pattern already in `tests/local-dev.test.mjs:172-177`); `node_modules/next` present (pattern `dev.mjs:172-175`); port 7777/3000 either free or already answering `/ping` with `winkit:true` (reuse-or-fail, like `dev.mjs:186-194` — never blind-kill a foreign process on the port); `~/.winkit` exists, writable, ≥ some GB free (Docker images + workspaces grow); embedded-VM sync test green (`tests/embedded-vm-sync.test.mjs`) — run the *test*, not `sync-embedded-vm.mjs`.
- Boot-time config validation worth adding runner-side: assert `WINKIT_PORT == WINKIT_DAEMON_PORT` if both set (§2.3); assert `WINKIT_APP` port == web port.

### 4.4 Log rotation & handling
- Route each unit's stdout/stderr to its own file (systemd-journald with `MaxFileSec`/`Storage=` or `StandardOutput=file:` + `logrotate`/`newsyslog` on macOS): daily rotation, keep 14 days, compress, `copytruncate` or restart-free append.
- **Redaction:** pairing links printed at startup (`:12608`) contain a live one-time code (2-min TTL). Keep daemon logs `0600`, never ship them to a shared aggregator unredacted, and prefer journald's per-unit access control. Run journals (`~/.winkit/runs/*.ndjson`) are already mode `0600` and pruned after 7 days (`:10234,10438-10466`) — back them up *with* the state dir (§4.5) or explicitly accept their loss.
- Size the runner for the observed failure already in evidence: an unrotated redirect (`dev.log`, 210 KB and stale) — rotation is not hypothetical here.

### 4.5 State persistence & backup
- Treat **`~/.winkit` (or `$WINKIT_HOME`) as the database**: it holds operator token, vault key + encrypted vault, auth store/secret, sessions, provider profiles, campaigns, connectors, checkpoints, run journals, workspaces, scheduler + autonomous stores, and the built VM image context (`image/`). On a VPS, put it on a persistent volume; never on an ephemeral container layer.
- Back up (encrypted, before every upgrade and nightly): `token`, `vault.key`, `vault.enc`, `auth.secret`/`auth.json` (or a `pg_dump` when `DATABASE_URL` is set — `.env.example:1-2`), `providers.json`, `sessions.json`, `scheduler.json`, `campaigns.json`, `connectors.json`, `workspaces/`, `checkpoints/`, `runs/` (if replay history matters). Excluded: `node_modules/`, `.next/`, Docker *images* (rebuildable via `export-vm-context` + buildx, §1.5).
- The daemon's crash-resume (`autonomousBoot` `:8306`, `schedulerBoot` `:9008`, stale-run finalization `:10447-10456`) makes restart *safe*, not *lossless* — the backup is what makes it recoverable.
- Upgrade procedure: stop web → stop daemon (SIGTERM) → snapshot `~/.winkit` → `npm ci` (pinned Node) → `node --check` + `npm run typecheck`/`lint`/`test` (QA-owned) → `npm run build` → start daemon, wait `/ping` → start web. Never run `scripts/build-pages.mjs` or `sync-embedded-vm.mjs` as part of a prod deploy without intent (§1.5).

### 4.6 What *not* to do
- Don't use `npm run dev` (dev.mjs) as the 24/7 supervisor: no restart, `next dev`, autopair-on.
- Don't add a second in-process watchdog inside the daemon as the primary mechanism — the in-daemon `AutonomousSupervisor` is an *application* engine (agent cycles), not process supervision (§2.6); an external supervisor is strictly more reliable and survives daemon wedges.
- Don't “fix” the `public/` location, the `WINKIT_DAEMON_PORT` alias, or the stale usage string inside the runner sprint — those are daemon-owner changes with ~30 call sites (§2.1–2.3, §2.8); the runner should *accommodate* them (absolute paths, both env vars set) and file them.

---

## 5. File map (runner-relevant)

| Path | Role |
|---|---|
| `package.json:4-16,21-24` | All official run commands; Next 16.4.6 pins. No `engines`, no prod-combined script. |
| `AGENTS.md:3-9` | Next 16 warning: read `node_modules/next/dist/docs/` (present at final check) before Next code. |
| `scripts/dev.mjs` (209 L) | **Only combined launcher.** Polls `/ping`, spawns daemon (`--no-open`, defer-Docker) + `next dev` (loopback, autopair), prefix-streams logs, kill-both-on-any-exit, no restart. |
| `public/winkit.mjs` (13,647 L) | **The daemon** (canonical since mid-audit move): HTTP/WS server, VM lifecycle, secret proxy, provider gateway, scheduler, autonomous/sculptor engines, preview bridge. Entry `IS_MAIN` `:59-65`, `startDaemon` `:13611`, `if (IS_MAIN) startDaemon()` `:13647`. Imports `../shared/{tool-risk,contexts}.mjs` `:32-33`; `VM_DIR=../vm` `:9023`. |
| `shared/tool-risk.mjs`, `shared/contexts.mjs` | Daemon's only relative imports — the reason `public/` placement matters (§2.1). |
| `src/lib/gauntlet.ts:58,194-224` | Second daemon spawner (gauntlet cold-boot, ephemeral port, `cwd=REPO_ROOT`). |
| `src/lib/server/local-pair.ts:28-36` | Web→daemon port resolution (`WINKIT_DAEMON_PORT`‖`WINKIT_PORT`‖7777) + autopair gate. |
| `src/lib/machines.ts:32`, `src/lib/settings.ts:77` | Client-side default daemon URL `http://127.0.0.1:7777`. |
| `scripts/gauntlet.mjs` (74 L) | Gauntlet CLI; persists to `<home>/gauntlet/*.json`. |
| `scripts/build-pages.mjs` (35 L) | Orphan Pages-export builder; temporarily moves `src/app/api` (§1.5). |
| `scripts/sync-embedded-vm.mjs` (48 L) | Orphan **mutating** script: rewrites `EMBEDDED_VM_FILES` in the daemon from `vm/`. |
| `scripts/export-vm-context.mjs` (13 L) | Orphan: materializes VM build context for CI docker buildx. |
| `scripts/probe-profiles.mjs` (28 L) | Orphan: per-provider 4-token liveness probe (status only). |
| `scripts/seed-admin.mjs` (87 L) / `import-provider-keys.mjs` (196 L) | Wired as `seed:admin` / `import:keys`; operate on `~/.winkit` vault/auth. |
| `scripts/bench-{context,jit}.mjs`, `tournament.mjs` | Orphan benchmarks / stub tooling; not run-paths (§1.5). |
| `vm/` (7×`.cjs` MCP shims + `winkit_daemon.py` + hook) | In-VM agents; sources for the daemon's embedded copies. All `node --check` OK; python compiles. |
| `tests/helpers.mjs:10` + `tests/*.test.mjs` | Import/spawn the daemon from `../public/winkit.mjs`; cwd-sensitive (§2.5). `tests/local-dev.test.mjs:172-177` is the existing `--check` pattern to reuse in preflight. |
| `docs/notes/01,03,04,05,07,08` (headings skimmed) | Design specs for compute VM, providers, VM control, persistence/replay, daemon security, checkpoints — all reference `public/winkit.mjs` as canonical. `docs/notes/05` §2 documents detached run journals. |
| `next.config.ts:5-14` | `NEXT_EXPORT_PAGES=true` → static export w/ `basePath /apps/winkit`; else `cacheComponents:true`. Runner must know which topology it is deploying. |
| `.env.example` (54 L) | The env contract (Postgres optional, admin seed, VPS compute, hosted pool, compaction). No real `.env*` present. |
| `~/.winkit/` (outside repo, ~107 MB) | **All runtime state** (§2.9, §4.5). `dev.log` there is an external artifact, not produced by repo code. |
| *(absent)* `*.plist`, `*.service`, `docker-compose*`, `Procfile`, `ecosystem.*` | No OS-level supervisor definitions exist (§2.6) — the runner sprint creates them (§4.1). |

---

*SCOUT-01 runner audit — read-only; no installs, no source edits, QA-owned install/test steps were observed (deps installed, daemon moved) but not performed by this scout. All line refs are to the final verified layout (`public/winkit.mjs`, 13,647 lines).*
