# EXPORT CHECK BUILDER-44 — `sprint/44-exportcheck.mjs`

Status: **static check PASS on the real repo; temp-build proof attempted
twice (the allowed budget) and both attempts failed in the temp copy** —
exact errors below. No comparison/drift verdict could be drawn from a
build, and none is claimed. Real export/`src/` untouched throughout
(hash-compared before/after inside the tool; `git status` clean for those
paths after), temp copies removed after every attempt, no writes outside
`sprint/44-*`.

Script: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/44-exportcheck.mjs`
(pure Node builtins; read-only git; the build subprocess is the local
`node_modules/next/dist/bin/next` — the same binary `npx next build` in
`scripts/build-pages.mjs` resolves, without npx network behaviour).
sprint/37's ref logic is reimplemented inline: `37-pagesguard.mjs` has no
exports and runs its CLI on import, so it cannot be imported as a library.

---

## 1. Design

- **`static` (default, report-only exit 0):**
  1. Every `_next/static` asset referenced by `apps/winkit/index.html`
     (+ `404.html`) exists on disk — same parse as sprint/37.
  2. Source-drift signals, two kinds kept separate:
     - *mtime* newest tracked `src/**` vs newest tracked export file —
       reported but **labelled weak** (after a clone, mtimes are checkout/
       copy times and lie about build order);
     - *committed-time* (the honest signal): `git log -1 --format=%H %ci`
       for `apps/winkit/src` vs for `apps/winkit/index.html`; if the shas
       differ and the export commit is an ancestor of the src commit, WARN
       `export predates src commit <sha>` with both shas/dates. Also counts
       uncommitted `src/` changes (export cannot contain them).
  3. `scripts/build-pages.mjs` mechanics sanity, each PASS/FAIL reported:
     `src/app/api` present, `.api-pages-backup` absent, `.next/dev/types`
     absent, `.next/types` absent, build-pages script sets
     `NEXT_EXPORT_PAGES`, `next.config.ts` has the `output:"export"` branch.
  Exit 1 only on harness failure, or on drift with `--strict`.
- **`--build` (temp-copy proof, `--timeout-sec` default 600, announced):**
  copies `src/`, `public/`, `shared/` (needed: `src/lib/agentConfigCompiler.ts`
  imports `../../shared/tool-risk.mjs`), `package.json`(+lock),
  `next.config.ts`, `postcss.config.mjs`, `tsconfig.json` to a fresh
  `os.tmpdir()` app copy; `node_modules` brought in as hardlinks (see §3);
  mirrors build-pages mechanics **inside the temp copy only** (renames
  `src/app/api` aside, restores in `finally`); runs
  `NEXT_EXPORT_PAGES=true next build` there; then compares fresh `out/`
  vs tracked export — referenced-asset sets equal?, per-asset sha256
  equal?, `index.html` asset URLs equal? — reporting DRIFT as
  only-in-tracked / only-in-fresh / hash-changed. Real export files are
  sha256-hashed **before and after** (assert unchanged); the temp copy is
  removed in `finally` and its removal verified. Exit 1 on harness failure
  (build failed / real tree changed / temp not removed) or `--strict`+drift.

## 2. Static verdict (real repo) — PASS, no committed-time drift

```text
$ node sprint/44-exportcheck.mjs static
exportcheck static — app apps/winkit (prefix /apps/winkit) repo /Users/yaeger/Desktop/winkit
  referenced assets: 9  missing: 0
  mtime (weak): newest src apps/winkit/src/lib/vps-proxy.ts vs newest export apps/winkit/index.html delta=0s
  committed-time drift: same-commit
    src last:    70848f0 2026-12-14 15:27:26 -0600 feat(winkit): migrate winkit into github.io and add to wheel
    export last: 70848f0 2026-12-14 15:27:26 -0600 feat(winkit): migrate winkit into github.io and add to wheel
    src and index.html last changed in the same commit 70848f0 (2026-12-14 15:27:26 -0600) — no committed-time drift
  src working-tree dirty entries: 0
  build-pages mechanics:  PASS ×6 (api present, no .api-pages-backup,
    no .next/dev/types, no .next/types, build-pages sets NEXT_EXPORT_PAGES,
    next.config output:"export")
  verdict: drift=no (report-only; re-run with --strict to gate)   # exit 0; --strict also exit 0
```

Committed-time answer with shas: **src and the export were last committed in
the identical commit `70848f04c0a451cca1a16e704068cd7d5bb14d6b`
(2026-12-14 15:27:26 -0600)** — the migration commit that brought winkit into
the github.io repo. There is no commit in which `src/` changed without the
export changing in the same commit, and `src/` is clean in the working tree.
So at commit granularity the tracked export is *not* behind the tracked
source. (Caveat unchanged from sprint/37: mtimes in this checkout are all
the copy timestamp, delta 0s — reported, not relied on.)

## 3. Buildcheck attempts (budget: two — both used, both failed in temp)

**Attempt 1 — symlinked `node_modules` (as first designed), failed in 417 ms:**

```text
Error: Could not find the Next.js package (next/package.json)
Resolved from: …/winkit-exportcheck-*/app/src/app
Filesystem root used for resolution: …/winkit-exportcheck-*/app
… Turbopack … "files outside of the workspace root are not compiled"
```

Cause, per `node_modules/next/dist/docs/…/turbopack.md`: Turbopack does not
follow symlinks whose targets are outside `turbopack.root`
(`experimental.turbopackAdditionalRoots` exists for that). Fix for attempt 2:
hardlink-copy `node_modules` into the temp tree (same filesystem; temp
deletion only unlinks; Next writes cache under temp `.next`).

**Attempt 2 — hardlinked `node_modules`, failed at prerender (tool duration 12,362 ms):**

```text
▲ Next.js 16.4.6 (Turbopack)
✓ Compiled successfully in 1710ms
✓ Finished TypeScript in 2.5s
Generating static pages (0/3) …
Error occurred prerendering page "/_global-error".
TypeError: Cannot read properties of null (reading 'useContext')
Export encountered an error on /_global-error/page, exiting the build.
```

Both attempts: `real export unchanged (hash-compared 24 files before/after):
true`, `temp copy removed: true` (glob-verified: no
`winkit-exportcheck-*` dirs remain), `harnessFailure=true`, no comparison
produced (`drift=false` means “not measured”, not “identical”).

Honest reading: attempt 1 is a proven temp-environment artifact (symlink
resolution). Attempt 2 got through compile + typecheck and died prerendering
`/_global-error` with a null-`useContext` React error — that *may* be a
genuine current-source/export-mode break, or a temp-copy artifact (e.g.
dual-React resolution through the link farm); this round does not
distinguish them, and no third attempt was made per the retry budget.
**The static verdict (§2) stands independently** — it never depended on a
build. To distinguish, a human can run the rebuild sequence in §4 in the
real tree (it writes only `.next/` + `out/`, restores `src/app/api` in
`finally`): if it prerenders clean there, the temp copy was the problem; if
it hits the same `/_global-error` error, the tracked export is currently
**not reproducible from source** and needs a source fix before any refresh.

## 4. Exact rebuild sequence (human-run, to refresh the Pages export safely)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit

# 0. Preflight: mechanics sane, no interrupted previous build
node sprint/44-exportcheck.mjs static            # expect: drift=no, mechanics PASS×6
test ! -e .api-pages-backup                      # if present: STOP — see Risks

# 1. Build the static export exactly as build-pages prescribes.
#    (moves src/app/api aside -> .api-pages-backup, sets NEXT_EXPORT_PAGES=true,
#     deletes stale .next/{dev/,}types, restores src/app/api in `finally`)
node scripts/build-pages.mjs                     # writes ./out/ (+ .next cache)
test -d src/app/api                              # MUST be restored afterwards

# 2. Place the fresh export at the app root (the tracked deployment location;
#    build-pages itself only builds into out/ — copying is a separate step)
cp -R out/. .                                    # index.html, 404.html, _next/, _not-found/, __next.*.txt, public assets
rm -rf out

# 3. Guard the result before committing anything
node sprint/37-pagesguard.mjs audit --app apps/winkit          # refs exist, basePath, freshness
node sprint/37-pagesguard.mjs snapshot --app apps/winkit --out sprint/37-manifest.json
node sprint/37-pagesguard.mjs verify  --app apps/winkit --manifest sprint/37-manifest.json
node sprint/44-exportcheck.mjs static --strict                 # committed-drift gate post-commit instead

# 4. Commit export + manifest together (never the reverse order alone)
git add index.html 404.html 404 _next _not-found __next.*.txt index.txt sprint/37-manifest.json
git status   # review: only export files + manifest should be staged
```

## 5. Risks

- **`build-pages.mjs` renames `src/app/api` → `.api-pages-backup` for the
  whole build.** If the process is killed mid-build (Ctrl-C counts — the
  restore is in `finally`, but SIGKILL/power loss bypass it), the tree is
  left with `src/app/api` **missing** and `.api-pages-backup/` present:
  `next dev` then runs without API routes and `git status` shows mass
  deletions. Recovery is manual: `mv .api-pages-backup src/app/api`, then
  re-run. This tool's static mechanics check covers exactly this state
  (`api-dir-present` + `no-api-backup-leftover`), and §4 step 0/1 asserts it
  around the rebuild. In the temp-copy build the rename happens only inside
  the disposable copy, so a killed buildcheck can never strand the real
  `src/app/api`.
- **Export-at-app-root is hand-placed.** `build-pages.mjs` builds into
  `out/`; nothing copies it to the app root automatically. A rebuild that
  forgets step 2 changes nothing live (stale site keeps serving); a partial
  copy (e.g. `_next/` without `index.html`) breaks asset resolution —
  precisely what sprint/37 `audit` + this tool's static ref check catch.
- **Temp-copy build ≠ real-tree build** (both attempts failed for
  temp-specific reasons before any comparison). Treat `buildcheck` as a
  canary, not proof of irreproducibility, until a human runs §4 step 1.
- **Fresh-build chunk hashes may legitimately differ** from the tracked
  export if the original export was built with a different Next/React patch
  version than the lockfile now pins — hash drift after a §4 rebuild is
  expected churn to review in `git diff`, not automatically a bug; the
  `verify` manifest is refreshed in the same commit (§4 step 3–4) so CI
  diffs stay meaningful.
