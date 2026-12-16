# DEPENDABOT SPLIT BUILDER-143 — majors arrive as separado, reviewable PRs

**Simulation tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/143-dependabot-split.mjs` (pure Node builtins)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/143-dependabot-split.test.mjs` — **5 pass / 0 fail**
**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/143-dependabot-split.patch` (210 lines: `.github/dependabot.yml` + `sprint/117-dependabot.mjs` generator/checker + its test)
**Real files untouched** (md5s recorded in verification log; all patch work in temp trees, deleted after).

## 1. Design (docs-verified syntax)

Source: GitHub docs configuration-options page, fetched 2026-12-15
(`https://docs.github.com/en/code-security/dependabot/dependabot-version-updates/configuration-options-for-the-dependabot.yml-file`):

- `groups.<name>.update-types` limits a group to semantic levels; supported values **`minor`, `patch`, `major`**
  (short forms — distinct from `allow`/`ignore`'s `version-update:semver-*`).
- Group semantics: *"All updates for dependencies that match a rule are combined in a single pull request.
  If a dependency matches more than one rule, it's included in the first group that it matches.
  Any outdated dependencies that do not match a rule are updated in individual pull requests."*
- Labels default behavior: every PR already gets a `dependencies` label (plus ecosystem label, plus
  SemVer labels when present in the repo); *"Dependabot creates these default labels automatically"* and
  custom `labels:` **replaces** defaults (undefined labels are ignored). → **No `labels:` key in the new
  config** — setting `["dependencies"]` would *remove* the ecosystem/semver labels. Stated plainly so
  nobody "fixes" it later.

New shape (4 entries, all weekly Monday, all `chore`+scope):

| Entry | Group | update-types | Limit |
|---|---|---|---|
| github-actions `/` | `github-actions-minor` | minor, patch | 3 |
| github-actions `/` | `github-actions-major` | major | 2 |
| npm `/apps/winkit` | `winkit-deps` | minor, patch | 5 |
| npm `/apps/winkit` | `winkit-deps-major` | major | 2 |

Rationale (134): the v7 major jump was *provably* safe here, but only because a human read release
notes and temp-proved it. Grouping majors silently with minors (117's `patterns: ["*"]` groups)
defeats exactly that review — pin-guard (121) catches comment drift, not semantic risk. Separate
major groups keep majors alone-or-grouped-by-major-only, at small limits, on the same weekly cadence.

## 2. Simulation evidence (143 tool, quoted)

Old config on the fixture bumps (checkout 7.0.1→8.0.0 major, setup-node 7.2.0→7.3.0 minor,
dotenv 18.0.10→19.0.0 major, express 4.21.2→4.22.0 minor) → **2 PRs**, majors lumped with minors:
`PR1 github-actions: checkout+setup-node`, `PR2 winkit-deps: dotenv+express`.

Split config on the same bumps → **4 PRs**:
`github-actions-major: checkout alone` · `github-actions-minor: setup-node` ·
`winkit-deps-major: dotenv alone` · `winkit-deps: express`.

Tests (5/5) assert: parser captures 4 entries + group update-types; classification table;
major-alone PR membership; old-config regression (major-in-minor-group); per-entry limit deferral
(individual-PR overflow defers, never silently drops).

## 3. Checker gap found + fixed in patch (117)

Pre-patch `sprint/117-dependabot.mjs checkConfig` keys duplicates on `ecosystem@directory`, so the
split shape false-positives: original checker on patched config →
`["duplicate entry: github-actions @ /", "duplicate entry: npm @ /apps/winkit"]` (quoted).
Patch: parser captures per-group `update-types`; duplicate key becomes
`ecosystem@dir#<types-signature>`; overlapping type claims across same-ecosystem entries are a
distinct problem. Patched checker on split config → **PASS, no problems** (quoted in verification).
117's own test updated (limits 3/2/5/2, 4 entries) and passes 4/4 against the patched copy in temp.

## 4. Patch verification (temp trees only)

- `git apply --check` clean from repo root; apply → patched generator `generate` output
  **byte-identical** to patched `.github/dependabot.yml` (one-byte trailing-newline bug caught+fixed en route).
- Patched 117 checker PASS + `yamlSanity` PASS on patched config; patched 117 suite 4/4 in temp layout.
- 101 `validateYaml` generics PASS (via 117's `yamlSanity`); catchgate unaffected (no scanned code files change — sprint/ excluded, yml not scanned).

## 5. Merge instructions

```bash
cd /Users/yaeger/Desktop/winkit
git apply apps/winkit/sprint/143-dependabot-split.patch
node apps/winkit/sprint/117-dependabot.mjs check   # expect PASS on the split config
git add .github/dependabot.yml apps/winkit/sprint/117-dependabot.mjs apps/winkit/sprint/117-dependabot.test.mjs
git commit -m "chore(deps): split dependabot majors into separate PR groups (143)"
```

**Push requirement (plainly):** Dependabot reads `.github/dependabot.yml` from the **default branch** —
the split takes effect only once this commit is pushed to `main`; it does nothing while local/unpushed.
Rollback: revert the commit (single revert restores the 117 two-entry config).

## 6. Limits (honest)

- **Duplicate ecosystem+directory entries are unverified against live GitHub.** The docs-verified
  primitives are group `update-types` + first-match + fall-out-to-individual; whether GitHub accepts
  two `updates:` entries with identical ecosystem+directory (distinguished only by groups/limits)
  is only provable on first push/PR cycle. Fallback if rejected/merged oddly: single entry per
  ecosystem with the minor+patch group only — majors then fall out as individual PRs by documented
  default behavior (limits become shared, still ≤5/10). The simulation engine encodes the *intended*
  semantics either way; the first real Monday cycle is the ground-truth test.
- Simulation mirrors documented semantics for `*` patterns and semver type classification only;
  security updates bypass grouping/limits per docs and are out of scope here.
- 117 checker remains a line parser for this config shape (anchors/flow beyond our shapes unsupported).

## 7. Verification log (this build)

- Docs quoted §1 (fetched page text, groups/labels sections). Simulation transcripts §2 (`simulate` on old vs split config).
- `node --check` OK (143 tool+test, patched 117 copy); `node --test sprint/143-dependabot-split.test.mjs` → **5 pass / 0 fail**; patched 117 suite in temp → **4 pass / 0 fail**.
- Patch: apply-check clean, regen byte-identical, original-checker-fails/patched-checker-passes quoted §3.
- Real files untouched: md5 `.github/dependabot.yml` `a8db93ce…`, `sprint/117-dependabot.mjs` `42ee4517…`,
  `sprint/117-dependabot.test.mjs` `a3ae9c6a…` (recorded post-build; no writes by this build — temp trees deleted).
