# 31 — Backup drill results (`31-backupdrill.mjs`)

Proves the BUILDER-16 snapshot machinery (`createSnapshot`, `verifyManifest`,
`restoreSnapshot`, `hashFile` — imported from `./16-update.mjs`, never
reimplemented here) actually works against the **real** state home, without
writing a single byte to it.

```bash
node sprint/31-backupdrill.mjs            # human report, exit 0 = PASS
node sprint/31-backupdrill.mjs --json     # JSON report only
node sprint/31-backupdrill.mjs --home ~/.winkit --in-place-snapshots   # keep snapshot in <home>/snapshots/
```

Exit codes: `0` drill PASS · `1` drill/invariant FAIL · `2` usage error.
Defaults: snapshot parent is a fresh temp dir (never `<home>/snapshots/`),
restore target is a second temp home, everything under the temp root is
removed afterwards and verified gone (`--keep-temp` to inspect).

## How the drill works

1. Hash the critical files (`sessions.json`, `autonomous.json`, `scheduler.json`
   where present) and list `<home>/snapshots/` — the "before" picture.
2. `createSnapshot(home, tempParent)` — the imported 16-update snapshot.
3. `verifyManifest(snapshotDir)` on the copy (100/100 hashes rechecked).
4. Assert the manifest contains **no** secret-shaped paths
   (`agent-env/**`, `*.pass`, `*.sock`, `.env*`).
5. `restoreSnapshot(snapshotDir, secondTempHome)`.
6. Compare: critical JSON files parse + deep-equal vs originals;
   `runs/*.ndjson` count and newest-file sha256 (newest defined on the
   original side — `copyFile` does not preserve mtimes on restore).
7. **Fuzz:** copy the snapshot, flip one byte in a snapshotted file
   (`sessions.json` preferred), assert `verifyManifest` reports a mismatch
   naming that file **and** `restoreSnapshot` refuses without writing it.
8. Re-hash the original critical files ("byte-identical after"), re-list
   `<home>/snapshots/` (untouched), delete the temp root, verify it's gone.

Any invariant failure halts the drill as FAIL with the offending check named.

## Real drill results (this machine, `~/.winkit`, 2026-12-16)

JSON run (`--json`, exit 0, **15/15 checks PASS**):

| Measure | Result |
|---|---|
| Snapshot | **100 files, 7,484,206 bytes**, 57 skipped policy entries |
| Durations | snapshot 36ms · verify 6ms · restore 27ms · compare 1ms · fuzz 26ms · **total 118ms** |
| Manifest verify | 100/100 hashes OK on the snapshot copy |
| Restore | 100/100 files, 7,484,206 bytes into the second temp home |
| `sessions.json` | present, 3,129 bytes, sha256 `2df0f3e0ed42…`, parse + deep-equal after restore |
| `autonomous.json` / `scheduler.json` | **absent on this home** at drill time — correctly reported `absent-both`, not a failure |
| `runs/*.ndjson` | original 24 = restored 24; newest `036baf73-…ndjson` sha256 `01058ced942b…` match |
| Secret exclusion | no `agent-env/`, `*.pass`, `*.sock`, `.env*` paths in manifest |
| Fuzz | 1 byte flipped in snapshot copy of `sessions.json` → verify detects mismatch **naming `sessions.json`**, restore refuses and writes nothing |
| Original untouched | critical files byte-identical pre/post; `<home>/snapshots/` listing unchanged (still absent — drill snapshot lived in temp) |
| Cleanup | drill temp dir removed and verified gone (`winkit31-drill-*` residue: none) |

## What the safety net now provably covers

- **Snapshot → verify → restore is real, not theoretical.** The exact
  functions `16-update.mjs --apply` will use were exercised against the live
  home shape (100 files incl. `runs/`, workspace `.winkit` metadata,
  `.claude/projects` transcripts) and reproduced it byte-for-byte.
- **Corruption is detected and refused.** A single flipped byte in the
  snapshot copy is caught by hash verification with the filename named, and
  restore will not write a tampered file set. Restore-before-verify is
  impossible in this code path.
- **The drill itself is side-effect-free on the real home** — proven by
  pre/post hashes and the unchanged `snapshots/` listing, not just claimed.
- **Secret-shaped material stays out of snapshots** (16-update policy,
  drill-asserted): per-run agent env files, VNC passwords (`*.pass`), sockets,
  and `.env*` files never enter a manifest.

## What it still does not cover

- **Workspace content is excluded by design** (16-update policy, drill
  respects it): project files under `workspaces/<id>/`, VM-home caches,
  checkpoint payloads, `logs/`, `pool/`, `image/` are *not* snapshotted and
  *not* restored. This drill proves metadata/state recovery, not a full
  disk backup — keep Time Machine/restic for content.
- **Credential-adjacent top-level files ARE included** by the 16-update
  policy and were in this drill's (temp, deleted) snapshot:
  `auth.json`, `auth.secret`, `token`, `vault.enc`, `vault.key` (names only;
  values never printed, only sha256/size/mode in the manifest, snapshot files
  `0600`). Be aware before a real `--apply`: its retained snapshot under
  `~/.winkit/snapshots/` will contain copies — protect/encrypt that disk,
  and consider tightening the 16 policy if that is not acceptable.
- **Restore preserves bytes and modes, not mtimes.** Harmless for replay
  (journals order by `seq`/internal timestamps), but "newest file" logic must
  be anchored on the original side — the drill does exactly that (this bug
  was caught by the drill's first real run: FAIL on runs comparison, fixed
  in the drill, re-run PASS).
- **Live-daemon writes during the drill window can FAIL it** (snapshot hash
  mismatch inside `createSnapshot`, or `original-unchanged` trips). That is
  honest signal, not a drill bug: re-run when idle and never `--apply` on
  the back of a FAIL.
- **Not proven:** that the daemon boots cleanly pointing `WINKIT_HOME` at a
  restored copy (a good future drill step), the git/npm/restart half of
  16-update (covered by its unit tests, not by this drill), Docker/VM
  container state, and multi-byte/correlated corruption (one-byte flip is a
  sample; sha256 avalanche is the actual guarantee).
- The default drill snapshot is **deleted with the temp dir** — this proves
  recoverability; it is not itself your backup. `--apply` snapshots are the
  retained ones.

## Run this before any future `--apply` update

```bash
# 1. Drill first (must print PASS and exit 0; re-run when idle if it FAILs
#    with "CHANGED during drill" — a live write, not a snapshot defect):
node /Users/yaeger/Desktop/winkit/apps/winkit/sprint/31-backupdrill.mjs --home ~/.winkit

# 2. Only then, the real update (its own snapshot + rollback machinery):
node /Users/yaeger/Desktop/winkit/apps/winkit/sprint/16-update.mjs --apply --platform launchd
```

Options: `--home <dir>`, `--in-place-snapshots` (snapshot kept under
`<home>/snapshots/` for inspection — the one sanctioned real-home write),
`--keep-temp`, `--temp-root <dir>`, `--json`, `-h/--help`.
