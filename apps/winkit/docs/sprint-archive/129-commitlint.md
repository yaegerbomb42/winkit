# COMMIT LINT (Builder-129) — log-derived subject rules + commit-msg hook v2

- **Linter:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/129-commitlint.mjs` (check + log-audit)
- **Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/129-commitlint.test.mjs` — **7/7 PASS**
- **Hook v2 patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/129-hookv2.patch` — against `sprint/116-hook.mjs` (adds commit-msg companion; **not applied** by Builder-129)
- **Canonical commit-msg hook:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/129-commit-msg.sh` (emitted by the patched tool, `bash -n` clean)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/129-commitlint.md`
- **Safety:** real `.git/hooks` untouched (only the orchestrator-installed pre-commit exists;
  no commit-msg there). All hook testing in temp repos, deleted after.

## Convention evidence (git log census, last 200 subjects)

```text
types:  deploy 60 · build 41 · feat 33 · dweebs 30 · chore 10 · fix 8 · style 4 ·
        revert 2 · docs 1 · test 1 · refactor 1 · ci 1        (perf: 0 — excluded)
scopes: pages 60 · daemon 3 · dweebs 3 · status/drive/hub/unified 2 ea · 8 singletons
length: >72 chars: 35 · >90: 15 · >120: 7 · max 250        trailing periods: 0/200
uppercase starts: 7/200 (acronyms/proper nouns: SSE, CEO, DRIVE, Batch-3, numeric "65 pods")
free-text (no type prefix): 7 + 1 merge
```

## Rules (defaults, tunable via `--config <json>`)

| Rule | Level | Basis |
|---|---|---|
| Merge / `Revert "..."` detection | exempt | git-generated subjects, never linted |
| `WIP:` prefix | pass + warn | explicit work-in-progress allowance |
| `format` — `type(scope): subject` or `type: subject` | FAIL | 192/200 historic subjects match |
| `type` allowlist | FAIL | deploy/build/feat/**dweebs**/chore/fix/style/revert/docs/test/refactor/ci — all log-proven; `perf` excluded (absent from log) |
| `scope` allowlist | FAIL | the 15 log scopes (pages…theme); core scopes all present in log |
| `subject-case` lowercase start | **WARN** (tuned) | log proves legitimate uppercase starts (acronyms/proper nouns/numeric) — forcing lowercase would mangle names; warn-only |
| `trailing-period` | FAIL | 0/200 historic subjects end with a period |
| `length-max` >120 FAIL · `length-warn` >72 warn | FAIL/WARN | tuned: 35 subjects >72 and 15 >90 are legitimate deploy/feat enumerations in this repo; >120 catches only the 7 epic subjects (max 250) that belong in a body. Conventional 72 kept as the warn line. |
| `banned-start` (fix bug/stuff/wip/todo/asdf) | FAIL | subject-text starters (post `type:`), case-insensitive |
| `body-separator` (`--message-file` only) | FAIL | body must follow a blank line; `#` comment lines stripped first |

**Audit on the real log (200 subjects):** with tuned defaults — **93.0% compliance**
(185/199 applicable; 1 merge exempt). Remaining failures are exactly 7 `format`
(legacy free-text deploy subjects) + 7 `length-max` (>120 epic subjects).
Before the subject-case tuning it read 89.5% (21 fails incl. 10 case-only) — the tuning
is documented here rather than force-fitting history.

## Hook v2 design (patch against `sprint/116-hook.mjs`)

- New canonical **commit-msg** hook (`sprint/129-commit-msg.sh`): resolves the linter as
  `$COMMITLINT_CMD` override → `apps/winkit/scripts/commitlint.mjs` (graduated) →
  `apps/winkit/sprint/129-commitlint.mjs` (sprint) → **warn + pass**. Blocks only on lint
  FAIL (exit 1); tool-not-runnable warn-passes — same never-brick philosophy as 116.
  (No watchdog timeout: the linter is pure string checks, milliseconds by construction.)
- Installer now manages **both** hooks: per-hook refuse-on-foreign / `--force` backup
  (`pre-commit.bak-<ts>` / `commit-msg.bak-<ts>`) / skip-identical / dry-run semantics;
  uninstall refuses if **either** hook is modified/foreign (prints first differing line),
  removes both and restores both backups; doctor reports both states.
- **Record v2:** `.git/winkit-hook.json` gains `version: 2` and
  `commitMsg: {sha256, installedAt}`. Migration: a v1 record's `installedAt` is preserved
  for pre-commit; commit-msg gets its own timestamp; v1 records (pre-commit only) read fine.
- **Discovered while generating (fixed in patch):** the v1 tool's main-guard string-compared
  `import.meta.url` to `argv[1]` href, which silently no-ops when the script path traverses
  a symlink (`/var` → `/private/var` in macOS tmpdirs — the patched tool spawns itself in
  temp tests and exited 0 with no output). V2 uses `realpathSync` comparison (the daemon's
  own `IS_MAIN` idiom).

**Temp-tree transcript (quoted essentials):** v1 install (record v1, pre-commit only) →
patch applied → v2 install (`SKIP-identical: pre-commit`, `installed commit-msg`, record v2
with v1 `installedAt` preserved) → good subject commit **passes** (pre-commit warns gate
missing in mini tree, commit-msg lint PASS) → `Bogus Subject Here.` **blocked exit 1**
(`FAIL format` + `[winkit-commit-msg] BLOCK`) → linter file removed → same bad subject
**passes with WARN** (`commitlint not found … skipping`; commit landed in temp only) →
tampered commit-msg → uninstall **refused** (`installed-modified`, first differing line=31)
→ canonical bytes restored → uninstall removes both hooks + record, doctor `absent`.

## Merge / install instructions (orchestrator executes; nothing applied by Builder-129)

```bash
# 1) Apply the v2 patch to the sprint tool (plain git apply from repo root — root-relative paths):
cd /Users/yaeger/Desktop/winkit
git apply --check apps/winkit/sprint/129-hookv2.patch
git apply apps/winkit/sprint/129-hookv2.patch

# 2) Regenerate canonical hook texts for review (optional; files already in sprint/):
cd apps/winkit && node sprint/116-hook.mjs emit --commit-msg-out sprint/129-commit-msg.sh

# 3) Install/upgrade BOTH hooks on the real repo (v1 record migrates in place):
node sprint/116-hook.mjs install --repo /Users/yaeger/Desktop/winkit
node sprint/116-hook.mjs doctor --repo /Users/yaeger/Desktop/winkit
#    Expect: pre-commit SKIP-identical, commit-msg installed, record version 2.
#    Rollback: node sprint/116-hook.mjs uninstall --repo /Users/yaeger/Desktop/winkit
#              (restores any .bak; then git apply -R the v2 patch if needed)

# 4) Graduation path when sprint/ is cleaned up: move 129-commitlint.mjs to
#    scripts/commitlint.mjs (+ optional package.json "commitlint" script); the hook's
#    resolution order already prefers scripts/ — no hook change needed at graduation.
```

Verification performed: `node --check` on linter/test/generator; `node --test` 7/7 on the
linter suite; real-log audit quoted above; temp hook transcripts quoted above;
real `.git/hooks` untouched (pre-commit only, no commit-msg, no record changes by Builder-129).
