# FREEZE PROTOCOL BUILDER-119 — guarded freeze-day execution for stack #3

Status: **protocol tool built; `status`+`generate` run on the real repo;
`execute` proven end-to-end in a temp copy only (`EXECUTED-OK`, 10 commits,
suite 929 green). No commits in the real repo** (HEAD `92498a7…` verified
unchanged at session close; the excl-sprint dirty hash moved during the
session — `8173397c…` at generation → `e8baa41b…` at close — because
parallel agents kept landing non-sprint files. That movement is exactly
what the freeze guard detects; my only real-tree writes are `sprint/119-*`
lab files. The generated `119-commits.sh` is therefore already stale by
design and must be regenerated on freeze day.)
Tool: `sprint/119-freeze.mjs` (293 lines) · tests:
`sprint/119-freeze.test.mjs` (**4/4 PASS**) · generated:
`sprint/119-commits.sh` (wrapper) + `sprint/119-commits-core.sh`
(copy-adapted sprint/113 engine output) + `sprint/119-engine-gen.mjs`
(the copy-adapted generator copy).

## 1. Protocol design

| Mode | Behaviour |
|---|---|
| `status` (default, read-only) | Settle checklist with evidence: **(a)** candidate allowlist `sprint/111-allowlist.json` sha256 == landed `scripts/catch-allowlist.json` **and** catchgate check PASS; **(b)** `fpVersion == 2` + gate `duplicateFingerprints == 0`; **(c)** Batch-3 (104) files present (11 paths); **(d)** sprint untracked count; **(e)** sprint quiet window — files with mtime <120 s ago listed (freeze unsafe while writers active); **(f)** each 104 path's stack assignment (graduation tools/tests → E4 in the 113 engine's rules). Prints HEAD + dirty hash **excluding sprint/** + full hash. |
| `generate` | Copy-adapts `sprint/113-commitstack.mjs` in memory (output name → `119-commits-core.sh`; HELD-batch3 classification neutralized since 111 settled — generic E4 rules now classify those files), writes the adapted copy to `sprint/119-engine-gen.mjs` (113 files themselves never edited), runs it, then **re-hashes**: mismatch (HEAD or excl-sprint porcelain hash changed during generation) → generated wrapper+core deleted, **exit 3** `tree moved during generation — retry when quiet`. On success writes the thin wrapper `sprint/119-commits.sh` embedding `EXPECTED_HEAD` + `EXPECTED_EXCL_HASH`; the wrapper's first action is `119-freeze.mjs assert-frozen`, then it execs the core script. |
| `execute --confirm-freeze` | The only mutating mode (never run in the real repo in this assignment). Refuses unless: flag present, settle (a)–(e) all true, fingerprint embedded in the wrapper == current excl-sprint hash, HEAD == embedded base. Runs the wrapper (bash, inherited stdio, 900 s timeout), then post-verifies: new commit count, `node --check` daemon, catchgate, typecheck, supervisor+drain+context subset tests, non-sprint status lines. Prints `EXECUTED-OK`. No remote-send command exists in the tool or generated scripts (grep-asserted). |
| `assert-frozen` (internal) | The wrapper's gate: HEAD + excl-sprint hash + quiet + settle, exit 2 with reasons on any failure. |

**Fingerprint scope (documented decision):** the dirty-set hash covers
tracked + non-sprint-untracked paths only, computed over
`git status --porcelain=v1 -z` entries with sprint/ entries filtered out.
Rationale: `generate` itself writes `sprint/119-*` lab files — including
sprint in the hash would self-trip on every generation. Sprint writes are
instead covered by the 120 s quiet-window check. Known limit (shared with
sprint/61's porcelain component): a *content* edit to an already-dirty
non-sprint file does not change its porcelain line — the hash guard won't
catch it; settle checks + staged-set asserts in the core script are the
backstop. Conversely any *new* non-sprint path or status change trips it.

**Self-quiet nuance:** `generate` writes sprint files, so its own outputs
trip the quiet window for 120 s. Freeze-day sequence must therefore be:
generate → **wait ≥120 s with no sprint writes** → execute. (In the temp
proof this was simulated by aging sprint mtimes in the copy, twice:
before generate and again after generate wrote its outputs.)

## 2. Settle evidence from today's tree (real `status`, quoted)

```text
HEAD 92498a78036bd3e5b459b5bb0d3d457e3fbd05b3 (branch main)
dirty hash excl. sprint/: 8173397c70d0cb093120fea22347169265dcbf6a3d5d97fe34ba45b096503e6e
  PASS a-candidate-allowlist — candidate 20dc4f793df5 vs landed 20dc4f793df5 IDENTICAL; gate pass=true
  PASS b-fingerprint-v2 — fpVersion=2 duplicates=0
  PASS c-batch3-present — 10/10 Batch-3 files present (scripts×7 + tests×3;
        the 104 patch's 11th target, package.json, is covered by the E4 whole-file decision)
  FAIL e-sprint-quiet — 15 sprint/ file(s) written within 120s — FREEZE UNSAFE
sprint/ untracked files: 336
settled: NO   (solely the quiet window — parallel agents are actively writing sprint/)
```

So today the code-side settle conditions (111 candidate == landed
allowlist, fpVersion 2 active with 0 duplicates, Batch-3 landed) are all
**true**; the only unmet condition is the quiet window, which is the
guard working as intended, not a defect.

## 3. Fixture tests (`node --test sprint/119-freeze.test.mjs` — 4/4 PASS)

1. **Settle logic:** candidate==landed (identical bytes), fpVersion==2,
   duplicates=0 (stub gate), quiet via aged mtimes → all checks PASS.
2. **Concurrent-touch abort:** stub 113 engine sleeping 600 ms; test
   creates a non-sprint untracked file mid-generation → generate exits
   **3**, both generated scripts deleted, message
   `tree moved during generation`.
3. **Execute refusals:** missing `--confirm-freeze` → exit 2; stale
   fingerprint (stray file after generation) → refusal, commit count
   unchanged.
4. **Execute happy path (mini stack):** stub engine emits a 2-commit core
   script; after aging sprint mtimes past the window, execute →
   `EXECUTED-OK`, exactly +2 commits.

## 4. Temp-copy execute transcript (real tree snapshot)

Setup: rsync working copy (incl. `.git`) to `/tmp/freeze119-temp`
excl. `node_modules`/`.next`/`out/`; `node_modules` hardlink-copied
(`cp -al` — symlink breaks Turbopack/drizzle resolution, sprint/85/100
lessons); git identity in temp only; sprint mtimes aged to simulate the
quiet window (snapshot has no writers by construction).

```text
$ node sprint/119-freeze.mjs generate        # frozen HEAD=92498a7… exclHash=8173397c…
$ node sprint/119-freeze.mjs execute --confirm-freeze     # first attempt: correctly REFUSED on quiet (generate's own sprint writes <120s)
$ (age sprint mtimes again — simulating the 120s wait)
$ node sprint/119-freeze.mjs execute --confirm-freeze     # exit 0
freeze119 assert-frozen PASS — HEAD 92498a7, dirty hash matches, sprint/ quiet, settle all true
publish61 APPLIED — copied 4 add / 12 change, removed 9 stale; guardian PASS (9/9)
exportcommit79 COMMITTED … — "chore(pages): refresh winkit export to <E7-head7>"
final suite: tests 929 · pass 928 · fail 0 · skipped 1 · typecheck PASS
freeze119 post-verify: newCommits=10 daemonCheck=true catchgatePass=true typecheck=true subsetTestsExit=0 nonSprintStatusLines=0
freeze119 verdict: EXECUTED-OK
temp log: 10dfb3b…a020ffb-equivalent sequence (E1 supervisor → E9 gitignore, incl. E8 republish)
```

Final temp status: clean (sprint/ ignored via the stack's own E9 root
`.gitignore`). Temp deleted after quoting. Suite recount: 929 =
770 (stack #2 era) + 7 drain + 17 context + graduation/batch test files
landed since — actual count from the run, not estimated.

## 5. Freeze-day sequence (orchestrator)

```zsh
# 0. Pause parallel sprint writers; let in-flight patches land or be stashed.
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/119-freeze.mjs status              # settle (a)(b)(c) true AND (e) quiet — wait for quiet, do not force
# 1. Generate (writes sprint/119-commits.sh + core; exit 3 = tree moved, retry when quiet)
node sprint/119-freeze.mjs generate
# 2. Wait >=120s with NO sprint/ writes (generate's own outputs must age out)
sleep 130
# 3. Execute (the only mutating step; local commits only, never uploads)
node sprint/119-freeze.mjs execute --confirm-freeze
# 4. Re-verify readiness before any push decision
node sprint/94-pushready.mjs
```

Abort behaviour by design: any tree movement between generate and execute
(fingerprint mismatch), any sprint write inside the window, any settle
regression (allowlist drift, new duplicates, missing Batch-3 file) →
refusal with reasons, **zero commits made**. The generated core script
additionally carries sprint/113's own HEAD+porcelain guard and per-commit
staged-set asserts.

**Rollback if a freeze execution misbehaves:** commits are local and
unpushed, so `git reset --soft 92498a7…` (the frozen base HEAD recorded in
the generated wrapper) undoes the stack while preserving all worktree
content; then regenerate. Never force-push.

**Limits:** offline only (upstream state from local refs, sprint/94's
caveat applies); porcelain-hash guard cannot see content-only edits to
already-dirty files (§1); quiet window is mtime-based (clock skew or
`touch -d` games defeat it — it's a coordination signal, not a lock);
execute's post-verify subset is deliberately smaller than the in-script
full suite, which is the authoritative gate.
