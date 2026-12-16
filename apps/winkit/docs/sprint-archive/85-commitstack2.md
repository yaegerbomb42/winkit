# COMMIT STACK #2 BUILDER-85 — stack from HEAD `06dbc9b`, temp-proven end-to-end

Status: **generator + generated script proven in a temp copy (6 commits,
publish included, full suite green). Real repo untouched** — HEAD still
`06dbc9b`, `git status --porcelain` sha256 identical before/after
(`2a16bf092421…` both times; the only real-tree writes are this assignment's
own untracked `sprint/85-*` files inside the already-untracked `sprint/`).
Temp copy deleted after proof. Nothing pushed anywhere (script contains no
remote commands).

Generator: `sprint/85-commitstack2.mjs` (247 lines — reusable engine:
parameterized `--base <sha>` (default current HEAD), live-status analysis,
content-aware classification; stack #3 regenerates from its own HEAD).
Generated script: `sprint/85-commits.sh` (79 lines, reviewable, abort guards:
base-HEAD equality, staged-set equality per commit, api/backup checks in
the publish step via 61/79).

## 1. Stack vs reality (expected groups, verified against the live diff)

| # | Commit (temp shas) | Files | Why / evidence |
|---|---|---|---|
| D1D2 | `ea4718e feat(status): lifted status polls + RunPill true-age + VmScreen error truncation` | 7: `statusPolls.ts` (new), PreviewPane, Telemetry, TopBar, Workspace, VmScreen, RunPill | **Combined** (see §2). Gates: typecheck + ux-polish/agent-status/workspace-readout (19 tests ✔) |
| D3 | `5bddb18 feat(mobile): 1024px breakpoint + 44px coarse-pointer targets` | 2: `globals.css`, `GauntletPanel.tsx` | globals: 1100→1024px + coarse-pointer 44px/16px; GauntletPanel: `max-lg:bottom-36`. (Mobile-class hunks inside Workspace ride in D1D2.) Gate: typecheck ✔ |
| D45 | `6f15b87 feat(daemon): SSE lifecycle drain (63-sse) + fuzz guards on canonicalizers` | 1: `public/winkit.mjs` (39-line diff, 32+/7−) | **D4+D5 combined by necessity** (single file, interleaved). Actual content: `liveSseResponses` registry/dispose/shutdown-drain (63-sse) + null-object/Finite fuzz guards. The brief's “operator-token / D-v2” are **absent from today's diff** (they landed in stack #1's `2a17bf3`) — message enumerates only verified content (generator keyword-checks and prints this). Gates: `node --check` + daemon-http (6 ✔) |
| D6a | `47ffa84 chore(scripts): Batch-3 local logCatch…` | 4 scripts (`dev`, `import-provider-keys`, `seed-admin`, `supervisor`) | Batch-3 logging, local `logCatch` copies. Gates: `node --check` ×4 + supervisor test (4 ✔) |
| D6b | `2c69b98 chore(src): Batch-3 [b3:] error logging via formatErrorForLog` | 57 src files | Every remaining src file whose diff carries `[b3:…]` markers (58 incl. VmScreen's single b3 line, which rides in D1D2). Gate: typecheck ✔ |
| D7 | `635fffd chore(pages): refresh winkit export to 2c69b98` | export paths only (via 61 apply + 79 commit inside the script) | **Re-publish included**: sprint/73's export predates current src, so the script re-plans + re-applies at D7-time HEAD instead of committing the stale dirty export. Guardian PASS inside apply and via 37 audit after 79 commit |
| D8 | excluded | `sprint/**` (162+ files) | Optional commented D9 gitignore commit in script |

Not present vs the brief's expectations: no separate D1/D2 (merged, §2), no
standalone operator-token/D-v2 daemon commit (already in stack #1), no
`package.json` changes in this stack (none dirty), docs already committed
at `06dbc9b`. Generator reports `UNMAPPED: 0` on today's tree — every dirty
path classified; new parallel paths appearing later will surface there for
human review instead of being silently swept in.

## 2. Inseparable-file decisions

- **Workspace.tsx + VmScreen.tsx force D1+D2 combined.** Workspace carries
  poll-lift wiring (D1: `useHitlStatus`/`usePreviewPorts` instantiation,
  props to TopBar/RunPill/VmScreen/PreviewPane) *and* RunPill true-age
  pass-through (D2: `lastSeenMs` prop) *and* mobile layout classes (D3)
  in interleaved hunks. VmScreen carries poll-lift (D1) + Patch-B error
  truncation (D2) + one `[b3:]` line (D6b). Split-by-file would leave
  intermediate trees that don't typecheck (Workspace passes
  `lastSeenMs`/`approvalsPending` props that RunPill/VmScreen only accept
  after their D1/D2 hunks land) — same lesson as stack #1's C5/C6.
- **Daemon D4+D5 combined:** one file, one 39-line diff mixing SSE
  lifecycle and fuzz guards in adjacent hunks; no honest split exists.
- **D6 split by directory is clean:** scripts vs src are disjoint file
  sets with independent gates — two commits as briefed.
- **D7 republish-in-script:** committing sprint/73's dirty export directly
  would publish a build from superseded src. The script instead runs
  61 plan → 61 apply `--update-manifest` → 79 `commit --execute-commit`
  at D7 time (HEAD = D6b commit, src clean), guarded by 61's fingerprint
  + drift-equality and 79's staged-only re-audit.

## 3. Temp-copy proof (transcript numbers)

Setup: `rsync -a` working copy (incl. `.git`) to `/tmp/stack2-test-85`
excluding `node_modules`/`.next`/`out/`; tree copied with hardlinks
(`cp -al`) — **a symlink was tried first and Turbopack rejected it**
(“Could not find the Next.js package”, the sprint/44 attempt-1 failure
recurring inside the D7 build step; hardlink copy fixed it — documented so
the orchestrator's real run, which uses the real `node_modules`, is
unaffected). Git identity set in temp only. One mid-proof fix was also
needed in sprint/61 (preflight tolerating git-recorded deletions of tracked
export files left by sprint/73, with HEAD-blob byte sizes) — fixture suite
for 61 still 3/3 after the fix.

```text
$ bash apps/winkit/sprint/85-commits.sh        # exit 0, transcript 1,498 lines
ea4718e feat(status): lifted status polls + RunPill true-age + VmScreen error truncation   [typecheck ✔, 19 targeted ✔]
5bddb18 feat(mobile): 1024px breakpoint + 44px coarse-pointer targets                      [typecheck ✔]
6f15b87 feat(daemon): SSE lifecycle drain (63-sse) + fuzz guards on canonicalizers         [node --check ✔, daemon-http 6 ✔]
47ffa84 chore(scripts): Batch-3 local logCatch in dev/seed/import/supervisor scripts       [node --check ×4 ✔, supervisor 4 ✔]
2c69b98 chore(src): Batch-3 [b3:] error logging via formatErrorForLog                      [typecheck ✔]
635fffd chore(pages): refresh winkit export to 2c69b98                                     [61 APPLIED guardian PASS 9/9; 79 COMMITTED; 37 audit PASS]
final gates: tests 770 · pass 769 · fail 0 · skipped 1 · typecheck PASS
final status: ?? apps/winkit/sprint/   (only)
```

(D7's internal 61 build measured 5,628 ms in temp. Test counts 770 =
suite at temp tip, same as stack #1's final.)

## 4. Exact orchestrator execution

```zsh
cd /Users/yaeger/Desktop/winkit
node --check apps/winkit/sprint/85-commitstack2.mjs
node apps/winkit/sprint/85-commitstack2.mjs        # regenerate from LIVE status; review UNMAPPED + decisions
bash apps/winkit/sprint/85-commits.sh              # 6 local commits in order; NEVER uploads
# optional, only after separate review — uncomment the D9 lines in 85-commits.sh
#   chore: ignore sprint working artifacts
git log --oneline -8 && git status --short         # expect: stack on 06dbc9b, clean except sprint/
# push stays a separate human act: git push origin main
```

Caveat: parallel agents are still editing this tree. If `src/` changes
between generation and execution, the generator's classification may miss
new files (they'd be UNMAPPED in a re-run) and the script's staged-set
guards will abort rather than sweep them in — regenerate and re-review in
that case; do not hand-edit the generated script's file lists.
