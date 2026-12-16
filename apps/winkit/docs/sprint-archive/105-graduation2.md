# 105 — Graduation batch 2 (GRADUATION-2 BUILDER-105)

Second graduation batch from the 93 inventory: the remaining GRADUATE-NOW tier
plus the `22-journal` hub chain (blocker cleared cheaply), landed as a
mechanically generated patch (`sprint/105-graduation2.patch`, **not applied** —
orchestrator merges). Catchgate/catchaudit (via 95), supervisor (earlier), and
the drain regression pack (landed as `tests/daemon-drain.test.mjs`) are already
in-tree and excluded. The 93 batch (`scripts/{watchdog,preflight,vm-doctor,
retention,stores}.mjs` + tests, verified live by the orchestrator) is the
template this batch follows exactly.

## Inventory delta (93 snapshot → now)

At the 93 snapshot there were 89 inventoried sprint tools. Since then the
orchestrator landed the 93 batch and Builder-95's catchgate pair, and parallel
builders added a handful of new sprint files (94-pushready was already counted;
97-rehearsal, 99-portal, 100-commitstack3, 101-ci + snippet appeared
mid-session and are tiered below). Current sprint-only population:
**91 non-test `.mjs` + 45 test `.mjs`**, of which already-landed duplicates
(04-supervisor → `scripts/supervisor.mjs`, 23/15/05/51/60 → 93 batch,
87-drainregression → `tests/daemon-drain.test.mjs`, 88/27 → 95) account for 10
tools. After this batch lands, sprint-only drops by a further 16 tools.

## Picks (scoring: tested · stable CLI · portable imports · low sprint coupling · read-only/dry-default · daily-ops value)

| Lands as | From | Test | Coupling found | Adjustment (path/import only) |
|---|---|---|---|---|
| `scripts/service.mjs` | 08-service | — (smoke) | usage/generated-unit strings only | `sprint/08-service.mjs` → `scripts/service.mjs` ×9 |
| `scripts/testwatch.mjs` | 20-testwatch | — (smoke: ran landed watchdog suite through it) | usage only; root detection portable as-is | own-path ×1 |
| `scripts/dormancy.mjs` + test | 25-dormancy | Y (spawn-style) | usage only | own-path ×6; test SCRIPT → `../scripts/dormancy.mjs` |
| `scripts/restore.mjs` + test | 32-restore | Y (spawn-style, round-trips 25) | usage only; format coupling to 25 is data-format, not path | own-path ×5; test SCRIPT + DORMANCY retargets ×2 |
| `scripts/pagesguard.mjs` + test | 37-pagesguard | Y (spawn-style) | usage only | own-path ×3; test TOOL retarget |
| `scripts/wsbackup.mjs` + test | 42-wsbackup | Y (spawn-style) | usage only | own-path ×8; test SCRIPT retarget |
| `scripts/vaultaudit.mjs` + test | 55-vaultaudit | Y (module import) | **zero** sprint refs | import retarget only |
| `scripts/streaminventory.mjs` | 75-streaminventory | — (smoke) | usage comment only; daemon path default `../public` portable | own-path ×1 |
| `scripts/vmhome.mjs` + test | 78-vmhome | Y (spawn-style) | usage only | own-path ×8; test TOOL retarget |
| `scripts/claudeready.mjs` + test | 89-claudeready | Y (module import) | usage + md ref | own-path ×5; import retarget |
| `scripts/pushready.mjs` + test | 94-pushready | Y (spawn-style) | **subprocesses `sprint/37-pagesguard.mjs`** (path.join at line 129) + fix-text | subprocess retarget (1 join + 2 strings) — cheap because 37 lands in this same batch; test TOOL retarget |
| `scripts/journal.mjs` + test | 22-journal | Y (module import) | **hub cleared**: pure library, zero imports, no argv/main — import-safe by construction (4 dependents already import it in sprint) | import retarget in test; parity fixture resolution (below) |
| `scripts/journalaudit.mjs` + test | 36-journalaudit | Y | imports `./22-journal.mjs` | import → `./journal.mjs`; own-path + dep-text strings |
| `scripts/journal-tail.mjs` + test | 47-journal-tail | Y (spawn-style) | imports `./22-journal.mjs` | same retargets |
| `scripts/journalgrep.mjs` + test | 69-journalgrep | Y (spawn-style) | imports `./22-journal.mjs` | same retargets |
| `scripts/journalstats.mjs` + test | 74-journalstats | Y (import + spawn) | imports `./22-journal.mjs` | same retargets (both test wirings) |

Journal parity note: `22-journal.test.mjs`'s parity case reads the browser
player mirror `./22-player.js`. The landed test resolves candidates
`./22-player.js`, `../scripts/22-player.js`, `../sprint/22-player.js` and
**skips explicitly** when absent (the player graduates with the dashboard UI
later). In the temp verification tree (no sprint/) it skipped; in the real
merged tree it finds `../sprint/22-player.js` and runs. One code adjustment
beyond pure renames, documented here rather than hidden.

`package.json`: 15 new script entries in one minimal-context hunk anchored on
the `stores` line (the tail of the scripts object — the interleave-safe spot
from 67's pattern; verified to apply against the current file including
Builder-95's catchgate entry). No entry for `journal.mjs` (library, no CLI).

## Exclusions (exact decoupling steps, counted)

**16-update hub chain — NOT landed** (its own blockers are semantics, not renames):

1. `16-update` dirty-tree allowlist is *logic*, not strings: `underSprint`
   prefix checks (`sprint/` + `apps/winkit/sprint/…` spellings, ~lines
   366–409) plus titles/messages at ~466/480 encode "dirty beyond sprint/ is
   refused". Landing decides what the allowed-dirty prefix means post-sprint
   (scripts/? nothing?) — a safety decision, ~3 logic spots + usage strings.
2. Dependents then retarget imports: 31 (×1), 46 (×1), 38 (×2), 64 (×2),
   65 (×4), 71 (×4), 77 (×2). **77 also subprocesses `sprint/71-grandrestore.mjs`**
   (lines 28/95) — retarget after 71 lands.
3. `58-encbundle` bundle-format discriminator is the literal `"sprint/58"`
   in the `.wkenc` header (line 113 validation) — **must never be renamed**
   or existing bundles break; only usage strings change. This is the
   canonical "touching sprint/58 at runtime" flag: land 58 with the tag frozen.
4. `64`'s test spawns `58-encbundle.mjs` by sibling path; `65`/`71` tests import
   46/16/58 siblings — all retarget mechanically once the chain lands.

**68-storehealth — 3 steps:** (1) subprocess `sprint/60-stores.mjs` → landed
`scripts/stores.mjs` (now cheap ✓), (2) default snapshot path
`sprint/68-health-snapshot.json` → retarget (decide logs/ vs scripts/), (3) its
test spawns `46-corebackup.mjs` (step 0 blocked on the 16-chain above).

**53-watchdog-wiring — 3 steps:** extract `statusV2` from the 34 prototype into
`scripts/heartbeat.mjs` (strip demo server + PATCH_PLAN, keep classifier +
thresholds), retarget its two imports (`./23-watchdog` now `scripts/watchdog`
landed in 93 ✓, `./34-heartbeat` → `./heartbeat`), retarget test import.

**30-errors — wrong home:** pure taxonomy library whose own header targets a
merge over `src/lib/errorInfo.ts`; a `scripts/` copy would be dead code. Lands
(or not) with that src merge, not here.

**Import-only daemon-internal tools** (12-probes, 14-fleet-sim, 19-fuzz,
43-census, 56-contextfuzz, 83-triage): `../public` imports port unchanged, but
they have no CLI entry/smoke — each needs one CLI-smoke decision (step 1 each).
**33/83-regression:** import `./helpers.mjs`, which **does not exist** in
sprint/ — broken today; restore helpers or delete (delete-candidate stands).
**No-test tools** (24-envaudit, 29-gitdoctor, 44-exportcheck, 48-secretcheck,
57-pagesdrill): add a smoke/test first (1 step each). **99-portal:**
subprocesses sprint `60-stores` + `74-journalstats` by path — retarget after
74 lands (this batch) — 2 strings + its test, next batch. **101-ci:**
needs the `.github/workflows` landing decision first.

## Catchgate (new scripts must not add silent catches)

First temp-tree check **failed** as designed: 84 new fingerprints from landed
files (gate scans `scripts/`, where sprint copies were never fingerprinted by
path). Breakdown of the gate-generated allowlist (122 total hits) for new
files includes e.g. `scripts/wsbackup.mjs` ×11, `vmhome` ×8, `dormancy` ×8,
`vaultaudit` ×5, `pagesguard` ×3, `journal` ×1 — the same pre-existing catches
the sprint originals always had, now visible at their permanent paths (the
93-batch tools contribute too: `vm-doctor` ×11, `retention` ×9, `stores` ×9,
`preflight` ×6, `watchdog` ×4 — the gate had simply never been run over them
at `scripts/` paths). Resolution followed the gate's own flow in the temp tree
(`catchgate update --force-new`), and the resulting
`scripts/catch-allowlist.json` (38 → 122 entries) is **included in this patch**
as its own hunk. Post-update check: **PASS** — `hits=122 tiers={"HIGH":12,
"MEDIUM":102,"LOW":8}`, `HIGH` exactly at the `--max-high 12` ceiling, so the
next HIGH catch anyone lands trips the gate (flagged for the orchestrator:
either fix catches or consciously raise the ceiling — not done here).
Example new fingerprints (full list in the patch's allowlist diff):
`df6fbe04… scripts/watchdog.mjs:534 [empty-catch]`, `aa6cbd6c… (wsbackup:125)`.

## Verification transcripts (fresh temp tree, no `sprint/`, symlinked modules)

```
git apply --check / git apply: exit 0 (after regenerating against the
  then-current package.json — Builder-95's catchgate entry landed mid-build
  and the first hunk context was regenerated, then re-verified)
node --check: 29/29 landed tools+tests OK
service --help / launchd-dev plist-to-stdout: exit 0
testwatch --help: exit 0 · ran landed tests/watchdog.test.mjs through itself: exit 0
dormancy scan (temp home) / restore verify missing archive: runs, graceful errors quoted in harness log
pagesguard audit (temp git tree): exit 1 with FAIL rows (no tracked export in fresh tree — expected, quoted)
wsbackup verify empty dest: exit 0 · vaultaudit --help: exit 0
streaminventory on temp daemon copy: exit 0 (table renders; provider/WS rows still "no" until this patch's daemon hunks merge — inventory reads the daemon, unchanged by this patch)
vmhome discover / claudeready --json: exit 0
pushready --help: exit 0
journal import smoke: exports listed (parseJournal et al.)
journalaudit empty runs / journalgrep --stats fixture / journalstats fixture: exit 0, fixture frames counted
journal-tail --file fixture: follows correctly ("— following … from offset 241"; seek-end semantics,
  content replay covered by its landed tests)
landed tests (13 files): tests 91 · pass 90 · fail 0 · skipped 1 (journal parity, fixture absent
  in sprint-less tree — runs in the real merged tree via ../sprint/22-player.js) · duration_ms 2177
catchgate check --max-high 12: pre-update FAIL (84 new) → gate update → PASS (HIGH=12/12 boundary)
npm run journalgrep -- --help / npm run pushready -- --help: exit 0
package.json: all 15 new entries present, JSON valid
```

## Merge instructions

From the **repo root** (`/Users/yaeger/Desktop/winkit`):

```bash
git apply --check apps/winkit/sprint/105-graduation2.patch
git apply apps/winkit/sprint/105-graduation2.patch
cd apps/winkit && node --check scripts/service.mjs scripts/journal.mjs scripts/pushready.mjs
node scripts/catchgate.mjs check --max-high 12
node --test tests/watchdog.test.mjs tests/journal.test.mjs
```

Root-relative paths — no `--directory` needed. If `package.json` moves again
before merge, regenerate only that hunk (five-to-fifteen additive lines at the
scripts-object tail; the rest of the patch is pure file additions).

## Remaining sprint-only population + end-state recommendation

After this batch merges: ~75 non-test sprint tools remain, of which
already-landed duplicates (04, 23, 15, 05, 51, 60, 88, 27, 87-sprint-copy,
52-health prototype) and delete-candidates (batch generators/verifiers,
broken regressions) account for ~25 — leaving roughly **50 genuinely
sprint-only tools**: the 16-update chain (~10), no-test tools (~6), daemon-
internal import-only tools (6), UI companions/servers (~6), drills/harnesses
(~10), and misc one-shots.

Recommendation: **delete `sprint/` entirely once batch 3 lands** (16-chain
after its prefix-semantics decision, 68 after 46, 53 after heartbeat
extraction, import-only tools placed, drills either graduated as
`scripts/*drill*` or retired with their evidence md files), rather than
keeping it as a permanent lab. Rationale: every kept-in-sprint category in
this inventory exists because a batch was deferred, not because the directory
is load-bearing — harnesses (53/63/75) have served their evidentiary purpose
and their permanent forms are the landed regression suites; UI companions
land with their UI. Until that deletion, enforce the 93 rule: new stable
tools are born in `scripts/` (with `tests/` + package entry), and `sprint/`
receives no new permanent tools — only truly one-shot experiments, each born
with a delete/graduate note. A `sprint/` that requires a graduation inventory
every batch is a liability; a deleted `sprint/` with everything permanent in
`scripts/` + `tests/` is the end-state this track has been building toward.

The real tree was not modified by this build (all edits in temp trees; the
patch is additive copies — sprint originals remain until the orchestrator's
follow-up deletion, per the 93 pattern). Concurrent edits by other builders
to `package.json`/daemon during the session were tracked and the patch
regenerated/re-verified against current bytes (see Verification).
