# CI GREEN BUILDER-106 — local end-to-end proof of the landed workflow

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/106-cigreen.mjs` (pure Node builtins; imports `VERIFY_STEPS`/`SNIPPET` from `sprint/101-ci.mjs`, never edits 101 files)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/106-cigreen.test.mjs` — **3 pass / 0 fail**
**Workflow:** `/Users/yaeger/Desktop/winkit/.github/workflows/winkit-ci.yml` (94 lines, audited below; unchanged by this build)

## 1. Real run transcript (today's tree, judge-run 2026-12-15)

Two full local simulations were run. **Run 1: RED** (test step exit 1, tail `test failed`).
**Run 2 (minutes later, same tool): GREEN.** Between them, a direct `npm test` also passed
(**904 tests / 903 pass / 0 fail / 1 skipped** — the suite grew from 770 during this session as other
builders landed tests, and the tree was concurrently edited: `daemon.ts`, `live-fixes.test.mjs`,
`package.json` show uncommitted modifications). Run 1's failing test name is not recoverable
(tail-line only, since improved to tail-3-lines); the honest classification is **transient red on a
moving tree**, not a persistent defect — two consecutive full runs (direct + 106) are green.
This is precisely the flake class `sprint/20-testwatch.mjs` exists to baseline; recommend a
watchtower pass before push day.

Run 2 step table (exit | ms | tail):

| Step | Exit | ms | Evidence tail |
|---|---:|---:|---|
| Install dependencies | 0 `skipped-present` | 0 | node_modules present locally — fresh `npm ci` is GitHub-only (see §3) |
| Syntax-check daemon and scripts | 0 | 1,581 | (silent on success, per-file loop) |
| Typecheck | 0 | 985 | `> tsc --noEmit` |
| Lint | 0 | 11,042 | only the known Babel deopt note (760 KB daemon) — purity fix holds |
| Catch gate | 0 | 238 | `PASS no new silent catches` (--max-high 12) |
| Test suite | 0 | 13,556 | 904 tests, 903 pass, 1 skipped (live-Postgres env-skip, expected) |

Parser cross-check: landed YAML → **6 verify steps**, deep-equal to imported `VERIFY_STEPS` (MATCH).
Export simulation: snippet exit 0 — `tracked-export: refs=16 missing=0`, `fresh-out: SKIP`
(no local `out/`; this tool never builds one). Drift (git-log method): last `src/` commit
`86c789d` 2026-12-16T03:17:45Z vs last tracked-export commit `92498a7` 03:17:51Z → **no drift**.

## 2. Workflow audit (`.github/workflows/winkit-ci.yml` as landed)

| Aspect | Finding |
|---|---|
| Action pinning | `actions/checkout@v4`, `actions/setup-node@v4` — **mutable major tags**. Proposal (not applied): pin full SHAs with version comments, e.g. `actions/checkout@<sha> # v4.x.y`. Risk today is supply-chain drift on re-runs, not correctness. |
| Permissions | Top-level `contents: read` only (`:9-10`) — minimal ✓. No `pull_request_target`, no secrets referenced anywhere. |
| Timeouts | Job-level: verify 15m, export-check 10m (`:14`, `:40`) ✓. No per-step timeouts (a hung `npm test` would eat the job budget — acceptable for one job). |
| Concurrency | Group per-ref with `cancel-in-progress: true` (`:6-8`) ✓ — superseded pushes cancel stale runs. |
| Cache | `cache: npm` + `cache-dependency-path: apps/winkit/package-lock.json` (`:24`, `:50`) — repo-relative path correct ✓; key derives from that lockfile hash via setup-node. |
| Node version | `22` both jobs. Local host runs Node 26 — version-drift risk is real but bounded (`engines >=20.9`, loader uses `module.register` which works on both; DEP0205/MODULE_TYPELESS noise differs by version). Consider a matrix `[22, 24]` later; not a blocker. |
| Triggers | Push to `main` + all PRs (`:3-5`). Export job `needs: verify` ✓. |
| Working directory | `defaults.run.working-directory: apps/winkit` both jobs ✓ (cache path above is repo-relative, correctly unaffected). |
| Export job safety | `build-pages.mjs` renames `src/app/api` aside and restores in `finally`; on an ephemeral runner the worst case is a discarded checkout. `out/` is discarded — **not** a publish path (Pages serves the committed export; snippet checks tracked assets + fresh `out/`). Safe ✓. |

## 3. Local-vs-CI differences (stated, not hidden)

- **Install:** locally `node_modules` exists → step recorded `skipped-present`. GitHub does a fresh
  `npm ci --ignore-scripts` (392 packages, seconds-scale, but the only run that proves a clean clone).
  `--force-ci` exists locally for the brave; not run here (tree was concurrently modified by other builders —
  a reinstall mid-flight proves nothing).
- **Suite size moved during the session** (770 → 904 tests): counts in older docs (WHY.md, sprint reports)
  are dated snapshots; the live number is whatever `npm test` says at push time.
- **Postgres:** `TEST_DATABASE_URL` unset locally and in CI as landed → `persistence-live` stays a skip
  (green-with-skip), same as local.
- **First RED (run 1)** is retained in this report deliberately: local CI on a concurrently-edited tree
  can transient-fail; the GitHub run on a committed tree is the arbiter.

## 4. Push-day checklist

1. `git fetch origin` **first** — origin refs can be clone-time stale (94's caveat); rebase/review divergence before pushing.
2. Confirm `git status` shows only intended changes (tree was mid-flight with uncommitted orchestrator edits at audit time).
3. `node sprint/106-cigreen.mjs` → expect GREEN (run twice if a step reds; identify flake vs break via `sprint/20-testwatch.mjs --runs 3`).
4. Push; watch **both** jobs (`verify`, then `export-check`): first-ever fresh `npm ci` happens there.
5. Expect exactly **1 skipped** test (live-Postgres) on both jobs' verify side; anything else skipped/different = investigate.
6. If `export-check` reds on tracked-export refs: tracked export is stale vs `src/` — regenerate via the 61 publish flow, don't hand-edit `_next/`.
7. Consider the SHA-pin proposal (§2) as a follow-up hardening commit, separately from feature pushes.

## 5. Verification log (this build)

- `node --check` OK (tool + test). Parser probe: 6 steps extracted, cross-check MATCH vs `VERIFY_STEPS`.
- `node --test sprint/106-cigreen.test.mjs` → **3 pass / 0 fail**: parser fidelity (count, catchgate/typecheck/test strings, no export-job leakage), fixture RED classification (exit 3 step named with tail evidence), fixture GREEN + `skipped-present` ci semantics.
- Real runs quoted in §1 (RED transient → GREEN; direct `npm test` 904/903/0/1 corroborating). No `out/` created locally (`ls out` absent). No commits/pushes; no writes outside `sprint/106-*`.
