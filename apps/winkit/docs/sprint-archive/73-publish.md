# PUBLISH EXECUTOR BUILDER-73 — real Pages export publish (apply executed)

Status: **APPLIED successfully to the real tracked export** (guardian PASS
9/9 post-apply). No commit, no push made by this assignment — the export
refresh is staged nowhere; it sits in the working tree for the human's
commit below. Tool: `sprint/61-publish.mjs` (with two drift-equality fixes
required for real builds, §2 — disclosed, fixture suite re-passed 3/3 after
each). HEAD at publish: `06dbc9b17dc6fa2fa85f7c5da68ef65e288d3eab`.

> Note on tree state: parallel sprint agents kept editing `src/` during
> this session (PreviewPane/Telemetry/VmScreen/Workspace/TopBar/RunPill,
> `statusPolls.ts`, daemon in `public/winkit.mjs`). The published export
> was built from the working tree at apply time (fingerprint-locked, see
> §2) — i.e. it includes those uncommitted src changes. The human commit
> sequence in §5 should land src changes deliberately (their own commits or
> this export commit consciously including them), not by accident.

## 1. Fresh plan (post-commit fingerprint)

```text
$ node sprint/61-publish.mjs plan --save-plan sprint/73-plan.json
publish61 plan preflight — app apps/winkit
  src/app/api: present routes=56 total=64; .api-pages-backup: absent
  tracked export files: 24; out/ pre-existed: false
  build: exit=0 (build-pages; log sprint/61-publish.log)
  api restored: true (routes 56/56); recovery: not needed
  fingerprint: HEAD 06dbc9b srcFiles=178 srcStatusSha=d3763f7835a0 contentSha=c7f962b8a981 key=95b4bc4f196c…
  drift: +5 add, -5 remove, ~12 change, 7 unchanged; tracked=1530262B fresh=1492816B delta=-37446B
    ADD       _next/static/<newBuildId>/{_buildManifest,_clientMiddlewareManifest,_ssgManifest}.js (build-manifest-churn)
    ADD       _next/static/chunks/1lg_nd74ffk7_.js, chunks/0dj_s0llm8fg2.css (content)
    REMOVE    _next/static/axC834Bovp9A2pFZkQQlP/… (3 manifests, churn)
    REMOVE    chunks/1qhvt0a8t0q26.js, chunks/2sweuztgn-8j7.css (content)
    CHANGE    index.html (74863B -> ~59KB), 404.html + 404/index.html + _not-found/index.html (24547B -> 8768B),
              __next.*.txt/_not-found txts/index.txt (build-id embedded)
  referenced sets equal: false (9 vs 9 — 2 content-chunk URLs renamed)
  tracked export untouched: true; out/ cleaned: true
```

## 2. Apply — first refusal, tool fixes, then success

First `apply --plan` (against the pre-fix tool) **refused at the
drift-equals-plan assert** (`fresh-build drift no longer equals plan drift`),
tracked export untouched, `out/` cleaned — exactly the designed stop. Root
cause, two layers, both in the *comparison* logic (never the build):

1. **Manifest-dir churn:** every build mints a random build-id directory
   (`_next/static/<id>/`), so literal path equality between plan-time and
   apply-time manifests can never hold. Fix: canonicalize churn-class paths
   (`<BUILDID>` segment collapsed) for the equality check; content paths
   still compared exactly.
2. **Build-id embedded in content:** HTML/txt payloads embed the build id,
   so their raw hashes differ on every rebuild. Fix: plan now also stores
   `normSha256` (content with the build's own id replaced by `<BUILDID>`);
   apply compares normalized hashes for add/change entries (raw-hash
   fallback for older plans). Fixture suite re-passed 3/3 after each fix;
   `node --check` clean throughout.

With those fixes, a fresh plan was generated (fingerprint changed meanwhile
— parallel src edits correctly invalidated the first plan:
key `d1b45e18d72d` → `95b4bc4f196c`) and apply executed:

```text
$ node sprint/61-publish.mjs apply --plan sprint/73-plan.json --update-manifest
publish61: apply — plan fingerprint OK; rebuilding fresh export via scripts/build-pages.mjs (timeout 900s)…
publish61 APPLIED — copied 5 add / 12 change, removed 5 stale; guardian PASS (9/9 referenced assets present)
  manifest written: …/sprint/37-manifest.json (37-manifest replacement requested)
  out/ cleaned: true (gone: true); api restored routes=56/56; recovery: not needed
apply-exit=0
```

## 3. Post-asserts (independent re-checks)

```text
$ node sprint/37-pagesguard.mjs audit --app apps/winkit
  referenced assets: 9  missing: 0
  stale candidates: 2   (the 2 deleted tracked chunks — still in the index until the human commits their deletion)
  tracked _next: 12 file(s)   .nojekyll: present   basePath: "/apps/winkit" ✓
  freshness: fresh (newest src Workspace.tsx predates new index.html)
  verdict: PASS (0 fail, 1 warn)     # exit 0

$ node sprint/37-pagesguard.mjs verify --manifest sprint/37-manifest.json
  verify: PASS — 9 OK, 0 bad         # exit 0

api route files on disk: 56/56 ✓   .api-pages-backup: absent ✓   out/: absent ✓
```

Git status export changes (17 tracked paths modified/deleted + 3 untracked
new `_next` paths), byte deltas per plan: −37,446 B net
(tracked 1,530,262 B → fresh 1,492,816 B at plan time; the apply rebuild
landed the same content class). Concurrent non-export changes in the tree
(parallel agents, not this publish): `src/components/{PreviewPane,RunPill,
Telemetry,TopBar,VmScreen,Workspace}.tsx`,
`src/lib/statusPolls.ts` (untracked), `public/winkit.mjs`, plus untracked
`sprint/`.

## 4. Rollback (if the human decides against this refresh)

From repo root `/Users/yaeger/Desktop/winkit`:

```zsh
git checkout -- apps/winkit/index.html apps/winkit/404.html apps/winkit/404 apps/winkit/_next apps/winkit/_not-found apps/winkit/__next.__PAGE__.txt apps/winkit/__next._full.txt apps/winkit/__next._tree.txt apps/winkit/index.txt
rm -rf apps/winkit/_next/static/slv9GtsOv2q34A9WejcMn apps/winkit/_next/static/chunks/0dj_s0llm8fg2.css apps/winkit/_next/static/chunks/1lg_nd74ffk7_.js
git status --porcelain -- apps/winkit/index.html apps/winkit/404.html apps/winkit/_next apps/winkit/_not-found   # expect clean
```

(The tracked export is fully git-tracked; checkout restores it byte-for-byte.
`37-manifest.json` in `sprint/` is untracked working paper — re-snapshot
with sprint/37 if rolled back.)

## 5. Exact commit for the user (not executed here)

From repo root `/Users/yaeger/Desktop/winkit`, after landing (or consciously
including) the parallel `src/` changes the export was built from:

```zsh
git add -A -- apps/winkit/_next apps/winkit/_not-found apps/winkit/index.html apps/winkit/404.html apps/winkit/404 apps/winkit/index.txt apps/winkit/__next.__PAGE__.txt apps/winkit/__next._full.txt apps/winkit/__next._tree.txt
git status --porcelain -- apps/winkit/index.html apps/winkit/404.html apps/winkit/_next apps/winkit/_not-found   # review: 17 M/D + 3 new paths expected
git commit -m "chore(pages): refresh winkit export to 06dbc9b"
# push only on explicit human say-so: git push origin main
```

No commit or push was made by this assignment, per instructions.
