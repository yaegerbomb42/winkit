# 25 — Dormancy hunter + safe archiver for `~/.winkit`

**Deliverables:** `sprint/25-dormancy.mjs` (506 lines, pure Node builtins) and
`sprint/25-dormancy.test.mjs` (179 lines, `node:test`, temp-fixture black-box
tests). Built incrementally: minimal symlink-safe `scan` first (run against
the real home, read back), then expanded to `plan`/`apply` + tests.

```bash
node sprint/25-dormancy.mjs scan  [--home H] [--quiet-days 7 --dormant-days 30 --ancient-days 90] [--json]
node sprint/25-dormancy.mjs plan  [--home H] [--out plan.json] [--json]   # read-only: writes only the plan file
node sprint/25-dormancy.mjs apply [--home H] --plan plan.json [--json]    # copy + sha256-verify ONLY
```

## Safety contract (why this tool can be trusted near user data)

1. **`scan`/`plan` never modify workspace state.** `plan` writes only its own
   JSON plan file. **`apply` copies; it never moves or deletes originals** —
   archival is copy-then-report. Deleting originals afterwards is a separate,
   documented human step (§4).
2. **Symlink-safe everywhere.** All walks are `lstat`-based and never follow
   links: in `scan` a symlink contributes only its own `lstat` size/mtime;
   in `plan`/`apply` symlinks are listed as `skippedLinks` and never copied
   or read through. (A symlink's *own* mtime still counts as worktree
   activity — creating a link is something that happened in the workspace —
   but its target's bytes are never counted.)
3. **`apply` executes only a previously generated plan** (tool+version
   checked), refuses a `--home` that disagrees with the plan's home, and
   re-validates every source (inside `<home>/workspaces` or the legacy
   `<home>/workspace`) and target (inside `<home>/archive`) path before
   touching it. Per file: source must still be a regular file hashing to the
   planned sha256 (`MISMATCH-SOURCE` otherwise, copy skipped); the copy must
   hash to the planned sha256 (`OK`/`MISMATCH-DEST`). Every run writes
   `ARCHIVE-MANIFEST.json` into each target dir.
4. **Idempotent:** a target whose existing manifest files all still verify is
   `SKIP`ped wholesale on re-apply (proven in tests).

## How scan works

Per workspace under `<home>/workspaces/*` (with `<id>.home` VM-home
satellites merged into their base id, and the legacy `<home>/workspace`
mapped to `default` when `workspaces/default` is absent, mirroring the
daemon's `resolveWorkspace`):

- **Bytes/files/links/errors** — recursive `lstat` walk (see above).
- **Newest mtime** — max over files, dirs, and links in the tree.
- **Run-journal activity** — both real layouts:
  - flat daemon layout `<home>/runs/<runId>.ndjson` matched via the sibling
    `<runId>.meta.json`'s `workspaceId` field (the real home uses this);
  - per-workspace dirs `<home>/runs/<id>/…/*.ndjson` when present.
  Newest = max journal *file* mtime (meta mtimes don't count as activity).
- **Last activity = max(worktree newest mtime, journal newest).**
- **Checkpoint presence** — the daemon's `ShadowCheckpointEngine` stores
  repos as `checkpoints/<sha256(worktreeAbsPath)[:16]>.git`; detection
  recomputes exactly that name (no directory guessing).
- **Classification** by age of last activity: `active <7d`, `quiet <30d`,
  `dormant <90d`, `ancient ≥90d` (all tunable via `--quiet-days` /
  `--dormant-days` / `--ancient-days`). Sorted by size descending.
  Totals include `dormant+ancient` bytes and **reclaimable bytes** =
  dormant+ancient *and* plan-eligible (protected rows excluded).

### Admin evidence (protected-workspace discovery)

The daemon's `isAdminWorkspace` reads **only** the `WINKIT_ADMIN_WORKSPACE`
env var (exact id or `prefix*` namespace). This tool's evidence sources, in
order: (1) that env var in its own process; (2) admin-ish keys in non-secret
top-level `<home>/*.json` config files (`sessions.json`/`auth.json`
deliberately excluded by name; values must match the workspace-id pattern
before being trusted or echoed). On this machine both sources are empty —
env unset, no admin keys — so protection is `default` + active/quiet +
journal-recent only, and the scan says so explicitly rather than implying
admin coverage it doesn't have.

## Plan & apply

`plan` covers **dormant + ancient** workspaces only. A workspace is listed as
**protected (never planned)** if any of: it is `default`; it is admin-flagged
(evidence above); its newest journal is inside the dormant threshold
(journal-recent guard, independent of the worktree-mtime path); or its class
is `active`/`quiet`. The plan JSON contains per-target
`{id, class, bytes, lastActivity, sourceDir, targetDir:
<home>/archive/<id>-<YYYYMMDD>/, files:[{rel,size,sha256}], skippedLinks}`
— sha256 streamed (`createReadStream` + `createHash`), rel paths posix-style,
regular files only (empty dirs are not represented; noted as a limit).

`apply --plan` then copies each planned file to the target, verifies hashes,
prints per-file `OK`/`MISMATCH-*`, and writes `ARCHIVE-MANIFEST.json`
(`{workspaceId, class, sourceDir, targetDir, appliedAt, files[…status],
totals}`) per workspace. Exit 1 if anything mismatched; originals are
untouched in all paths.

### 4. The human deletion step (documented, never automated here)

After an apply in which every file is `OK` and you have reviewed the
manifests, reclaiming the space is a manual decision, e.g.:

```bash
# 1. verify the archive really holds the data (sha256s in ARCHIVE-MANIFEST.json)
node sprint/25-dormancy.mjs scan --home ~/.winkit        # re-scan; archive/ is not rescanned as workspaces
# 2. spot-check one archived file by hand, then remove the ORIGINAL workspace:
rm -rf ~/.winkit/workspaces/<id>                          # ONLY after step 1, ONLY for archived ids
# 3. optionally remove its now-stale run journals/checkpoint repo the same careful way
```

This tool intentionally provides no `--delete` mode: copy-verify-report is
reversible, deletion is not, so they stay separate tools/hands.

## Tests (`node --test sprint/25-dormancy.test.mjs` → 4 pass, 0 fail)

Temp fixture home (black-box CLI runs, `utimes`/`lutimes`-aged trees):

- **ws1** — files aged 60d but journal recent ⇒ classified **active**
  (proves last-activity = max(worktree, journal), and the journal guard).
- **ws2** — dormant (40d), 5,000-byte binary + nested file, old journal,
  checkpoint dir named by the real sha256 scheme ⇒ `dormant`, `checkpoint:true`.
- **ws3** — ancient (100d), one real file + `escape` symlink to an outside
  dir holding a 2,000,000-byte file ⇒ scan bytes < 10,000 (trap not counted,
  `fileCount=1`), plan files = `["real.txt"]` with `skippedLinks:["escape"]`.
- **default** — ancient (120d) ⇒ classified ancient but **protected**; plan
  targets are exactly `[ws2, ws3]`; reclaimable = ws2+ws3 bytes.

Apply assertions: exit 0, `OK ws2`/`OK ws3`, archived bytes hash-equal to
originals, no `escape` in the archive, `ARCHIVE-MANIFEST.json` all-OK,
originals (and the outside trap file) byte-identical afterwards, symlink
original still present; re-apply → `SKIP ws2`, `SKIP ws3`, exit 0. Plus:
`apply` without `--plan` exits 2; `--ancient-days 35` reclassifies ws2 to
ancient while ws1 stays active.

One fixture subtlety worth knowing: aging a symlink with `utimesSync`
follows it and ages the *target*; the fixture uses `lutimesSync` to age the
link itself — the same distinction the scanner's `lstat` walks rely on.

## Real `~/.winkit` (read-only `scan` only — nothing was planned/applied there)

```
$ node sprint/25-dormancy.mjs scan
winkit dormancy scan — home /Users/yaeger/.winkit — thresholds active<7d quiet<30d dormant<90d ancient
admin evidence: none found (env unset, no admin keys in config) — protecting default + active only

WORKSPACE  CLASS  SIZE  FILES  JOURNALS  LAST ACTIVITY  CKPT  FLAGS
------------------------------------------------------------------------------------------------
default                         active    108.2 MB (113500962)    442  24 (2026-12-14)   2026-12-14  yes  default
u1f4bdb74a8d7-default           active    0 B (0)                 0  0 (2026-12-12)    2026-12-12  -
ws1                             active    0 B (0)                 0  0 (2026-12-12)    2026-12-12  -
------------------------------------------------------------------------------------------------
3 workspace(s), total 108.2 MB (113500962 B)
  active: 3 workspace(s), 108.2 MB (113500962 B)
dormant+ancient: 0 B (0 B) | reclaimable if archived (plan-eligible): 0 B (0 B)
```

Reading of this table: the real home is young — `default` (108.2 MB incl.
its `default.home` satellite, 442 files, 24 journals newest 2026-12-14,
checkpoint detected via the sha256 naming scheme) is active and protected;
the other two workspaces are empty shells 3 days old. **Nothing is dormant,
nothing is reclaimable, and no archive was created** (`~/.winkit/archive*`
does not exist after the run). `--json` confirms `adminEvidenceSources: []`
and `default`'s protected reasons (`default workspace`, journal-inside-
threshold, class=active).

## Limits

- Empty directories inside a workspace are not archived (file manifest only);
  a workspace of only empty dirs archives to an empty target + manifest.
- Journal matching for the flat layout needs a readable sibling
  `<runId>.meta.json`; orphaned `.ndjson` files are ignored (counted
  nowhere) rather than guessed at.
- mtime-based last-activity can be fooled both ways (a `touch` makes a
  dormant tree "active"; `cp -p` preserves old times on fresh copies) —
  which is why plan protection layers journal-recent and admin/default
  guards on top of the class, and why deletion stays manual.
- `archive/` targets are date-stamped at plan time; re-planning on a later
  day creates a second dated copy rather than merging (apply remains
  idempotent per plan).
