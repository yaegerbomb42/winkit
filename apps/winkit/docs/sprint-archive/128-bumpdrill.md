# BUMP DRILL BUILDER-128 — simulate a Dependabot PR locally, gate it, then decide

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/128-bumpdrill.mjs` (pure Node builtins; reuses 121 fix logic by import, landed `scripts/check-pins.mjs` as subprocess gate)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/128-bumpdrill.test.mjs` — **4 pass / 0 fail** (hermetic stubs)
**Real drill:** `--mode real` → **BUMP-SAFE** (11.4s, temp cleaned). Real trees untouched: workflow still pins
`checkout@11d5960a… # v4.4.0` / `setup-node@49933ea5… # v4.4.0`, `package.json` dotenv still `17.3.1`.

## 1. What the drill simulates (and what it cannot)

For **github-actions**: take today's pinned workflow, apply a Dependabot-shaped bump (new SHA written,
version comment dropped — the known 117 friction), restore the comment with **121's own `fixYaml`**
(imported, resolver-injected — never hand-edited), then gate the result:
landed `check-pins check` on the bumped file, 101-generator regeneration byte-equality
(generator temp copy bumped identically), and 106's parser cross-check (7 verify steps).
For **npm**: in a temp copy of `apps/winkit` (hardlinked `node_modules`: 29,552 links, 0 copies in the
real run), bump one leaf direct dep (fewest non-root dependents in the lockfile, framework/tooling
excluded — `dotenv` today, the unique root-only dependent) to the highest same-major registry version,
`npm install --package-lock-only`, then typecheck + test subset (`tool-risk`, `context-stores`).

**Fidelity limits (the 117 friction stands):** this drills *our gates* against bump-shaped diffs.
It cannot test GitHub's PR creation, Dependabot's grouping decisions, or whether its rewrite preserves
comments on any given bump — that behavior is only observable on a real PR. A BUMP-SAFE verdict means
"our machinery (pin-guard, generator, CI steps, typecheck, subset) survives this bump shape", nothing more.

## 2. Real-mode transcript (quoted, judge-run 2026-12-15)

```
BUMP DRILL (real) — BUMP-SAFE  11432ms
  action actions/checkout:    v4.4.0 -> v7.0.1  sha=3d3c42e5… commentUpdated=true  [REAL]
  action actions/setup-node:  v4.4.0 -> v7.2.0  sha=8fccf151… commentUpdated=true  [REAL]
  npm: dotenv ^17.3.1 -> 17.4.2 result=pass
       install+typecheck(0)+subset[tool-risk,context-stores](exit 0) all green (3.9s)
  gates: pinguard=true · intermediateCaught=true · generatorEq=true
         ciSteps=true (7) · typecheck=pass · testsSubset=pass
  cleanup: temp gone=true
```

Two findings worth the operator's attention:
- **Newer action majors exist today** (checkout v7.0.1, setup-node v7.2.0 were resolved live via
  ls-remote). The drill grouped them exactly as the 117 config would (one `github-actions` group).
  Our gates pass on the major-jump shape, but major action bumps can change runner behavior beyond
  what pin-guard/generator checks see — the real PR still deserves a human read of the release notes.
- First real attempt returned BUMP-BREAKS on an npm registry cache ENOENT (`npm view` transient) after
  the leaf-picker chose `@types/react-dom`; picker now excludes `@types/*` + drizzle-orm and prefers
  dotenv/lucide-react, and selects highest same-major (dotenv 17.4.2, not latest-major 18.x). Verdict
  logic treats `unavailable` as not-safe — correctly loud, never silently green.

Stub-mode quoted run: both actions `v4.4.0 -> v4.4.1 [SYNTHETIC sha]`, npm stub pass → **BUMP-SAFE (84ms)**,
intermediate `sha-no-comment` failures caught on all 4 lines before fix restored them.

## 3. Operator runbook for a real Dependabot PR

1. Let the PR land in the repo (do not merge from GitHub UI yet).
2. Check out the PR branch locally; run `node sprint/128-bumpdrill.mjs drill --mode real` — or, if the PR
   is merged-updated, simply `node sprint/128-bumpdrill.mjs drill --mode stub` after `git fetch` to sanity-check gates.
3. Run `node sprint/106-cigreen.mjs` on the PR tree (the full local CI simulation incl. check-pins step).
4. If Dependabot dropped `# vX.Y.Z` comments: `node sprint/121-pinguard.mjs fix --file .github/workflows/winkit-ci.yml --out <tmp>` then diff/copy back — never hand-type a SHA.
5. If the generator template also needs the bump (`101-ci.mjs` pinned strings): bump there too and
   regenerate (`node sprint/101-ci.mjs generate`) — 106's byte-equality/generator checks will catch a missed side.
6. Merge only when 128 says BUMP-SAFE **and** `winkit-ci` is green on the PR.

## 4. Verification log (this build)

- Incremental: stub drill first (caught two real bugs: synthetic SHA length 64→40-hex; macOS `/var`→`/private/var`
  symlink defeating 101's `isMain` guard in temp generator copies — spawn via `realpathSync` fixes it).
- `node --test sprint/128-bumpdrill.test.mjs` → **4 pass / 0 fail**: bump applies SHA+comment via 121 logic with
  intermediate comment-drop FAILing pin-guard (121 regression), generator byte-equality, stub verdict
  logic both ways, unknown-target/short-SHA refusals + CLI exit 2.
- Real mode quoted in §2 (first attempt BUMP-BREAKS on npm-view cache ENOENT + `@types` leafpick — both fixed,
  re-run BUMP-SAFE). Temp trees cleaned+verified gone; real workflow/package.json/lockfile untouched by this build.
