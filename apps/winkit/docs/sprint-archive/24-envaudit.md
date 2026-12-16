# ENV AUDITOR BUILDER-24 — Real First-Run Report

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/24-envaudit.mjs` (328 lines, pure Node builtins) · **Generated reference:** `sprint/24-env-reference.md` (128 lines by `wc -l`, via `--write-docs`) · **Scope:** `public/`, `scripts/`, `shared/`, `src/**/*.{ts,tsx,mjs,js}`, `vm/**/*.{cjs,mjs,js,py}` — 197 files. `.env.example` and all source were **not** edited.
**Modes:** default grouped report (exit 0) · `--json` (parse-checked, incl. through a pipe) · `--write-docs <path>` · `--check [--max-undocumented N]` (exit 1 iff implemented-but-undocumented > N, default 0; in `--json` mode the CHECK line goes to stderr so stdout stays parseable).

## Real first-run counts (final version, this machine)

```
WINKIT ENV AUDIT  root=/Users/yaeger/Desktop/winkit/apps/winkit
source vars=110  files=197  .env.example vars=18
documented=18  implemented-but-undocumented=81 (WINKIT_*=39)  in-vm-only=11 (WINKIT_*=10)  documented-but-unread=0
WINKIT_* source=65  secret-looking(redacted)=9  embedded-literal-lines-skipped=1
CHECK: FAIL implemented-but-undocumented=81 max-undocumented=0 (WINKIT_*=39)     ← exit 1, as expected today
```

Classifications: **documented** = read in source ∧ in `.env.example` · **implemented-but-undocumented** = read, not in example · **in-VM-only** (heuristic) = every read under `vm/` · **documented-but-unread (stale)** = in example, never read → **0 stale** (all 18 example vars are read somewhere).

## Reconciliation vs QA-07 (80 source / 62 undocumented / 45 undocumented WINKIT_* / 18 in example)

| Metric | QA-07 | This audit | Delta explained |
|---|---|---|---|
| `.env.example` vars | 18 | 18 | exact match |
| Documented ∩ read | 18 implied (80−62) | 18 | exact match; stale = 0 both ways |
| `WINKIT_*` not in example | **45** | **49** = 39 host + 10 in-VM-only | **+4, fully identified:** `WINKIT_SUPERVISOR_LOG_DIR`, `WINKIT_SUPERVISOR_STATUS_PORT`, `WINKIT_SUPERVISOR_WEBHOOK_URL`, `WINKIT_WEB_HOST` — all read in `scripts/supervisor.mjs`, the supervisor script that landed in `scripts/` during this sprint (after/outside QA-07's scan). QA counted in-VM `WINKIT_*` inside the 45; this audit splits them out (10), and 39+10+4-supervisor… i.e. 45 pre-supervisor WINKIT undocumented == our 35 pre-supervisor host + 10 in-VM. |
| Total source vars | 80 | 110 | +30 = +38 supervisor-file vars (34 bare `SUPERVISOR_*` + 4 `WINKIT_*` above, all in `scripts/supervisor.mjs` lines 278–331) − 8 vars QA counted that this conservative scan does not attribute (see below). |
| Total undocumented | 62 | 92 not-in-example (81 host + 11 in-VM) | +30, same arithmetic. Non-`WINKIT_*`: QA 17 vs ours 43 = 9 pre-supervisor (8 host: `ENABLE_TOOL_SEARCH, HOME, NODE_ENV, NO_COLOR, PATH, PORT, SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET` + `DISPLAY` in-VM) + 34 new `SUPERVISOR_*`. |

**The residual −8 (QA-only scope, labelled hypothesis — QA-07's exact scanner wasn't available to re-run):** vars this audit deliberately does not attribute include test-only reads (`TEST_DATABASE_URL`, `FIXTURE_COUNTER` — visible in a `tests/`-inclusive grep, 73 names), names read through generic dynamic lookups (`lookup(name)`/`process.env[name]` in `scripts/import-provider-keys.mjs`, `envOf(k)` in `scripts/dev.mjs` — attributed only at literal call sites), and any `sprint/`-tree reads (excluded root). Net: **the headline QA-07 numbers reproduce exactly once scope is aligned** (45 WINKIT_* pre-supervisor; 18 documented; 0 stale).

**Detection limits (honest, also printed by the tool):** giant `EMBEDDED_VM_FILES` literal line skipped (1 line; `vm/` sources scanned directly instead — minimal-v1 proved that line misattributes ~8 VM vars to the daemon); comment-only lines skipped; aliases (`env = process.env` params, chained `const e = env || {}`, `const env = overrides.env || process.env`) attributed only within 60 lines of declaration (v1's file-wide `e` alias poisoned every `e.message` — caught and fixed, 557→110 vars); `process.env[CONST]` resolved only for unique literal string consts (this is how `SLACK_BOT_TOKEN`/`SLACK_SIGNING_SECRET` are caught via `src/lib/connectors/slack.ts:14-15`); python `os.environ.get/getenv/[]` in `vm/winkit_daemon.py`; ternary/comparison defaults and `pick()`/`numValue()` helper defaults **not** extracted (all 34 `SUPERVISOR_*` therefore read `fallback=no` though `pick()` supplies values in code); secret redaction is segment-based (`KEY|SECRET|TOKEN|PASSWORD` as a whole `_`-segment — `WINKIT_MAX_TOKENS` correctly *not* redacted, `WINKIT_VAULT_KEY`/`WINKIT_AUTH_SECRET`/`WINKIT_WEBHOOK_TOKEN` are).

## Generated docs-table excerpt (`sprint/24-env-reference.md`, verbatim rows)

```
| Var | Purpose | Default | Fallback? | Where read |
| `WINKIT_AUTH_SECRET` | Undocumented — inferred from src/lib/server/auth.ts (no comment naming … within 3 lines of a read; semantics not asserted) | `<redacted: no fallback>` | no | src/lib/server/auth.ts:257 |
| `WINKIT_HOME` | Undocumented — inferred from public/winkit.mjs (…) | `<expression: path.join(os.homedir(), ".winkit")>` | yes | public/winkit.mjs:43, scripts/import-provider-keys.mjs:75, … |
| `WINKIT_PORT` | Undocumented — inferred from public/winkit.mjs (…) | `7777` | yes | public/winkit.mjs:37, scripts/dev.mjs:69, scripts/supervisor.mjs:308, src/lib/server/local-pair.ts:29 |
| `WINKIT_POOL_SIZE` | Explicit pool size override (0 disables …; max 8). Defaults to 0 in admin-only hosted mode, 2 in legacy tenant mode. | — | no | public/winkit.mjs:2918 |
```

Purpose rule: nearest comment within 3 preceding lines naming the var → else `.env.example` comment block → else the honest `Undocumented — inferred from <file> … semantics not asserted` text. No invented semantics anywhere.

**Secret-fallback clarification (QA-07 context):** `WINKIT_VAULT_KEY` and `WINKIT_AUTH_SECRET` show `hasFallback=no`/` <redacted: no fallback>` because extraction only recognises `||`/`??` literals — but both have *file-backed* fallbacks in surrounding code, verified by reading it: `src/lib/server/vault.ts` `masterKey()` falls back to `~/.winkit/vault.key` (creating it), and `src/lib/server/auth.ts` `cookieSecret()` falls back to `~/.winkit/auth.secret`. "No fallback" here means *no literal `||` fallback*, never "unset breaks".

## Recommended `.env.example` additions (names only; apply by hand — this builder edited nothing)

Safe defaults below are copied from the audit's extracted code fallbacks (re-check against `sprint/24-env-reference.md` before applying; line numbers drift as other agents edit the daemon).

**Add — core/routing:** `WINKIT_PORT=7777` · `WINKIT_DAEMON_PORT=` (mirror of `WINKIT_PORT`; daemon now reads `WINKIT_DAEMON_PORT || WINKIT_PORT || 7777`) · `WINKIT_HOST=` (code default `"127.0.0.1"`) · `WINKIT_APP=` (default `http://localhost:3000`) · `WINKIT_HOME=` (default `~/.winkit`) · `WINKIT_LOCAL_AUTOPAIR=` (dev launcher defaults `"1"`) · `WINKIT_DEV_EXPOSE=` (presence-style, `=1` exposes dev web beyond loopback)

**Add — daemon ops:** `WINKIT_MAX_TOKENS=16384` · `WINKIT_IDLE_PAUSE_MS=` (code `15 * MINUTE`) · `WINKIT_IDLE_STOP_MS=` (code `60 * MINUTE`) · `WINKIT_DISABLE_SCHEDULER=` · `WINKIT_SCHEDULER_TICK_MS=` (code `15000`) · `WINKIT_GATEWAY_HEADER_TIMEOUT_MS=` · `WINKIT_CATALOG_MAX_PAGES=` · `WINKIT_CATALOG_OFFLINE=` · `WINKIT_GAUNTLET_HOME=` (code `path.join(process.cwd(), ".winkit")`) · `ENABLE_TOOL_SEARCH=`

**Add — Docker/VM host-side:** `WINKIT_NO_AUTO_DOCKER=` · `WINKIT_DEFER_DOCKER_START=` · `WINKIT_DOCKER_START_TIMEOUT_MS=` (code `90_000`) · `WINKIT_COLIMA_ARGS=` · `WINKIT_NO_PREBUILT_VM_IMAGE=` · `WINKIT_VM_IMAGE_REPO=` (code `"ghcr.io/yaegerbomb42/winkit-desktop"`) · `WINKIT_HOST_CORES=` · `WINKIT_HOST_MEM_GB=` · `WINKIT_HOST_DISK_GB=` · `WINKIT_HOST_PLATFORM=` (all empty = auto-detect)

**Add — security/secrets (empty placeholders; real values only in `.env.local`):** `WINKIT_ALLOWED_HOSTS=` · `WINKIT_ALLOWED_ORIGINS=` · `WINKIT_REQUIRE_LOGIN=` · `WINKIT_TRUSTED_PROXY=` · `WINKIT_VAULT_KEY=` (optional override; file fallback `~/.winkit/vault.key`) · `WINKIT_AUTH_SECRET=` (optional override; file fallback `~/.winkit/auth.secret`) · `WINKIT_WEBHOOK_TOKEN=` (no fallback — webhook route rejects when unset) · `SLACK_BOT_TOKEN=` · `SLACK_SIGNING_SECRET=` (env-first, vault fallback in `src/app/api/connectors/slack/route.ts`)

**Add — supervisor section** (or document in supervisor docs; defaults live in `pick()`/`numValue()` calls, verified examples): `SUPERVISOR_MODE=dev` · `SUPERVISOR_STATUS_PORT=7799` · `SUPERVISOR_STATUS_HOST=127.0.0.1` · `SUPERVISOR_HEALTH_INTERVAL_MS=15000` · `SUPERVISOR_HEALTH_TIMEOUT_MS=3000` · `SUPERVISOR_MAX_RESTARTS=10` · `SUPERVISOR_RESTART_WINDOW_MS=60000` · `SUPERVISOR_BACKOFF_BASE_MS=1000` · `SUPERVISOR_BACKOFF_MAX_MS=30000` · `SUPERVISOR_LOG_MAX_BYTES=10485760` · `SUPERVISOR_LOG_KEEP=5` · `SUPERVISOR_RING_SIZE=1000` · plus empty: `SUPERVISOR_ALERT_WEBHOOK, SUPERVISOR_BACKOFF_*, SUPERVISOR_CHILDREN_JSON, SUPERVISOR_DAEMON_SCRIPT, SUPERVISOR_DISABLE_DAEMON, SUPERVISOR_DISABLE_WEB, SUPERVISOR_HEALTH_FAILURES, SUPERVISOR_HEALTH_FAILURE_THRESHOLD, SUPERVISOR_HEALTH_GRACE_MS, SUPERVISOR_HEALTH_URLS, SUPERVISOR_KILL_TIMEOUT_MS, SUPERVISOR_LOCK_FILE, SUPERVISOR_LOG_DIR, SUPERVISOR_LOG_FILES, SUPERVISOR_NO_DAEMON, SUPERVISOR_NO_WEB, SUPERVISOR_PID_FILE, SUPERVISOR_QUIET, SUPERVISOR_ROOT, SUPERVISOR_SHUTDOWN_TIMEOUT_MS, SUPERVISOR_STATE_FILE, SUPERVISOR_WEBHOOK_URL, SUPERVISOR_WEB_HOST` and `WINKIT_SUPERVISOR_LOG_DIR, WINKIT_SUPERVISOR_STATUS_PORT, WINKIT_SUPERVISOR_WEBHOOK_URL, WINKIT_WEB_HOST`.

**Document as VM-internal only (separate comment block, "set by daemon/container — do not set on host"):** `DISPLAY, WINKIT_APPROVAL_TIMEOUT_MS, WINKIT_CDP_PORT, WINKIT_CONTEXTS_FILE, WINKIT_CONTEXTS_STATE_FILE, WINKIT_FAKE_CAPTURE, WINKIT_HITL_LOCK, WINKIT_PLUGIN_DIRS, WINKIT_RUN_DIR, WINKIT_VM_SOCK, WINKIT_WORKSPACE`.

**Intentionally not adding:** `PATH, HOME, NO_COLOR` (platform/terminal-provided), `NODE_ENV, PORT` (set by Next/launchers — runbook material, not app config). `WINKIT_SECRET_PROXY_HOST/PORT` sit on the borderline: read by the in-VM bridge string inside the daemon, so this audit classifies them host-side; document under the VM-internal block with a cross-reference, or host-side if operators ever override them.

**CI gate:** run `node sprint/24-envaudit.mjs --check --max-undocumented 81` today (ratchet: lower as `.env.example` gains names; goal 0). Default `--check` correctly fails today: `CHECK: FAIL implemented-but-undocumented=81 max-undocumented=0 (WINKIT_*=39)`, exit 1.

## Verification (all executed)

- Incremental: minimal v1 (daemon+scripts `process.env.X` only) ran, read back, then expanded in place. Two real bugs found by running: file-wide alias poisoning (557 vars) and `process.exit()` truncating piped `--json` at exactly 65,536 bytes — both fixed and re-verified (`PIPE_JSON_OK bytes=72894`, parse OK; `--json --check` exit 1 with CHECK on stderr, stdout parses).
- `node --check sprint/24-envaudit.mjs` OK · default exit 0 · `--json` parse OK (110 vars) · `--check` (default 0) **exit 1, quoted above** · `--check --max-undocumented 81` exit 0 · `--write-docs sprint/24-env-reference.md` wrote 128 lines (`wc -l`).
- Counts are stable across runs (110 / 81 / 39 / 11 / 0) despite concurrent daemon edits shifting line numbers by a few.
