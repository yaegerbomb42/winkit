# PAGES DRILL BUILDER-57 — real `build-pages.mjs` deployment path, guarded

## Verdict: **BUILD-PAGES-PASS**

The real deployment path works in the real tree, and sprint/44's temp-copy
`/_global-error` prerender failure (`useContext` of null) is confirmed a
**temp-copy artifact**: with `src/app/api` renamed aside by
`scripts/build-pages.mjs` itself, the same Next 16.4.6 build compiled,
type-checked, and **prerendered 3/3 pages** (`/`, `/_not-found`, plus the
internal global-error page) in 4,749 ms total. Sprint/49's P1 custom
`global-error.tsx` patch is therefore **not needed** (not applied, keep as
record only). One run, authorized for this assignment;
`sprint/57-pagesdrill.mjs` is the repeatable guarded runner, full child log
at `sprint/57-pagesdrill.log` (31 lines).

Wrapper: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/57-pagesdrill.mjs`
(251 lines, pure Node builtins; sprint/37 ref/hash logic inlined — 37 has no
exports and runs its CLI on import, documented in code).

## Preflight (all asserted before anything was touched)

| Check | Result |
|---|---|
| `src/app/api` present, route files counted | present — **56 `route.ts`, 64 total files** |
| `.api-pages-backup` absent | absent |
| Tracked export hashes (in memory) | **24 files** hashed (`index.html`, `404.html`, `_next/**`, `_not-found/**`, `__next.*.txt`, `404/index.html`) |
| `out/` pre-existed | false |
| `.next/dev/types` pre-existed | false |
| `git status` captured | 13 lines, all pre-existing/parallel (listed below) |

A `--preflight-only` run was exercised first (exit 0) and the wrapper read
back before the real run. Any preflight violation exits 2 without spawning.

## Run

```text
pagesdrill57: running node scripts/build-pages.mjs (timeout 900s) — may take minutes…
pagesdrill57 run — child exit=0 duration=4749ms timedOut=false
```

Child log excerpts (`sprint/57-pagesdrill.log`):

```text
▲ Next.js 16.4.6 (Turbopack)
✓ Compiled successfully in 985ms
  Running TypeScript ... Finished TypeScript in 2.4s
✓ Generating static pages using 4 workers (3/3) in 172ms
Route (app)
┌ ○ /
└ ○ /_not-found
○  (Static)  prerendered as static content
```

## Post-build asserts

| Assert | Result |
|---|---|
| Emergency recovery needed | **no** — `build-pages`' `finally` restored `src/app/api` (the drill's rename-back path exists for timeout kills and was not triggered) |
| `src/app/api` restored, counts equal | **56/56 routes, 64/64 total files** |
| `.api-pages-backup` absent | yes |
| Tracked export hash-identical to preflight | **yes, 24/24 — the build wrote only `out/` + `.next/`, never the tracked export at app root** |
| `.next/dev/types` after build | absent (build-pages deletes it pre-build; the build did not recreate it) |
| `out/` present with `index.html` during compare | yes, then removed by cleanup (verified gone) |

## Drift: fresh `out/` vs tracked export

Referenced sets are **not** identical, hashes of shared assets are:

- Referenced counts equal (9 vs 9), but HTML asset URLs differ for 2 assets.
- **only-in-tracked (5):** build-id manifests under
  `_next/static/axC834Bovp9A2pFZkQQlP/` (`_buildManifest.js`,
  `_clientMiddlewareManifest.js`, `_ssgManifest.js`), chunk
  `1qhvt0a8t0q26.js`, css `2sweuztgn-8j7.css`.
- **only-in-fresh (5):** the same 3 manifests under a new build id
  `_next/static/Uiw4BIVw7W9wCILTGWtHV/`, chunk `0b20zbck47dtg.js`,
  css `0hhe2i-tpvq0u.css`.
- **hash-changed (0):** every asset present under the same URL in both
  trees is byte-identical.

Reading the drift honestly: the per-build manifest directory always changes
(random build id), and the renamed chunk/css are expected here because this
drill built the **working tree**, which carries parallel agents' uncommitted
`src/` changes (`Workspace.tsx`, `ErrorBanner.tsx`, `errorInfo.ts`) on top of
HEAD `70848f0` — the tracked export was built from committed sources.
Drift of exactly this shape (same count, content-hash renames, zero
same-URL hash changes) is “working tree ahead of HEAD”, not corruption.
A human refreshing the deployment should commit/stash first (below), after
which a fresh build should differ only by the build-id manifests.

## Cleanup & final tree state

- `out/` removed after comparison (verified absent); `.next/` cache left
  (pre-existed, gitignored; `dev/types` verified absent).
- Git status diff vs preflight: **+0 new lines, −0 resolved** — the 13
  pre-existing lines (parallel-agent modifications to `.env.example`,
  `.gitignore`, `eslint.config.mjs`, `package.json`, three `src/` files,
  `tests/ux-polish.test.mjs`; staged daemon rename; untracked
  `scripts/supervisor.mjs`, `tests/supervisor.test.mjs`,
  `tests/compute-regression.test.mjs`, and the untracked `sprint/` tree
  including these `57-*` files) are unchanged by this drill. No tracked
  file was written by the drill or the child build.

## Safe human rebuild sequence (updated with drill numbers)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/57-pagesdrill.mjs --preflight-only   # api present? backup absent? (expect 56 routes today)
node sprint/44-exportcheck.mjs static            # drift/mechanics preflight
node scripts/build-pages.mjs                     # real path; measured 4.7s in the drill; api restored in finally
test -d src/app/api && test ! -e .api-pages-backup
cp -R out/. . && rm -rf out                      # place export at app root (tracked deployment)
node sprint/37-pagesguard.mjs audit --app apps/winkit
node sprint/37-pagesguard.mjs snapshot --app apps/winkit --out sprint/37-manifest.json
node sprint/37-pagesguard.mjs verify  --app apps/winkit --manifest sprint/37-manifest.json
git add index.html 404.html 404 _next _not-found __next.*.txt index.txt sprint/37-manifest.json
git status                                       # review before committing
```

Expect on a clean committed tree: build exit 0, prerender 3/3, drift limited
to the new build-id manifest directory; chunk/css hashes stay stable unless
`src/` actually changed. If `src/app/api` is ever found missing with
`.api-pages-backup/` present (interrupted/killed build), restore first:
`mv .api-pages-backup src/app/api` — the drill wrapper does this
automatically only for its own child, a human terminal does not.
