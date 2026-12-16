# EXPORT COMMIT BUILDER-79 — guarded committer for the published export refresh

Status: **tool built; `plan` proven on the real repo (READY, 22 export paths);
`commit --execute-commit` proven only in a temp clone (commit `c08810a`
there). No commit was made in the real repo by this assignment** (HEAD still
`06dbc9b`). Sprint/37 guardian reuse is by subprocess (37 has no exports and
runs its CLI on import — documented since sprint/44), with inline
refs-exist fallback.

Tool: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/79-exportcommit.mjs`
(pure Node builtins; git write commands exist only behind
`commit --execute-commit`: `add` of plan paths + `commit`.)

## 1. Design

- **`plan` (default, read-only):** asserts (not just prints) — guardian
  audit PASS via sprint/37 (`audit --json`, inline fallback), manifest
  verifies (37 `verify` exit 0; manifest = `sprint/37-manifest.json` from
  the sprint/73 publish), api intact (`src/app/api` route count +
  `.api-pages-backup` absent), **no `src/` paths staged**, export changes
  present, HEAD recorded. Groups export-path status (modified/deleted/
  added/renamed, untracked dirs expanded to files), lists dirty `src/`
  separately as “will remain uncommitted”, emits message
  `chore(pages): refresh winkit export to <head7>` + the explicit
  repo-root `git add -- <paths>` list (no `git add .`) + post-commit
  guardian commands. Exit 1 unless all preconditions PASS.
- **`commit --execute-commit`:** refuses without the flag (exit 2, nothing
  staged). With it: rechecks every precondition live, stages **only** the
  plan's export paths (then refuses if the index contains anything beyond
  them), re-audits staged content (`git show :<path>` sha256 vs manifest
  for every manifest asset), commits locally with the generated message,
  prints the new sha + post-commit guardian verdict + export-path status.
  There is **no remote-send command anywhere in the file** — asserted by
  grep in the temp proof (`"push"` as a git argument: absent; the only
  `push` substrings in the source are `Array.push` calls).

## 2. Real-repo plan (read-only, quoted)

```text
$ node sprint/79-exportcommit.mjs plan
HEAD: 06dbc9b17dc6fa2fa85f7c5da68ef65e288d3eab
message: chore(pages): refresh winkit export to 06dbc9b
export paths ready: 22 (modified 12, deleted 5, added 5, renamed 0)
  PASS guardian-audit-pass — 37 audit ok=true referenced=9 missing=0
  PASS manifest-verifies — 37 verify exit=0
  PASS api-intact — route.ts count=56; .api-pages-backup absent
  PASS no-src-staged — no src/ paths in the index
  PASS export-changes-present — 22 paths
  PASS head-recorded — 06dbc9b…
verdict: READY (all preconditions PASS)   # exit 0
```

**Freshness caveat for the orchestrator:** the plan also lists **64 dirty
`src/` files** (parallel agents' ongoing work, incl. `statusPolls.ts`)
that will remain uncommitted — by design below. The export being committed
was built at sprint/73 apply time from the then-current working tree; `src/`
has moved since (dozens of files). Guardian audit still PASSes on the
export itself (refs exist, manifest matches), but a human should decide:
commit today's export as-is (it matches src as of the 73 apply
fingerprint), or re-run sprint/61 plan+apply after `src/` settles. The
tool intentionally does not decide that — it warns, loudly, with the list.

## 3. Temp-clone proof transcript (numbers)

Setup: `git clone --no-hardlinks file:///Users/yaeger/Desktop/winkit
/tmp/exportcommit-test-79` (HEAD `06dbc9b`), copied in only
`sprint/37-pagesguard.mjs` + `37-manifest.json` + `79-exportcommit.mjs`,
then copied the current real working-tree export over the clone's tracked
export (rsync `_next/` + `_not-found/` with `--delete`, plus root export
files — simulating sprint/73's refresh; temp status then matched the real
export-path status exactly, 22 paths).

```text
$ node apps/winkit/sprint/79-exportcommit.mjs plan        → READY, 22 paths, all PASS (exit 0)
$ node apps/winkit/sprint/79-exportcommit.mjs commit      → refusing — requires --execute-commit (exit 2, nothing staged)
$ node apps/winkit/sprint/79-exportcommit.mjs commit --execute-commit
exportcommit79: staged-content audit PASS (9 manifest assets match index blobs)
exportcommit79 COMMITTED c08810a3acdfe40492ed451fadc997c8e1fdfe01 — "chore(pages): refresh winkit export to 06dbc9b"
  post-commit guardian: PASS
  export-path status after commit: (clean)

$ git show --stat HEAD    → 19 files changed, 203 insertions(+), 1239 deletions(-)
                            (22 paths; the 3 build-manifest pairs collapse as 0-line renames)
$ git diff --name-only HEAD~1 HEAD -- apps/winkit/src   → (empty — src untouched)
$ git status --porcelain  → ?? apps/winkit/sprint/      (only)
$ 37 audit (temp, post-commit) → PASS (0 fail; freshness WARN is a clone-checkout
   mtime artifact: src checked out 03:13:10Z vs copied export 03:11:35Z)
$ grep '"push"' sprint/79-exportcommit.mjs → NO-REMOTE-SEND-ARGUMENT-IN-FILE
```

Temp clone deleted after quoting. Real repo: no commit made (HEAD verified
unchanged `06dbc9b` after the proof).

## 4. Exact commands for the orchestrator (today's real refresh)

From repo root `/Users/yaeger/Desktop/winkit` (explicit paths, no `git add .`):

```zsh
node apps/winkit/sprint/79-exportcommit.mjs commit --execute-commit
# equivalent manual form, if preferred:
git add -- apps/winkit/404.html apps/winkit/404/index.html apps/winkit/__next.__PAGE__.txt apps/winkit/__next._full.txt apps/winkit/__next._tree.txt apps/winkit/_next/static/axC834Bovp9A2pFZkQQlP/_buildManifest.js apps/winkit/_next/static/axC834Bovp9A2pFZkQQlP/_clientMiddlewareManifest.js apps/winkit/_next/static/axC834Bovp9A2pFZkQQlP/_ssgManifest.js apps/winkit/_next/static/chunks/0dj_s0llm8fg2.css apps/winkit/_next/static/chunks/1lg_nd74ffk7_.js apps/winkit/_next/static/chunks/1qhvt0a8t0q26.js apps/winkit/_next/static/chunks/2sweuztgn-8j7.css apps/winkit/_next/static/slv9GtsOv2q34A9WejcMn/_buildManifest.js apps/winkit/_next/static/slv9GtsOv2q34A9WejcMn/_clientMiddlewareManifest.js apps/winkit/_next/static/slv9GtsOv2q34A9WejcMn/_ssgManifest.js apps/winkit/_not-found/__next._full.txt apps/winkit/_not-found/__next._not-found.__PAGE__.txt apps/winkit/_not-found/__next._tree.txt apps/winkit/_not-found/index.html apps/winkit/_not-found/index.txt apps/winkit/index.html apps/winkit/index.txt
git commit -m "chore(pages): refresh winkit export to 06dbc9b"
node apps/winkit/sprint/37-pagesguard.mjs audit --app apps/winkit
node apps/winkit/sprint/37-pagesguard.mjs verify --manifest apps/winkit/sprint/37-manifest.json
```

Recommendation: decide the §2 freshness question first (commit the export
as built at sprint/73, or re-publish after the parallel `src/` work lands) —
then run the guarded commit once. Push remains a separate human act.

## 5. Rollback (real repo, if the refresh commit is made and then regretted)

```zsh
cd /Users/yaeger/Desktop/winkit
git revert --no-edit <export-refresh-sha>     # preferred: tracked export, clean undo
# or, before committing: git checkout -- apps/winkit/index.html apps/winkit/404.html apps/winkit/_next apps/winkit/_not-found apps/winkit/__next.__PAGE__.txt apps/winkit/__next._full.txt apps/winkit/__next._tree.txt apps/winkit/index.txt apps/winkit/404
#                            + rm -rf of the 3 untracked new _next paths (chunks/0dj…css, chunks/1lg…js, static/slv9…/)
```
