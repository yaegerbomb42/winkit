# 127 — Sprint cleanup tool: inventory → plan → guarded apply (SPRINT CLEANUP BUILDER-127)

`sprint/127-sprintclean.mjs` is the permanent cleanup tool for the sprint/
lab: it inventories every file with evidence, emits a deletion/archive plan
guarded by blockers and a tree fingerprint, and applies plans only behind an
explicit `--execute` + fingerprint check. **Nothing was deleted or moved in
the real tree by this build** — the delete path was proven in a full temp
copy (121 archived hash-verified, 54 deleted, landed suites still green,
catchgate still PASS), and the real sprint/ fingerprint was re-measured
around read-only runs (it moved only because parallel builders are actively
writing sprint/ — see Honest limits).

## Tool design

```
inventory [--sprint DIR] [--root DIR] [--json]
plan      [--sprint DIR] [--root DIR] [--out FILE] [--json]
apply --plan FILE [--sprint DIR] [--archive-to DIR] [--execute]   (dry-run default)
```

Classification pipeline (first match wins, every file exactly one bucket):

1. **Self-preservation** — the running tool file is always `KEEP-LAB`.
2. **`EVIDENCE-MD`** — all `*.md` → archive to `docs/sprint-archive/`.
3. **`KEEP-LAB-BLOCKER`** — basename appears as `sprint/<name>` text anywhere
   in landed `scripts/` or `tests/` (grep scan, with referencing files listed).
   Never deletable until those references are retargeted — checked *before*
   duplicate detection, so a landed duplicate that is still referenced stays.
4. **`.patch` files** — `DELETE-CANDIDATE` iff a distinctive added line from
   the patch is found verbatim in its target file in-tree ("already applied"
   evidence); otherwise `KEEP-LAB` (unproven — review before deleting).
5. **`LANDED-DUPLICATE`** — counterpart exists (`scripts/<stem>.mjs` /
   `tests/<stem>.test.mjs`, number-prefix stripped, plus curated aliases:
   `87-drainregression → tests/daemon-drain.test.mjs`,
   `111-allowlist.json → scripts/catch-allowlist.json`) **and passes
   `node --check`** (actually executed, cached per file).
6. **`DELETE-CANDIDATE`** — broken relative import (target missing on disk),
   curated superseded map (52-health → live daemon `/health` route;
   34-heartbeat → daemon runStatus + inlined statusV2; 53-wiring →
   `scripts/watchdog-escalation.mjs`; drainproof rigs → landed drain tests),
   or batch generator/verifier one-shots (`*batch*-gen/verify*`).
7. **`KEEP-LAB`** — default: drills, harnesses, UI companions, unlanded tools.

`plan` emits `{delete:[{path,bucket,reason,successor}], archive:[{from,to}],
keep:[...], inventoryHash}` and hard-fails (exit 3) if any blocker would enter
the delete set. `apply` recomputes the sprint fingerprint (sha256 over
sorted `path\0size\0sha256(content)` lines) and **refuses on mismatch**
(stale plan), archives first (copy + hash-verify each file, abort before any
deletion on failure), deletes, then re-inventories and asserts the remaining
set equals the plan's keep set exactly.

## Real-tree inventory (read-only run, this build)

377 files classified: `EVIDENCE-MD 121 · KEEP-LAB 161 · LANDED-DUPLICATE 34 ·
KEEP-LAB-BLOCKER 41 · DELETE-CANDIDATE 20`. The generated plan: **delete 54**
(34 landed-duplicates + 20 delete-candidates), **archive 121** (all `.md` →
`docs/sprint-archive/`), **keep 202**.

Blockers (41) — every sampled reference is a *textual* mention in landed code,
zero functional couplings found in spot-checks: landed test headers
(`// Run: node --test sprint/23-watchdog.test.mjs` in `tests/watchdog.test.mjs`,
`tests/supervisor.test.mjs` → `04-supervisor.test.mjs`, and ~25 similar
test-header lines), provenance comments (`scripts/journal.mjs` →
`06-dashboard.js` mocks note, `scripts/restore.mjs` → dormancy format credit,
`scripts/firstbackup.mjs` → "60-stores deliberately NOT depended on",
`scripts/rehearsal.mjs` → vmhome policy mirror, `scripts/pushready.mjs` →
37-manifest fix text). Full list is in the builder transcript
(`04-supervisor.test.mjs ← tests/supervisor.test.mjs`, `23-watchdog.mjs ←
scripts/watchdog-escalation.mjs + tests/watchdog.test.mjs`, `25-dormancy.mjs ←
scripts/restore.mjs`, `37-manifest.json ← scripts/pushready.mjs`, …). The scan
is deliberately conservative (comments count): retargeting those mentions to
`scripts/…` paths (or dropping the historical line) is the entire unblock
step for nearly all 41 — after which they re-classify as landed-duplicates.

## Temp-tree proof (full copy, plan applied, then verified)

```
REAL inventory: counts above; plan written to tmp only (delete=54 archive=121 keep=202)
TEMP apply --execute: ok=true archived=121 deleted=54 remaining=203
  (temp plan regenerated inside the copy; +1 file vs real plan — a parallel
   builder added a sprint file between the two snapshots, and the fingerprint
   guard is what makes that safe rather than silent)
archived md count: 121 ✓ · blocker kept (04-supervisor.test.mjs present) ✓
duplicate gone (23-watchdog.mjs absent from temp sprint/) ✓
landed suites in temp after deletions: tests 44 · pass 44 · fail 0
  (watchdog + journal + encbundle + daemon-drain)
catchgate check in temp after apply: exit 0 · hits=161 duplicates=0 · PASS
```

Tool tests (`sprint/127-sprintclean.test.mjs`, fixture trees): **4/4 pass** —
bucket classification incl. blocker detection, plan invariant (blocker never
in delete set), apply round-trip (archive hash-equal, deletions exact,
remaining set exact), dry-run default, and stale-plan refusal (touching the
fixture sprint between plan and apply → exit 3, nothing deleted).

## Orchestrator execution sequence (real tree)

```bash
cd apps/winkit
# 1. Retarget blocker mentions in landed code (comments/headers only — grep proof in inventory):
#    sed over scripts/ + tests/ replacing sprint/<old> mentions with scripts/<new>
#    (test header "Run:" lines, provenance comments). Then re-run inventory:
node sprint/127-sprintclean.mjs inventory
# 2. Generate the final plan (blockers should now be ~0):
node sprint/127-sprintclean.mjs plan --out /tmp/sprint-clean-plan.json
# 3. Apply (archives verified first, fingerprint-guarded, dry-run first):
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json            # dry-run review
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json --execute  # archives -> docs/sprint-archive/, then deletes
# 4. Verify landed world unaffected:
npm test -- tests/watchdog.test.mjs tests/journal.test.mjs tests/encbundle.test.mjs tests/daemon-drain.test.mjs
npm run catchgate
# 5. Commit: deletions + docs/sprint-archive/ together.
```

## What remains in `sprint/` permanently (recommendation: nothing)

After the plan above executes, the 202 keep files are: blockers whose mentions
weren't retargeted (expected ≈0 after step 1), KEEP-LAB drills/harnesses/UI
companions/no-test tools (161). The end-state this track has built toward —
and the recommendation — is **delete `sprint/` entirely** once (a) blocker
mentions are retargeted, (b) remaining KEEP-LAB tools graduate (batches as in
93/105/104/118) or are retired with their evidence distilled into the archived
`.md` reports + landed tests, and (c) this cleanup tool itself lands in
`scripts/` (its natural permanent home; the migration is one path-resolution
already supported: `scripts/127-sprintclean.mjs` finds `../sprint` identically).
Until that final commit, `sprint/` is a lab with a born-in-`scripts/` rule for
new permanent tools — and now a tool that proves, per file, why anything left
there is still there.

## Honest limits

- Blocker detection is textual (`sprint/<basename>` substring in landed
  `scripts/`/`tests/`): conservative by design — comment mentions block
  deletion until retargeted (safe direction; sampled blockers were 100%
  comment/header mentions, zero code references).
- Counterpart matching is stem-based + two curated aliases; a renamed landing
  with neither stem nor alias match reads as KEEP-LAB (safe direction).
- Patch-applied detection is marker-based (first distinctive added line found
  in-tree); a patch whose markers were later edited away reads KEEP-LAB.
- The real tree is being written by parallel builders during inventory
  (fingerprint moved between two read-only runs; +1 file): the fingerprint
  guard exists precisely for this — a plan generated now will refuse to apply
  over a changed tree rather than delete the wrong set.
- Real `sprint/` untouched by this build: inventory/plan runs wrote only to
  `/tmp` plan files; all deletions/archives happened in the temp copy, which
  was removed after verification.
