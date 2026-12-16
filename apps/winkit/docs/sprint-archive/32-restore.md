# 32 — Restore: closing the dormancy lifecycle (scan → plan → apply → verify → restore)

**Deliverables:** `sprint/32-restore.mjs` (326 lines, pure Node builtins) and
`sprint/32-restore.test.mjs` (6 tests, **6 pass / 0 fail**). Built
incrementally — minimal verify-only version first (proved OK/MISMATCH naming
and exit codes on a synthetic archive), read back, then expanded. It consumes
exactly the archive format `sprint/25-dormancy.mjs apply` writes:

```
<archive>/ARCHIVE-MANIFEST.json
{ tool:"25-dormancy", version:1, workspaceId, class, sourceDir, targetDir,
  files:[{ rel:"sub/a.txt", size:123, sha256:"<64 hex>", status:"OK" }, …], totals:{…} }
```

(`path`/`bytes` accepted as aliases for `rel`/`size`; entry `status` is not
trusted — hashes are re-derived and compared, never believed.)

## The lifecycle

```
            ┌──────────────────────────────────────────────────────────────┐
            │  25-dormancy.mjs (sprint/25)          32-restore.mjs (here)   │
            │                                                              │
  scan ───► plan ───► apply ───► archive ───► verify ───► restore ───► tree │
  (read-    (read-    (COPY +    +MANIFEST   (hash audit  (copy to    byte- │
   only)     only)     sha256-               extras =    fresh/empty  ident-
                       verify)               warnings)   target only) ical  │
            │                                                              │
            └─ originals untouched at every arrow ─────────────────────────┘
                              │
                    ✋ MANUAL, DELIBERATE GAP ✋
            deleting the original workspace after a verified restore/archive
```

Every automated step is copy-or-read; **no step in either tool moves or
deletes an original**. The gap in the middle is the point: a human reviews
the manifest, confirms the copy (today: `32 verify`), and only then removes
originals by hand (`rm -rf <home>/workspaces/<id>` — documented in
`25-dormancy.md` §4, deliberately not a flag here). Restore closes the loop
in the other direction: an archive can be turned back into a plain directory
tree, byte-identical, without ever touching the live `~/.winkit`.

## Commands & safety rules

```bash
node sprint/32-restore.mjs verify  --archive <dir> [--json]
node sprint/32-restore.mjs restore --archive <dir> --to <targetDir> [--force-empty-check] [--json]
```

Exit codes: `0` ok (warnings allowed) · `1` refusal/failure · `2` usage.

**Verify-before-copy (restore):** the full archive is hashed against the
manifest *first*. Any `MISSING` / `MISMATCH` / `UNSAFE` / `NOT-REGULAR` /
`INVALID-ENTRY` / `DUPLICATE` entry refuses the whole restore — target is
not even created (test-proven). Only then are files copied (`COPYFILE_EXCL`)
and every destination re-hashed.

**Target guard:** target must not exist, or exist as an *empty* directory
(re-listed at restore time). There is deliberately **no overwrite flag**:
`--force-empty-check` merely records the caller's explicit assertion that
the target is empty — emptiness is always re-verified, and a non-empty
target is refused with and without the flag (test-proven). Symlinked or
non-directory targets are refused too.

**Path safety (same discipline as 25, applied in both directions):** every
manifest path must be a relative posix path — no absolute/drive-letter, no
`\`, no empty/`.`/`..` segments, never the reserved `ARCHIVE-MANIFEST.json`
— must resolve inside its base, and **no symlink component** (`lstat` at
every level) may appear in the archive path or the target path. A tampered
manifest entry like `../evil.txt` is `UNSAFE` in both commands.

**Verify extras:** regular files (or symlinks, listed un-followed) found in
the archive but absent from the manifest are `WARN extra-file` — exit stays
0, and restore never copies them.

## Tests (real round-trip, `node --test sprint/32-restore.test.mjs` → 6 pass, 0 fail)

The fixture archive is produced by **actually running 25's plan+apply** on a
temp home (`oldws` dormant at 40d: `a.txt`, `sub/b.bin` 3,000 B,
`sub/deep/c.txt`; `default` ancient-but-protected), then:

1. **Round-trip** — `verify PASS — 3 file(s)`; `restore PASS — 3/3`; restored
   tree sha256 map deep-equals the original; no manifest leaks into the tree;
   original workspace unchanged.
2. **Tamper** — appended byte to archived `a.txt` ⇒ verify `MISMATCH a.txt`
   exit 1; restore `REFUSED` naming it, target **never created**.
3. **Missing** — deleted archived `sub/deep/c.txt` ⇒ `MISSING sub/deep/c.txt`.
4. **Traversal** — manifest edited to add `../evil.txt` ⇒ `UNSAFE ../evil.txt`
   in both commands; nothing written outside.
5. **Non-empty target** — refused (exit 1, sentinel file untouched), still
   refused with `--force-empty-check`; pre-created *empty* target restores fine.
6. **Extra file** — stray `stray.txt` in archive ⇒ verify `WARN stray.txt`,
   exit 0; restore succeeds and never copies it.

## End-to-end drill (synthetic temp home — real `~/.winkit` untouched)

`scan` found nothing dormant on the real home (25's result: 3 active
workspaces, 0 B reclaimable), so the drill builds the structure in a temp
home: `oldws/{a.txt, sub/b.bin}` + `runs/oldws/run1.ndjson`, all touched to
2026-01-01. Real transcript (paths shortened):

```
=== SCAN ===     oldws  ancient  4.0 KB (4102)  2 files  1 journal (2026-01-01)  PLAN-ELIGIBLE
                 reclaimable if archived: 4.0 KB (4102 B)
=== PLAN ===     PLAN oldws (ancient) → …/home/archive/oldws-20261215 [2 file(s)]
=== APPLY ===    OK oldws: 2/2 files verified      OK a.txt · OK sub/b.bin
=== VERIFY ===   OK a.txt · OK sub/b.bin · verify PASS — 2 file(s), 0 warning(s)
=== RESTORE ===  restore PASS — 2/2 files copied and re-hash-verified
=== COMPARE ===
  b6a98d9c…51060  a.txt        (original == restored)
  f302957d…20382  sub/b.bin    (original == restored)
TREES_IDENTICAL        (diff -r also clean)
```

All five stages ran with the real CLIs (`25-dormancy.mjs` scan/plan/apply,
then `32-restore.mjs` verify/restore); the temp drill tree was deleted
afterwards. Nothing in the real `~/.winkit` was modified (no `archive/`
exists there; 25 was only ever run read-only against it).

## What remains manual / out of scope

- **Deleting originals** after archival (and stale journals/checkpoints) —
  manual, forever, by design (see diagram). Restore makes this safe to do
  *eventually*, never automatic.
- **Restoring into a live workspace slot** (`~/.winkit/workspaces/<id>`) is
  just "restore `--to` a fresh/empty path" — the doc says which path is
  yours to choose; the tool won't guess it, and won't overwrite a live tree.
  Empty dirs, symlinks, and file modes/ownership from the original tree are
  not preserved (25's manifest is regular-files-only; restore recreates
  exactly those bytes at exactly those relative paths).
- **Archive ≠ backup scheduling**: dated archive dirs accumulate; pruning
  old archives is again a human call (`verify` first, then delete by hand).
- Manifests from a *partially* failed 25 apply contain non-OK statuses;
  32 ignores the recorded status and re-derives truth from hashes — a
  manifest entry whose file verifies OK restores even if 25 once reported
  trouble copying it, and vice versa.

## Verification summary

`node --check` clean on both files; `node --test sprint/32-restore.test.mjs`
→ **6 tests, 6 pass, 0 fail**; drill above byte-identical both directions
(archive→restore hashes listed). No source outside `sprint/32-*` edited; no
real containers, no deletes (test/drill cleanup removed only the temp dirs
they themselves created outside `~/.winkit`).
