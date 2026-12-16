# PIN GUARD BUILDER-121 — enforce SHA pins + version comments in CI forever

**Checker:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/121-pinguard.mjs` (pure Node builtins, resolvers injectable)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/121-pinguard.test.mjs` — **7 pass / 0 fail**
**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/121-pinguard.patch` (337 lines; workflow header + generator header + graduated `scripts/check-pins.mjs` + optional CI step)
**Real files untouched:** md5 of `.github/workflows/winkit-ci.yml` and `sprint/101-ci.mjs` identical before/after this build; no `scripts/check-pins.mjs` exists in the real tree yet.

## 1. Design

`check` — line scanner over `uses:` entries (101-style, limits documented in code: no YAML anchors/flow
evaluation; `uses:` inside block scalars could false-positive — none exist here; `docker://` → WARN).
FAIL kinds: `tag-only` (mutable `@vN`/branch), `sha-no-comment`, `short-sha` (7–39 hex),
`bad-version-comment` (not `vX.Y.Z`-shaped), `malformed`. Missing policy header in the first 40 lines
is **WARN only** (bootstrap tolerance). Today's landed workflow: **PASS + header WARN**, exactly as expected pre-patch.

`fix` — rewrites only `uses:` lines, never in place (`--out` ≠ `--file` asserted, exit 2 otherwise):
- SHA-pinned without valid comment → resolve via `git ls-remote … refs/tags/v*` (SHA→tags, semver-max pick).
- Tag-only → resolve via GitHub API `commits/<tag>` (10s timeout) → full SHA; comment = the tag if
  `vX.Y.Z`, else SHA→tags lookup. **Never guesses:** resolver null → line untouched + listed unresolved (exit 1);
  network failure → exit 2, nothing written, manual commands printed (exact curl/git commands per ref).
- Resolvers are injected (`fixYaml(text, {resolveTagToSha, resolveShaToTags})`), so tests are hermetic;
  CLI defaults wire the real fetch/ls-remote implementations.

## 2. Patch hunks (one file, three independently droppable groups)

| Group | Hunks | Content |
|---|---|---|
| (a) workflow header | workflow hunk 1 | 3-line SHA-pin policy comment after `name:` — explains pin + comment convention + "Dependabot bumps update the SHA; keep the version comment in sync in the same diff" |
| (b) generator header | 101 hunk 2 | identical 3 lines emitted by `buildWorkflow()` so regeneration preserves the header (115 lesson) |
| (c) OPTIONAL CI step | workflow hunk 2 + 101 hunk 1 (`VERIFY_STEPS` entry) + 101 test count 6→7 + new `scripts/check-pins.mjs` | adds `Action pins (SHA + version comment)` step (`node scripts/check-pins.mjs check`) between Catch gate and Test suite. Drop all of (c) together or keep all of it — its parts are mutually dependent. |

**Graduation justification for `scripts/check-pins.mjs`:** the CI step must call a *committed* checker,
not a sprint lab file (sprint/ is not a delivery path). The checker is tiny, stable, dependency-free —
the same graduation pattern as `scripts/catchgate.mjs`. The landed copy is the sprint original plus a
one-line provenance header; its default workflow discovery walks up from the script location, so it
finds `.github/workflows/winkit-ci.yml` from either `sprint/` or `scripts/`. Its code was also scrubbed
of the one catchaudit-shaped `.catch(() => null)` so the catchgate budget (HIGH=12 at cap) is untouched.

**Temp-tree verification (quoted):** `git apply --check` clean → apply → landed `check-pins check` **PASS with no header WARN**;
`101 generate` output **byte-identical** to the patched workflow; patched 101 suite **6 pass / 0 fail**;
106 parser on patched workflow = 7 steps, `crossCheckSteps` vs patched `VERIFY_STEPS` → `{ok:true}`.

## 3. Real-data proof

- Checker vs today's landed workflow: **PASS** (4/4 pinned+commented) + header WARN (expected — patch not yet applied).
- Resolver cross-check (live network): `GET repos/actions/checkout/commits/v4.4.0` → sha
  `11d5960a326750d5838078e36cf38b85af677262` — **matches the landed pin exactly**.
- Dependabot-drift simulation (labeled): stripped all `# v4.4.0` comments from a temp copy → check FAIL
  `sha-no-comment` ×4 → **real CLI fix** (live fetch + ls-remote) restored all 4 comments → fixed file
  **byte-identical** to the pinned original, check PASS. (Hermetic stub equivalents are in the test suite.)
- Tests: 7/7 — pinned PASS, tag-only/short-sha/no-comment/bad-comment FAILs, header WARN-only,
  stubbed fix success (comment restore + tag pinning), stubbed failure leaves bytes untouched,
  network-error path, in-place-refusal exit 2.

## 4. Merge instructions (atomic, per the 115 lesson)

```bash
cd /Users/yaeger/Desktop/winkit
git apply apps/winkit/sprint/121-pinguard.patch   # workflow + generator + test + scripts/check-pins.mjs together
node apps/winkit/scripts/check-pins.mjs check     # expect PASS, no WARN
node apps/winkit/sprint/106-cigreen.mjs           # expect GREEN incl. new Action pins step (7 steps)
```

Do **not** land (a) without (b) (regeneration would drop the header) or (c)'s workflow step without its
`VERIFY_STEPS`/test counterparts (106 cross-check would go RED). **Rollback:** `git apply -R` the same patch.

## 5. Limits (honest)

- Line-based parser: `uses:` inside block scalars, anchors, or flow maps can false-positive/negative;
  none exist in this repo's workflow (and the checker would fail loudly, not silently pass a tag).
- ls-remote tag→SHA mapping races tag moves: a moved tag resolves to whatever it points at *now*;
  the written SHA+comment pair is still internally consistent and CI-verifiable thereafter.
- Fix picks semver-max among tags pointing at a SHA; ambiguous/no-tag commits stay unresolved by design.
- Dependabot may still drop comments in its PRs — the guard's job is to make CI red until a human
  runs `fix` (or re-adds the comment) in the bump PR.
