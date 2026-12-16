# EXPORT BUILD BUILDER-49 — genuine break or temp-copy artifact?

> **Interim (static diagnosis, before the in-place build).** Updated live;
> the verdict section is filled after the single controlled in-place build.
> Wrapper: `sprint/49-exportbuild.mjs` (hash guards + log capture +
> cleanup). Full build log: `sprint/49-build.log`.

## Interim static diagnosis (no build run yet)

Evidence gathered from `AGENTS.md`, `node_modules/next/dist/docs/**`,
`next.config.ts`, `src/app/**`, and the Next 16.4.6 implementation in
`node_modules/next/dist/client/components/`:

1. **No custom error boundaries exist.** `src/app/` contains only
   `layout.tsx`, `page.tsx`, `globals.css` (+ `api/`). There is no
   `global-error.tsx`, `error.tsx`, or `not-found.tsx` — so the
   `/_global-error` page that failed to prerender in sprint/44's temp build
   is Next's **builtin** `DefaultGlobalError`
   (`node_modules/next/dist/client/components/builtin/global-error.js`).
   Read in full: it calls no hooks (`handleISRError` + plain JSX/styles).
   **Therefore the `Cannot read properties of null (reading 'useContext')`
   error cannot originate in the builtin component's own code** — it is
   React's dispatcher being null while rendering client components, the
   classic symptom of **two React instances** (renderer vs hooks
   dispatcher disagreeing). Hypothesis (labelled as such): the temp copy's
   hardlink/symlink farm let Turbopack resolve some packages via their real
   paths outside the temp root and others via the temp tree, splitting
   React into two copies during prerender.
2. **`cacheComponents` does not interact with this build.** In
   `next.config.ts`, `cacheComponents: true` is only in the non-Pages
   branch (`isPages` false). The Pages branch
   (`output:"export"`, `basePath:"/apps/winkit"`) does not set it, and the
   diagnostic build sets `NEXT_EXPORT_PAGES=true`. Per the Next 16 docs
   (`cacheComponents.md`: PPR/static-shell model when enabled), PPR-style
   prerender behaviour is off for the export build. A missing `<Suspense>`
   boundary is therefore not implicated by the config either; the root
   layout (`src/app/layout.tsx`, read in full) is a plain server component
   with metadata/viewport only, no context providers, no data fetching.
3. **No `useContext` in the app shell.** Grep over `src/app` +
   `Workspace.tsx`/`GauntletPanel.tsx`: none (the only hit in components is
   a local hook *named* `useContextState` in `ContextPanels.tsx:358`).
   Prerendering the builtin error page does not render the page tree.
4. **`scripts/build-pages.mjs` mechanics** (read in full): it renames
   `src/app/api` → `.api-pages-backup`, deletes stale `.next/dev/types` +
   `.next/types`, runs `npx next build` with `NEXT_EXPORT_PAGES=true`,
   restores `api/` in `finally`. The sprint/44 temp build mirrored the
   rename inside the temp copy. **This diagnostic deliberately does not**
   (per assignment): `NEXT_EXPORT_PAGES=true npx next build` directly in
   place, api routes present. Consequence to watch: with `output:"export"`,
   non-static API route handlers are a known export-validation failure
   mode — if the in-place build dies there *before* prerender, that is
   verdict (c) “fails differently”, and it would mask the `_global-error`
   question rather than answer it. The full log will say which stage died.

Pre-build state recorded by the wrapper before running anything:
tracked-export hashes, whether `out/` pre-existed (it did not),
`.next/` pre-existed (cache/ + dev/ from prior sessions, gitignored).

## Verdict — (c) fails differently (layered; `_global-error` unproven)

The single controlled in-place build was run via the wrapper:

```text
$ node sprint/49-exportbuild.mjs
exportbuild49: tracked export files hashed: 24; out/ pre-existed: false; .next/ pre-existed: true
exportbuild49: running ONE in-place build: NEXT_EXPORT_PAGES=true npx next build (cwd …/apps/winkit, timeout 600s)
exportbuild49 verdict-data — buildOk=false exit=1 duration=3480ms timedOut=false
  real export unchanged: true (24 files hashed); out/ cleaned: false (gone: true); .next cleaned: false
# wrapper exit 1; full log: sprint/49-build.log (1,455 B)
```

Log excerpt (`sprint/49-build.log` lines 16–35):

```text
> Build error occurred
Error: Turbopack build failed with 1 error:
./src/lib/catalog-cache.ts:12:3
Error: To use "use cache", please enable the feature flag `cacheComponents` in your Next.js config.
  12 |   "use cache";
Ecmascript file had an error
Import trace:
  App Route:
    ./src/lib/catalog-cache.ts
    ./src/app/api/vm/mcp/install/route.ts
```

### What is proven

1. **A direct `NEXT_EXPORT_PAGES=true npx next build` with `src/app/api`
   present cannot succeed in this codebase — by construction.**
   `src/lib/catalog-cache.ts:12` uses the `"use cache"` directive
   (the only `"use cache"` in `src/`, grep-verified), which the error and
   the docs require `cacheComponents` for; the Pages branch of
   `next.config.ts` does not enable `cacheComponents` (see §Diagnosis.2).
   The directive is reached only from API routes —
   `src/app/api/catalog/route.ts:1`, `src/app/api/catalog/refresh/route.ts:2`,
   `src/app/api/vm/mcp/install/route.ts:1` (grep-verified importers) — which
   is exactly why `scripts/build-pages.mjs` renames `src/app/api` aside.
   This failure is genuine, in-place, and reproducible from the log; it is
   also **not a source bug** and not the sprint/44 error. It proves the
   direct-build path is unsupported, full stop: even fixing the flag would
   not make API routes (POST handlers etc.) exportable under
   `output:"export"`.
2. **The real tracked export was untouched by the run**: 24 tracked export
   files hash-identical before/after (wrapper assertion), `out/` gone
   (never produced; build died at compile), `.next/` left in place (it
   pre-existed; gitignored cache only). No `.api-pages-backup` created
   (the wrapper never renames anything in the real tree).
3. **Sprint/44's static verdict still stands** (independent of any build):
   refs 9/9 exist, src/export same commit `70848f0`, mechanics PASS.

### What is NOT proven (hypotheses, labelled)

- **The temp-copy `/_global-error` prerender failure remains unclassified.**
  The in-place run died at compile (layer above) and never reached
  prerender, so it neither confirms nor refutes sprint/44 attempt 2.
  Evidence for the temp-artifact hypothesis: the builtin
  `DefaultGlobalError` source contains no hooks/context use at all
  (read in full), `cacheComponents`/PPR is off in the Pages branch, the
  root layout is context-free, and the hardlink farm let Turbopack resolve
  packages through two different path spellings (temp tree vs realpath),
  the classic dual-React/null-dispatcher setup. Evidence against dismissing
  it: attempt 2 compiled and type-checked cleanly, and the failure was in
  a Next-internal prerender worker with truncated frames — a Next 16.4.6
  builtin-global-error export bug cannot be excluded from here. **The
  discriminating experiment is §4 step 1 in the real tree via
  `build-pages.mjs`** (api renamed aside by the script itself); it was
  outside this assignment's one-run/no-rename budget and was not run.

### Patch proposals (merge-ready diffs — NOT applied)

**P1 — custom `global-error.tsx` (apply only if §4 step 1 reproduces the
`/_global-error` prerender failure in the real tree).** New file, context is
the Next 16 docs pattern (`error.md` “Global Error” example); replaces the
builtin when active, must render its own `<html>`/`<body>`, no metadata
export, no app hooks/context (keeps the dispatcher surface minimal):

```diff
--- /dev/null
+++ b/apps/winkit/src/app/global-error.tsx
@@ -0,0 +1,19 @@
+'use client';
+
+// Custom global error boundary (sprint/49 proposal P1 — not applied).
+// Replaces Next's builtin _global-error page when active: root-layout
+// errors render this instead. Must define its own <html>/<body> and must
+// not import the root layout, global CSS, or any context providers.
+// Props follow Next 16 docs (error.md): { error: unknown, retry: () => void }.
+export default function GlobalError({
+  error,
+  retry,
+}: {
+  error: unknown;
+  retry: () => void;
+}) {
+  return (
+    <html>
+      <body>
+        <h2>Something went wrong!</h2>
+        <p>{error instanceof Error ? error.message : "Reload to try again."}</p>
+        <button onClick={() => retry()}>Try again</button>
+      </body>
+    </html>
+  );
+}
```

**P2 — document the direct-build trap in `next.config.ts` (safe to apply
unconditionally; context verified against the current file lines 1–13):**

```diff
--- a/apps/winkit/next.config.ts
+++ b/apps/winkit/next.config.ts
@@ -1,6 +1,10 @@
 import type { NextConfig } from "next";
 import path from "node:path";
 
+// Pages export build: cacheComponents is intentionally OFF here. Code using
+// "use cache" (src/lib/catalog-cache.ts, imported only by src/app/api/*)
+// therefore cannot compile in this mode — scripts/build-pages.mjs renames
+// src/app/api aside for exactly this reason. Do NOT run
+// `NEXT_EXPORT_PAGES=true npx next build` directly; use build-pages.mjs.
 const isPages = process.env.NEXT_EXPORT_PAGES === "true";
```

Explicitly **not** proposed: enabling `cacheComponents` in the Pages branch
(would change the prerender model to PPR and still leave POST API routes
unexportable — the rename mechanism is the correct support), and any change
to `catalog-cache.ts` (its `"use cache"` is correct for the server build).

## 4. Exact rebuild sequence (if/when a human refreshes the export)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/44-exportcheck.mjs static            # mechanics + drift preflight (expect PASS/same-commit)
test ! -e .api-pages-backup                      # interrupted-build leftover? stop and restore manually
node scripts/build-pages.mjs                     # THE supported path: api aside -> build -> api restored (finally)
test -d src/app/api                              # verify restore
cp -R out/. . && rm -rf out                      # place export at app root (tracked deployment location)
node sprint/37-pagesguard.mjs audit --app apps/winkit
node sprint/37-pagesguard.mjs snapshot --app apps/winkit --out sprint/37-manifest.json
node sprint/37-pagesguard.mjs verify  --app apps/winkit --manifest sprint/37-manifest.json
git add index.html 404.html 404 _next _not-found __next.*.txt index.txt sprint/37-manifest.json
git status                                       # review staged set before committing
```

If step 3 (`build-pages.mjs`) reproduces the `/_global-error` `useContext`
failure in the real tree, apply proposal P1 first, re-run, and only then
proceed — that sequence converts the hypothesis above into a verdict.

## 5. Cleanup & tree state

- `out/`: absent before and after (run never produced it; wrapper would
  have removed it as created-by-run).
- `.next/`: pre-existed (cache/dev from prior sessions, gitignored) and was
  left in place per assignment; the build added fresh cache entries under it.
- Tracked export files (`index.html`, `404.html`, `_next/**`, …): hash-identical
  before/after (24/24) — wrapper-enforced, and `git status` shows no changes
  under those paths from this work.
- Pre-existing / parallel-agent changes excluded from this verdict (present
  in `git status` at capture, none made by sprint/49): modified
  `.env.example`, `.gitignore`, `eslint.config.mjs`, `package.json`,
  `src/components/ErrorBanner.tsx`, `src/components/Workspace.tsx`,
  `src/lib/errorInfo.ts`, `tests/ux-polish.test.mjs`; staged daemon rename
  `winkit.mjs → public/winkit.mjs`; untracked `scripts/supervisor.mjs`,
  `tests/supervisor.test.mjs`, `tests/compute-regression.test.mjs`, and the
  whole untracked `sprint/` tree (including this assignment's `49-*` files).
