# 42 — Incremental workspace-content backup (closing the BootDrill-38 gap)

**Deliverables:** `sprint/42-wsbackup.mjs` (575 lines, pure Node builtins) and
`sprint/42-wsbackup.test.mjs` (**6 tests, 6 pass / 0 fail**). Built
incrementally: minimal content-addressed backup first (proved 1-new/1-reused
incrementality on a 2-file fixture), read back, then expanded to the full
`backup`/`restore`/`verify`/`gc` tool below. Reuses the safety discipline of
sprint/25 (lstat walks, protected secrets) and sprint/32 (verify-before-copy,
path re-validation, `COPYFILE_EXCL`).

## The gap this closes

Sprint 16 snapshots and the BootDrill-38 drill cover workspace **metadata**
(restore plans, journals, checkpoint refs). Sprint 25 archives **whole
dormant** workspaces. Neither backs up the **content of an active workspace**
incrementally — the files a Claude Code VM is editing right now. That is
exactly this tool:

```
state snapshot (16/38: what existed, journals, refs)
        +
content backup (42: the bytes themselves, deduplicated, restorable)
        =
full recovery: restore content blobs by rel path, then re-apply state
```

## Commands

```bash
node sprint/42-wsbackup.mjs backup  --workspace ws1 [--home ~/.winkit] --dest <root> [--exclude <pat> …] [--json]
node sprint/42-wsbackup.mjs restore --dest <root> --workspace ws1 --to <target> [--at <takenAt>] [--json]
node sprint/42-wsbackup.mjs verify  --dest <root> [--workspace ws1] [--json]
node sprint/42-wsbackup.mjs gc      --dest <root> [--apply] [--json]     # dry-run default
```

Exit codes: `0` ok · `1` failure/refusal · `2` usage.

## Storage design

```
<dest>/_blobs/<sha256>                      ONE content-addressed store, shared by all workspaces
<dest>/<workspace>/manifests/<takenAt>.json immutable manifest per backup run (history)
<dest>/<workspace>/manifest.json            copy of the latest manifest (pointer)
```

Manifest: `{tool, version, workspace, home, takenAt, excludePatterns,
files:[{rel,size,sha256,mtimeMs}], deletedSinceLast:[rel…],
skipped:[{rel,rule,category}], failures:[…],
totals:{files,bytes,newBlobs,reusedBlobs,deletedSinceLast(count),
skippedExcluded,skippedSecrets,failures}}`.

**Incrementality:** each run walks the live tree symlink-safe, hashes every
included file, and copies only blobs not already in the store. `backup v2`
in tests: 1 changed + 1 added ⇒ exactly **2 new blobs**, the unchanged file
**reused**, the deleted file recorded in `deletedSinceLast` — while its blob
stays (v1's manifest still references it; only `gc` ever deletes blobs, and
only when *no* manifest references them).

**Torn-file strategy (live workspaces are being written while we read):**
hash source → copy source to a temp blob → hash the temp → compare to the
pre-copy source hash. Mismatch means the file changed mid-backup: retry
**once** with a fresh source hash; a second mismatch **fails that file
loudly** — recorded in `manifest.failures`, no blob kept, backup exits 1.
This does not make a torn read impossible in principle (a file mutated
twice during the window can still slip or fail), but it converts silent
corruption into either a correct snapshot or a loud failure. The subsequent
restore re-hashes both blobs (pre-copy) and destinations, so a bad blob can
never silently become a "restored" file.

**Exclusions** (checked secret-first; every skip counted + listed by rule):
- **Secrets — never copied, `excluded-secret`:** `.env`, `.env.*`, `*.pem`,
  `*.pass`, `*.key`. User `--exclude` rules cannot un-exclude these.
- **User `--exclude`:** glob-ish (`name`, `name/`, `*.ext`, `a/b`, `a/b/`,
  globstar-prefix), reported as `user:<pattern>`.
- **Builtins** (the daemon's `STATIC_EXCLUDES` spirit): dirs `.git`,
  `node_modules`, `.next`, `dist`, `build`, `out`, `coverage`, `.cache`,
  `.turbo`, `__pycache__`, `.venv`, `venv`, `.pytest_cache`, `.winkit`;
  files `*.log`, `.DS_Store`. Pruned dirs are recorded once, contents neither
  counted nor read.
- Symlinks and non-regular files are skipped un-followed (`symlink` /
  `non-regular` categories).

**Restore** picks the latest manifest (or `--at <takenAt>`), verifies **all**
blob hashes before writing anything (any missing/corrupt blob refuses the
whole restore, naming the file; target not created), refuses unsafe rel
paths (32 discipline), requires a nonexistent-or-empty target, copies with
`COPYFILE_EXCL`, and re-hashes every destination.

**Verify** audits the store store-wide: referenced-set is computed from
*all* manifests (orphan judgement is never scoped), while missing/corrupt
reporting can be scoped with `--workspace`. Missing/corrupt/unparseable ⇒
exit 1; orphans are reported, not failures.

**GC** is dry-run by default with a printed plan; `--apply` deletes **only**
unreferenced 64-hex blobs (plus `.tmp-*` leftovers from interrupted copies),
recomputing the referenced set immediately before deleting, and **refuses
outright if any manifest is unparseable** (a referenced-set computed from a
half-read history could delete live blobs). Foreign files in `_blobs/` are
listed and always kept.

## Tests (real results: 6 pass, 0 fail)

Temp home+dest, black-box CLI:

1. **v1** — 3 files ⇒ 3 new blobs; `.env.local` listed `excluded-secret`,
   its sha256 absent from the store and from manifest files; `node_modules/`
   and `app.log` skipped by builtin rules.
2. **v2** — modify 1, add 1, delete 1 ⇒ `newBlobs=2, reusedBlobs=1,
   deletedSinceLast=["c.txt"]`, store now 5 blobs, latest-pointer = v2.
3. **Tamper** — appended byte to a blob ⇒ restore refuses naming
   `sub/b.txt` (`MISMATCH`), writes nothing; `verify` reports `CORRUPT`.
4. **Restore v1 (`--at`)** — tree sha256 map equals the original v1 hashes;
   no `.env.local` (never backed up ⇒ never restored).
5. **GC** — planted orphan blob + foreign file: dry-run lists only the
   orphan and deletes nothing; `--apply` removes only it (5 blobs remain),
   foreign file kept, `verify` still PASS.
6. **Non-empty target** restore refused, sentinel untouched.

## Real-home proof (source read-only; writes only to a temp dest, cleaned after)

Choice stated per instructions: `default` worktree is 68 KB / 9 files
(`du`), well under 500 MB, so it was backed up as-is. (Its sibling
`default.home` VM-home — 105 MB, Chromium profile etc. — is outside
`workspaces/default/` and out of scope for content backup by design.)

```
$ node sprint/42-wsbackup.mjs backup --workspace default --home ~/.winkit --dest $TMP/dest
backup default @ 2026-12-16T03:01:39.845Z
  files=4 bytes=25240 newBlobs=4 reusedBlobs=0 deletedSinceLast=0
  skipped(excluded=1 secret=0) failures=0
  SKIPPED[excluded/builtin:.winkit/] .winkit
backup PASS                      (wall time 0.079s measured around the spawn)
$ verify → PASS (4 referenced, 4 checked, 0 orphans)
$ restore (latest) → restore PASS — 4/4 files copied and re-hash-verified
```

Spot-verification of the 3 largest **backed-up** files (source = manifest =
restored, all equal):

```
OK  snake/index.html                                  13092B sha=3dc41453d78f…
OK  snake.html                                        10586B sha=15f9eafdcd28…
OK  .playwright-mcp/page-2026-12-12T18-45-15-651Z.yml 1560B sha=27a94f1e714b…
```

One honest nuance the first spot-check surfaced: the largest file in the
tree overall is `.winkit/models.json` (12,178 B) — inside the `.winkit/`
directory the builtin rules exclude (daemon runtime state, same spirit as
the checkpoint engine's `STATIC_EXCLUDES`). It is *listed* as skipped, not
silently lost; if model/context state inside a workspace ever needs content
backup too, that is a deliberate rule change, not a bug. Temp dest/staging
were deleted after quoting; no writes were made to `~/.winkit`.

## Retention guidance

- **Manifests are cheap history — keep them.** One small JSON per run; they
  are the only record of what each generation contained (and of deletions).
  Pruning manifests is what makes blobs orphaned, so prune manifests only
  together with a following `gc`.
- **Blobs deduplicate globally** across runs *and* workspaces (identical
  content = one file). Storage grows by unique content only; edited files
  cost one new blob per version retained.
- **GC policy:** run `gc` dry-run regularly (it is read-only and prints the
  exact deletion list); `--apply` only when the plan matches expectations.
  Suggested rhythm: keep manifests for N days you care about (e.g. 30),
  delete older manifest files by hand, then `gc --apply` to reclaim blobs
  no surviving manifest references. Never delete blobs directly — verify
  afterwards.
- Pair with state snapshots (16/38) for full recovery: restore content from
  the generation you want, then re-apply the state snapshot of the same era.

## Limits

- **Torn reads are mitigated, not eliminated** (see strategy above: one
  retry, then loud per-file failure). A file rewritten continuously may
  legitimately fail every backup until it settles; the manifest says so.
- **No deletion propagation to blobs by backup itself** — retention is
  `gc`'s explicit job; until then the store only grows (by unique content).
- **Exclusions are policy, not encryption:** excluded secrets are simply not
  copied (good), but backed-up files are stored in plaintext blobs —
  the dest root's filesystem permissions are the confidentiality boundary.
- **Modes/ownership/timestamps** of restored files are fresh copies'
  (contents and rel paths are what's preserved); empty dirs and symlinks
  are not represented (consistent with 25/32).
- Backup trusts an existing blob's *name* (content address) without
  re-hashing on reuse — a corrupted blob is caught by `verify`/restore
  pre-checks, not silently healed. Healing would be a re-copy from source,
  which restore deliberately refuses to do (source may be the torn one).
- Concurrent backups of the same workspace to the same dest are not locked;
  run one at a time (the daemon's per-workspace `KeyedMutex` spirit, manual
  here).
