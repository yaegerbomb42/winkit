# SECRET CHECKER BUILDER-48 — Secrets Hygiene Report

**Checker:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/48-secretcheck.mjs` (pure Node builtins)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/48-secretcheck.test.mjs` (`node:test`, 7/7 pass)
**Invariant:** values are classified in memory only — never printed, never length-reported, absent from stdout/stderr/`--json` (asserted in tests with distinctive fake secrets).

Secret-shaped vars (9) are derived live from `sprint/24-envaudit.mjs --json` (segment rule `KEY|SECRET|TOKEN|PASSWORD`), not hard-coded — the fallback list is used only if the audit spawn fails. Classifications: `PRESENT-SET` (non-empty, not placeholder) · `PRESENT-EMPTY` · `PLACEHOLDER` (matches `change[-_ ]?me|example|your[-_]|xxx|^todo|placeholder|^<.*>$|^test($|[-_])`) · `ABSENT`. Severities from the 39-verified fallback kinds: required-no-fallback absent/empty/placeholder = **FAIL**; seed-required = WARN; optional (file/vault-backed, empty-default, auto) absent = **NOTE**.

## Real run — this machine, today (2026-12-15)

Env files present in app root: **only `.env.example`** (268 lines — the 39 patch as applied by the orchestrator; `24-envaudit --check` now PASSes with 0 undocumented). No `.env.local`, `.env`, or `.env.development.local` exists, so every secret var classifies `ABSENT`:

```
SECRET CHECK  base=/Users/yaeger/Desktop/winkit/apps/winkit
secret vars (9, via sprint/24-envaudit.mjs --json (real source)); files: (none present)
SLACK_BOT_TOKEN              ABSENT         NOTE vault fallback via fromVault() (slack route slackCredentials)
SLACK_SIGNING_SECRET         ABSENT         NOTE vault fallback via fromVault() (slack route slackCredentials)
WINKIT_ADMIN_PASSWORD        ABSENT         WARN seed:admin only; no file fallback (seed-admin.mjs)
WINKIT_AUTH_SECRET           ABSENT         NOTE optional override; file-backed fallback ~/.winkit/auth.secret (auth.ts cookieSecret)
WINKIT_SECRET_PROXY_HOST     ABSENT         NOTE bridge default host.docker.internal; normally unset on host
WINKIT_SECRET_PROXY_PORT     ABSENT         NOTE bridge auto/port-file driven; normally unset on host
WINKIT_VAULT_KEY             ABSENT         NOTE optional override; file-backed fallback ~/.winkit/vault.key (vault.ts masterKey)
WINKIT_VPS_TOKEN             ABSENT         NOTE empty disables VPS compute (compute.ts vpsConfig)
WINKIT_WEBHOOK_TOKEN         ABSENT         FAIL unset/empty rejects webhooks (sessions events webhookAuthorized)
FILE (env files)              PASS no scannable env files (defaults apply)
EXAMPLE .env.example             PASS no set secret-shaped values in .env.example
GIT     (git hygiene)            PASS no tracked .env* besides .env.example; check-ignore coverage 4/4
VERDICT: FAIL (1 FAIL, 1 WARN)    exit=1
```

Reading it correctly: the **only FAIL is `WINKIT_WEBHOOK_TOKEN` ABSENT** — by design (required-no-fallback), and expected on a machine with no `.env.local` at all: the webhook-ingestion route rejects token-authenticated calls until a token is set in `.env.local` (browser path unaffected). It is a *configuration gap*, not a leak. The one WARN is `WINKIT_ADMIN_PASSWORD` absent (seed:admin would fail). Everything optional correctly downgrades to NOTE via its verified fallback. `--json` parses with identical verdict (`verdict=FAIL fails=1 warns=1`, git coverage 4/4).

Hygiene verdicts on the real tree: **EXAMPLE PASS** (the applied patch's placeholders/commented lines hold no real-looking secret values — note the checker initially false-positived on `# VAR=  # required…` lines parsing the trailing comment as a value; fixed in `parseValue`, now PASS); **GIT PASS** (`git ls-files` shows only `.env.example`; `check-ignore` covers `.env.local`, `.env`, `.env.development.local`, `.env.production.local` — 4/4, via `.env` + `.env.*` + `!.env.example` in `.gitignore`); **FILE PASS** (no env files to mode-check; when created they must be `0600`).

## Tests (executed: `node --test sprint/48-secretcheck.test.mjs` → 7 pass, 0 fail)

1. **absent-required / absent-with-fallback** — webhook ABSENT→FAIL (exit 1); `WINKIT_VAULT_KEY`/`WINKIT_AUTH_SECRET` ABSENT→NOTE; admin password ABSENT→WARN.
2. **set** — fake webhook+vault values → `PRESENT-SET`/PASS, exit 0; stdout, stderr, human and JSON output asserted free of both fake strings.
3. **empty** — `WINKIT_WEBHOOK_TOKEN=` → `PRESENT-EMPTY`/FAIL.
4. **placeholder** — `changeme-…` webhook → `PLACEHOLDER`/FAIL; `your-key-here` vault → `PLACEHOLDER`/WARN.
5. **example with real secret** — fake value in fixture `.env.example` → `EXAMPLE FAIL`, violations name the var only, value absent from output.
6. **mode** — fixture `.env.local` `0644`→WARN (`chmod 600` fix line), `0600`→PASS.
7. **git** — temp repo with force-added tracked `.env.local` → GIT FAIL (exit 1, no leak); clean repo with mirroring `.gitignore` → GIT PASS, coverage ×. (Fixture initially missed the bare `.env` ignore line and correctly WARNed 3/4 — test fixed to mirror the real `.gitignore`.)

## ⚠ Merge-mechanics warning: `git apply` vs `.env.example` (from the 39 patch landing)

The orchestrator **applied the 39 patch to the real `.env.example` with `patch(1)`**, reporting that **`git apply` skipped the file silently (exit 0)** in their environment, attributed to `.env.*` ignore matching. Reproduced here in temp repos to pin the mechanics honestly:

- From the **app root**, on a **tracked** `.env.example`, `git apply` works fine despite the ignore rules (exit 0, change applied, shows as ` M .env.example`).
- From the **parent repo root**, `git apply` on an `a/.env.example` patch fails loudly (`error: .env.example: No such file or directory`, exit 1) — wrong target path, not a silent skip.

So the silent skip is environment/tooling-specific (likely pathspec/cwd handling around an ignored-pattern file), **not** reproducible as a blanket "`git apply` always skips `.env.example`" rule. Future `.env.example` patches must therefore: (1) apply from the app root — `cd apps/winkit && git apply sprint/39-env-example.patch`, or fall back to `patch -p1 < sprint/39-env-example.patch`; (2) **always verify afterwards** — `git diff --stat .env.example` must show the insertions and `node sprint/24-envaudit.mjs --check` must flip to PASS — never trust exit 0 alone. (This builder did not re-touch the real file; its current 268-line state is the orchestrator-applied result.)

## Usage

```bash
node sprint/48-secretcheck.mjs              # real app root; exit 1 today (webhook token unset)
node sprint/48-secretcheck.mjs --json       # machine-readable; values/lengths never included
node sprint/48-secretcheck.mjs --root <dir> --files .env.local,.env   # fixtures/other checkouts
node --test sprint/48-secretcheck.test.mjs  # 7 tests, temp fixtures + temp git repos only
```

No real env files were created or edited; all fixture writes happened under `os.tmpdir()`.
