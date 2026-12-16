# COMMIT STACK BUILDER-67 — ordered commit plan for the dirty tree

Status: **generator built and run on the real repo (plan only, nothing
committed there); the generated script was then executed end-to-end in a
temp copy (`/tmp/stack-test-67`, rsync of the working tree incl. `.git`,
`node_modules` symlinked read-only) — 7 commits in order, full test suite
green, tree clean except `sprint/`. Temp copy deleted after proof.**
Generator: `sprint/67-commitstack.mjs` · Generated script:
`sprint/67-commits.sh` (REVIEW BEFORE RUNNING — refuses to push; contains
no remote commands at all).

Repo: `/Users/yaeger/Desktop/winkit`, branch `main`, HEAD
`70848f04c0a451cca1a16e704068cd7d5bb14d6b` at analysis time.

---

## 1. The stack (as generated)

| # | Commit | Files | Verification gate (in script) |
|---|---|---|---|
| C0 | `refactor(daemon): move winkit.mjs to public/winkit.mjs (canonical path)` | staged rename only (`R100 winkit.mjs → public/winkit.mjs`, verified in index; commits the index as-is — unstaged daemon edits are **not** swept in) | `node --check apps/winkit/public/winkit.mjs` |
| C1 | `feat(supervisor): add supervisor runner and tests` | `scripts/supervisor.mjs`, `tests/supervisor.test.mjs`, + `package.json` **supervise lines only** (partial patch, §2) | supervisor test |
| C2 | `feat(daemon): hardening — port env, usage, capNum, darwin strict, graceful drain+B, D-v2 stop-on-signal, flushHeaders, atomic sessions C, logCatch batches 1+2, atomicity P1-P9, heartbeat fields, operator-token validation` | `public/winkit.mjs` remaining diff (one file = one commit; message enumerates) | `node --check` |
| C3 | `test(compute): add compute regression tests` | `tests/compute-regression.test.mjs` | compute-regression test |
| C4 | `chore(config): node engines, expanded .env.example, gitignore logs/, eslint _next ignore` | `.env.example`, `.gitignore`, `eslint.config.mjs`, `package.json` (engines remainder) | package.json parses |
| C5/C6 | `feat(status): error taxonomy port + statusView/RunPill (Workspace hunks inseparable — combined)` | `src/lib/errorInfo.ts`, `ErrorBanner.tsx`, `Workspace.tsx`, `TopBar.tsx`, `src/lib/daemon.ts`, `src/lib/statusView.ts`, `src/components/RunPill.tsx`, `tests/ux-polish.test.mjs` | typecheck + ux-polish test |
| C7 | `docs: sync README/TODO/WHY truth patches` | root `README.md`, `apps/winkit/README.md`, `TODO.md`, `WHY.md` | — |
| C8 | **excluded by default** | `apps/winkit/sprint/**` (162 untracked files at capture) | — |
| C9 | optional, commented out in script | `.gitignore` += `apps/winkit/sprint/` → `chore: ignore sprint working artifacts` | — |

Final gates in the script: full `npm --prefix apps/winkit test` +
`npm --prefix apps/winkit run typecheck`, then `git log`/`git status`
printout. No push, ever, from the script.

## 2. Inseparable-file decisions (from actual hunks)

**`Workspace.tsx` → C5+C6 combined (decided from `git diff -U0`).**
4 hunks. Hunk 3 (`@@ -551,11 +552,23 @@`) contains *both* the C5 taxonomy
adaptation (`showError` now checks `auth-expired`/`auth-required`;
`bannerAction` switched to primary-action ids) *and* the C6 run-signal
derivation (`runSignal`/`lastEntry`) in one contiguous block; hunks 1–2 are
C6 (RunPill import, `lastSeenMs` from `useDaemon`), hunk 4 mixes C6 props
with the C5-driven banner. Split-by-file is impossible (one working file);
`git add -p` cannot split *inside* hunk 3 without hand-editing the hunk —
not scriptable safely. The surrounding files are also cross-dependent
(`statusView`/`RunPill` consumed by TopBar/Workspace; ErrorBanner consumed
with new taxonomy), so the honest stack is one combined commit. The daemon
assignment's “41 hunks / 54 additions” figures did not match this checkout
(4 hunks, 26 lines changed) — the generator reports the actual hunk headers
at run time rather than trusting those numbers.

**`package.json` → split by partial patch (decided from `git diff -U0`).**
Two clean `-U0` hunks: `engines` (@@ -3) and `supervise` scripts (@@ -7),
adjacent in the default-context view but distinct. The generated script
stages only the supervise lines into C1 via a `git apply --cached` heredoc
patch built from the index version (generated programmatically, not
hand-copied), with an abort guard if `engines` leaks into the C1 stage.
Temp-proof confirms: C1's `package.json` has `supervise`/`supervise:prod`
and **no** `engines`; C4 adds `engines` on top. (Fallback that was *not*
needed: whole-file in C4 with C1 noting the prerequisite.)

**C2 message grounding:** keyword check against the actual daemon diff —
`WINKIT_DAEMON_PORT`, `capNum`, `logCatch`, `flushHeaders`, `darwin`,
`drain`, `operator` all present; the literal word `heartbeat` is **not**
in the diff (the fields are `procAlive`/`host.alive`-based) — the
enumerated message is retained from the orchestrator's description and
flagged here so a reviewer can trim that word if desired.

## 3. Temp-copy proof transcript (numbers)

Setup: `rsync -a` of the repo (incl. `.git`, staged rename preserved) to
`/tmp/stack-test-67`, excluding `node_modules`/`.next`/`out/`; real
`node_modules` symlinked in read-only (documented substitute for `npm ci`);
local git identity set in the copy only. Then `bash apps/winkit/sprint/67-commits.sh`:

```text
script-exit=0
0c675ae refactor(daemon): move winkit.mjs to public/winkit.mjs (canonical path)      [R100 rename verified]
e0e5557 feat(supervisor): add supervisor runner and tests                            [supervise ✓, engines ✗ at C1]
145a548 feat(daemon): hardening — …                                                  [stat: 1 file, 282+/177− (459 lines)]
244d658 test(compute): add compute regression tests
d9c66ea chore(config): node engines, expanded .env.example, gitignore logs/, …       [engines ✓ from C4]
20b9903 feat(status): error taxonomy port + statusView/RunPill (… combined)
f3a7ddd docs: sync README/TODO/WHY truth patches
70848f0 feat(winkit): migrate winkit into github.io and add to wheel                 [base]
final gates: tests 770 · pass 769 · fail 0 · skipped 1 · typecheck PASS
final status: ?? apps/winkit/sprint/          (only)
node --check apps/winkit/public/winkit.mjs → OK (re-verified post-run)
```

Transcript: 1,320 lines. Per-commit gates passed in order (supervisor test
at C1, daemon `--check` at C0/C2, compute-regression at C3, typecheck +
ux-polish at C5/C6, full suite + typecheck at the end). Real repo at
capture: **no commits made** — status still shows the original 21-line
dirty set plus this assignment's untracked `sprint/67-*` files.

## 4. Risks & orchestrator next actions

1. **Re-run the generator before executing**, not after: it partitions from
   *live* `git status`. Parallel agents are still editing this tree
   (status changed between assignments); anything new and unmapped lands
   in the plan's `UNMAPPED` bucket and is **not** in the generated script —
   review that bucket first. Today's capture: 0 unmapped.
2. **Execute in a reviewed window**: `bash apps/winkit/sprint/67-commits.sh`
   from the repo root after reading it top-to-bottom. It stages explicit
   paths only (plus the one guarded partial patch); if C1's engines-guard
   or any gate fires, it aborts with the index as the only leftover — fix
   forward, don't hand-edit the script mid-run.
3. **C5/C6 reviewers**: review the combined commit as one unit (taxonomy +
   status together); the message says why. Splitting later can be done by
   history surgery if ever needed — not advised now.
4. **C8/C9 decision for the orchestrator:** default keeps `sprint/` (162
   files incl. all sprint tooling from this hardening track) uncommitted
   and proposes the C9 `.gitignore` line as a separate deliberate commit.
   If sprint artifacts should be archived in-repo instead, uncomment C9's
   alternative: `git add apps/winkit/sprint` as its own commit — but note
   that bakes ~150 working files (some large, several superseded) into
   history permanently; the ignore-by-default option is the recommendation.
5. **Push stays human:** after the stack lands locally, push is a separate
   deliberate act (`git push origin main` from repo root) — nothing in
   sprint/67 executes it, by design.
