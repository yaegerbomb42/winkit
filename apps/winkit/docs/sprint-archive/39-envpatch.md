# ENV PATCH BUILDER-39 — Generated `.env.example` Patch

**Generator:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/39-envpatch.mjs` (210 lines, pure Node builtins)
**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/39-env-example.patch` (222 lines, 9,793 bytes)
**Source of truth:** `sprint/24-envaudit.mjs --json` (24 exports nothing — verified by reading it; CLI-only, so 39 shell-runs it and parses stdout). Audit counts at generation: `source=110 documented=18 host-undocumented=81 in-vm-only=11 secret-looking=9`.
**Real `.env.example`: not edited** (`git status` clean for it; 53 `wc -l` lines / 2,724 bytes unchanged).

## Patch summary (pure additions, appended at end of `.env.example`)

214 inserted lines, 0 deletions (context = last 3 lines of the file, incl. its missing trailing newline). Every added var gets a one-line `# Purpose:` comment — derived from the nearest code comment where 24 found one (e.g. `WINKIT_REQUIRE_LOGIN`), otherwise honest `Purpose: see <file>:<line>`. Defaults are emitted **only** when 24 extracted a code literal fallback (quotes stripped); expression fallbacks are noted in the Purpose line and the var is added empty. Secret-shaped vars (segment rule `KEY|SECRET|TOKEN|PASSWORD`) get exactly `# VAR=  # required: set a real value, never commit` — no invented values.

| Group (patch section) | Vars | Notes |
|---|---|---|
| Platform / launcher-provided | 5 (`PATH, HOME, NO_COLOR, NODE_ENV, PORT`) | **Commented** lines (`# PATH=  # platform/launcher-provided; leave unset…`) — documented for completeness, must stay unset in `.env.local`. |
| Core routing and state root | 5 (`WINKIT_APP, WINKIT_DAEMON_PORT, WINKIT_HOME, WINKIT_HOST, WINKIT_PORT`) | Literal defaults where coded (`WINKIT_PORT=7777`, `WINKIT_HOST=127.0.0.1`); `WINKIT_HOME` expression-fallback noted. |
| Daemon operations | 12 (`WINKIT_MAX_TOKENS=16384`, idle pause/stop, scheduler, gateway timeout, catalog, gauntlet home, autopair, dev-expose, `ENABLE_TOOL_SEARCH`) | |
| Docker / host capacity | 10 (`WINKIT_NO_AUTO_DOCKER, WINKIT_DEFER_DOCKER_START, WINKIT_DOCKER_START_TIMEOUT_MS, WINKIT_COLIMA_ARGS, WINKIT_NO_PREBUILT_VM_IMAGE, WINKIT_VM_IMAGE_REPO=ghcr.io/yaegerbomb42/winkit-desktop, WINKIT_HOST_{CORES,MEM_GB,DISK_GB,PLATFORM}`) | |
| Security and connector secrets | 11 (7 secret placeholders: `SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET, WINKIT_AUTH_SECRET, WINKIT_SECRET_PROXY_HOST, WINKIT_SECRET_PROXY_PORT, WINKIT_VAULT_KEY, WINKIT_WEBHOOK_TOKEN`; 4 empty-safe: `WINKIT_ALLOWED_HOSTS/ORIGINS, WINKIT_REQUIRE_LOGIN, WINKIT_TRUSTED_PROXY`) | See checklist below. |
| Supervisor (`scripts/supervisor.mjs`) | 38 (34 `SUPERVISOR_*` + `WINKIT_SUPERVISOR_LOG_DIR/STATUS_PORT/WEBHOOK_URL` + `WINKIT_WEB_HOST`) | Empty is safe: supervisor `pick()` skips `""` (verified `scripts/supervisor.mjs:131-134`). |
| **In-VM only** `# --- In-VM only (set inside winkit-vm containers) ---` | 11 commented (`DISPLAY, WINKIT_APPROVAL_TIMEOUT_MS, WINKIT_CDP_PORT, WINKIT_CONTEXTS_FILE, WINKIT_CONTEXTS_STATE_FILE, WINKIT_FAKE_CAPTURE, WINKIT_HITL_LOCK, WINKIT_PLUGIN_DIRS, WINKIT_RUN_DIR, WINKIT_VM_SOCK, WINKIT_WORKSPACE`) | All lines commented; literal defaults kept (`# WINKIT_VM_SOCK=/run/winkit/vm.sock`). |
| **Total** | **81 host + 11 in-VM = 92 documented additions** | Host `WINKIT_*` subset: 39. |

### SECRET-HANDLING checklist (patch header, 9 vars — fallback claims verified in current code 2026-12-15)

| Var | Handling |
|---|---|
| `WINKIT_VAULT_KEY` | Optional override; **file-backed fallback** `~/.winkit/vault.key` (`src/lib/server/vault.ts` `masterKey()`, creates key file). Placeholder in patch. |
| `WINKIT_AUTH_SECRET` | Optional override; **file-backed fallback** `~/.winkit/auth.secret` (`src/lib/server/auth.ts` `cookieSecret()`). Placeholder. |
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` | **Vault fallback** via `fromVault()` (`src/app/api/connectors/slack/route.ts` `slackCredentials()`); env is operator override. Placeholder. |
| `WINKIT_WEBHOOK_TOKEN` | **No fallback** — unset/empty rejects webhooks (`src/app/api/sessions/[id]/events/route.ts` `webhookAuthorized()` returns false). Placeholder. |
| `WINKIT_SECRET_PROXY_HOST` / `WINKIT_SECRET_PROXY_PORT` | Segment-rule redaction only: bridge defaults (`host.docker.internal` / auto) live in daemon entrypoint text; the real proxy secret is a generated per-workspace file, not these vars. Placeholder. |
| `WINKIT_ADMIN_PASSWORD` | Already documented in `.env.example`; seed:admin only, no file fallback (`scripts/seed-admin.mjs`). Checklist-only (no patch line). |
| `WINKIT_VPS_TOKEN` | Already documented; empty disables VPS compute (`src/lib/server/compute.ts` `vpsConfig()`). Checklist-only. |

## Verification transcript (real, this machine)

Generator (`node --check` OK first; skeleton → read-back → full version, per incremental rule):

```
wrote …/sprint/39-env-example.patch (222 patch lines, 214 added .env lines)
audit: source=110 documented=18 host-undocumented=81 in-vm-only=11 secret-looking=9
  group Platform / launcher-provided …: 5
  group Core routing and state root: 5
  group Daemon operations: 12
  group Docker / host capacity: 10
  group Security and connector secrets: 11
  group Supervisor (scripts/supervisor.mjs): 38
  group In-VM only (commented section): 11
VERIFY pure-additions: OK (no '-' lines except --- header)
VERIFY git apply --check (temp copy): OK
VERIFY git apply (temp copy): OK
VERIFY arithmetic re-scan (24 --json var list vs parsed example names, before -> after):
  undocumented host WINKIT_*: 39 -> 0
  undocumented host (all):    81 -> 0
  undocumented total (+VM):   92 -> 0
VERIFY: PASS        (exit 0)
```

Method honesty: 24 has no exports and no `--example` override, so `--verify` copies `.env.example` into a temp git repo, `git apply --check` + `git apply`s there, then computes before/after **arithmetically** — names parsed from the patched tempfile (24's naming rule: commented assignments count) against the 24 `--json` var list. It does not re-run the scanner against a fake tree. Independent manual check also run: `git apply --check` OK; `git apply --stat` → `1 file changed, 214 insertions(+)`, 0 deletions. Real `.env.example` untouched throughout.

## Merge instructions

The patch paths are `a/.env.example` / `b/.env.example` relative to the **app root**, so apply from there (applying from the monorepo root with default `-p1` would target the wrong path):

```bash
cd /Users/yaeger/Desktop/winkit/apps/winkit
git apply --check sprint/39-env-example.patch   # expect: no output, exit 0
git apply sprint/39-env-example.patch           # 214 insertions, 0 deletions
node sprint/24-envaudit.mjs --check             # expect: CHECK: PASS … undocumented=0 (in-VM now documented too)
node sprint/15-preflight.mjs                    # optional: env sanity should no longer warn on these
```

Then copy `.env.example` → `.env.local` and fill only the vars you actually use; secret placeholders stay commented/empty until set there. Regenerate anytime with `node sprint/39-envpatch.mjs [--verify]` (deterministic; no timestamps in the patch — if the example changes first, the hunk context will fail `git apply --check` loudly rather than misapplying).

## Residual undocumented items that should STAY undocumented

- **Platform vars in the patch are documented-but-must-stay-unset:** `PATH, HOME, NO_COLOR, NODE_ENV, PORT` ship as commented lines on purpose; setting `PATH=`/`HOME=` empty in `.env.local` would break spawns/home resolution. Their presence in the example is for name-discoverability (and closes the audit count), not an invitation to set them.
- **Test-only vars** (outside 24's scan roots by design): `TEST_DATABASE_URL`, `FIXTURE_COUNTER` (seen in a `tests/`-inclusive grep) — test harness knobs, belong in test README, not `.env.example`.
- **Dynamic-key names** read via generic lookups (`lookup(name)` / `process.env[name]` in `scripts/import-provider-keys.mjs`, `envOf(k)` in `scripts/dev.mjs`): the *names* there are data (provider key names from env files), not source literals — documenting them in `.env.example` would be inventing a contract; they belong wherever those env files are documented locally.
- **`sprint/`-tree tooling vars** (`sprint/04-supervisor.mjs` duplicates the `SUPERVISOR_*` contract already covered via `scripts/supervisor.mjs`): same names, no new additions needed.
- Real secrets themselves: the 7 placeholders and 2 already-documented secret vars must stay empty/commented in `.env.example` forever — the checklist in the patch header is the handling contract.
