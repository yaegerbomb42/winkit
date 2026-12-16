# MAJOR BUMP BUILDER-134 — decision pack: actions v7 + dotenv v18

**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/134-majorbump.patch` (65 lines, 3 files; lockfile deliberately excluded — see §4)
**Real tree untouched:** md5s identical pre/post this build (workflow `ed49e8c5…`, package.json `e605db57…`,
lockfile `68e02f99…`, 101-ci `6239fc83…`). No real bump applied; orchestrator applies.
**Recommendation up front: BUMP BOTH, in one commit** — actions v4→v7 and dotenv 17→18 are each
low-risk for *this* repo's usage (evidence below), the temp proofs are green, and staying on v4
accumulates exactly the unreviewed-jump risk Dependabot grouping (117) would otherwise create later.

## 1. Release-notes research (quoted URLs/dates)

### actions/checkout v4.4.0 → v7.0.1
Sources: GitHub Releases API per tag (checkout: v5.0.0 2025-08-11, v6.0.0 2025-11-20, v7.0.0 2026-06-18,
v7.0.1 2026-07-20; https://github.com/actions/checkout/releases/tag/vX.Y.Z).

| Breaking item | Verdict | Evidence (our usage) |
|---|---|---|
| v5+: action runtime Node 20→24 ("Update actions checkout to use node 24", v5.0.0); v6-beta notes min runner v2.329.0 for persisted credentials | **NO-IMPACT** (hosted runners) | Plain `uses:` with **no `with:` inputs at all** (workflow `:22,50`); `runs-on: ubuntu-latest` current runner. Action runtime is GitHub-side, not our code. |
| `allow-unsafe-pr-checkout` breaking backports (v5.1/v6.1/v7.0.1 **and already in our v4.4.0 pin**) — checkout refuses unsafe PR checkout under `pull_request_target` by default | **NO-IMPACT** | Our triggers are `push` to main + `pull_request` (`winkit-ci.yml:3-5`), never `pull_request_target`. Even current v4.4.0 carries the backport. |
| fetch-depth/submodules/LFS/clean defaults | **NO-IMPACT** | No `with:` inputs anywhere → defaults unchanged relevance; CI steps don't consume git history (106's drift check is local-only). Release notes surfaced no default changes for these. |
| v7.0.0 dep bumps (@actions/core/tool-cache, uuid removed) | **NO-IMPACT** | Internal to the action; our steps only consume the checked-out tree. |

### actions/setup-node v4.4.0 → v7.2.0
Sources: releases v5.0.0 2025-09-04, v6.0.0 2025-10-14, v7.0.0 2026-07-14, v7.2.0 2026-12-02.

| Breaking item | Verdict | Evidence |
|---|---|---|
| v5 BREAKING: automatic package-manager cache detection (opt-out `package-manager-cache: false`); v6 BREAKING: "Limit automatic caching to npm" | **UNKNOWN-NEEDS-TEST** (first CI run) | We pass explicit `cache: npm` + `cache-dependency-path: apps/winkit/package-lock.json` (`:24,50`) — explicit cache should still honor, but auto-detection interaction is GitHub-side behavior no local proof can settle. Mitigation: watch first post-bump run's cache hit/save lines; fallback input known (`package-manager-cache: false`). |
| v6.1: always-auth handling removed | **NO-IMPACT** | No `registry-url`/auth inputs in our usage. |
| v6.3: `devEngines` preferred over `engines` when `node-version-file: package.json` | **NO-IMPACT** | We set literal `node-version: 22`, not node-version-file. |
| v7.0: ESM migration, dummy `NODE_AUTH_TOKEN` export removed, @actions/cache 5→6.2 (v7.1) | **NO-IMPACT / UNKNOWN** | No `NODE_AUTH_TOKEN` consumption in workflow. Cache backend upgrade: cache restore/save should be transparent — same UNKNOWN-NEEDS-TEST bucket as auto-cache (first run observes). |
| v7.2: manifest fetch fixes, prerelease exclusion for `latest/current` aliases | **NO-IMPACT** | We pin major `22`, not an alias. |
| Node resolution for `22` | **NO-IMPACT expected** | Input semantics unchanged across v4→v7 for a major-version spec. |

### dotenv 17.3.1 → 18.0.10
Sources: npm registry (`npm view dotenv versions/time`: 18.0.0 2026-09-17 → 18.0.10 2026-11-09;
17.4.2 was last 17.x) and CHANGELOG.md upstream (compare v17.4.2...v18.0.0, 2026-09-17).

| v18 item | Verdict | Evidence |
|---|---|---|
| Removed: preloading (`-r dotenv/config` style), `.env.vault` support, tips; injecting message → stderr | **NO-IMPACT** | **dotenv is imported nowhere**: grep over `src/ scripts/ tests/ public/` finds zero imports (only `package.json`/`package-lock.json` mention it). Next loads `.env*` itself; the daemon reads `process.env` only. Nothing consumes dotenv's stdout/log or vault format. |
| Added: CLI (`dotenv run --`), opt-in fast parser `config({fast:true})` | **NO-IMPACT** | Opt-in only; default parser path unchanged (18.0.2/18.0.8 fast-parser edge patches don't touch default). We call neither. |
| `config()` API / path resolution changes | **NO-IMPACT** | No changelog entries altering `config()` signatures or default paths; and no call sites regardless. 18.0.5 fixed a missing TS module declaration (types exist in 18). |
| Alternative considered: **remove dotenv entirely** | viable | Unused dependency. Bump chosen here to keep the patch minimal/single-purpose; removal is a separate cleanup decision (also the lowest-risk option of all — flagged for orchestrator). |

## 2. Temp bump proofs (quoted)

**(a) Workflow → v7.** Live-resolved today via ls-remote (121/128 resolvers): checkout **v7.0.1**
`3d3c42e5aac5ba805825da76410c181273ba90b1`, setup-node **v7.2.0** `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`.
Simulate (comment-drop → 121 fix restore): intermediate FAIL `sha-no-comment`×4 → final checkText PASS;
landed `scripts/check-pins.mjs check` on bumped file **exit 0**; generator-equality **byte-identical**;
106 cross-check **7 steps ok**.

**(b) dotenv@18.** Temp app copy (tar excl. node_modules/.next/out; `node_modules` hardlinked —
29,552 links), hardlinked `dotenv` dir unlinked (temp-only) and replaced with real `dotenv@18.0.10`
tarball contents, `package.json` range `^18.0.10`, `npm install --package-lock-only` (lock dotenv =
18.0.10), then: **typecheck exit 0**; **full `npm test`: 980 tests / 977 pass / 1 fail / 2 skipped** —
the single failure is `tests/update.test.mjs:282 resolveConfig defaults`, a temp-path artifact
(asserts repo path ends `apps/winkit`; passes 12/12 in the real tree, re-verified). No dotenv-attributable
failure (none can exist: no import sites). Control 17.4.2 not redone (proven in 128).

## 3. Decision matrix

| Item | Now / Later / Never | Basis |
|---|---|---|
| checkout v4.4.0→v7.0.1 | **NOW** (with patch) | No breaking item touches our no-inputs usage; gates green; v4 line is EOL-stream (backports only). |
| setup-node v4.4.0→v7.2.0 | **NOW, watch first run** | Usage is literal `node-version: 22` + explicit npm cache; residual unknowns are GitHub-side cache behaviors observable on first CI run (§1). |
| dotenv 17.3.1→^18.0.10 | **NOW** (or remove dep instead) | Unused at runtime; v18 removals cannot affect absent call sites; temp proof green modulo temp-path artifact. Removal is strictly cleaner but separate decision. |

## 4. Patch + exact merge sequence

`134-majorbump.patch` hunks: workflow pins+comments (2 hunks) · 101 generator pin strings (2 hunks,
keeps regen byte-equality) · `package.json` dotenv range (1 hunk). **Lockfile intentionally excluded**:
patch-applied lockfile diffs are brittle (registry metadata churn); regenerate instead:

```bash
cd /Users/yaeger/Desktop/winkit
git apply apps/winkit/sprint/134-majorbump.patch
cd apps/winkit && npm install --package-lock-only --ignore-scripts   # lockfile gains dotenv 18.0.10
node scripts/check-pins.mjs check                                    # PASS expected
node sprint/106-cigreen.mjs                                          # GREEN expected (7 steps incl. pins)
npm test                                                             # full suite in real tree
cd ../.. && git add .github/workflows/winkit-ci.yml apps/winkit/package.json apps/winkit/package-lock.json apps/winkit/sprint/101-ci.mjs
git commit -m "chore(deps): bump actions to v7 + dotenv 18 (134-majorbump)"
# push → watch first winkit-ci run's setup-node cache lines (§1 unknowns) before trusting green
```

**Rollback:** `git apply -R apps/winkit/sprint/134-majorbump.patch && npm ci` (lockfile regenerated back),
or revert the merge commit. Nothing else depends on v7 pins.

## 5. Dependabot-config tweak recommendation (proposal only — NOT in patch)

117 groups all github-actions bumps (`patterns: ["*"]`), so majors arrive bundled with minors.
Recommended safer shape — split majors out so they get deliberate review (this pack is the template):

```yaml
    groups:
      github-actions-minor:
        patterns: ["*"]
        update-types: ["minor", "patch"]
      # majors intentionally ungrouped → individual PRs, merged only after a 128-style drill
```

(Dependabot `update-types` on groups is supported for github-actions since 2024; verify against
current docs at apply time.) Until adopted, expect the weekly group PR to propose v8 majors the
same way it proposed v7 — run `128-bumpdrill --mode real` before merging any of them.

## 6. Verification log (this build)

- Research quoted §1 (GitHub Releases API per tag + upstream CHANGELOG compare + npm registry times).
- Temp proofs §2 (workflow gates all PASS; dotenv18 typecheck + full suite modulo proven temp-path artifact).
- Patch: `git apply --check` clean in fresh tree → apply → landed check-pins PASS → 101 regen
  **byte-identical** to patched workflow. Temp trees deleted; real md5s unchanged (header).
- No real workflow/package.json/lockfile edits; no pushes.
