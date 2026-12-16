# INTEGRATOR-10 — Preflight script spec (`scripts/preflight.mjs`)

> Spec only — no script is written by this task. The implementer lands
> `scripts/preflight.mjs` + `npm run preflight` + `tests/preflight.test.mjs`
> as the first integrator commit after Commit 0
> (`sprint/10-integrator.md` §6, step 2). Every check below traces to a
> real failure mode in this codebase (file/function cited); checks that
> would need network, Docker, or a running server are **opt-in** (`--deep` /
> `--vm` / `--smoke`), never default.

---

## 1. Contract

- **Invocation:** `npm run preflight [-- --json] [--deep] [--vm] [--smoke] [--web]`
  from `apps/winkit`. Also runnable as `node scripts/preflight.mjs`.
- **Default mode is read-only:** no writes outside the OS temp dir, no
  Docker commands that mutate, no daemon/web startup, no network.
- **Output:** one line per check, `[PASS|WARN|FAIL] <id> <message> (detail)`,
  then a summary `preflight: P pass, W warn, F fail` and a remediation hint
  per FAIL/WARN. `--json` emits the same data as
  `{"checks":[{"id","status","message","detail"}],"summary":{...}}` on stdout
  (logs, if any, to stderr) so CI/other tooling can consume it.
- **Exit code:** `0` if no FAIL (WARNs allowed), `1` if ≥1 FAIL, `2` on
  usage/internal error. A WARN must never be phrased as "you are broken";
  FAIL means "first run will fail or misbehave in the selected mode".
- **Secrets:** never print env *values* — key names, `set/unset`, and
  validity booleans only. (Precedent: `scripts/seed-admin.mjs` "Never prints
  the password", `scripts/import-provider-keys.mjs` lookup-by-name.)
- **Determinism:** each probe has an explicit timeout (≤ its cited budget
  below); no interactive prompts; no locale-dependent parsing of `docker`
  human output where `--format` JSON is available.
- **Mode awareness:** checks are tagged `core` (always), `vm` (required only
  when a workspace VM will run — i.e. Local VM mode), `hosted` (only when
  hosted vars are set). A missing Docker runtime is WARN in core mode and
  FAIL under `--vm`. Mode is inferred from env, overridable by flags.

## 2. Checks — repo shape & interrupted-build recovery (core)

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `repo.layout` | cwd contains `package.json` with `scripts.dev`, `public/winkit.mjs`, `src/app/`, `scripts/sync-embedded-vm.mjs` | FAIL if any missing — wrong directory or pre-Commit-0 tree (see integrator §0: the daemon was renamed to `public/`; a checkout still showing root `winkit.mjs` is stale) |
| `repo.git` | inside a git worktree (`git rev-parse --is-inside-work-tree`); current branch reported | WARN if not a repo; INFO branch+dirty count. Never FAIL for dirty — but list staged renames of `winkit.mjs` if present (known in-flight state) |
| `repo.pages-backup` | `.api-pages-backup/` absent and `src/app/api/` present | FAIL with recovery instructions if the backup exists or `src/app/api` is missing — an interrupted `scripts/build-pages.mjs` (it moves `api/` aside and restores in `finally`) leaves exactly this state; message must say "rename `.api-pages-backup` back to `src/app/api`" and must not do it automatically |
| `repo.generated` | tracked generated Pages output at app root (`index.html`, `_next/`, `__next.*.txt`) detected via `git ls-files` when in a repo | WARN (info): "static-export artifacts are tracked here; don't stage build output blindly" — informational, known current state, not a fresh-clone error |

## 3. Checks — toolchain (core)

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `node.version` | `process.version` ≥ **20.9.0** (Next 16.4.6 `engines.node`); report found version | FAIL below minimum; WARN if ≠ 22 LTS ("recommended") |
| `npm.present` | `npm --version` succeeds (spawn, 5s timeout) | FAIL if absent — `npm ci` is step 1 of quickstart |
| `git.present` | `git --version` succeeds | WARN core (daemon checkpoints/workspace repos degrade); FAIL under `--vm` |
| `os.platform` | `darwin` / `linux` / `win32` recognised; report `process.platform`+arch | INFO otherwise; WARN on unknown platform (daemon provider detection has no branch for it) |
| `deps.installed` | `node_modules/next/dist/bin/next` exists (the exact probe `scripts/dev.mjs:172` uses), `node_modules/.package-lock.json` present | FAIL "run `npm ci`" if missing — mirrors dev launcher behaviour |
| `deps.lockfile` | `package-lock.json` present next to `package.json` | WARN if absent (installs won't be reproducible) |

## 4. Checks — Docker runtime (vm-mode; WARN in core)

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `docker.cli` | `docker` on PATH (`findOnPath` semantics: honour `PATH`) | Core: WARN "dashboard/daemon-only mode works without Docker (`WINKIT_DEFER_DOCKER_START`); VM mode needs it". `--vm`: FAIL |
| `docker.info` | `docker info --format {{.ServerVersion}}` succeeds within 6s (daemon's `dockerReachable` budget) | Same grading. Report server version on pass |
| `docker.provider` | classify like `detectDockerProvider`: `colima` on PATH → colima; darwin + OrbStack.app/Docker.app; linux + `systemctl` or `/run/systemd/system` → systemd; win32 → docker-desktop | INFO with the detected provider (it predicts whether the daemon can auto-start it); WARN if `unknown` and `--vm` |
| `docker.colima-args` | if `WINKIT_COLIMA_ARGS` set: `splitArgs`-parseable (balanced quotes) | FAIL on unbalanced quotes — the daemon's splitter drops/mangles tokens silently; better to surface it here |
| `docker.disk` | free space on the `WINKIT_HOME` volume ≥ 10 GB (heuristic: smallest prebuilt image + workspace + Colima +10 GB headroom) | WARN below, FAIL under `--vm` below 5 GB. Heuristic, labelled as such |

No default-mode check may pull the VM image or start Colima/Docker
(`ensureDockerRunning` is a launch-time action, not a probe).

## 5. Checks — ports (core, using the same resolution as the apps)

Resolve web port exactly like `scripts/dev.mjs` (`--port`/`PORT`/3000) and
daemon port like `scripts/dev.mjs` + `src/lib/server/local-pair.ts`
(`WINKIT_DAEMON_PORT` → `WINKIT_PORT` → 7777). Probe by TCP-connect
(800ms budget, as `scripts/dev.mjs:portOpen`) — never `listen`:

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `port.web` | web port free, or occupied by a server answering HTTP on `/api/health` | Free: PASS. Occupied+health-ok: WARN "already running". Occupied by foreign process: FAIL (user asked for this port; message names the override) |
| `port.daemon` | daemon port free, or occupied by something answering `GET /ping` with `{"winkit":true}` | As above — this is exactly the `winkitDaemonAlive()` + `portOpen()` pair in `scripts/dev.mjs:186-195`; foreign occupant ⇒ FAIL, live Winkit ⇒ PASS-with-note "leaving it as is" semantics |
| `port.secret-bridge` | `127.0.0.1:8787` free | WARN only (daemon binds an ephemeral bridge port and persists it in the run dir; 8787 is the in-VM bridge's listen target — a squatter there breaks secret injection in VMs). Never FAIL core |
| `port.cdp` | — (9222 is **inside** the VM) | No host check; INFO line only if operators habitually port-forward it. Prevents a classic false alarm |

## 6. Checks — environment & secrets hygiene (core; hosted subset conditional)

Parse candidate files in Next/dev precedence (`.env.development.local`,
`.env.local`, `.env.development`, `.env`) with the same lenient reader
shape as `scripts/dev.mjs:loadEnvFiles` / `seed-admin.mjs:loadEnvFile` —
without echoing values.

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `env.file` | at least one real env file exists (not only `.env.example`) | WARN "cp .env.example .env.local" — a fresh clone legitimately runs file-auth with zero vars, so this must not FAIL |
| `env.gitignored` | `.env.local` (and `.env`) matched by `.gitignore` (`git check-ignore` when in a repo; else `.gitignore` text scan for `.env.*` + `!.env.example`) | FAIL if a present env file is **not** ignored — secret-leak risk. `.env.example` tracked is PASS |
| `env.database-url` | if `DATABASE_URL` set: parses as a URL with `postgres(ql)?://` scheme | FAIL if malformed (daemon/db would fail obscurely later). Reachability is `--deep` only |
| `env.vault-key` | if `WINKIT_VAULT_KEY` set: hex-64 **or** base64 decoding to exactly 32 bytes (daemon's `vaultMasterKey` rule) | FAIL if malformed — the daemon throws at first vault access. Unset ⇒ PASS ("generated at `~/.winkit/vault.key`") |
| `env.auth-secret` | `WINKIT_AUTH_SECRET` set? | WARN if unset **and** `NODE_ENV=production`: sessions use per-home `auth.secret` — fine single-instance, wrong for shared/multi-instance logins. Never FAIL |
| `env.admin-pair` | `WINKIT_ADMIN_EMAIL` xor `WINKIT_ADMIN_PASSWORD` | WARN if exactly one set (seed:admin would refuse); FAIL if email set but malformed, or password set but < 8 chars (`seed-admin.mjs` rules). Values never printed |
| `env.signup` | `ALLOW_SIGNUP` truthy | WARN "public registration is ON" (default off); PASS otherwise |
| `env.require-login` | `WINKIT_REQUIRE_LOGIN` ∈ recognised truthy/falsy sets | WARN if set to an unrecognised value (code silently falls back to `auto`) |
| `env.hosted-pair` | `WINKIT_VPS_URL` xor `WINKIT_VPS_TOKEN` (web side, `vpsConfig()`: hosted disabled unless both) | FAIL-ish WARN: report "hosted compute disabled: <missing var name>" — graded WARN in core, FAIL under `--hosted` if a flag/file claims hosted. URL must parse if set |
| `env.hosted-daemon` | only evaluated when `WINKIT_HOSTED=1`: `WINKIT_POOL_SIZE` numeric 0–8 if set; `WINKIT_POOL_TTL_MS` > 0 if set; `WINKIT_HOSTED_FREE_SLOTS` ≥ 0 integer if set; `WINKIT_COMPACT_AT` ∈ (0, 0.98] if set (daemon clamps .3–.98 — warn outside) | WARN per out-of-range knob naming the clamp (daemon is forgiving; preflight should say what will actually happen) |
| `env.daemon-listen` | `WINKIT_HOST` set to non-loopback | WARN: "daemon will bind beyond loopback — pair with `WINKIT_ALLOWED_HOSTS`/`_ORIGINS` + login policy" (see README §10/§11). Never FAIL a deliberate choice |
| `env.ports-valid` | resolved web/daemon ports are integers 1–65535 and distinct | FAIL if invalid or web == daemon (both apps' resolvers silently fall back to defaults on junk — surface it) |

## 7. Checks — filesystem & state (core; `--deep` for the rest)

| ID | Check | Pass / Warn / Fail |
|---|---|---|
| `home.writable` | `WINKIT_HOME` (default `~/.winkit`): nearest existing ancestor is writable (probe with `fs.access`, create nothing) | FAIL if the ancestor exists but isn't writable — daemon cannot create state. PASS/WARN variants for "does not exist yet (will be created 0700)" |
| `home.perms` | if `WINKIT_HOME` exists: mode has no group/other bits on the dir; `vault.key`/`auth.json`/`auth.secret`/`local-pair` if present are `0600` and regular files (not symlinks — local-pair reader explicitly rejects symlinks/wrong-owner) | WARN per loose file (fix: `chmod 600 …`); never FAIL-and-abort on this |
| `home.vault-shape` | if `vault.key` exists: size == 32 bytes; if `vault.enc` exists but no key source (env or file): | WARN "existing vault.enc has no key — secrets unreadable until the original key is restored" (recoverable-by-information, still a first-run surprise). Corrupt-size `vault.key` (≠32B) ⇒ FAIL, mirroring `vaultMasterKey` |
| `home.auth-shape` | if `auth.json` exists: parses as JSON with `users` array | WARN if corrupt (daemon treats unparseable as empty — accounts would silently vanish from the file store) |
| `vm.embedded-sync` *(deep)* | `EMBEDDED_VM_FILES` in `public/winkit.mjs` equals `vm/*` on disk — implement by importing the daemon module in a child process and comparing (import is side-effect-free) or by reusing `scripts/sync-embedded-vm.mjs:buildEmbeddedMap` | FAIL with "run `node scripts/sync-embedded-vm.mjs`" — `tests/embedded-vm-sync.test.mjs` asserts this too, but preflight catches it before first run. **Deep-only** because it loads 13k lines; cheap enough to also run targeted test in `npm test` |
| `daemon.syntax` *(deep)* | `node --check public/winkit.mjs` (child process) | FAIL on syntax error |

## 8. Opt-in deep / smoke checks

| Flag | Checks | Budgets & safety |
|---|---|---|
| `--deep` | `env.database-url` reachability (`select 1`, 3s, no retries — mirrors `src/app/api/health/route.ts`); `vm.embedded-sync`; `daemon.syntax`; `deps.lockfile` consistency via `npm ls --depth=0 --json` parse-tolerant | Network + child processes; print why each runs. Still read-only against user data |
| `--smoke` | start daemon as a child on an **ephemeral** port with a **temp** `WINKIT_HOME`, poll `GET /ping` up to 15s (the `scripts/dev.mjs` wait), assert `winkit:true`, then SIGTERM→(5s)→SIGKILL the tree (dev.mjs `killTree` pattern). Optionally, if `--web` also given and a web server is *already* running, probe `/api/health`; never start Next | Temp home only — a smoke run must never touch the real `~/.winkit`. FAIL if `/ping` never answers; child stderr tail (last 20 lines, secret-scrubbed by key-name heuristics like `pretool-hook.cjs:redact`) in the detail |
| `--vm` | `docker.cli`/`docker.info`/`docker.provider` become FAIL-grade; `docker image inspect <WINKIT_VM_IMAGE_REPO>:<tag>` informational (present/absent ⇒ "first VM start will pull"); **never** `docker run`/`rm` — starting a real workspace VM is a user action in the dashboard, and preflight must not create containers on a fresh clone | Read-only docker queries only, 6s each |

Explicit non-goals: no `npm test`/`typecheck`/`build` by default (they are
gates in `10-integrator.md` §5, and builds have tree side-effects);
no catalog-network probe (catalog has `WINKIT_CATALOG_OFFLINE` for a
reason); no provider-key validation (keys live in the vault, not env).

## 9. Exit criteria for a fresh clone

- **PASS to first run:** zero FAIL. Typical fresh-clone result with defaults:
  WARNs for `env.file` (no `.env.local` yet), `docker.*` (if no Docker —
  dashboard still boots), `port.secret-bridge` only if squatted.
- **FAIL examples that must block:** Node < 20.9; deps not installed;
  daemon port held by a foreign process; malformed `DATABASE_URL` or
  `WINKIT_VAULT_KEY`; env file not gitignored; unwritable `WINKIT_HOME`
  ancestor; `.api-pages-backup` left behind; (deep) embedded-VM drift.
- **Remediation text** is part of each FAIL/WARN message (command to run),
  written for a first-time user, no values echoed.

## 10. Implementation notes for the landing commit

- Single file `scripts/preflight.mjs`, `node:` stdlib only (no new deps),
  mirroring `scripts/dev.mjs` helpers (`loadEnvFiles`, `portOpen`,
  `winkitDaemonAlive`, `killTree`) — copy the *shape*, keep timeouts.
- `tests/preflight.test.mjs`: temp `WINKIT_HOME`, ephemeral ports, fake
  env files in a temp cwd; assert exit codes + `--json` schema + "no secret
  values in output" (plant a canary value, assert absence). Follow
  `tests/helpers.mjs` conventions.
- Wire-up in the same commit: `package.json` `"preflight": "node
  scripts/preflight.mjs"`, README quickstart step (already drafted in
  `10-README.md` §3), and a row in `10-integrator.md` §6 step 2.
- Honesty clause: preflight verifies *this machine/clone*, not the
  sprint's promises. If a sprint-01–09 deliverable adds a prerequisite
  (new binary, port, env var), its landing commit adds the corresponding
  check here — the spec's §6 rule (`10-integrator.md` §4) applies to
  preflight too.
