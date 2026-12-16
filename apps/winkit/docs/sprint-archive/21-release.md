# RELEASE BUILDER-21 — `sprint/21-release.mjs`

Status: **built, run, and tested** in this repo (temp pack created under
`/tmp`, verified, tamper-tested, then deleted). `--apply-bump` is implemented
but was **not** run during testing — `public/winkit.mjs` still reads
`const VERSION = "0.2.0";` (verified by grep + empty `git diff` after tests).

Built incrementally, as instructed: minimal `plan`-only version first
(`node --check` OK, plan output read back), then expanded to pack/verify/bump.
One real bug was found and fixed in that loop (see “Bug found” below).

---

## 1. Design

Single file, **pure Node builtins** (`node:child_process`, `node:crypto`,
`node:fs`, `node:path`, `node:url`). The only external commands are read-only
`git` (`rev-parse`, `branch --show-current`, `status --porcelain`,
`describe --tags --abbrev=0`, `log`, `ls-tree`) plus a report-only
`node --check`. No network, no edits except the guarded `--apply-bump` path.

| Command | Behaviour |
|---|---|
| `plan` (default, dry-run) | VERSION from `public/winkit.mjs` (`/^const VERSION = "…";$/m`), branch + HEAD sha, latest tag (`git describe --tags --abbrev=0`; **“no tags yet” handled honestly** — counts fall back to all reachable commits and says so), commits since tag grouped `feat/fix/docs/chore/other` by subject prefix, dirty tree summarized by area with **`sprint/` excluded and counted separately**, checklist: daemon-path canonical on disk vs in HEAD, and a live `node --check` result (report only). Writes nothing. |
| `pack --out <dir> [--allow-dirty]` | Refuses on a dirty (non-sprint) tree unless `--allow-dirty` (exit 1, areas printed). Creates `<out>/winkit-<version>-<shortsha>/` with the shippable set actually copied: `public/winkit.mjs`, `shared/`, `vm/`, `scripts/`, `package.json`, `package-lock.json`, `.env.example`, `sprint/10-README.md` **as `README.md`**, generated `CHANGELOG.md` (grouped commits + range noted), and `MANIFEST.json` `{version, sha (full), shortSha, builtAt ISO, branch, tag, range, dirty, dirtyAreas, skipped, files:[{path,bytes,sha256}]}`. Deny-list enforced during the walk (`.env*` except `.env.example`, `node_modules`, `.next`, `_next`, `.winkit`, `__pycache__`, `*.pyc`, `logs`, `out`, symlinks skipped+reported). Refuses to overwrite an existing bundle dir. Re-verifies every hash after copy; failure leaves the bundle in place but exits 1 (“do not ship”). `MANIFEST.json` is deliberately not listed inside itself. |
| `verify --dir <packeddir>` | Re-hashes every manifest entry (with a path-escape guard), prints `OK`/`MISSING`/`MISMATCH` per file + summary, **exits non-zero on any bad entry**. |
| `--bump patch\|minor\|major` | Prints the exact `-`/`+` VERSION lines only. Refuses non-plain-`x.y.z` versions. |
| `--bump <level> --apply-bump` | Prints the diff lines, then edits **only** the VERSION line — and only if `^const VERSION = "…";$` matches **exactly once**; re-reads and verifies post-write. (Not run in testing, per instructions.) |

Dirty definition is consistent between `plan` and `pack`: `sprint/` entries
are excluded from “dirty” (they are planning specs, in this repo currently one
untracked `sprint/` porcelain entry) and reported as a separate count. With
`--allow-dirty`, the dirty state and areas are recorded in `MANIFEST.json`.

### Bug found during the incremental loop

First `plan` run after the tree gained a modified tracked file printed a bogus
area `pps/ (other dir)`. Root cause: `git()` used `.trim()` on whole stdout,
which ate the leading space of the first `git status --porcelain` line
(`" M apps/…"` → slice(3) → `"pps/…"`) — harmless while the first entry was
the staged rename (`"R …"`), wrong once a worktree-modified file was first.
Fixed by trimming trailing whitespace only, with a regression note in code.

---

## 2. Real dry-run output (this repo, at writing time)

```text
$ node --check sprint/21-release.mjs && echo CHECK-OK
CHECK-OK
$ node sprint/21-release.mjs plan
winkit release plan (dry-run — nothing written, nothing committed)
  app root        : /Users/yaeger/Desktop/winkit/apps/winkit
  version (daemon): 0.2.0   [const VERSION in public/winkit.mjs]
  branch          : main   HEAD 70848f0
  latest tag      : no tags yet
  commits counted : 230  (range: HEAD — no tag, all reachable commits)
    feat  : 46
    fix   : 14
    docs  : 1
    chore : 10
    other : 159
  dirty tree      : DIRTY (non-sprint) — 4 entries; sprint/ excluded: 1 entry (planning specs, not release dirt)
    (app root files)         1
    public/                  1
    scripts/                 1
    tests/                   1
  checklist:
    daemon path canonical on disk (public/winkit.mjs, no root winkit.mjs): YES (public:present root:absent)
    daemon path canonical in HEAD (committed):                              NO — rename not yet in HEAD (check staged index)
    node --check public/winkit.mjs:                                          PASS
  note: no tags yet — changelog range would be all reachable commits; tag a release (e.g. v0.2.0) to start incremental ranges.
```

Reading the dirty areas honestly (from `git status --porcelain` at capture):
`(app root files)` = `package.json` modified (by a parallel sprint agent, not
this task); `public/` = the pre-existing staged rename
`winkit.mjs → public/winkit.mjs`; `scripts/` = untracked
`scripts/supervisor.mjs`; `tests/` = untracked `tests/supervisor.test.mjs`.
`sprint/` excluded = the single untracked `apps/winkit/sprint/` entry.

And the two honest consequences: **there are no tags in this repo**, so the
230-commit github.io history is the changelog range; and the daemon path is
canonical on disk but **not yet in HEAD** (the rename is staged, uncommitted).

```text
$ node sprint/21-release.mjs --bump patch
- const VERSION = "0.2.0";
+ const VERSION = "0.2.1";
bump: dry-run only — no file edited. Re-run with --apply-bump to apply this one-line change.
$ node sprint/21-release.mjs --bump minor   →  + const VERSION = "0.3.0";
$ node sprint/21-release.mjs --bump major   →  + const VERSION = "1.0.0";
$ node sprint/21-release.mjs --bump bogus   → release21: --bump requires patch|minor|major   (exit 1)
$ node sprint/21-release.mjs --apply-bump   → release21: --apply-bump requires --bump …       (exit 1, nothing edited)
```

## 3. Pack + verify test transcript (in `/tmp`, since deleted)

```text
$ node sprint/21-release.mjs pack --out /tmp/winkit-rel-test-21        # dirty tree
release21: refusing to pack a dirty tree (4 non-sprint entries, sprint/ excluded: 1).
    (app root files)         1
    public/                  1
    scripts/                 1
    tests/                   1
release21: commit/stash those changes, or pass --allow-dirty …        (exit 1)

$ node sprint/21-release.mjs pack --out /tmp/winkit-rel-test-21 --allow-dirty
pack: /tmp/winkit-rel-test-21/winkit-0.2.0-70848f0
  version 0.2.0  sha 70848f0  tag none (no tags yet)  commits 230
  files 29  total 1288242 bytes  skipped 1: vm/__pycache__
  verifying hashes after copy…
  OK       .env.example  (2724 bytes)
  OK       CHANGELOG.md  (19023 bytes)
  OK       package-lock.json  (288095 bytes)
  OK       package.json  (1268 bytes)
  OK       public/winkit.mjs  (760331 bytes)
  OK       README.md  (23381 bytes)
  OK       scripts/… (12 files incl. scripts/supervisor.mjs from a parallel sprint)
  OK       shared/… (3 files)
  OK       vm/… (8 files)
verify: 29/29 OK, 0 bad — version 0.2.0 sha 70848f0
pack: OK — use 'node sprint/21-release.mjs verify --dir …' to re-check.   (exit 0)

$ node sprint/21-release.mjs verify --dir /tmp/winkit-rel-test-21/winkit-0.2.0-70848f0
verify: 29/29 OK, 0 bad — version 0.2.0 sha 70848f0                      (exit 0)

$ printf 'x' >> …/shared/tool-risk.mjs   # tamper test
  MISMATCH shared/tool-risk.mjs  (expected 2164B sha256 78fff53a78d5…, got 2165B 4ca920cc2d9e…)
verify: 28/29 OK, 1 bad                                                 (exit 1)

$ rm …/vm/winkit_daemon.py               # missing test
  MISSING  vm/winkit_daemon.py  (not in bundle)
verify: 27/29 OK, 2 bad                                                 (exit 1)

$ rm -rf /tmp/winkit-rel-test-21         # temp pack deleted; ls confirms: No such file or directory
```

`CHANGELOG.md` inside the test bundle was 19,023 bytes: header with version,
full sha `70848f04c0a451cca1a16e704068cd7d5bb14d6b`, branch `main`, the
“no tags yet — all 230 reachable commits” range note, then grouped
`feat (46) / fix (14) / docs (1) / chore (10) / other (159)` subject lines
with short hashes. `MANIFEST.json` recorded `builtAt` ISO, `tag: null`,
`range: "HEAD (no tags yet)"`, `dirty: true` with the four areas,
`sprintExcludedFromDirty: 1`, and `skipped: ["vm/__pycache__"]`. No `.env*`
(real), `node_modules`, `~/.winkit`, or `_next`/`.next` content was in the
bundle — the find listing showed exactly the 29 manifest files plus
`MANIFEST.json`.

Post-test source check: `grep -n 'const VERSION' public/winkit.mjs` →
`35:const VERSION = "0.2.0";` and `git diff -- public/winkit.mjs` empty —
the `--apply-bump` path was implemented and guard-tested (refusals above)
but **never applied**.

## 4. Usage for the actual release (when a human says go)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/21-release.mjs --bump patch            # preview
node sprint/21-release.mjs --bump patch --apply-bump   # one-line VERSION edit; commit it
node sprint/21-release.mjs plan                    # confirm clean tree (commit the rename + sprint work first)
node sprint/21-release.mjs pack --out /path/to/releases   # refuses if still dirty
node sprint/21-release.mjs verify --dir /path/to/releases/winkit-<version>-<shortsha>
git tag v<version>                                 # after packing; future ranges become incremental
```

Recommendation: tag this first release (`v0.2.0`) once the staged rename and
sprint land — until then every changelog is the full 230-commit history,
which is honest but noisy (159 of 230 subjects have no conventional prefix).
