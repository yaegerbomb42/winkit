# PUBLISHER BUILDER-61 — guarded GitHub Pages export publisher

Status: **`plan` proven against the real repo (one full real build, tracked
export untouched); `apply` proven only in a temp fixture tree — it was NOT
run against the real tracked export in this assignment.** Wrapper:
`sprint/61-publish.mjs` (393 lines, pure Node builtins; reuses sprint/57's
preflight/api-restore guards and sprint/37's guardian logic inlined —
37 has no exports and runs its CLI on import, so importing was not an option).

Files: `61-publish.mjs` · `61-publish.test.mjs` (fixture suite, 3/3 PASS) ·
`61-plan.json` (saved real plan, will go stale by design) ·
`61-publish.log` (real plan build log, exit 0, 2,273 ms).

---

## 1. Design

| Mode | Behaviour |
|---|---|
| `plan` (default, dry-run) | Preflight (57-style: `src/app/api` present + route count, `.api-pages-backup` absent, tracked-export hashes in memory, refuses if `out/` pre-exists) → fingerprint `src/`+HEAD → spawn `node scripts/build-pages.mjs` (timeout guard, log to `sprint/61-publish.log`) → emergency api-restore if the child died before its `finally` → compare fresh `out/` vs tracked export → print PUBLISH PLAN + exact git commands → remove `out/` → assert tracked export hash-identical. **Zero writes to tracked export.** `--save-plan <file>` persists plan+fingerprint. |
| `apply --plan <saved-plan.json>` | Refuses unless: plan exists/parses, app matches, **fingerprint still matches** (below), preflight clean, `out/` absent. Then rebuilds fresh `out/` (never trusts a previous `out/`), re-verifies drift **equals** the plan drift (path sets + hashes), and only then enters the copy phase: copy `out/` export files over tracked paths, delete tracked export files absent in `out/`. Post-copy guardian runs on the NEW tracked export (all HTML-referenced assets must exist). Manifest written to `sprint/61-manifest.json` by default, or replaces `sprint/37-manifest.json` only with `--update-manifest`. Prints export-path `git status`. `out/` cleaned in all paths. |

**Fingerprint** (stored in the plan, recomputed at apply): HEAD sha +
`git status --porcelain` for `src/` (raw + sha256) + a content hash
(sha256 over sorted `git ls-files src/` paths with per-file sha256) +
newest-src mtime (recorded for humans, **excluded from equality** —
checkouts/touches change mtimes without content changes; that is exactly
the clone-mtime trap sprint/49 documented).
Equality key = sha256(HEAD + src porcelain + src content hash).
Limits: it proves “same HEAD, same src working-tree content”; it does not
see changes outside `src/` (e.g. `package.json`, `next.config.ts`, lockfile)
— those are printed in preflight git status for the human reviewer, and a
dependency/config change between plan and apply is the known gap. A stale
plan refuses **before any build or copy**.

**Drift classification:** every add/remove/change is labelled
`build-manifest-churn` (the 3 `_next/static/<buildId>/` manifests — the
build-id directory changes every build, so these are expected churn) or
`content`. Byte delta = fresh export bytes − tracked export bytes over the
export-pattern file set (`index.html`, `404.html`, `index.txt`,
`404/index.html`, `_next/**`, `_not-found/**`, `__next.*.txt` — computed
from the `out/` listing vs the tracked listing, mirroring exactly the
tracked export shape; `public/` assets in `out/` are not publish targets).

**Failure states:** before the copy phase, any halt leaves the tracked
export in its pre-apply state (only `out/` was written, and it is removed).
During/after copy, the tool halts and prints exact restore instructions —
the export is git-tracked, so from the repo root:
`git checkout -- <changed/removed export paths>` plus `rm -f -- <added paths>`
for untracked newcomers, then a verifying `git status`. `src/` and any api
backup are never touched by the copy phase; api restoration is asserted
(route count equal, no backup) before copying.

## 2. Real plan run (today, against the tracked export)

```text
$ node sprint/61-publish.mjs plan --save-plan sprint/61-plan.json
publish61 plan preflight — app apps/winkit
  src/app/api: present routes=56 total=64; .api-pages-backup: absent
  tracked export files: 24; out/ pre-existed: false
publish61 PUBLISH PLAN (dry-run — tracked export untouched: true)
  build: exit=0 duration=2273ms log=…/sprint/61-publish.log
  api restored: true (routes 56/56); recovery: not needed
  fingerprint: HEAD 70848f0 srcFiles=176 srcStatusSha=573c27b0e366 contentSha=ce2cb4719269 key=c4d9d70fc3fe…
  drift: +5 add, -5 remove, ~12 change, 7 unchanged; tracked=1530262B fresh=1476459B delta=-53803B
    ADD       …/_next/static/6eC_tsSuAkfOuVIM2v9GR/_buildManifest.js (219B, build-manifest-churn)   [+2 sibling manifests]
    ADD       …/_next/static/chunks/0b20zbck47dtg.js (685608B, content)
    ADD       …/_next/static/chunks/0hhe2i-tpvq0u.css (100972B, content)
    REMOVE    …/_next/static/axC834Bovp9A2pFZkQQlP/… (3 manifests, build-manifest-churn)
    REMOVE    …/chunks/1qhvt0a8t0q26.js (677679B, content)
    REMOVE    …/chunks/2sweuztgn-8j7.css (99554B, content)
    CHANGE    index.html (74863B -> 59050B), 404.html + 404/index.html + _not-found/index.html (24547B -> 8768B each),
              __next.*.txt/_not-found txts (same sizes, build-id embedded), index.txt
  referenced sets equal: false (tracked 9 vs fresh 9)   # 2 URLs renamed (chunk+css content hashes)
  exact git commands (run from REPO ROOT …/winkit):
    $ git add -- apps/winkit/_next/static/6eC…/… apps/winkit/_next/static/chunks/0b20zbck47dtg.js … apps/winkit/index.html …
    $ git add -A -- apps/winkit/_next apps/winkit/_not-found apps/winkit/index.html apps/winkit/404.html …
    $ git status --porcelain -- apps/winkit/index.html apps/winkit/404.html apps/winkit/_next apps/winkit/_not-found
  out/ cleaned: true (gone: true)
```

Reading today's drift: the tracked export predates the current working
tree. `src/` carries parallel agents' uncommitted changes (at capture:
`ErrorBanner.tsx`, `Workspace.tsx`, `errorInfo.ts` — the errorport/statusview
work) with newest-src `src/lib/errorInfo.ts`; a fresh build from that tree
shrinks the HTML shells (74,863→59,050 B; 404 shells 24,547→8,768 B — the
tracked shells embed more inline runtime/bootstrap than the fresh build
emits) and renames the main chunk/css by content hash. Byte delta
**−53,803 B**. Seven assets are byte-identical. This is a publishable,
reviewable diff — but note it publishes **uncommitted** `src/` changes;
the human workflow below commits `src/` (or stashes) deliberately first.
(Full per-file list: `sprint/61-plan.json`.)

Transparency note: an early v1 invocation intended as preflight-only (the
flag didn't exist yet) also ran a full plan build — same result shape
(+5/−5/~12, delta −53,803 B, different random build-id directory),
tracked export untouched. Quoted numbers above are from the final tool.

## 3. Fixture proof (`node --test sprint/61-publish.test.mjs` — 3/3 PASS)

Temp git repo mirroring `apps/winkit` (fake `scripts/build-pages.mjs`
generator with the real api-aside mechanics, synthetic `out/` with a new
chunk `new.js`, build-id `BUILD2`): plan computes add/remove/change and
leaves tracked export + `out/` clean; **apply without `--plan` refuses**;
**stale plan refuses** after a `src/` content tamper (tracked export
untouched, no `out/` left); **apply succeeds** after restore — new chunk
copied, stale chunk + old build-id dir removed, guardian PASS, default
`sprint/61-manifest.json` written (37-manifest untouched), api intact.
The real repo's tracked export was never applied to in testing.

## 4. Apply safety analysis

- **Stale-plan refusal is pre-build:** fingerprint mismatch exits before
  spawning anything, so a raced parallel `src/` edit can never be silently
  half-published. The saved `61-plan.json` from today will refuse as soon
  as any tracked `src/` file content or HEAD changes — by design; re-plan.
- **Plan-vs-reality re-verification:** apply rebuilds and requires the
  fresh drift to equal the saved drift (paths + hashes) before copying;
  nondeterministic build-id churn is inside the plan's add/remove sets, so
  a rebuild producing *different* content hashes (not just a new build-id
  dir — note: the manifest paths themselves embed the build id, so a
  rebuild's manifests will mismatch the plan's manifest paths and apply
  will halt for re-plan; that strictness is intentional, if conservative).
- **Copy phase is the only tracked-write window**, bounded to
  export-pattern paths, with pre-copy hashes in memory and git-restore
  instructions printed on any failure. `src/`, `.api-pages-backup`, and
  non-export `public/` files are never written.
- **Guardian gate post-copy:** referenced assets must all exist in the NEW
  tracked export before success is declared (and before the manifest is
  the new one); failure prints the same restore block.
- **Manifest choice:** default `61-manifest.json` keeps sprint/37's
  artifact untouched for the orchestrator/user to reconcile;
  `--update-manifest` replaces `37-manifest.json` in the same run.

## 5. Human workflow (plan → review → apply → guardian → commit)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/61-publish.mjs plan --save-plan sprint/61-plan.json   # review drift + byte delta carefully
# decide: commit src/ first (recommended) or publish the working tree as-is
cd /Users/yaeger/Desktop/winkit                                   # ← REPO ROOT for all git commands below
node apps/winkit/sprint/61-publish.mjs apply --plan apps/winkit/sprint/61-plan.json
# (apply re-checks fingerprint — any src/ edit since plan refuses; re-plan instead of forcing)
git add -A -- apps/winkit/_next apps/winkit/_not-found apps/winkit/index.html apps/winkit/404.html apps/winkit/index.txt apps/winkit/__next.__PAGE__.txt apps/winkit/__next._full.txt apps/winkit/__next._tree.txt
git add -- apps/winkit/sprint/37-manifest.json   # only if --update-manifest was used; else 61-manifest.json per team call
git status                                        # review the exact staged set, then commit/push by hand
```

**Git-from-root lesson (bites repeatedly in this repo):** every `git add`
pathspec above is repo-root-relative (`apps/winkit/…`). Running the same
commands from inside `apps/winkit` with root-relative paths silently
matches nothing (or worse, stages the wrong thing with `-A` on a bare dir),
and `git checkout -- <paths>` restores nothing. The tool prints repo-root
commands for exactly this reason; when in doubt, `git -C /Users/yaeger/Desktop/winkit status --porcelain -- apps/winkit/_next` from anywhere tells the truth.
