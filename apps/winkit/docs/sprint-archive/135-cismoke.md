# CI smoke job — design, patch & verification (BUILDER-135)

**Deliverable is a patch, not in-place edits:**
`apps/winkit/sprint/135-cismoke.patch` (20 files, +7,617 lines, mechanically
generated via `git diff` from a temp tree; the real
`.github/workflows/winkit-ci.yml` and `sprint/101-ci.mjs` were **never edited** —
md5 before/after identical: workflow `ed49e8c58ecb8d13d3c7ac25483e263b`,
generator `6239fc834fc151f7cd35ec7dbcb0cba3`). Merge from repo root
(`/Users/yaeger/Desktop/winkit`):

```sh
git apply apps/winkit/sprint/135-cismoke.patch
```

## Design decisions (evidence-based)

- **Separate `ui-smoke` job, not a verify step.** Verify is the critical path
  (typecheck/lint/test gate every merge); a browser-driven suite has different
  failure modes (Chrome availability, timing) and must not slow or block it.
  The job is independent (no `needs:`), runs in parallel, `timeout-minutes: 10`,
  and inherits the workflow's existing push/PR triggers. It needs **no
  `npm ci`**: the harness imports only Node builtins (verified — its only
  imports are `node:*`), so the job is checkout + setup-node (pinned SHAs,
  copied verbatim from the existing jobs) + probe + run. That also keeps the
  npm cache irrelevant here.
- **Chrome availability guard (exact):** a probe step runs the harness's own
  `findChromeBinary()` (imported from the landed `scripts/ui/uismoke.mjs`),
  logs the binary + `--version`, or logs `SKIP-BROWSER probes: …`. The smoke
  step then runs regardless: with Chrome it drives CDP assertions; without, the
  harness falls back to fetch-level assertions and labels rows `SKIP-BROWSER`.
  **A missing Chrome can therefore never flake-red the job** — assertions still
  run at fetch level and must pass. GitHub `ubuntu-latest` runners do ship
  Google Chrome (standard runner image), so CDP level is expected in CI, but
  this is **unverified until the first push** — the probe step's log is the proof.
- **Landing decision (b) — land the servers, path-only retargets.** Evidence that
  made (b) viable: the subprocess dependencies are *already landed* —
  `scripts/stores.mjs` (sprint 60), `scripts/journalstats.mjs` (74),
  `scripts/journal.mjs` (22) exist at the same line counts and differ from the
  sprint originals only by path strings (verified by diff). The four servers
  (99/80/92/103) resolve everything HERE-relative (statics, subprocess scripts,
  sibling imports), so landing them + their pages/view-modules into
  `apps/winkit/scripts/ui/` under landed names (`portal.mjs`, `reportserver.mjs`,
  `journalserver.mjs`, `journaltail-server.mjs`, `journaltail.mjs`,
  `reportview.mjs`, `statsview.mjs`, `uismoke.mjs`, pages `portal/journal/report/tail`
  `.html/.js`, `03-design.css` kept) required **only string retargets**:
  subprocess paths `60-stores.mjs`→`../stores.mjs`, `74-journalstats.mjs`→
  `../journalstats.mjs`, imports `./22-journal.mjs`→`../journal.mjs`,
  `./103-journaltail.mjs`→`./journaltail.mjs`, view-module/page filenames.
  40 asserted substitutions, zero logic changes (landed-vs-sprint diffs are
  exactly those strings). This respects the graduation inventories' direction
  (93: 99 = GRADUATE-AFTER-FIX "retarget after those land" — they have;
  105: 99-portal next batch after 74) while noting 80/92/82 were tiered
  KEEP-IN-SPRINT as lab rigs — this patch deliberately promotes them because
  the CI smoke job cannot run from uncommitted sprint files; reviewers should
  weigh that tier tension explicitly.
- **Atomicity (121 rule):** the workflow job and the generator
  (`sprint/101-ci.mjs` `buildWorkflow` + `validateYaml` ui-smoke checks) are in
  the *same* patch. Post-patch equality was proven in the temp tree:
  regenerating from the patched generator reproduces the patched workflow
  byte-for-byte, and pre-patch they already matched (md5-verified).

## Patch contents

- `.github/workflows/winkit-ci.yml` **+17**: `ui-smoke` job (checkout/setup-node
  pinned identically, Chrome probe step, `node scripts/ui/uismoke.mjs --no-real-row`).
- `apps/winkit/sprint/101-ci.mjs` **+19**: the identical job in `buildWorkflow()`
  plus `validateYaml` presence checks for `ui-smoke:` and its run line.
- `apps/winkit/package.json` **+1**: `"smoke:ui": "node scripts/ui/uismoke.mjs --no-real-row"`.
- `apps/winkit/scripts/ui/` (17 new files, ~7,580 lines): the four servers,
  tailer core, view modules, page assets, design tokens, and the smoke harness —
  landed copies retargeted as above. No `sprint/` files are edited by the patch.
  (The harness keeps its fixture-only default in CI via `--no-real-row`; its
  optional real-readonly row is never taken in CI.)

## Temp-tree verification (fresh tree, patch applied, no sprint servers used)

- **Generator equality:** patched generator → workflow diff vs patched workflow file = identical.
- **101 suite (temp): 6/6 pass** (generator needles still satisfied; YAML sanity incl. new ui-smoke checks).
- **106 cross-check parser on patched workflow:** verify-job parse = **7 steps**,
  `crossCheckSteps` vs `VERIFY_STEPS` = **ok, 0 mismatches**; `ui-smoke:` job present.
  *Updated expectation:* verify steps remain **7** (the separate job is outside the
  verify parse by construction). Pre-existing note: `106-cigreen.test.mjs` hardcodes
  `parsed.length === 6` while the workflow/generator have had 7 steps since the
  pins step landed — that test was already red before this patch (verified on the
  pristine tree: 7 ≠ 6) and is unchanged by it; fixing the stale expectation is a
  separate one-line follow-up for its owner, deliberately not bundled here.
- **No-sprint smoke proof:** with `apps/winkit/sprint/` temporarily moved away, the
  landed harness (`scripts/ui/uismoke.mjs --no-real-row`) booted all four landed
  servers from `scripts/ui/` alone and passed **25/25 assertions at CDP level**
  (local Chrome), exit 0.
- **Catchgate scan (temp):** `check --max-high 12` exits 1 with **33 new MEDIUM
  fingerprints** in the landed ui files (0 HIGH delta; `highGateFail:false`).
  Per instructions the allowlist was **not** updated — the delta below is for the
  Review lane to land in the same change (`catchgate update`), otherwise the
  verify job's catchgate step goes red on merge:

  `scripts/ui/journalserver.mjs` ×1 — bbe1ee26…:125 empty-catch ·
  `journaltail-server.mjs` ×4 — 0484f863…:103, d8601843…:141, 3ceb98e9…:313 noop, dec4095e…:314 ·
  `journaltail.mjs` ×6 — 28dcb90b…:62, d8fb779f…:113, c26b25f4…:151, 6d4c47bd…:208, e82c2e3d…:265, 0d93d355…:303 ·
  `portal.mjs` ×10 — 7464be97…:164, ee7aa6a3…:186, 765cba3a…:277, 172a3a72…:319, e2286784…:354,
  c173b65f…:394, 4b980217…:426, c4e967b9…:441, 8b615ff9…:703 noop, 089ed6b8…:704 ·
  `uismoke.mjs` ×12 — ccab87e2…:58, ab0a12e6…:155 noop, cc03a6bc…:156, 104eb891…:172,
  89a7df0e…:173 noop, 11b4e733…:274, 436c7df7…:297, 78e9fabd…:301, c8cf2606…:604,
  bc54ce86…:607, fa9e649a…:609, d7d6dd4c…:614 noop.
  (These are the sprint originals' pre-existing catches at their permanent paths —
  the same pattern the 105 batch resolved by including the allowlist update;
  here it is deliberately left to the Review lane.) Full fingerprints are in the
  gate's `--json` output (regenerable: `node scripts/catchgate.mjs check --json`).
  Note the temp tree contains only a subset of `scripts/`, so its stale-entry
  warnings are a temp-tree artifact, not patch content.

## Merge instructions

1. `git apply apps/winkit/sprint/135-cismoke.patch` from repo root.
2. Same PR: run `node scripts/catchgate.mjs update --allowlist scripts/catch-allowlist.json --force-new`
   (from `apps/winkit`) and include the resulting allowlist delta — or consciously
   fix the catches. Do not raise `--max-high` silently (105 flagged HIGH already
   at the 12 ceiling in the full tree; this delta adds 0 HIGH, 33 MEDIUM).
3. Optionally fix the stale `106-cigreen.test.mjs` expectation (6 → 7) in the same PR.
4. First push: confirm the Browser probe step logs a Chrome version; if it logs
   `SKIP-BROWSER`, the job still passes at fetch level but CDP coverage is absent —
   treat that as a follow-up, not a revert trigger.

## Limits

- CI Chrome availability is asserted only by the probe step at runtime; until the
  first push to a real runner it is **unverified** (by design the job degrades to
  fetch-level PASS instead of flaking red). `xvfb` is not needed: Chrome runs
  `--headless=new` with `--no-sandbox` in the harness.
- Landed copies duplicate the sprint originals (the established graduation pattern —
  e.g. `scripts/journalstats.mjs` vs `sprint/74-…`): post-merge, `scripts/ui/` is
  canonical for servers/pages and the sprint copies are the lab originals; edits
  must land in `scripts/ui/` or the copies will drift.
- The smoke job runs fixtures only (`--no-real-row`); it proves servers render and
  APIs stay consistent, not production-home data (by design — CI has no real home).
- Real workflow/generator files were md5-verified untouched by this builder
  (workflow `ed49e8c5…`, generator `6239fc83…` before and after).
