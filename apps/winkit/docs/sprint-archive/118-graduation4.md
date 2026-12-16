# 118 — Graduation batch 4: the backup chain (GRADUATION-4 BUILDER-118)

Lands the remaining 16-update hub chain in dependency order —
**58-encbundle → 64-firstbackup → 65-bundledrill → 71-grandrestore →
77-vmboot → 97-rehearsal** — as a mechanically generated patch
(`sprint/118-graduation4.patch`, **not applied**; orchestrator merges after
104+111, both now landed). All six tools' couplings proved path-only after
classification; the single SEMANTICS constraint is 58's bundle-format tag,
preserved byte-identical by construction and proven by round-trip below.
Catchgate delta is reported, not absorbed (Review lane owns the baseline;
no allowlist changes in this patch).

## Chain map (exact coupling points, classified)

| Tool | Imports (sprint → landed) | Subprocess / SIB paths | String literals | Class |
|---|---|---|---|---|
| 58-encbundle | none | none | `"sprint/58"` bundle `tool` field (header write line 72, validator line 113, error text) + usage paths | **SEMANTICS-FREEZE** for the tag; usage strings TRIVIAL |
| 64-firstbackup | `./16-update` → `./update` ✓ landed 104; `./46-corebackup` → `./corebackup` ✓ landed 104 | SIB map: `update16`, `ws42`, `core46` bare filenames (lines 54–56) + `enc58` (57) | own-path usage + blocked/verify hint strings (210, 463); comment refs to 58/60 | RETARGET-TRIVIAL (7 path strings) |
| 65-bundledrill | `./46-corebackup`, `./16-update`, `./58-encbundle`, `./31-backupdrill` → all landed siblings | none (function imports only) | own-path usage only | RETARGET-TRIVIAL (4 imports + usage) |
| 71-grandrestore | same 4 imports as 65 | `WS42_SCRIPT` bare filename (line 41) | own-path usage only | RETARGET-TRIVIAL (4 imports + 1 subprocess path) |
| 77-vmboot | `./16-update`, `./31-backupdrill` → landed siblings | `SCRIPT_71` subprocess (line 45) + script map `"46"/"16"/"42"/"58"` bare filenames ×2 sites (448–451, 709–712) | own-path + `sprint/71-…` comments + DRILL77.md seed text | RETARGET-TRIVIAL (2 imports + 9 path strings) |
| 97-rehearsal | `./16-update` → `./update` | SIB map ×7 bare filenames (lines 48–54: 64/42/46/58/78/51/60 — every one landed by batches 2–4) | own-path usage only | RETARGET-TRIVIAL (1 import + 7 SIB strings) |

No chain tool imports or calls `classifyDirty`/`getPreflight` (grep-verified),
so 104's `classifyDirtyMulti` generalization has zero interaction with this
batch — the update.mjs semantics decision stays exactly where 104 left it.
The one discovered-by-verification coupling class worth naming: **bare
sibling filenames in subprocess SIB maps** (`path.join(HERE, "46-corebackup.mjs")`)
are invisible to import-only greps; the first verification round caught them
(64 ceremony `MODULE_NOT_FOUND` at its core-backup step), they are retargeted
above, and the final tree contains zero remaining numbered-filename references
in landed additions (grep-verified).

### The 58 freeze (proven, not just claimed)

`scripts/encbundle.mjs` keeps `tool: "sprint/58"` in the bundle header and the
validator's `h.tool !== "sprint/58"` check **byte-identical** — renaming it
would make every existing `.wkenc` bundle unreadable (`BundleError: unsupported
.wkenc header`). The generator asserts both literals survive; verification
round-trip below shows a freshly exported bundle's header line:
`tool="sprint/58" v=1 kdf=scrypt FROZEN_TAG_OK=true`. Only usage/comment
`node sprint/58-encbundle.mjs` strings became `node scripts/encbundle.mjs`.
Future bundle format v2 may introduce a new tag; v1 stays frozen forever.

## Patch map (13 files, mechanically generated via `git diff` from edited copies)

- `scripts/encbundle.mjs` — own-path strings only; format tag frozen (above).
- `scripts/firstbackup.mjs` — 2 imports, SIB map ×4, own-path ×8.
- `scripts/bundledrill.mjs` — 4 imports, own-path.
- `scripts/grandrestore.mjs` — 4 imports, WS42_SCRIPT, own-path.
- `scripts/vmboot.mjs` — 2 imports, SCRIPT_71 + script-map ×8 filenames, own-path.
- `scripts/rehearsal.mjs` — 1 import, SIB map ×7, own-path.
- `tests/{encbundle,firstbackup,bundledrill,grandrestore,vmboot,rehearsal}.test.mjs`
  — import/spawn retargets incl. cross-tool spawns (64-test → encbundle;
  71-test → wsbackup URL const; 65/71-tests → corebackup/update/encbundle).
- `package.json` — 6 entries (`encbundle`, `firstbackup`, `bundledrill`,
  `grandrestore`, `vmboot`, `rehearsal`) in one tail hunk after `journalstats`.

## Verification transcripts (fresh temp tree, NO `sprint/`, symlinked modules)

```
git apply --check / git apply: exit 0
node --check landed (6 tools + 6 tests): 12/12 OK
corebackup backup (fixture dest): exit 0
encbundle export: exit 0 → BUNDLE_HEADER tool="sprint/58" v=1 kdf=scrypt FROZEN_TAG_OK=true
encbundle import (round-trip): exit 0 · encbundle verify: exit 0
firstbackup plan --json (no passphrase): exit 0, blocked-step path printed (no writes)
bundledrill --help: exit 0 (full drill covered by its landed tests)
grandrestore --fixture --json: exit 0, {"ok": true, "drill": "winkit-grand-restore-71", "fixture": true, …}
vmboot --preflight-only: exit 0 — verdict SKIP-NO-IMAGE (exact image winkit-vm:c6262c9d33 absent;
  docker-cli/daemon GO, port-free GO; read-only, builds nothing)
rehearsal plan --source-home <temp>: exit 0, {"ok": true, "planOnly": true, …}
landed tests: tests 30 · pass 30 · fail 0 (encbundle 10, firstbackup 5, bundledrill 3,
  grandrestore 4, vmboot 6, rehearsal 2 — matches sprint counts exactly)
catchgate check --max-high 12 (REPORT ONLY): FAIL, 33 NEW fingerprints across 5 files —
  bundledrill 6, firstbackup 3, grandrestore 6, rehearsal 11, vmboot 7; encbundle 0.
  (allowlist untouched in this patch; Review lane absorbs via its update flow)
npm run vmboot -- --preflight-only: exit 0, SKIP-NO-IMAGE verdict line
```

Two verification-loop findings, both fixed pre-handoff: (1) bare-filename SIB
subprocess maps (above) — first landed-test run was 24/30 with ceremonies
halting at `MODULE_NOT_FOUND`; after retargeting 64×3 + 71×1 + 77×8 + 97×6
bare filenames and one missed test URL const, **30/30**. (2) `vmboot
--preflight-only` verdict wording varies with host docker state
(SKIP-NO-IMAGE when the exact image is absent and nothing else blocks; an
earlier run on this host printed NO-GO with the same SKIP row when another
row failed) — the smoke asserts the read-only preflight *runs and reports*,
not a specific verdict string.

## Merge instructions

From the **repo root** (`/Users/yaeger/Desktop/winkit`; root-relative
`a/apps/winkit/...` paths, plain `git apply`, no `--directory`):

```bash
git apply --check apps/winkit/sprint/118-graduation4.patch
git apply apps/winkit/sprint/118-graduation4.patch
cd apps/winkit && node --check scripts/encbundle.mjs scripts/firstbackup.mjs \
  scripts/bundledrill.mjs scripts/grandrestore.mjs scripts/vmboot.mjs scripts/rehearsal.mjs
node --test tests/encbundle.test.mjs tests/firstbackup.test.mjs tests/bundledrill.test.mjs \
  tests/grandrestore.test.mjs tests/vmboot.test.mjs tests/rehearsal.test.mjs
npm run vmboot -- --preflight-only
node scripts/catchgate.mjs check --max-high 12   # expect 33 NEW until Review lane updates baseline
```

Order note: this patch is independent of catchgate baseline state (it adds no
allowlist changes); land it with, or immediately before, the Review lane's
next baseline update so the gate never sits red in-tree, exactly as 104+111
were choreographed.

## Remaining sprint-only population + deletion checklist projection

After batch 4, sprint/ still holds ~85 non-test files. Categorized:

- **Duplicates of landed copies** (~14): 04, 23, 15, 05, 51, 60, 88, 27, 87,
  16, 31, 38, 46, 68, 58, 64, 65, 71, 77, 97 sprint originals now shadowed by
  `scripts/` copies (plus 52/34 prototypes superseded in-daemon/by-96) —
  delete after one soak cycle.
- **Delete-candidates** (~15, carried from 93): batch generators/verifiers
  (35/50/62/81), broken 33/83-regression (missing `helpers.mjs`).
- **Graduate-after-fix remaining** (~12): 99-portal (subprocess retargets to
  landed 60/74 — now cheap), 101-ci (workflow-landing decision), import-only
  14/43/56/83 (CLI entry decisions), no-test tools 24/29/44/48/57 (smoke
  first), 21-release / 61-publish (output retargets).
- **Keep-lab** (~20): drills/harnesses (13, 17, 28), evidence rigs
  (53-drainproof, 63-drainproof-patched, 75-streamdrain), UI companions
  (06-dashboard.js/html, 18-statusview, 22-player.js, 54-parity, 70-report,
  80-reportserver, 82-statsview, 92-journalserver), sprint meta-tooling
  (67/85/100-commitstack, 79-exportcommit, 101-exportcheck-snippet).

**Deletion checklist (final sprint/ removal):** (1) batch 5 lands or retires
the graduate-after-fix pile above; (2) UI companions either graduate with
their UI surface or are retired with a pointer in `docs/`; (3) drill rigs
either graduate as `scripts/*drill*` (65/71/77 already did) or are retired
with evidence distilled into `tests/` comments; (4) evidence `.md` files are
copied to a committed home (`docs/sprint-archive/`) — sprint/ is excluded from
commits, so deleting the directory without this step destroys the record;
(5) delete `sprint/` in one commit and add it (or its absence) to the
preflight/CI checks so tools cannot silently re-accumulate there. Until then
the born-in-`scripts/` rule from 93 stands; this batch is the last *chain*
required for permanent tools — what remains is decisions, not dependencies.

Real tree untouched by this build (all edits in temp copies; daemon/package
md5s at handoff in the builder report; the `package.json` hunk was re-checked
against the current file at handoff).
