# 139 — Final blockers cleared: sprint deletion unblocked (FINAL BLOCKER BUILDER-139)

The last two `KEEP-LAB-BLOCKER` files standing between the current tree and a
fully unblocked 127 sprint-deletion plan — `124-ceilingfuzz.mjs` and
`124-regression.mjs`, referenced only from `tests/ceiling-regression.test.mjs`
— are retargeted by `sprint/139-finalblockers.patch` (1 file, 5 comment lines,
mechanically generated, **not applied**). Temp deletion rehearsal with the
patch applied: regenerated plan has **blockers = 0**, execution archives 131
evidence docs hash-verified, deletes 91, leaves exactly the 182-file keep set,
and the landed suites + catchgate + typecheck all stay green in the temp tree.

## Blocker map (what referenced the two files, and what changed)

All five references live in the header comment block of
`tests/ceiling-regression.test.mjs` (lines 3, 7, 8, 9, 13) — verified by grep
over `scripts/`, `tests/`, `src/` (only that file matches; no imports, no
subprocess spawns, no path constructions). Classification per site:

| Site | Kind | Retarget |
|---|---|---|
| `ceiling-regression.test.mjs:3` "bug from `sprint/124-ceilingfuzz.mjs`" | COMMENT-ONLY (provenance) | → "the sprint ceiling-fuzz prototype (archived)" |
| `:7` `node sprint/124-regression.mjs` | COMMENT-ONLY (run line) | → `node tests/ceiling-regression.test.mjs` |
| `:8` `node --test sprint/124-regression.mjs` | COMMENT-ONLY (run line) | → `node --test tests/ceiling-regression.test.mjs` |
| `:9` `node sprint/124-regression.mjs --selftest-buggy` | COMMENT-ONLY (run line; the landed test retains the `--selftest-buggy` handler at its line 88, so the retargeted command is truthful) | → `node tests/ceiling-regression.test.mjs --selftest-buggy` |
| `:13` "patch proposal in `sprint/124-ceilingfuzz.md`" | COMMENT-ONLY (evidence pointer) | → `docs/sprint-archive/124-ceilingfuzz.md` (the 127 archive destination) |

`124-regression.mjs`'s own sprint couplings are comment-only too (its header
names the fuzz prototype and the landed destination); it needs no edit to
stop blocking — once the landed test stops naming it, the 127 tool classifies
it by counterpart (see Residual alias gap below). `124-ceilingfuzz.mjs`
references nothing in landed code after this patch and remains `KEEP-LAB`
(an unlanded fuzzer rig, correctly retained).

## Fingerprint safety

Protected ranges were computed from a live scanner run on the real tree
(prev/next-two-non-empty-lines around every allowlisted catch, fpVersion 2):
the touched file has **zero scanner hits** (the gate does not scan `tests/`),
so no edited line is within any catch's fingerprint window — by construction,
not luck. Temp proof confirms it: catchgate PASS on the *existing* allowlist
after the patch (161 hits, duplicates 0, no regeneration, no allowlist change
in this patch).

## Temp deletion rehearsal transcript (full copy, patch applied, plan executed)

```
sprint files before (temp copy): 404 entries
git apply --check + apply 139: exit 0
127 plan regenerated in temp: delete=91 archive=131 keep=182, BLOCKERS-IN-KEEP = 0
127 apply --execute: ok=true archived=131 deleted=91 remaining=182 (plan-exact assert passed)
docs/sprint-archive in temp: 131 files
blocker kept check: sprint/124-ceilingfuzz.mjs still present (KEEP-LAB, correct)
post-delete re-inventory: {"KEEP-LAB":175,"DELETE-CANDIDATE":7} — 0 blockers
landed suites in temp post-deletion (supervisor, journal, daemon-drain,
  context-regression, ceiling-regression, parser-regression, update, watchdog):
  tests 88 · pass 88 · fail 0
catchgate check --max-high 12 (temp, existing allowlist): exit 0 · PASS · hits=161 duplicates=0
typecheck (npm run typecheck, temp): exit 0
```

One honest residual from the rehearsal: **`sprint/124-regression.mjs` survives
the deletion as KEEP-LAB**, because the 127 tool's stem matching cannot see
its landed counterpart (`tests/ceiling-regression.test.mjs` — stem
`regression` ≠ `ceiling-regression`). It is now a plain unlanded-looking
duplicate: the one-line follow-up is adding
`"124-regression.mjs" → "tests/ceiling-regression.test.mjs"` to
`COUNTERPART_ALIASES` in `scripts/`'s copy of the cleaner (or deleting the
sprint file manually alongside the 127 execution, with this note as evidence).
The 7 post-delete `DELETE-CANDIDATE` files are likewise next-cycle cleanup
items the tool itself surfaces on re-inventory — the deletion is
plan-exact by construction, so nothing unexpected was removed or left.

## Merge choreography (orchestrator, in order)

From the **repo root** (`/Users/yaeger/Desktop/winkit`; patch is root-relative
`a/apps/winkit/...`, plain `git apply`, no `--directory`):

```bash
git apply --check apps/winkit/sprint/139-finalblockers.patch
git apply apps/winkit/sprint/139-finalblockers.patch
cd apps/winkit
node --test tests/ceiling-regression.test.mjs        # header-only change; still green
node sprint/127-sprintclean.mjs inventory           # expect KEEP-LAB-BLOCKER = 0
node sprint/127-sprintclean.mjs plan --out /tmp/sprint-clean-plan.json
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json          # dry-run review
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json --execute # archive docs, delete 91-ish
npm run catchgate && npm run typecheck            # expect PASS / exit 0
```

Then commit deletions + `docs/sprint-archive/` together. Optional same-commit
alias fix for the tool: add the `124-regression` counterpart alias above so
the sprint original deletes in the same execution instead of surviving as
KEEP-LAB — either way the plan fingerprint guard makes the execution safe
against drift between plan and apply.

## Remaining sprint population after this deletion (projection)

From the rehearsal's post-delete inventory: **182 files remain**, all
`KEEP-LAB` (175) + `DELETE-CANDIDATE` (7, next-cycle). By category (93/105/127
inventories): drill rigs still referenced by nobody but not yet graduated
(13/17/28 family + 124-ceilingfuzz), UI companions (06-dashboard, 22-player,
70/80/82/92/99/103/114 pages & servers), import-only daemon tools awaiting
CLI-entry decisions (14/43/56/83), no-test tools awaiting smokes
(24/29/44/48/57), sprint meta-tooling (67/85/100-commitstack*,
101-ci/snippet), and the alias-gap duplicate above. The final `sprint/`
removal commit happens when those piles graduate or retire — the 127 tool's
own keep-set is the checklist, regenerated on demand. Until then `sprint/`
holds only lab material with a born-in-`scripts/` rule for anything permanent,
and this patch + the rehearsal above are the proof that the deletion
machinery itself is safe to run for real.
