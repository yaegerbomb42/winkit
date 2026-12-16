# 137 — Deferred blockers resolved: update fixture + journal parity (DEFERRED BUILDER-137)

Resolves the two residual `KEEP-LAB-BLOCKER`s left after 132-retarget so the
127 sprint-deletion plan becomes 100% unblocked for the tools it covers:
`16-update.mjs` (referenced only by two fixture strings in
`tests/update.test.mjs`) and `22-player.js` (parity-test fallback path).
Patch: `sprint/137-deferred.patch` (3 files, mechanically generated, **not
applied**). Temp proof: parity test **runs and passes with `sprint/` absent**,
update tests pass with unchanged tool semantics, catchgate PASS on the
existing allowlist, re-inventory blockers **41 → 2** — and the 2 survivors
are not ours (see Residual blockers).

## Decision 1 — update-test fixture semantics: option (a), test-only

Evidence first (`tests/update.test.mjs:164–191`, `scripts/update.mjs`):

- The `classifyDirty` test passes its prefix **explicitly**
  (`classifyDirty(entries, "apps/winkit/sprint/")`, line 171) and the fixture
  entry `apps/winkit/sprint/16-update.mjs` is just a sample path matching that
  prefix — the prefix is test *input*, not tool default. The generic logic
  (prefix variants incl. the `sprint/` shorthand) is exercised identically by
  any prefix value.
- The *default*-prefix behaviour is covered separately and unchanged by this
  patch: the `getPreflight` fixture test still writes a real `sprint/scratch.md`
  in its fixture repo and asserts it lands in `sprintDirty` while `app.txt`
  blocks (lines 185–189). That test references no sprint *file*, so it never
  contributed a blocker.

Options considered:

- **(a) Retarget fixture paths to the scripts prefix — CHOSEN.** Fixture entry
  → `apps/winkit/scripts/update.mjs`, prefix arg → `"apps/winkit/scripts/"`,
  expected-allowed updated; test renamed to "classifyDirty allows only the
  given prefix". `scripts/update.mjs` is **not touched at all**: its default
  (sprint-prefix) behaviour is preserved byte-for-byte, proven by the
  semantics probe in verification (default still allows the sprint path) and
  by the unchanged `getPreflight` test passing. Smallest correct change:
  the blocker was never the tool's semantics, only sample strings.
- **(b) Dynamic construction (`"spr"+"int"`) — REJECTED.** Obfuscation that
  hides intent, breaks grep-ability for the next reader, and is fragile
  under refactors that touch the literal. The test would still *contain* the
  sprint path semantically while pretending not to — worse than honest
  retargeting.
- **(c) Change the tool's default prefix — REJECTED as unnecessary.** Caller
  audit: zero landed callers of `classifyDirty`/`getPreflight` outside
  `scripts/update.mjs` itself (grep-verified), so a default change would be
  safe today — but it would alter landed update-train semantics (dirty
  `sprint/` trees would stop being allowed during self-update) to fix what
  is purely a test-data naming issue. The 104 design (opt-in
  `--allow-dirty-prefix`, sprint default preserved) already made the
  generalization available without a semantics change; (a) uses it correctly
  by not needing it.

Semantic delta of the shipped patch: **none in `scripts/update.mjs`** (file
untouched). Test coverage delta: `classifyDirty` generic-prefix logic now
exercised with the `scripts/` prefix instead of `sprint/`; default-prefix
coverage retained verbatim via the `getPreflight` fixture test.

## Decision 2 — journal parity fixture: option (a), graduated copy

`tests/journal.test.mjs` parity case resolves the player mirror by candidate
paths, ending in `../sprint/22-player.js`. Options:

- **(a) Graduate the player to `tests/fixtures/22-player.js` — CHOSEN.**
  `tests/` is the fixture's permanent home (it is test data for the landed
  journal suite, not a CLI tool — `scripts/` would be wrong). Resolution order
  becomes `./fixtures/22-player.js` → `../scripts/22-player.js` (future-proof
  if the player ever graduates to a scripts-visible home); the sprint
  candidate is removed. Skip-guard retained (now only trips if the fixture
  itself is deleted).
- **Byte-identity, with one documented deviation:** the fixture copy is
  byte-identical to `sprint/22-player.js` **except two provenance comment
  lines** (5 and 7), retargeted `sprint/22-journal.mjs` →
  `scripts/journal.mjs` and `sprint/22-journal.test.mjs` →
  `tests/journal.test.mjs`. A literally byte-identical copy would itself
  re-block `22-journal.mjs` (its comments contain `sprint/22-journal.mjs`) —
  swapping one blocker for another. Logic bytes are untouched; generator
  asserts the diff is exactly lines 5 and 7, and the parity test (which
  executes the mirror logic in a vm sandbox and deep-compares parses,
  summaries, filters, humanLines) proves semantic identity at runtime.
  Hashes: original `49c0fbb0cecf…`, fixture `6ffe5c28e75b…` ( differ only by
  those two comment lines; `diff -u` in verification shows exactly them).
- **(b) Inline minimal mirror in the test — REJECTED.** The parity test's
  purpose is drift detection against the *actual* player file shipped to
  users; an inline re-implementation would test a copy of a copy and drift
  silently from the real player.

## Patch map (mechanically generated via `git diff` from edited copies)

- `tests/update.test.mjs` — 3 line edits (fixture path ×2 occurrences, prefix
  arg ×1, test name ×1). No other lines touched.
- `tests/journal.test.mjs` — parity candidate list + skip message (2 lines).
- `tests/fixtures/22-player.js` — new file (1,063 lines; sprint original
  minus the two provenance comment retargets).
- No `scripts/` files touched → **no fingerprint exposure** (verified: gate
  PASS on the existing allowlist below); no `package.json` changes.

## Temp verification (fresh tree, patch applied)

```
git apply --check / git apply: exit 0
node --check (update.test, journal.test, fixtures/22-player.js): all exit 0
fixture diff vs sprint original: ONLY lines 5,7 (provenance comments) differ
semantics probe (landed update.mjs untouched):
  default-semantics allowed: apps/winkit/sprint/16-update.mjs blocked: 1
tests (update+journal): tests 29 · pass 29 · fail 0
  ✔ parity: 22-player.js embedded logic matches 22-journal.mjs on all fixtures
  ✔ classifyDirty allows only the given prefix
  ✔ getPreflight on a fixture repo: HEAD recorded, sprint/ allowed, tracked edits blocked
127 inventory in temp (post-patch): KEEP-LAB-BLOCKER = 2
  (124-ceilingfuzz.mjs, 124-regression.mjs — see Residual blockers)
parity WITHOUT sprint player (sprint/22-player.js moved away in temp):
  ✔ parity: 22-player.js embedded logic matches 22-journal.mjs on all fixtures (runs via fixture, not skipped)
catchgate check --max-high 12 (EXISTING allowlist): exit 0 · hits=161 duplicates=0 · PASS
```

## Residual blockers (not this patch's doing — for the next cleanup pass)

Post-patch inventory shows exactly 2 blockers, both from sprint files that
**appeared during this session** (parallel builders):

- `124-ceilingfuzz.mjs` ← referenced by a landed regression test
- `124-regression.mjs` ← referenced by a landed regression test

Neither existed at the 132 map; both are reference-by-landed-test blockers of
exactly the comment/header class 132 cleared (presumably their landed tests
cite them). They clear the same way 132 cleared the other 39 — retarget the
landed references (or graduate the 124 tools) — and the 127 tool will say so
in its next inventory. Everything within this assignment's scope
(`16-update.mjs`, `22-player.js`) is unblocked.

## Merge choreography

From the **repo root** (`/Users/yaeger/Desktop/winkit`; root-relative
`a/apps/winkit/...`, plain `git apply`, no `--directory`):

```bash
git apply --check apps/winkit/sprint/137-deferred.patch
git apply apps/winkit/sprint/137-deferred.patch
cd apps/winkit && node --test tests/update.test.mjs tests/journal.test.mjs
npm run catchgate   # expect PASS on the existing baseline (no allowlist change)
node sprint/127-sprintclean.mjs inventory   # blockers: only the two 124-* deferrals-to-be
# then, when the orchestrator calls deletion:
node sprint/127-sprintclean.mjs plan --out /tmp/sprint-clean-plan.json
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json            # dry-run review
node sprint/127-sprintclean.mjs apply --plan /tmp/sprint-clean-plan.json --execute  # archive + delete
```

## Honest limits

- The fixture-copy deviation (2 comment lines) means "byte-identical" is
  claimed at logic level, proven by the parity test executing identical
  logic — not by hash equality (hashes are quoted above so the delta is
  auditable). If a future editor treats the fixture as editable source, the
  parity test is the drift alarm, same as before graduation.
- Option (a) for update changes which prefix the `classifyDirty` unit test
  exercises (scripts/ instead of sprint/); the sprint-prefix *default* path
  remains covered by the `getPreflight` fixture test, which is untouched.
  A maintainer who wants both prefixes unit-tested can add one
  `classifyDirtyMulti` case — not required to unblock deletion.
- Blockers are textual by design (127 scan): a landed file constructing a
  sprint path dynamically would evade it. Post-deletion, the suites in the
  127 verification (landed tests + catchgate) are the safety net, and the
  deletion itself is one commit that can be reverted whole.
- Real tree untouched by this build: all edits in temp copies; daemon /
  package / allowlist md5s at handoff are in the builder report (allowlist
  and package moved during the session only via parallel orchestrator work,
  tracked in prior handoffs).
