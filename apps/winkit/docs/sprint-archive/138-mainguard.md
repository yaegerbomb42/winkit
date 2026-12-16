# MAIN-GUARD (Builder-138) — census, symlink-vacuity repro, journal-family guard patch

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/138-mainguard.patch` (88 lines, 3,760 bytes) — converts the 4 vulnerable journal guards to the daemon `realpathSync` idiom. **Not applied by Builder-138.**
- **Census/repro tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/138-mainguard.mjs` (pure builtins; `node sprint/138-mainguard.mjs [--repro] [--json]`)
- **Generator / verifier:** `sprint/138-gen.mjs`, `sprint/138-verify.mjs`
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/138-mainguard.md`
- **Safety:** real tree untouched (journal md5s + gate/scanner md5s identical before/after;
  patch applied only in temp trees, deleted). No real `.git/hooks` involvement in this assignment.

## Census (61 landed files: scripts/*.mjs·51, public/winkit.mjs, shared/*.mjs·2, vm/*.cjs·7)

Summary: `immune-realpath 19 · vulnerable-href 4 · no-guard-always 11 · no-entry 20 · cjs-require-main 7`.
(Sprint files censused separately below: 6 vulnerable-href among ~190 — listed, not patched.)

### vulnerable-href — LOG-IT candidates (patched by 138-mainguard.patch)

All four share the identical guard — string/href equality that fails whenever `argv[1]`
traverses a symlink (`path.resolve` normalizes `.`/`..` but preserves symlinked components):

```js
const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch { return false; }
})();
```

| File | Guard line | Repro (symlink `--help` vs direct) |
|---|---|---|
| scripts/journal-tail.mjs | 482 | link: exit 0, **0 B** · direct: exit 0, 652 B → **VACUOUS** |
| scripts/journalaudit.mjs | 717 | link: exit 0, **0 B** · direct: exit 0, 483 B → **VACUOUS** |
| scripts/journalgrep.mjs | 469 | link: exit 0, **0 B** · direct: exit 0, 1,020 B → **VACUOUS** |
| scripts/journalstats.mjs | 583 | link: exit 0, **0 B** · direct: exit 0, 272 B → **VACUOUS** |

Patch per file (2 lines each: widen the `node:url` import + convert the guard):
`return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));`
— the daemon's `IS_MAIN` idiom verbatim. Fingerprint safety asserted by the generator:
nearest allowlisted catch in journal-tail is **189 non-empty lines** from the guard;
the other three files have no scanner hits — no catchgate fingerprint can churn.

### immune-realpath (19) — no action
public/winkit.mjs (daemon `IS_MAIN`), scripts/commitlint.mjs (136 fix), and:
backupdrill, bootdrill, bundledrill, check-pins, claudeready, corebackup, encbundle,
firstbackup, grandrestore, rehearsal, service, supervisor, update, vaultaudit, vmboot,
vmhome, watchdog — all already compare `realpathSync(argv[1])` to `realpathSync(fileURLToPath(…))`.

### cjs-require-main (7) — immune by construction
vm/{browser-mcp,computer-mcp,contexts-mcp,library-mcp,models-mcp,plugins-mcp,pretool-hook}.cjs
use `require.main === module` — object identity, not path string comparison; symlink
invocation resolves `require.main` to the same module object. No patch needed.
Residual note: this idiom is CJS-only; any ESM port must use the realpath form, not href equality.

### no-guard-always (11) — import side-effect risk, listed not patched (out of assigned scope)
catchaudit.mjs, catchgate.mjs (CLI-only by design; nobody imports them — main runs on import
with the importer's argv), dev.mjs (launches dev servers on import!), dormancy.mjs,
restore.mjs, retention.mjs, storehealth.mjs, stores.mjs, testwatch.mjs, vm-doctor.mjs,
wsbackup.mjs (top-level `main(…).then(…)` tails). **Recommendation:** add the realpath
`IS_MAIN` guard opportunistically when each file is next touched for other work —
converting them en masse here would change import behaviour for test harnesses that may
(rely on it), so this assignment deliberately leaves them classified-but-unpatched.

### no-entry (20) — split by tail inspection
- **Pure libraries (import-safe):** shared/contexts.mjs, shared/tool-risk.mjs, journal.mjs,
  watchdog-escalation.mjs (class + factory exports, no main call).
- **Always-run CLI scripts (same risk class as no-guard-always):** bench-context, bench-jit,
  build-pages, export-vm-context, fuzz, gauntlet, import-provider-keys, pagesguard, preflight,
  probes.mjs, pushready, seed-admin, streaminventory, sync-embedded-vm
  (rewrites public/winkit.mjs on import — the riskiest of the set), tournament.
  These are spawned, never imported, by current tooling; flagged for the same future guard pass.

### Sprint files (separate census, NOT patched)
~190 files: immune-realpath ~39, no-guard/no-entry the rest, **vulnerable-href 6**:
sprint/101-ci.mjs, sprint/125-uismoke.mjs, sprint/36-journalaudit.mjs, sprint/47-journal-tail.mjs,
sprint/69-journalgrep.mjs, sprint/74-journalstats.mjs (the journal originals the landed four
were copied from). Sprint dies with the lab directory; if any of these graduates, apply the
same one-line realpath conversion at graduation time (their landed copies are the patch above).

## Verification transcript (temp tree, quoted)

```text
PASS pre-patch: all 4 guards vacuous via symlink (exit 0, no output)
    journal-tail.mjs:link[exit=0,out=0B] direct[out=652B] | journalaudit…483B | journalgrep…1020B | journalstats…272B
PASS patch applies (plain git apply from temp root)
PASS node --check patched journal tools (4)
PASS post-patch: symlink invocation alive with direct parity (all 4) — parity=true
PASS landed catchgate in temp PASSes (fingerprints undisturbed, duplicates=0)
    hits=161 (tree-drift snapshot at verify time) tiers={"HIGH":12,"MEDIUM":141,"LOW":8}
PASS test tests/journal-tail.test.mjs — 8 pass · journal.test.mjs — 17 · journalaudit — 10 · journalgrep — 10 · journalstats — 5
TOTAL checks=11 pass=11 fail=0
```

Method note: the verifier's pre-patch direct reference invokes the **real** files, because in a
`/var`-tmpdir temp tree even "direct" absolute invocation traverses the symlink and is itself
vacuous pre-patch (which is exactly the bug class). Post-patch both paths produce byte-identical
`--help` output.

## Merge instructions

```bash
# From the repo root (paths are a/apps/winkit/scripts/... — plain git apply, NO --directory):
cd /Users/yaeger/Desktop/winkit
git apply --check apps/winkit/sprint/138-mainguard.patch
git apply apps/winkit/sprint/138-mainguard.patch
# Prove it:
ln -s $PWD/apps/winkit/scripts/journal-tail.mjs /tmp/jt-link.mjs && node /tmp/jt-link.mjs --help | head -2   # non-empty output
cd apps/winkit && npm run catchgate      # PASS (fingerprints untouched by construction)
# Rollback: git apply -R apps/winkit/sprint/138-mainguard.patch   (from repo root)
```

If the journal files drift before merge, regenerate with `node sprint/138-gen.mjs`
(anchor-asserted) rather than hand-editing hunks. Nothing was committed or applied by Builder-138.
