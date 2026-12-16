# HOOK INSTALLER (Builder-116) — canonical pre-commit hook + safe installer

- **Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/116-hook.mjs` (pure Node builtins)
- **Canonical hook text:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/116-pre-commit.sh` (sha256 `d32d470e…`, emitted by `116-hook.mjs emit`, `bash -n` clean)
- **Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/116-hook.test.mjs` — **8/8 PASS** (~7s)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/116-hook.md`
- **Safety:** real `.git/hooks` **never touched** (proven below); all install testing in temp repos.

## Hook anatomy (canonical `pre-commit`, generated — do not hand-edit)

1. **Catchgate step** — `node apps/winkit/scripts/catchgate.mjs check --max-high 12` from the
   repo root, under a 60 s watchdog (`WINKIT_HOOK_TIMEOUT_S`, default 60; portable bash
   background+kill — no GNU `timeout` dependency, so macOS works).
2. **Syntax step** — `node --check` on every staged `apps/winkit/public/winkit.mjs` /
   `apps/winkit/scripts/*.mjs` (from `git diff --cached --name-only --diff-filter=ACM`).
   (Checks the worktree file; a file staged-then-modified-unstaged is checked as it exists
   on disk — the conventional hook limitation, documented in the hook header.)

**Failure philosophy (block vs warn matrix):**

| Condition | Hook behaviour |
|---|---|
| Gate exit 0 | continue |
| Gate exit 1 (new silent catch / HIGH>12) | **BLOCK** (exit 1, gate output shown) |
| Gate exceeds budget | **BLOCK** (killed, "exceeded Ns budget — killed; commit blocked") |
| Node missing / gate file missing / gate exit ≥2 (usage/version) | **WARN + continue** — environment issues never brick a commit |
| `node --check` fails on a staged file | **BLOCK** |
| No staged winkit JS | syntax step skipped silently |

Test seam: `CATCHGATE_CMD` env override replaces the gate command (used by tests with a stub;
unset in production). Exit codes are documented in the hook header itself.

**Bug found & fixed during testing (worth knowing):** the first watchdog implementation leaked
an orphaned `sleep` that inherited the commit's output pipes — every commit blocked ~60 s
waiting for EOF (suite duration 307 s). Fix: killer subshell stdio redirected to `/dev/null`.
Suite now runs in 7.3 s. (The timeout-kill path itself can still leave the *gate's* child
sleep orphaned for its remaining seconds — bounded, rare, and only on the blocked path.)

## Installer semantics (`116-hook.mjs`)

- **`install [--repo <path>] [--force] [--dry-run]`** — resolves the hooks dir via
  `git rev-parse --git-path hooks` (worktree-safe) and writes the hook atomically
  (tmp+rename, mode 0755) plus `.git/winkit-hook.json {sha256, installedAt, version}`.
  - Absent/empty existing hook → install.
  - Byte-identical canonical hook → `SKIP-identical` (idempotent; record backfilled if missing).
  - Foreign/modified hook → **refuse** (exit 1, untouched) unless `--force`, which first copies
    it to `pre-commit.bak-<timestamp>` and prints the backup path. Never silently clobbers.
  - `--dry-run` prints the plan (state, would-write paths, sha) and writes **nothing**.
- **`uninstall [--repo <path>] [--force]`** — removes the hook **only** when its sha256 matches
  the install record; modified hooks refuse with recorded-vs-actual sha + first differing line;
  foreign (unrecorded) hooks refuse. `--force` overrides the check. On success the newest
  `pre-commit.bak-*` (if any) is restored in place with a printed note, and the record is deleted.
  Absent hook → idempotent no-op (stale record cleared).
- **`doctor [--repo <path>]`** — reports hook state (`absent | installed-canonical |
  installed-modified | unmanaged-foreign`), node presence, gate-file presence, and runs the
  gate read-only exactly as the hook would (PASS / FAIL-block / NOT-RUNNABLE). Exit 0 unless
  the gate itself FAILs (1) or usage breaks (2).
- **`emit [--out <path>]`** — writes the canonical hook text (default `sprint/116-pre-commit.sh`).

## Tests & real proof (quoted)

`node --test sprint/116-hook.test.mjs` — **8/8 PASS**:
install (0755 + record + `bash -n`) · idempotent reinstall (record bytes unchanged) ·
dry-run writes nothing · stub-gate FAIL blocks commit / marker removed passes / staged syntax
error blocks · 1 s watchdog timeout blocks with budget message · **real catchgate integration**
(mini tree with the real landed gate+allowlist: planted empty catch blocks the commit naming
the gate failure, cleaned file passes) · uninstall refusals + force-backup + backup-restore ·
doctor absent→installed-canonical.

Real repo (read-only, this machine):

```text
$ node sprint/116-hook.mjs doctor --repo /Users/yaeger/Desktop/winkit
repo: /Users/yaeger/Desktop/winkit
hook: absent
canonical: sha256=d32d470e… version=1
node: v26.12.0
catchgate file: present
gate (as hook would run it): PASS (146ms)        # exit 0

$ node sprint/116-hook.mjs install --repo /Users/yaeger/Desktop/winkit --dry-run
[dry-run] hook state: absent
[dry-run] would write …/.git/hooks/pre-commit (mode 0755, 2666 bytes, sha256=d32d470e…) + record …/.git/winkit-hook.json
[dry-run] hook runs: catchgate check --max-high 12 (60s watchdog) + node --check on staged winkit JS
# git status + hooks-dir listing identical before/after (zero writes asserted);
# no pre-commit and no winkit-hook.json exist in the real repo.
```

## Merge / adoption instructions (orchestrator — nothing applied by Builder-116)

The tool lives in `sprint/` until a graduation batch decides otherwise (same pattern as
27/88/95). To adopt locally or per-clone:

```bash
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/116-hook.mjs doctor                 # expect: absent + gate PASS
node sprint/116-hook.mjs install               # installs hook + .git/winkit-hook.json
node sprint/116-hook.mjs doctor                 # expect: installed-canonical
# undo anytime:
node sprint/116-hook.mjs uninstall             # refuses if you hand-edited the hook
```

Optional (documented, **not** applied): a `package.json` script for discoverability —
`"hooks:install": "node sprint/116-hook.mjs install"` now, or
`"hooks:install": "node scripts/hook.mjs install"` if/when 116-hook graduates into `scripts/`
alongside catchgate (the canonical hook text travels with the tool either way;
`116-hook.mjs emit` regenerates `116-pre-commit.sh` for review).

**Process note:** the hook is deliberately *advisory-brick-proof*: it blocks only on real
findings (gate FAIL, syntax FAIL, gate hang) and warns+passes on every environment failure
(no node, missing gate, version mismatch). If a future gate change breaks the hook's
assumptions, the failure mode is a loud WARN in the commit output — never a silent bypass
and never a bricked repo. Keep it that way.
