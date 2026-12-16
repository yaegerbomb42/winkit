# GIT DOCTOR BUILDER-29 — `sprint/29-gitdoctor.mjs`

Status: **built incrementally (minimal audit → run/read-back → expanded),
tested against a temp git fixture, then run `--report-only` against the real
repo.** `--apply` was exercised **only on its refusal paths** (no confirm flag
/ wrong count) — no `git rm`, staging, or commit was run in the real repo, and
no source was edited outside `sprint/29-*`. The temp fixture was deleted.

Repo under doctor: `/Users/yaeger/Desktop/winkit` (git root; app `apps/winkit`).
Script: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/29-gitdoctor.mjs`
(pure Node builtins; git shell-outs are read-only except the guarded
`apply` path described below).

---

## 1. Design

| Command | Behaviour |
|---|---|
| `audit` (default) | (1) Tracked generated artifacts via `git ls-files -z` matched against `_next/`, `.next/`, `out/`, `dist/`, `*.tsbuildinfo`, and `apps/winkit` root export files (`index.html`/`404.html`/`index.txt`, `__next.*.txt`, `404/`, `_not-found/`) — classified only when Next-export provenance is proven by `__next.*.txt`/`_next/` siblings; byte sizes via `fs.stat`. (2) Largest tracked files (top 20) + total `.git` size by `fs` walk. (3) Working tree by area (staged/unstaged/untracked from porcelain `-z`), `sprint/` counted separately. (4) `.gitignore` coverage: `git check-ignore --no-index -v` probes on **synthetic paths only** (nothing created): `logs/`, `.winkit/`, `node_modules/`, `.next/`, `out/`, `dist/`, `coverage/`, `*.log`, `.env.local`, `*.tsbuildinfo`, `__pycache__/` at repo root and under `apps/winkit/`. (5) Branch/upstream (ahead/behind via `rev-list --left-right --count`), tag count. Exit **1 if any tracked generated artifact exists, unless `--report-only`**; `--json` emits the full report object. |
| `plan` | Exact `git rm -r --cached -- <root>` commands for **safe-generated** paths only, grouped by generated root with per-command safety notes; `.gitignore` additions to paste (gap-derived, grouped by target file, each with a safety note); Pages-deployment banners (below). Writes nothing, exits 0. |
| `apply --plan` | Prints the plan; never applies. |
| `apply --confirm-untracked <N>` | **Only** auto-generated `git rm --cached` on paths classified `safe-generated`, and **only** if `N` exactly equals the plan's safe-generated file count. No flag ⇒ refuses; wrong count ⇒ refuses; both refusals state nothing was staged/untracked. Proven-deployment and presumed-deployment paths are never in the safe set. (Correct-confirm path implemented but **not executed in testing**, per instructions.) |

Classification categories (the heart of the doctor):

- `safe-generated` — generated pattern, no deployment evidence. Apply-eligible.
- `pages-export` — **proven** committed Pages deployment (`apps/winkit` only):
  export config + served-path references (evidence §3). **DO-NOT-UNTRACK.**
- `pages-export-presumed` — other `apps/<name>/` exports (here: `apps/loop`)
  on a Pages-from-root repo. Not apply-eligible; verify serving by hand first.
  *This category was added after the minimal version mis-classified
  `apps/loop/_next/**` (37+ files) as safe — `apps/loop` has the identical
  committed-export shape (`index.html`, `__next.*.txt`, `_next/`, `_not-found/`).*

Bugs found & fixed during the incremental loop: (a) full `.trim()` on git
stdout ate the leading space of `" M file"` porcelain lines (same bug family
as sprint/21) — trailing-trim only; (b) `_next/…/next/dist/…` was caught by
the generic `dist/` pattern first — `_next/` now outranks nested segments;
(c) `r.ignore` vs `r.gitignoreSuggestions` field mismatch crashed `plan` on
first run — fixed, `node --check` + plan re-run green.

### Temp-fixture test transcript (fixture deleted afterwards)

```text
$ git init fixture; commit _next/big.txt (2,600 B) + src/index.js      # 2 tracked files
$ node sprint/29-gitdoctor.mjs audit --repo /tmp/gitdoctor-fixture-29
  tracked generated artifacts: 1 (1 safe-generated, 0 pages-export)
    [safe-generated] _next/big.txt — 2600 B (2.5 KiB) (_next/)
  … branch: master  upstream: none  tags: 0 … verdict: not protected …
  … working tree clean; 11/11 ignore probes are gaps (no .gitignore) …
audit-exit=1                                   # hygiene gate fires
$ … audit --report-only                        → exit 0
$ … plan --repo /tmp/gitdoctor-fixture-29
  safe-generated tracked files: 1 (2600 B)
    $ git rm -r --cached -- _next   # covers 1 file(s)
  confirmation: apply requires --confirm-untracked 1 …
$ … apply --repo /tmp/gitdoctor-fixture-29
  gitdoctor: refusing to apply without --confirm-untracked <N> … Nothing was staged or untracked.   (exit 1)
$ … apply --repo /tmp/gitdoctor-fixture-29 --confirm-untracked 99
  gitdoctor: refusing to apply — 99 does not match the plan's count. … (exit 1)
$ … apply --plan …                             (prints plan, exits 0, applies nothing)
$ git -C fixture ls-files / status             → still _next/big.txt + src/index.js, clean tree — UNCHANGED
$ … audit --json (sanity)                      → keys incl. plan/workingTree/ignoreProbes; safe=1 pages=0 presumed=0
$ rm -rf /tmp/gitdoctor-fixture-29             → deleted
```

## 2. Real-repo audit (report-only, at capture time)

```text
$ node sprint/29-gitdoctor.mjs audit --repo /Users/yaeger/Desktop/winkit --report-only
  tracked files: 812
  tracked generated artifacts: 78 (0 safe-generated, 24 pages-export, 54 pages-export-presumed)
    apps/winkit/_next/**: 12 files, 1,354,200 bytes (of 1,530,262 total proven-export bytes)
    apps/loop (presumed): 54 files, 2,577,677 bytes
  .git size (walk): 432,233,748 B (412.2 MiB) in 28 files        [du -sh agrees ≈417M block-rounded]
  branch: main  upstream: origin/main (ahead 0, behind 0)  tags: 0
  working tree (non-sprint): 6 entries — staged 1, unstaged 3, untracked 2
      (app root files) staged 0 unstaged 3   · public/ staged 1 ·
      scripts/ untracked 1 · tests/ untracked 1
    sprint/: 1 entry (untracked dir) — counted separately, excluded above
  .gitignore probes: 10/22 ignored, 12 gaps
```

Largest tracked files (top 20, real): `media/minimax-reel.mp4` 11,012,748 B
(10.5 MiB); `media/gemini-omni-reel.mp4` 6,579,854 B; then eleven
`apps/puckoff/images/powerups/*.png` at 1.8–5.6 MiB (`saw_blade.png`
5,866,263 B … `black_hole.png` 1,806,216 B); `apps/gamewithfam/games/dweebs/assets/index-DtufL2O6.js`
5,271,848 B; `apps/dweebs-orig/assets/rapier-BR_-CEU_.js` 4,332,859 B;
`apps/puckoff/static/js/main.34875941.js` 1,923,828 B. (Media/images are
tracked *assets*, not generated artifacts — flagged as size, not hygiene.)

Proven-export set under `apps/winkit` (24 files, 1,530,262 B): the 12
`_next/static/**` chunks/manifests (1,354,200 B), `index.html` (74,863 B),
`index.txt`, `404.html`, `404/index.html`, `_not-found/` (5 files),
`__next.__PAGE__/_full/_tree.txt` (3,615 / 4,212 / 242 B).

Working-tree reading (honest attribution): staged 1 = the pre-existing pure
daemon rename `winkit.mjs → public/winkit.mjs` (predates this task);
unstaged 3 `(app root files)` = `apps/winkit/.gitignore`,
`apps/winkit/eslint.config.mjs`, `apps/winkit/package.json` (modified by
parallel sprint agents during this session, not by this tool — the doctor
only reads); untracked 2 = `scripts/supervisor.mjs`,
`tests/supervisor.test.mjs` (parallel sprint-04). `sprint/` = 1 untracked
entry (the whole planning dir).

`.gitignore` gaps (12): **the repo root has no `.gitignore` at all**, so all
11 root probes (`logs/doctor.log`, `.winkit/state.json`, `node_modules/…`,
`.next/…`, `out/…`, `dist/…`, `coverage/…`, `*.log`, `.env.local`,
`*.tsbuildinfo`, `__pycache__/…`) are gaps; under `apps/winkit/` only
`coverage/lcov.info` is a gap (its `.gitignore` — as modified by a parallel
agent during the session — now covers `logs/`, `.next/`, `out/`, `dist/`,
`*.tsbuildinfo`, `.env.*` except `.env.example`, `*.log`, `__pycache__/`,
`.winkit/`). Suggested paste-lines are emitted by `plan` grouped by target
(root `.gitignore` to be created with
`logs/ .winkit/ node_modules/ .next/ out/ dist/ coverage/ *.log *.pyc *.tsbuildinfo __pycache__/ .env.* !.env.example`;
`apps/winkit/.gitignore` += `coverage/`). Adding them untracks nothing —
tracked files stay tracked until an explicit `git rm --cached`.

## 3. Pages-deployment caveat — VERDICT: DO-NOT-UNTRACK (proven)

**The committed `apps/winkit` Next export IS the deployment at
`https://yaegerbomb42.github.io/apps/winkit/`. Do not untrack it** unless/
until deployment moves to a build pipeline (GitHub Actions `actions/deploy-pages`
or similar) that regenerates it. Evidence, all checked by the tool:

1. `origin` is `https://github.com/yaegerbomb42/yaegerbomb42.github.io` — a
   `*.github.io` user site, served from this repo's root branch.
2. Repo-root `.nojekyll` exists and is tracked (GitHub Pages without Jekyll
   still serves `_`-prefixed dirs like `_next/`; without it they would 404).
3. **No** `.github/workflows/` exists (no Actions build to regenerate the
   export) and **no** `gh-pages` remote branch (Pages is not serving another
   branch). Remote branches: `main`, `origin/HEAD`, `arena/…`, `backup-20261120`.
4. `apps/winkit/next.config.ts`: `NEXT_EXPORT_PAGES=true` ⇒ `output:"export"`,
   `basePath:"/apps/winkit"` — exactly the served URL path.
5. `apps/winkit/scripts/build-pages.mjs` runs `npx next build` with
   `NEXT_EXPORT_PAGES=true` (moving `src/app/api` aside first) — the export
   mechanics that produced the committed root files.
6. `apps/winkit/index.html` (74,863 B) references
   `/apps/winkit/_next/static/chunks/…` — it is built to be served from that
   base path, and its `__next.*.txt` siblings prove Next-export provenance.
7. Corroborating pattern repo-wide: the root `index.html` studio shell and
   sibling apps (`apps/loop`, `apps/curaitor`, `apps/drive`) likewise ship
   committed built assets — this site's deployment model *is* committed
   build output. No workflow copies `out/` anywhere, so the app-root export
   files are the hand-placed deployment.

Consequence encoded in the tool: `plan` prints the DO-NOT-UNTRACK banner
first and emits **zero** safe-generated commands for this repo
(`safe-generated tracked files: 0 (0 B)` — the apply count is therefore 0,
and even a correct `--confirm-untracked 0` would untrack nothing). The
`apps/loop` export (54 files) is classified `pages-export-presumed`, also
excluded from apply, pending a human verifying that app's serving config.

The hygiene gate still exits 1 on a plain `audit` (78 generated-pattern
files tracked) — that is the doctor flagging “generated files are tracked”;
the verdict above is the human-decision context for *why they must stay*
until the deployment model changes. If/when Pages moves to Actions builds,
re-run `plan`: the same files reclassify as safe-generated (no-pages-repo
evidence) and the `git rm -r --cached -- apps/winkit/_next …` commands
become the correct cleanup, paired with adding the export paths to
`apps/winkit/.gitignore`.

## 4. Usage

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/29-gitdoctor.mjs                      # audit (exit 1 while generated files are tracked)
node sprint/29-gitdoctor.mjs audit --report-only --json
node sprint/29-gitdoctor.mjs plan                 # exact commands + paste-lines + safety notes
node sprint/29-gitdoctor.mjs apply --plan         # prints plan only
# apply --confirm-untracked <N-from-plan>         # intentionally NOT run here; N=0 on this repo today
```
