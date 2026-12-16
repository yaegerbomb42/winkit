# IMPORT SAFETY (Builder-142) — import-execution probe + main guards for the 12 highest-risk files

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/142-importguards.patch` (from `sprint/142-gen.mjs`, temp-verified, **not applied** by Builder-142)
- **Probe:** `sprint/142-probe.mjs` · **Verifier:** `sprint/142-verify.mjs` (13/13 PASS in temp)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/142-importguards.md`
- **Safety:** real tree untouched (md5s of catchaudit/catchgate/dev/dormancy/daemon identical
  before/after; all probes ran with temp cwd + temp `WINKIT_HOME`, dangerous cases copy-probed
  or static-classified — see probe tiers). Temp trees deleted.

## Census refresh (61 landed files, via sprint/138-mainguard.mjs)

`immune-realpath 19 · vulnerable-href 4 · no-guard-always 11 · no-entry 20 · cjs-require-main 7`
(sprint files separately: 6 vulnerable-href — 101-ci, 125-uismoke, and the sprint journal
originals 36/47/69/74 whose landed copies are patched here; not patched in sprint).

## Import probe results (31 files probed, 2 static-classified)

Method: child `import(absPath)` with cwd=temp, `WINKIT_HOME`=temp, 8 s timeout
(13-tool tier A real-path; tier B = mirrored copytrees for sync-embedded-vm/build-pages;
tier C = static-only for dev/gauntlet, which spawn daemon/web children by design).

**IMPORT-EXECUTES (27):**
catchaudit (prints full scan report, exit 0) · catchgate (usage error exit 2) ·
dormancy/restore/retention/storehealth/stores/vm-doctor/wsbackup (run their scans/usage) ·
testwatch (runs the whole suite — killed at timeout, writes into temp home) ·
seed-admin (exit 1, demands env) · import-provider-keys (exit 1, admin-not-found path) ·
preflight (full report + exit) · pagesguard (full audit to stdout) · pushready (git probe output) ·
probe-profiles (crashes reading providers.json — executes) ·
probes / fuzz / streaminventory / tournament / bench-context / bench-jit (top-level runs;
benches fail import-resolution without the TS loader in the probe child, but their tails prove
unconditional execution) · export-vm-context (writes `.vm-context/` into temp cwd) ·
sync-embedded-vm [copy-probe: executes, prints "synced 8 embedded VM files"] ·
build-pages [copy-probe: executes, exit 1 in mirror] ·
dev.mjs + gauntlet.mjs [STATIC: unconditional main() tails; dev spawns daemon+web (dev.mjs:190-203), never probed live].

**IMPORT-SAFE (4):** journal.mjs, watchdog-escalation.mjs, shared/contexts.mjs, shared/tool-risk.mjs
(libraries — clean exit, silent, no writes). All other landed tools with guards
(immune-realpath set) are safe by construction and were not re-probed.

## Patch summary (12 files, all proven IMPORT-EXECUTES)

Guard idiom added per file (daemon `IS_MAIN` shape, `fs` already imported in all 12;
`fileURLToPath` import extended/added where missing — dormancy, restore, retention,
stores, wsbackup needed the added `node:url` import):

```js
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
```

- **11 main()-structured files:** const inserted after imports; tail call prefixed
  `if (IS_MAIN) main(…)` — catchaudit, catchgate, dev, dormancy, restore, retention,
  storehealth, stores, testwatch, vm-doctor, wsbackup.
- **sync-embedded-vm.mjs:** its top-level execution body (from `const source =`) wrapped in
  `if (IS_MAIN) { … }` (re-indented mechanically; exported `buildEmbeddedMap` stays outside).
- **Scanner-clean by construction:** the guard's catch *returns a value* (non-empty body) —
  the 27-scanner only flags empty/no-op catches, and temp catchgate PASS proves no new
  baseline entries were created. Generator asserts every edited line is >2 non-empty lines
  from every allowlisted catch in its file (observed minima: 55–189, or no catches in file),
  so no fingerprint churns.

**Deferred (proven EXECUTES but not patched here, with reasons):** sequential top-level CLI
scripts — bench-context, bench-jit, build-pages, export-vm-context, fuzz, gauntlet,
import-provider-keys, pagesguard, preflight, probe-profiles, probes, pushready, seed-admin,
streaminventory, tournament. None is imported by tests or other landed tools (verified by
import grep: test imports of `scripts/*` target only guarded libraries — bundledrill,
corebackup, update, claudeready, encbundle, grandrestore…); guarding them means wrapping
whole bodies, which belongs in a dedicated graduation pass per file, not this batch.
Sprint vulnerable files (6, above) likewise listed-only.

## Verification transcript (temp tree, quoted)

```text
pre scripts/catchaudit.mjs: EXECUTES exit=0 out="CATCHAUDIT 1.0.0 — silent-catch report…"
pre scripts/catchgate.mjs: EXECUTES exit=2 out="catchgate: mode must be baseline|check|update…"
pre scripts/dev.mjs: EXECUTES exit=null out="[dev] starting local daemon on 127.0.0.1:17943…"
pre scripts/sync-embedded-vm.mjs: EXECUTES exit=0 out="synced 8 embedded VM files…"
PASS pre-patch: all 12 targets EXECUTE on import (dev via group-kill timeout)
PASS patch applies (plain git apply from temp root)
PASS node --check patched files (12)
PASS post-patch: all 12 targets IMPORT-SAFE (clean exit, silent, no writes)
PASS direct-invocation parity pre/post patch (stdout+exit, normalized) — identical
PASS landed catchgate in temp PASSes vs existing allowlist — hits=185 duplicates=0
PASS test tests/dormancy.test.mjs — 4 · restore — 6 · retention — 4 · stores — 5 · storehealth — 4 · wsbackup — 6
TOTAL checks=13 pass=13 fail=0
```

Parity method: each patched tool's harmless invocation (`--help`, or `check` for catchgate,
daemon-hash for sync-embedded-vm, `--check` for dev) captured pre-patch in temp and compared
post-patch with temp paths/timestamps normalized — byte-identical. Dev pre-probe ran only in
the temp mirror with obscure ports (17943/3099) under a detached process group, killed at
timeout; no real ports bound afterwards (temp tree removed).

## Merge instructions

```bash
cd /Users/yaeger/Desktop/winkit
git apply --check apps/winkit/sprint/142-importguards.patch
git apply apps/winkit/sprint/142-importguards.patch
# Prove it:
node -e "await import('./apps/winkit/scripts/catchgate.mjs')"   # silent, exit 0
cd apps/winkit && npm run catchgate                            # PASS, fingerprints undisturbed
# Rollback: git apply -R apps/winkit/sprint/142-importguards.patch  (from repo root)
```

If the scripts drift before merge, regenerate with `node sprint/142-gen.mjs`
(anchor-asserted) rather than hand-editing hunks. Nothing was committed or applied by Builder-142.
