# DEFERRED GUARDS (Builder-147) — whole-body IS_MAIN wraps for the 15 sequential CLI scripts

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/147-importguards2.patch` (3,026 lines, 163,035 bytes) — logging-free guard wraps only; **not applied** by Builder-147
- **Generator / verifier:** `sprint/147-gen.mjs`, `sprint/147-verify.mjs` (15/15 PASS in temp)
- **Probe (from Builder-142, re-confirmed here pre-patch):** `sprint/142-probe.mjs`
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/147-importguards2.md`
- **Safety:** real `scripts/` untouched (md5s of all 15 targets identical before/after;
  patch applied only in temp trees, deleted). This closes the last landed import-execution class.

## Per-file design table (wrap strategy, diff size, importer evidence)

All 15 export **nothing** (`grep ^export` = 0/file) and are imported by **no** test or landed
tool (import grep: only spawn-style references) — except `pagesguard`/`pushready`, whose suites
spawn them as CLIs (still zero import-compat surface). Guard idiom everywhere is the daemon's:

```js
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
```

The catch *returns a value* (non-empty body) so the 27-scanner sees no new silent catch —
proven by the temp catchgate PASS below. `fs`/`fileURLToPath` imports added where missing
(bench×2, fuzz, gauntlet, probes got `node:fs`; several got `node:url`).

| File | Wrap from (anchor line) | Strategy | Diff (+/−) | Import-probe pre → post |
|---|---|---|---|---|
| bench-context.mjs | L15 `const ITERATIONS` | whole-body `if (IS_MAIN) {}` | +59/−53 | EXECUTES (bench output) → SAFE |
| bench-jit.mjs | L15 `const ITERATIONS` | whole-body | +55/−49 | EXECUTES → SAFE |
| build-pages.mjs | L6 `const root =` | whole-body | +29/−24 | EXECUTES (mirror: renames api, starts next build) → SAFE |
| export-vm-context.mjs | L13 `const dir =` | whole-body (3-line body) | +9/−3 | EXECUTES (writes .vm-context in temp cwd) → SAFE |
| fuzz.mjs | L49 `const {seed…} = parseArgs(` | execution segment (helpers/usage/parseArgs stay top-level) | +273/−267 | EXECUTES (full fuzz SUMMARY) → SAFE |
| gauntlet.mjs | L24 `const args =` | whole-body (top-level await inside block ✓ ESM) | +51/−45 | EXECUTES (loader-aware probe runs gauntlet) → SAFE |
| import-provider-keys.mjs | L172 `const owner = await…` | execution segment (arg/env parsing + helpers above stay; note: `--env-file` parse at import remains a read-only side effect) | +37/−32 | EXECUTES (admin-not-found exit 1) → SAFE |
| pagesguard.mjs | L232 `const USAGE =` | dispatch segment only (audit/snapshot/verify fns stay) | +25/−20 | EXECUTES (full audit) → SAFE |
| preflight.mjs | L49 `let requiredMajor` | execution segment (add/fmt/helpers stay) | +256/−252 | EXECUTES (full report) → SAFE |
| probe-profiles.mjs | L9 `const home =` | whole-body | +23/−18 | EXECUTES (providers.json crash) → SAFE |
| probes.mjs | L44 first `probe("baseline:` | probe-call segment (probe/clock/tamper helpers + counters stay) | +352/−346 | EXECUTES (PASS lines) → SAFE |
| pushready.mjs | L242 `const USAGE =` | dispatch segment only | +15/−10 | EXECUTES (full audit) → SAFE |
| seed-admin.mjs | L30 `loadEnvFile(…)` | whole-body from env-loading (fn declarations inside block are block-scoped; all internal calls ✓; `logCatch` from Batch-3 stays top-level) | +65/−60 | EXECUTES (env demand exit 1) → SAFE |
| streaminventory.mjs | L19 `const HERE =` | whole-body (argv-derived DAEMON inside) | +127/−123 | EXECUTES (inventory table) → SAFE |
| tournament.mjs | L8 `const args =` | whole-body (`run()` helper inside block, internal-only) | +24/−20 | EXECUTES (usage line) → SAFE |

Reindent-only churn dominates the big diffs (whitespace collapses in fingerprints, so this is
cosmetic in hash terms — proven by the temp gate PASS). One visible behavioural delta:
pagesguard's multi-line `USAGE` template literal gains +2 leading spaces per line in
`--help`/usage output (the wrapped segment reindents literal content); remainder of its
output is byte-identical.

## Fingerprint safety

Generator asserts per file that both edited regions (IS_MAIN insertion after imports, and the
wrap-opening line) sit **>2 non-empty lines** from every scanner hit in that file
(observed minima: preflight 5, pagesguard 83, retention-class files n/a — most have no hits).
Temp catchgate PASS vs the **existing** allowlist (no regeneration needed, no delta) is the
end-to-end proof: guard edits created no new silent catches and churned no fingerprints.
No deferrals were needed — every one of the 15 files satisfied the distance rule.

## Verification transcript (temp tree, quoted essentials)

```text
pre scripts/bench-context.mjs: EXECUTES … "context compiler bench · 40 compiles…"
pre scripts/build-pages.mjs: EXECUTES … mirror api renamed/restored in finally …
pre scripts/gauntlet.mjs: EXECUTES … (loader-aware probe)
pre scripts/seed-admin.mjs: EXECUTES … "seed:admin: set WINKIT_ADMIN_EMAIL in .env.local"
PASS pre-patch: all 15 targets EXECUTE on import — none safe
PASS patch applies (plain git apply from temp root)
PASS node --check patched files (15)
PASS post-patch: all 15 targets IMPORT-SAFE (silent, clean exit, no writes)
PASS direct parity pre/post — identical (normalized; build-pages = --check-only exception, see below)
PASS landed catchgate in temp PASSes vs existing allowlist — hits=185 duplicates=0
PASS tests: pagesguard 5 · pushready 2 · dormancy 4 · retention 4 · stores 5 · wsbackup 6 ·
            supervisor 4 · watchdog 10      (all green in temp)
TOTAL checks=15 pass=15 fail=0
```

Parity exceptions documented: **build-pages** direct parity is `node --check` only (a direct
run is a full `next build` ×2 in temp — import-safety + syntax + the finally-restore behaviour
covered by its own suite are the meaningful proofs); **gauntlet** parity compares exit +
scoreboard structure with run-id/timestamp normalization (run ids are timestamps by design);
**pagesguard** help text gains +2-space indentation on USAGE literal lines (above).
Pre-patch probes for benches/gauntlet ran with the TS loader in temp (their `.ts` imports
require it — same as their documented invocations).

## Deferred / residual list

- **Sprint vulnerable-href 6** (101-ci, 125-uismoke, 36-journalaudit, 47-journal-tail,
  69-journalgrep, 74-journalstats): **delete-with-sprint** is acceptable (their landed
  counterparts are now guarded); if any graduates, convert its guard at graduation (one line,
  same idiom) — do not copy the href form forward.
- **No landed file remains IMPORT-EXECUTES-by-accident:** post-patch census classes are
  immune-realpath (guarded tools + libraries' tools), cjs-require-main (7, immune by object
  identity), and true libraries (journal.mjs, shared/*, watchdog-escalation) which are
  import-safe by probe. The 142 deferred set is fully closed by this patch.
- Residual risk accepted: `import-provider-keys` still reads an `--env-file` at import time
  (arg parsing above the wrap) — a read-only, argv-driven side effect in a file nothing imports.

## Merge instructions

```bash
cd /Users/yaeger/Desktop/winkit
git apply --check apps/winkit/sprint/147-importguards2.patch
git apply apps/winkit/sprint/147-importguards2.patch
# Prove it:
node -e "await import('./apps/winkit/scripts/seed-admin.mjs')"   # silent exit 0 (was: env-demand exit 1)
cd apps/winkit && npm run catchgate                              # PASS, allowlist untouched
# Rollback: git apply -R apps/winkit/sprint/147-importguards2.patch   (from repo root)
```

If scripts drift before merge, regenerate with `node sprint/147-gen.mjs` (anchor-asserted)
rather than hand-editing hunks. Nothing was committed or applied by Builder-147.
