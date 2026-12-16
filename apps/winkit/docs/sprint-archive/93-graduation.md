# 93 — Graduation path: sprint tools → `scripts/` (GRADUATION BUILDER-93)

`sprint/` is excluded from commits (stack C8), so every tool that lives only
there is one `git clean` away from being lost — including genuinely permanent
operational tools (catch gate, preflight, vm-doctor, testwatch, retention,
stores, journal tools). This build inventories all 82 sprint `.mjs` tools,
classifies them, and lands the top tier as a mechanically generated patch
(`sprint/93-graduation.patch`, root-relative `a/apps/winkit/...`, **not
applied** — orchestrator merges). Catch gate/catchaudit are inventory-only
here: Builder-95 landed them in parallel during this session
(`scripts/catchgate.mjs` + `catchaudit.mjs` + `catch-allowlist.json` now exist,
with a `catchgate` npm script), so they are deliberately excluded from this
patch to avoid double-landing.

## Scoring criteria (applied per tool, evidence in the table)

1. **Tested** — sibling `*.test.mjs` exists (and, for the landed tier, passes
   from its new home).
2. **Stable CLI** — `--help`/usage documented, exit codes documented, an
   import-time main guard *or* CLI-only shape acceptable for `scripts/`
   (existing permanent tools like `scripts/dev.mjs` are also CLI-only).
3. **Portable paths/imports** — no sprint-sibling imports (`./16-update.mjs`
   etc. break on landing unless co-graduated); `../public/winkit.mjs` imports
   port unchanged from both `sprint/` and `scripts/`; default output paths
   need at most mechanical string renames.
4. **Risk** — read-only or dry-run-by-default beats mutating; mutating tools
   need a plan/gate (retention's plan-required apply qualifies).
5. **Value** — daily-ops utility (doctor/preflight/watchdog/retention/stores)
   over one-shot proofs.

Tiers: **GRADUATE-NOW** (this patch) · **GRADUATE-NOW next batch** (same bar,
deferred only by patch size) · **GRADUATE-AFTER-FIX** (named blocker) ·
**KEEP-IN-SPRINT** (lab rigs, UI companions, prototypes whose replacement
already landed elsewhere) · **DELETE-CANDIDATE** (superseded/broken/one-shot,
evidence given).

## Inventory (89 tools, snapshot at build time incl. files landed mid-session by parallel builders; headers/imports/tests machine-collected)

| File | Lines | Test | Help | Rel. imports | Tier | Blocker / note |
|---|---|---|---|---|---|---|
| 04-supervisor.mjs | 1147 | Y | Y | — | **DELETE-CANDIDATE** | superseded: scripts/supervisor.mjs is canonical (differs, larger, wired in package.json supervise*) |
| 05-vm-doctor.mjs | 577 | — | Y | — | **GRADUATE-NOW** | in 93-graduation.patch |
| 08-service.mjs | 613 | — | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 100-commitstack3.mjs | 245 | — | — | — | **KEEP-IN-SPRINT** | sprint meta-tooling (commit-stack generator for sprint batches) |
| 101-ci.mjs | 212 | — | — | — | **GRADUATE-AFTER-FIX** | workflow generator: needs landed .github/workflows decision + dryrun smoke before graduating |
| 101-exportcheck-snippet.mjs | 36 | — | — | — | **KEEP-IN-SPRINT** | generated CI snippet artifact (source for 101-ci --snippet-out), not a standalone tool |
| 12-probes.mjs | 400 | — | — | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | import-only library (../public only): needs CLI entry or tests/ helper placement |
| 13-drills.mjs | 320 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 14-fleet-sim.mjs | 358 | — | Y | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | import-only sim: needs CLI entry/smoke |
| 15-preflight.mjs | 323 | — | — | — | **GRADUATE-NOW** | in 93-graduation.patch |
| 16-update.mjs | 780 | Y | Y | — | **GRADUATE-AFTER-FIX** | hub for backup chain: path/output audit (19 sprint refs) + self-update safety review first |
| 17-soak.mjs | 376 | — | Y | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 18-statusview.mjs | 419 | Y | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 19-fuzz.mjs | 345 | — | Y | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | import-only fuzzer: needs CLI entry/smoke |
| 20-testwatch.mjs | 368 | — | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 21-release.mjs | 372 | — | Y | — | **GRADUATE-AFTER-FIX** | release packer writes sprint artifacts (13 refs): retarget outputs |
| 22-journal.mjs | 573 | Y | — | — | **GRADUATE-AFTER-FIX** | hub for journal family: needs CLI/guard audit before dependents |
| 23-watchdog.mjs | 721 | Y | Y | — | **GRADUATE-NOW** | in 93-graduation.patch |
| 24-envaudit.mjs | 329 | — | — | — | **GRADUATE-AFTER-FIX** | no test/help/guard: add smoke first |
| 25-dormancy.mjs | 507 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 27-catchaudit.mjs | 417 | — | Y | — | **GRADUATE-NOW** | landing via Builder-95 — excluded from 93 patch |
| 28-shutdown.mjs | 280 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 29-gitdoctor.mjs | 387 | — | Y | — | **GRADUATE-AFTER-FIX** | no sibling test: add smoke first |
| 30-errors.mjs | 385 | Y | — | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 31-backupdrill.mjs | 454 | — | Y | ./16-update.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs |
| 32-restore.mjs | 327 | Y | Y | — | **GRADUATE-AFTER-FIX** | lands with 25-dormancy archive format batch |
| 33-regression.mjs | 337 | — | — | ./helpers.mjs, ../public/winkit.mjs; ../public (portable) | **DELETE-CANDIDATE** | broken: imports ./helpers.mjs which does not exist in sprint/ |
| 34-heartbeat.mjs | 373 | Y | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 35-batch1-gen.mjs | 277 | — | — | — | **DELETE-CANDIDATE** | one-shot patch generator; batch landed (daemon logCatch batches live) |
| 35-batch1-verify.mjs | 182 | — | — | — | **DELETE-CANDIDATE** | one-shot verifier for landed batch-1 |
| 36-journalaudit.mjs | 729 | Y | Y | — | **GRADUATE-AFTER-FIX** | depends ./22-journal.mjs |
| 37-pagesguard.mjs | 251 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 38-bootdrill.mjs | 479 | — | Y | ./16-update.mjs, ./31-backupdrill.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs + ./31-backupdrill.mjs |
| 39-envpatch.mjs | 211 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 40-atomic.mjs | 178 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 41-errorInfo.parity.mjs | 146 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 42-wsbackup.mjs | 576 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 43-census.mjs | 274 | — | — | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | daemon-import census: needs CLI smoke |
| 44-exportcheck.mjs | 324 | — | Y | — | **GRADUATE-AFTER-FIX** | no sibling test: add smoke first |
| 45-docstruth.mjs | 153 | — | Y | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 46-corebackup.mjs | 736 | Y | Y | ./16-update.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs |
| 47-journal-tail.mjs | 494 | Y | Y | — | **GRADUATE-AFTER-FIX** | depends ./22-journal.mjs |
| 48-secretcheck.mjs | 220 | Y | — | — | **GRADUATE-AFTER-FIX** | no sibling test: add smoke first |
| 49-exportbuild.mjs | 158 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 50-batch2-gen.mjs | 271 | — | — | — | **DELETE-CANDIDATE** | one-shot patch generator; batch landed |
| 50-batch2-verify.mjs | 208 | — | — | — | **DELETE-CANDIDATE** | one-shot verifier for landed batch-2 |
| 51-retention.mjs | 563 | Y | Y | — | **GRADUATE-NOW** | in 93-graduation.patch |
| 52-health.mjs | 381 | Y | Y | ../public/winkit.mjs; ../public (portable) | **DELETE-CANDIDATE** | superseded: daemon now serves /health (route at daemon ~13367) |
| 53-drainproof.mjs | 244 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 53-watchdog-wiring.mjs | 298 | Y | — | ./23-watchdog.mjs, ./34-heartbeat.mjs | **GRADUATE-AFTER-FIX** | depends ./23-watchdog.mjs (lands here) + ./34-heartbeat.mjs (prototype) |
| 54-statusview.parity.mjs | 134 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 55-vaultaudit.mjs | 284 | Y | — | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 56-contextfuzz.mjs | 883 | — | Y | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | import-only fuzzer: needs CLI smoke |
| 57-pagesdrill.mjs | 252 | — | — | — | **GRADUATE-AFTER-FIX** | no sibling test: drill rig, add smoke first |
| 58-encbundle.mjs | 386 | Y | Y | — | **GRADUATE-AFTER-FIX** | bundle output paths audit (11 sprint refs); hub for 65/71 |
| 60-stores.mjs | 646 | Y | Y | — | **GRADUATE-NOW** | in 93-graduation.patch |
| 61-publish.mjs | 457 | Y | Y | — | **GRADUATE-AFTER-FIX** | mutating publisher (15 refs): safety/output retarget review |
| 62-scripts-gen.mjs | 301 | — | — | — | **DELETE-CANDIDATE** | one-shot patch generator (scripts logging batch) |
| 62-scripts-verify.mjs | 116 | — | — | — | **DELETE-CANDIDATE** | one-shot verifier for batch-3 scripts |
| 62-src-gen.mjs | 320 | — | — | — | **DELETE-CANDIDATE** | one-shot patch proposal generator (src) |
| 62-src-verify.mjs | 111 | — | — | — | **DELETE-CANDIDATE** | one-shot verifier for batch-3 src |
| 63-drainproof-patched.mjs | 271 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 64-firstbackup.mjs | 483 | Y | Y | ./16-update.mjs, ./46-corebackup.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs + ./46-corebackup.mjs |
| 65-bundledrill.mjs | 466 | Y | Y | ./46-corebackup.mjs, ./16-update.mjs, ./58-encbundle.mjs, ./31-backupdrill.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs, ./31-backupdrill.mjs, ./46-corebackup.mjs, ./58-encbundle.mjs |
| 67-commitstack.mjs | 291 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 68-storehealth.mjs | 386 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 69-journalgrep.mjs | 481 | Y | Y | — | **GRADUATE-AFTER-FIX** | depends ./22-journal.mjs |
| 70-report.mjs | 207 | Y | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 71-grandrestore.mjs | 638 | Y | Y | ./46-corebackup.mjs, ./16-update.mjs, ./58-encbundle.mjs, ./31-backupdrill.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs, ./31-backupdrill.mjs, ./46-corebackup.mjs, ./58-encbundle.mjs |
| 74-journalstats.mjs | 595 | Y | Y | — | **GRADUATE-AFTER-FIX** | depends ./22-journal.mjs |
| 75-streamdrain.mjs | 489 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 75-streaminventory.mjs | 160 | — | — | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 77-vmboot.mjs | 739 | Y | Y | ./16-update.mjs, ./31-backupdrill.mjs | **GRADUATE-AFTER-FIX** | depends ./16-update.mjs + ./31-backupdrill.mjs |
| 78-vmhome.mjs | 644 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 79-exportcommit.mjs | 252 | — | Y | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 80-reportserver.mjs | 254 | Y | Y | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 81-batch4-gen.mjs | 84 | — | — | — | **DELETE-CANDIDATE** | one-shot skeleton generator (empty-patch batch) |
| 81-batch4-verify.mjs | 189 | — | — | — | **DELETE-CANDIDATE** | one-shot closure verifier for batch-4 |
| 82-statsview.mjs | 237 | Y | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 83-regression.mjs | 257 | — | — | ./helpers.mjs, ../public/winkit.mjs; ../public (portable) | **DELETE-CANDIDATE** | broken: imports ./helpers.mjs which does not exist in sprint/ |
| 83-triage.mjs | 295 | — | — | ../public/winkit.mjs; ../public (portable) | **GRADUATE-AFTER-FIX** | daemon-import tool: needs CLI smoke |
| 85-commitstack2.mjs | 248 | — | — | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 87-drainregression.mjs | 479 | — | — | — | **DELETE-CANDIDATE** | superseded: identical landed copy exists at tests/daemon-drain.test.mjs |
| 88-catchgate.mjs | 171 | Y | Y | — | **GRADUATE-NOW** | landing via Builder-95 — excluded from 93 patch |
| 89-claudeready.mjs | 349 | Y | Y | — | **GRADUATE-NOW** | next batch (patch-size limit this round) |
| 92-journalserver.mjs | 302 | Y | Y | — | **KEEP-IN-SPRINT** | lab rig / UI companion / one-shot proof — see rationale |
| 94-pushready.mjs | 251 | Y | Y | — | **GRADUATE-NOW** | next batch: read-only git audit, tested, no sibling imports (secret values never printed) |
| 97-rehearsal.mjs | 564 | Y | Y | ./16-update.mjs | **GRADUATE-AFTER-FIX** | rehearsal drill depends ./16-update.mjs (backup chain batch) |
| 99-portal.mjs | 403 | Y | Y | — | **GRADUATE-AFTER-FIX** | subprocesses sprint 60-stores + 74-journalstats by path: retarget after those land |

## This patch: the top tier (5 tools, best value/risk)

| Lands as | From | Why now |
|---|---|---|
| `scripts/watchdog.mjs` + `tests/watchdog.test.mjs` | `sprint/23-watchdog.mjs` (+test) | Tested 10/10, main-guarded, `--once`/`--help`, read-only observer for 24/7 runs; zero sibling imports. Adjustments: own-path strings → `scripts/watchdog.mjs`, default log filename `23-watchdog.log` → `watchdog.log` (still `SCRIPT_DIR`-relative) |
| `scripts/preflight.mjs` | `sprint/15-preflight.mjs` | Cold-start GO/NO-GO gate (§0.3/0.6 evidence tool); deterministic, `--json`, root/home flags portable as-is. Adjustment: usage strings only |
| `scripts/vm-doctor.mjs` | `sprint/05-vm-doctor.mjs` | VM/daemon doctor + dry-run heal; read-only by default, the single mutating path (`heal --apply`) is a documented safe set. Adjustments: own-path strings, `apps/winkit/sprint/` → `scripts/` hint text |
| `scripts/retention.mjs` + `tests/retention.test.mjs` | `sprint/51-retention.mjs` (+test) | Unified retention across all backup stores; plan-required apply (no bare delete path), tested. Adjustment: usage strings |
| `scripts/stores.mjs` + `tests/stores.test.mjs` | `sprint/60-stores.mjs` (+test) | Read-only store inventory; tested. Adjustment: usage/generated-by strings |

Plus a `package.json` hunk adding `preflight`, `vm-doctor`, `watchdog`,
`retention`, `stores` scripts (after `gauntlet`). Test landing adjustments are
path-only: watchdog test import → `../scripts/watchdog.mjs` and its CLI path
const → `../scripts/watchdog.mjs`; retention/stores tests spawn the sibling
script → `../scripts/<tool>.mjs`. The patch is additive — sprint originals are
**not** deleted by it; delete sprint copies in a follow-up once the landed
copies have soaked (see Landing order).

Rejected for this patch (with reasons): journal family (needs `22-journal`
landed first), backup chain (needs `16-update` path/safety audit first),
`20-testwatch` + `08-service` + `89-claudeready` et al. (meet the bar; deferred
only by patch size — next batch below). `53-watchdog-wiring` stays because it
imports the `34-heartbeat` prototype, which itself is superseded in the daemon.

## Verification (temp tree, this build)

Fresh copy of `apps/winkit` minus `node_modules`/`sprint` (symlinked
`node_modules`), `git apply --check` clean → apply → all checks/smokes in the
tree with **no `sprint/` directory present** (proves no sprint coupling):

```
node --check: scripts/{watchdog,preflight,vm-doctor,retention,stores}.mjs + tests/{watchdog,retention,stores}.test.mjs — all exit 0
scripts/watchdog.mjs --help                     → exit 0, usage shows scripts/watchdog.mjs
scripts/watchdog.mjs --once --no-log --runs-dir <empty> → exit 0, "(no runs found …)", summary {}
scripts/preflight.mjs --help                    → exit 0
scripts/preflight.mjs --json --home <temp>      → JSON parses (keys gate,verdict,blockers,warnings,meta,checks; 17 checks)
scripts/vm-doctor.mjs doctor --json             → JSON parses (command,home,generatedAt,daemonPort,appPort,daemonUp)
scripts/vm-doctor.mjs status                    → exit 0 (probes host :7777 live daemon; down is data)
scripts/vm-doctor.mjs heal                      → DRY-RUN plan only (1 docker-rm candidate on this host; nothing applied)
scripts/retention.mjs plan --home <temp> --json → JSON parses (tool,version,generatedAt,now,policy,home…), absent stores reported
scripts/stores.mjs --home <temp> --json         → JSON parses (generatedAt,home,destRootsSearched,…,rollup)
node --test tests/watchdog.test.mjs tests/retention.test.mjs tests/stores.test.mjs
                                                → tests 19 · pass 19 · fail 0 · duration_ms 542
npm run watchdog -- --help                      → exit 0
package.json scripts present: preflight / vm-doctor / watchdog / retention / stores — all wired
```

Generation honesty note: the patch is `git diff`-generated from edited copies.
Two generation bugs were caught by the verification loop and fixed before
handoff: an initial `git diff --cached` against an empty HEAD rendered
`package.json` as a new file (fixed by committing the pristine file first),
and Builder-95's concurrent `package.json` edit (catchgate entry, 21:20)
invalidated the first regenerated hunk context — the shipped patch was
regenerated against the then-current `package.json` and re-verified clean.

## Landing order (remaining batches)

1. **This patch** (above). After merge + one soak cycle, delete the five
   sprint originals (and their sprint tests) in a follow-up commit.
2. **Journal family:** audit/graduate `22-journal` first (CLI/guard), then
   `36-journalaudit`, `47-journal-tail`, `69-journalgrep`, `74-journalstats`
   with import retargeting to the landed `22`.
3. **Backup chain:** `16-update` path/safety audit (19 sprint refs, self-update
   writes) → `31-backupdrill`, `46-corebackup`, `58-encbundle` →
   `38-bootdrill`, `64-firstbackup`, `65-bundledrill`, `71-grandrestore`,
   `77-vmboot`; `25-dormancy` + `32-restore` land together (archive format).
4. **Next-batch NOW tier:** `20-testwatch`, `08-service`, `75-streaminventory`,
   `89-claudeready`, `37-pagesguard`, `68-storehealth`, `78-vmhome`,
   `30-errors`, `42-wsbackup`, `55-vaultaudit` — same mechanical landing, use
   this patch as the template.
5. **Daemon-internal import-only tools** (`12-probes`, `14-fleet-sim`,
   `19-fuzz`, `43-census`, `56-contextfuzz`, `83-triage`): decide `scripts/`
   CLI entry vs `tests/` helper placement per tool; they import
   `../public/winkit.mjs` internals, so landing location does not break imports.
6. **Delete candidates:** execute after orchestrator confirms supersession
   (04/87 sprint duplicates, 52-health prototype vs live daemon route,
   broken `33/83-regression` missing `helpers.mjs`, one-shot batch
   generators/verifiers whose batches have landed).

## Merge instructions

From the **repo root** (`/Users/yaeger/Desktop/winkit`):

```bash
git apply --check apps/winkit/sprint/93-graduation.patch
git apply apps/winkit/sprint/93-graduation.patch
cd apps/winkit && node --check scripts/watchdog.mjs scripts/preflight.mjs \
  scripts/vm-doctor.mjs scripts/retention.mjs scripts/stores.mjs
node --test tests/watchdog.test.mjs tests/retention.test.mjs tests/stores.test.mjs
npm run watchdog -- --help
```

Root-relative paths — no `--directory` needed. If `package.json` moves again
before merge (parallel builders are active), regenerate only that hunk: the
script entries are five additive lines after `gauntlet`.

## Ongoing rule proposal

- **Born in `scripts/` when stable:** a new tool with a stable CLI, documented
  exit codes, and a sibling test lands directly in `scripts/` (+ `tests/` +
  `package.json` entry); `sprint/` remains the lab for prototypes, harnesses,
  fixtures, and UI demos.
- **Graduation checklist** (this patch as template): main-guard or CLI-only
  entry, no sprint-sibling imports (or co-land dependencies first), default
  paths retargeted off `sprint/`, `--help` smoke from a tree without `sprint/`,
  sibling test passing from `tests/`.
- **Sprint copies are deleted after soak**, not at landing: landed copies run
  one review cycle alongside originals, then sprint duplicates (including the
  already-graduated 04/87 copies) are removed so `sprint/` cannot silently
  shadow the permanent tools.
- **One landing owner per tool** (the 88/95 catchgate split this build
  practised): inventory entries name the landing builder/batch so parallel
  tracks never double-land the same file.
