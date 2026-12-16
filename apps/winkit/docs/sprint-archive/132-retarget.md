# 132 — Blocker retarget: eliminating sprint/ references from landed code (BLOCKER RETARGET BUILDER-132)

Retargets every textual `sprint/<file>` reference in landed code
(`scripts/`, `tests/`, `src/`) to its permanent equivalent, so the 127
sprint-cleanup plan's blocker gate clears — mechanically generated patch
(`sprint/132-retarget.patch`, **not applied**; orchestrator merges), verified
in a temp tree: blockers **41 → 2** (the two documented deferrals below),
catchgate **PASS with the existing allowlist** (zero fingerprint drift),
landed suites **46/46**.

## Retarget map (41 blockers → outcomes)

55 reference sites were found by re-running the 127 inventory on the current
tree (41 `KEEP-LAB-BLOCKER` files) and grepping landed code for
`sprint/<basename>` per blocker. Classification (task taxonomy — usage strings
count as comment-class):

- **COMMENT/usage (51 sites)** — test-header run lines, provenance comments,
  usage/help text, docstrings. Retargeted in place.
- **STRING-ONLY (1 site)** — `scripts/pushready.mjs:215` fix-text naming
  `sprint/37-manifest.json` → "the pagesguard manifest" (the manifest is a
  generated artifact; `pagesguard` itself has no sprint path default).
- **STRING-SEMANTIC-DEFERRED (2 sites)** — `tests/update.test.mjs:165,172`:
  porcelain *fixture data* (`apps/winkit/sprint/16-update.mjs` as a dirty-tree
  entry + expected-allowed assertion). These strings are the test's subject —
  they exercise `classifyDirty`'s sprint-prefix default. Retargeting them to
  `scripts/update.mjs` would change what the test proves (and the landed
  tool's default allowlist is intentionally sprint-compatible). **Deferred**
  pending a deliberate decision: either keep the fixture (blocker
  `16-update.mjs` remains, documented) or re-point the fixture at the scripts
  prefix *and* add a sprint-prefix case alongside.
- **FUNCTIONAL-DEFERRED (1 site)** — `tests/journal.test.mjs:272` parity
  fallback candidate `../sprint/22-player.js`: a real resolution path. Removing
  it would silently drop parity coverage in trees where the player still only
  exists in sprint/. **Deferred** until `22-player.js` graduates (dashboard
  UI surface); until then `22-player.js` remains the second residual blocker.

Per-blocker outcomes (41): **39 cleared** by retargeting (landed tools →
`scripts/<name>.mjs`, landed tests → `tests/<name>.test.mjs`, evidence docs →
`docs/sprint-archive/…` wording where referenced, sprint-only prototypes →
neutral "…prototype (archived)" wording without paths); **2 deferred**
(`16-update.mjs` fixture semantics, `22-player.js` functional fallback).
One functional edit beyond strings, deliberately included:
`scripts/catchgate.mjs` loses its `../sprint/27-catchaudit.mjs` scanner
fallback candidate (line 26) and its header comment is updated — the landed
gate always resolves its sibling `scripts/catchaudit.mjs` first (line 25), so
the fallback only served running the *sprint copy* of the gate, which is
itself a delete-candidate. That unblocks `27-catchaudit.mjs` fully.

No `src/` file references any blocker basename (scan covered `src/`; zero hits).

## Fingerprint safety (catchgate fpVersion 2)

Before generating, protected ranges were computed from the live scanner on the
real tree: for every allowlisted hit in a touched file, the range spanning
prev-2 … next-2 non-empty lines around the catch (the exact fpVersion-2
context window). **Zero of the 52 edited lines fell inside a protected range**
(edited lines are headers/comments/usage strings far from catch sites), and
no regeneration was needed: the temp-tree gate check below passes against the
*existing* `scripts/catch-allowlist.json`. Had any site been protected, it
would have been deferred and listed — none were.

## Patch summary (34 files, mechanical `git diff` from edited copies)

- `scripts/` (10 files): journal.mjs, journalstats.mjs, catchaudit.mjs,
  catchgate.mjs, check-pins.mjs, firstbackup.mjs, pushready.mjs, rehearsal.mjs,
  restore.mjs, watchdog-escalation.mjs — comment/usage/provenance retargets
  plus the one catchgate fallback removal.
- `tests/` (24 files): header/run-line retargets to landed `tests/…` paths and
  landed `scripts/…` tool paths.
- Zero logic changes except the catchgate fallback-candidate removal; zero
  behaviour changes in tests (their assertions/fixtures untouched except the
  two deferred fixture lines, which are deliberately *not* edited).

## Temp transcripts (fresh tree, patch applied, no `sprint/` deletions)

```
git apply --check / git apply: exit 0
node --check touched files: 34/34 OK
127 inventory in temp (sprint/ present, post-patch):
  POST_PATCH_BLOCKERS 2: 16-update.mjs <- tests/update.test.mjs (deferred fixture)
                         22-player.js  <- tests/journal.test.mjs (deferred functional)
catchgate check --max-high 12 (EXISTING allowlist): exit 0 · hits=161 duplicates=0 · PASS
landed suites (watchdog+journal+daemon-drain+update): tests 46 · pass 46 · fail 0
```

## Merge choreography

From the **repo root** (`/Users/yaeger/Desktop/winkit`; patch is root-relative
`a/apps/winkit/...`, plain `git apply`, no `--directory` needed):

```bash
git apply --check apps/winkit/sprint/132-retarget.patch
git apply apps/winkit/sprint/132-retarget.patch
cd apps/winkit && npm run catchgate   # expect PASS, unchanged baseline (hits=161)
node sprint/127-sprintclean.mjs inventory   # expect KEEP-LAB-BLOCKER = 2 (the deferred pair)
# then per 127 md: regenerate plan, dry-run review, apply --execute when ready
node sprint/127-sprintclean.mjs plan --out /tmp/sprint-clean-plan.json
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json            # dry-run
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json --execute  # archive + delete
```

Residual blockers after 132 (both deliberate, both documented above):
`16-update.mjs` (clear by deciding the fixture's future in the same commit
that retargets its two fixture lines to the scripts prefix *and* adds a
sprint-prefix case back, or by accepting the permanent fixture reference) and
`22-player.js` (clear when the player graduates with the dashboard UI).
Neither blocks the 127 deletion plan for the other 39 files: the plan's
delete set simply excludes blockers, so 132 + 127-apply can proceed in this
order today.

## Honest limits

- Reference detection is textual (`sprint/<basename>` substring): a landed
  file could reference a sprint file via a constructed path
  (`path.join(dir, "sprint", name)`) without tripping the scan. The 127
  spot-checks + this map found none in sampled files, but the scan is a grep,
  not a proof. The fingerprint guard in 127's `apply` (tree-hash mismatch
  refusal) remains the backstop.
- Classification of block-comment lines used a simple `/* */` tracker;
  template-literal usage strings were classified by task taxonomy (usage ⇒
  comment-class) rather than by parsing.
- Real tree untouched by this build: every edit happened in temp copies;
  `scripts/catch-allowlist.json`, `public/winkit.mjs`, and `package.json`
  md5s at handoff are in the builder report (daemon/package drift during the
  session is concurrent-builder work, tracked in prior handoffs).
