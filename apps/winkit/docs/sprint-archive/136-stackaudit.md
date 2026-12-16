# STACK AUDIT (Builder-136) — every freeze-stack subject vs the live commit-msg hook

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/136-stackaudit.patch` (113 lines, 6,470 bytes) — linter scope tuning + `COMMITLINT_CONFIG` env support + main-guard fix (both linter copies) + `test(live-fixes)`→`test(daemon)` in the three regeneration scripts. **Not applied by Builder-136.**
- **Generator / verifier:** `sprint/136-gen.mjs`, `sprint/136-verify.mjs`
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/136-stackaudit.md`
- **Safety:** real `scripts/commitlint.mjs`, `sprint/129-commitlint.mjs`, stack scripts and
  `.git/hooks/*` untouched (md5s identical before/after; patch applied only in temp trees).

## Audit method & headline result

Every `git commit -m "…"` subject was extracted from `67/85/100/109/113/119-commits(-core).sh`
literals (119 wrapper delegates to core; 109 has no separate `-core` file), plus the documented
publish/export messages from 73-publish.md, 79-exportcommit (template `chore(pages): refresh
winkit export to <head7>`, evaluated at the documented example `06dbc9b`), and 61-publish
(emits **no** commit subject — copy-phase tool only, N/A row). Each subject was run through the
**live** `scripts/commitlint.mjs check --subject` subprocess.

**Result: 50 real subjects — 37 PASS, 13 FAIL** (12 `scope`, 1 `length-max`), all in
executed stacks or in scopes the regeneration stacks share. No `format`, `type`,
`trailing-period`, or `banned-start` failures anywhere (warnings only: length-warn ×8,
subject-case ×3).

## Audit table (source | subject | verdict)

### sprint/67-commits.sh (stack 1, EXECUTED)
| Line | Subject | Verdict |
|---|---|---|
| 18 | refactor(daemon): move winkit.mjs to public/winkit.mjs (canonical path) | PASS |
| 35 | feat(supervisor): add supervisor runner and tests | PASS |
| **41** | **feat(daemon): hardening — port env (…), usage, capNum clamping, darwin strict, graceful drain+B, D-v2 stop-on-signal, flushHeaders, atomic sessions C, logCatch batches 1+2, atomicity P1-P9, heartbeat fields, operator-token validation** (250 ch) | **FAIL length-max** |
| 46 | test(compute): add compute regression tests | PASS |
| 52 | chore(config): node engines, expanded .env.example, gitignore logs/, eslint _next ignore | PASS (warn length 88) |
| 59 | feat(status): error taxonomy port + statusView/RunPill (Workspace hunks inseparable — combined) | PASS (warn length 95) |
| 63 | docs: sync README/TODO/WHY truth patches | PASS |
| 67 (commented suggestion) | chore: ignore sprint working artifacts | PASS |

### sprint/85-commits.sh (stack 2, EXECUTED) — all PASS
31 feat(status) lifted polls (warn 80) · 38 feat(mobile) 1024px (warn case) ·
46 feat(daemon) SSE drain (warn case+74) · 54 chore(scripts) Batch-3 (warn) ·
61 chore(src) Batch-3 [b3:] (warn case) · 72 commented chore: ignore… PASS.

### sprint/100-commits.sh (EXECUTED, regeneration superseded by 109/113/119)
| Line | Subject | Verdict |
|---|---|---|
| 30/37/44/52/67/74 | supervisor/daemon/status/scripts subjects | PASS (52 warn length) |
| **81** | **test(live-fixes): require pinned versions in Playwright MCP assertion** | **FAIL scope** |
| **88** | **chore(ci): add winkit-ci verify + export-check workflow** | **FAIL scope** |
| **106** | **chore(gitignore): root runtime ignores + sprint working dir** | **FAIL scope** |

### sprint/109-commits.sh · sprint/113-commits.sh · sprint/119-commits-core.sh (REGENERATION stacks)
Identical 9-subject stacks (113 = 119-core verbatim). Per stack: 6 PASS
(supervisor/health, daemon shutdown, status lastSeenMs, scripts graduate ×2 variants,
daemon pin/SSE/fuzz — several warn length 80–109), and the same 3 scope FAILs:
`test(live-fixes):…` (109:85 / 113:84 / 119:84), `chore(ci):…` (92/91/91),
`chore(gitignore):…` (115/115/115).

### Publish/export messages
| Source | Subject | Verdict |
|---|---|---|
| sprint/73-publish.md:118 | chore(pages): refresh winkit export to 06dbc9b | PASS |
| sprint/79-exportcommit.mjs:156 (template, example value) | chore(pages): refresh winkit export to 06dbc9b | PASS |
| sprint/61-publish | *(none emitted — copy-phase tool)* | N/A |

## Tuning decisions (evidence-cited, conservative)

1. **TUNE-RULE — add scopes `ci`, `gitignore`** (both linter copies): the freeze machinery has
   used `chore(ci)` for its CI-workflow commits across four stack generations and `chore(gitignore)`
   for root-ignore commits; `ci` is already a log-proven *type* (Builder-129 census) and both are
   programme areas, not one-offs. This is the smallest change that unblocks every regeneration stack.
2. **FIX-SUBJECT — `test(live-fixes)` → `test(daemon)`** in 109/113/119-core only:
   `live-fixes` is a test *filename*, not an area; the stacks themselves use area scopes
   (`test(daemon)`, `test(compute)` — the latter also log-proven), and the log census has zero
   `live-fixes` scopes. The subject guards daemon Dockerfile pins, so `daemon` is accurate.
   Executed 100-commits.sh:81 is left as accepted historical risk (below).
3. **ACCEPTED-RISK (historical, no patch):** `67-commits.sh:41` (250 chars, stack 1 already
   executed pre-hook) and `100-commits.sh:81` — both already in git history; patching executed
   scripts has no effect. If either script is ever regenerated: shorten :41 to
   `feat(daemon): hardening — env, clamping, drain, atomicity, heartbeat, operator-token`
   (detail belongs in the body) and apply the `test(daemon)` fix to :81 as in (2).
4. **NEW — `COMMITLINT_CONFIG` env support** (both linter copies): `--config` already existed
   for CLI use; the hook passes no flags, so freeze-day exceptions now work via
   `COMMITLINT_CONFIG=<path> git commit …` (env propagates through git to the hook process)
   without editing defaults or the installed hook. Verified in temp (live-fixes admitted via env config).
5. **BUGFIX (found by this audit's verifier):** the linter's main-guard string-compared
   `import.meta.url` to the `argv[1]` href, which silently exits 0 when the path traverses a
   symlink (`/var`→`/private/var` tmpdirs) — in temp verification every subject initially
   "passed" vacuously. Patched to the daemon's `realpathSync` idiom in both copies; this is
   the same latent bug Builder-110 fixed in the gate. Worth a grep for the pattern anywhere else.

## Patch summary (136-stackaudit.patch, temp-verified)

- `apps/winkit/scripts/commitlint.mjs` + `apps/winkit/sprint/129-commitlint.mjs` (mirror):
  scopes += `ci`, `gitignore`; `COMMITLINT_CONFIG` env fallback in both loader call sites;
  realpath main-guard.
- `apps/winkit/sprint/109-commits.sh`, `113-commits.sh`, `119-commits-core.sh`:
  `test(live-fixes):` → `test(daemon):` (1 line each).
- No daemon/src/scripts-tool subjects needed changes; no hook text changes (the fixed linter
  is picked up by the installed hook automatically since it resolves the file path per commit).

## Verification transcript (temp tree, quoted)

```text
PASS pre-patch: chore(ci) subject BLOCKED by commit-msg hook (scope fail) — exit=1
PASS patch applies (plain git apply from temp root)
PASS node --check patched linters (both copies)
PASS post-patch: ALL regeneration-stack subjects (109/113/119) PASS — 27 subjects, fails=none
PASS post-patch: remaining failures == historical accepted-risk set exactly
    otherFails=sprint/67-commits.sh:41[length-max] sprint/100-commits.sh:81[scope]
PASS post-patch: same chore(ci) commit PASSes both hooks — exit=0
PASS sprint/129-commitlint tests vs patched copies — tests=7 pass=7 fail=0
PASS COMMITLINT_CONFIG env override admits live-fixes scope (freeze-day escape) — exit=0
TOTAL checks=9 pass=9 fail=0
```

## Freeze-day guidance

- Regeneration stacks (109/113/119 successors) are **hook-clean after this patch** — no
  `--no-verify` needed for their subjects.
- If a future stack subject fails unexpectedly at freeze time, prefer in order:
  1. `COMMITLINT_CONFIG=<scoped-config.json> git commit …` (adds the needed scope locally for
     that run only; the config file can live in `/tmp` — nothing committed), or
  2. fixing the subject string in the stack script and regenerating.
- `--no-verify` escape hatch: justified **only** when the hook itself is the problem
  (gate/tool not runnable — but the hook already warn-passes those cases) or when committing
  the *historical* stacks verbatim for an audit replay. It is never justified to bypass a
  genuine lint FAIL silently — if you use it, say so in the commit body.

## Merge instructions (orchestrator)

```bash
cd /Users/yaeger/Desktop/winkit
git apply --check apps/winkit/sprint/136-stackaudit.patch
git apply apps/winkit/sprint/136-stackaudit.patch
cd apps/winkit && npm run catchgate && node sprint/129-commitlint.mjs log-audit --limit 5
# No hook reinstall needed: the installed commit-msg hook resolves the linter file at commit time.
```

Nothing was committed or applied by Builder-136.
