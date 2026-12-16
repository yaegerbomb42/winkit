# 60 — Store inventory: every winkit backup/state store, classified

**Deliverable:** `sprint/60-stores.mjs` (pure Node builtins, **read-only
everywhere**) + `sprint/60-stores.test.mjs` (**5 tests, 5 pass**). Built
incrementally: minimal state-home sizing first (run on the real home, read
back), then expanded to all seven store kinds. It reuses sprint/51's
discovery shapes and sprint/46's `CREDENTIAL_RE`; sprint/58 (EncBundle)
**had landed** — its v1 header format (`{"v":1,"kdf":"scrypt",…,"tool":
"sprint/58"}` as JSON line 1) was read from `sprint/58-encbundle.mjs` and is
parsed header-only: never decrypted, no passphrase involved.

```bash
node sprint/60-stores.mjs [--home H] [--dest <root> …] [--extra-root <dir> …]
                          [--now ISO] [--json] [--out-md report.md] [--fail-on-unencrypted-credentialed]
```

## What it inventories

| Kind | Identified by | Encryption status |
|---|---|---|
| `state-home` | `<home>` itself: per-subdir bytes/files/newest + root credential filenames (`vault.enc`, `auth.secret`, `token`, `sessions.json`, `*.secret`) | `plaintext-store` (live home; reported separately, never in the risk list) |
| `home16` | `<home>/snapshots/*/manifest.json` | `plaintext-store` |
| `arch25` | `<home>/archive/*/ARCHIVE-MANIFEST.json` | `plaintext-store` |
| `ws42` | `--dest/<ws>/manifests/*.json` (+ `<dest>/_blobs/`) | `plaintext-store` |
| `core46` | `--dest/<timestamp>/manifest.json` (+ `<dest>/_blobs/`) | `plaintext-store` |
| `wkenc` | `*.wkenc` under searched roots — **header line only** | `encrypted-bundle` (header parses) / `unknown` (doesn't) |
| `plain-backup` | `winkit*` tar/dir names under `--extra-root` | `plaintext-store` |
| `unknown-dest` | dest root with `_blobs/` but no recognizable manifests | `unknown` |

Dest search roots: explicit `--dest` flags plus `<home>/backups` when
present. The filesystem is **not** scanned wholesale; the home walk for
`.wkenc` prunes state dirs (`workspaces/`, `checkpoints/`, `image/`, …).

**Classification gotcha found by the bootstrap drill:** 42's latest-pointer
`<ws>/manifest.json` looks exactly like a 46 timestamp dir's manifest.
Discriminators now applied: date-stamp dir names (`20261216T…Z`, 46's real
`timestampStamp` format), 46's `kind:"winkit-core-backup"` vs 42's
`tool:"42-wsbackup"`, and a `manifests/` sibling ⇒ ws42 workspace, never
core46. (First bootstrap run misclassified; fixed and regression-covered by
the fixture tests, which plant both shapes in separate dests.)

**Credential-bearing evidence (documented, per kind):**
- `core46`: the manifest's own `credentialBearing[]` field (46 computes it
  via `CREDENTIAL_RE`) — plus path heuristics over listed files.
- `home16`/`arch25`/`ws42`: path heuristics over manifest-listed files
  (`CREDENTIAL_RE` from 46 + secret-name patterns `.env*`, `*.pem`,
  `*.pass`, `*.key`).
- `plain-backup`: filename heuristic only (`secret|credential|token|vault`
  in the name) — labelled as such.
- `state-home`: root filenames (`vault.enc`, `vault.key`, `auth.secret`,
  `token`, `sessions.json`, `*.secret`) — names only, contents never read.

**Per store:** kind, path, total bytes, file count, manifest count, blob
count (CAS stores), newest/oldest manifest age, `stale` (>30d since newest
manifest), credential flag + evidence, encryption status, and a permissions
note (dir mode octal; ⚠ when group/world bits are set).

**Rollup:** state-home bytes; **total backup bytes** (dest roots deduped so
a root hosting both shapes counts once); **duplicate-blob waste** across
plaintext CAS stores computed *from manifest hashes only* (same sha in N
stores ⇒ `size × (N−1)` reclaimable by keeping one copy); **stale stores**;
and the actionable **risk list** — unencrypted credential-bearing stores
(state-home excluded by design; it is reported in its own section).

Exit `0` always on success (report-only); `--fail-on-unencrypted-credentialed`
exits `1` iff the risk list is non-empty (for CI/cron gates).

## Tests (real results: 5 pass, 0 fail)

Temp fixture planting every kind: snapshot w/ `auth.secret` manifest file,
40d-old archive (stale), ws42 dest (2 blobs), core46 dest (0755 mode,
`credentialBearing:["auth.json"]` manifest field, **same shared blob** as
42), fake `.wkenc` (real 58 header line + garbage body), `winkit-backup-2026.tar.gz`
+ `winkit-old/` dir under an extra root. Asserts: detection/classification/
counts per kind, credential propagation (field and heuristic), wkenc header
fields (`tool:"sprint/58"`, `kdf:"scrypt"`, createdAt age), risk list =
{home16, core46} exactly (wkenc and live state-home excluded), waste ==
shared blob size, ABSENT reporting when kinds aren't planted/searched,
fail-on-risk exit codes both ways, `--out-md` contents.

## Real run: the honest finding (nothing exists yet)

Against the real `~/.winkit` today: **every backup kind is ABSENT** —
no `<home>/snapshots/`, no `<home>/archive/`, no `<home>/backups/`, no
`.wkenc` anywhere searched. The state home itself: 110.2 MB / 565 files
(workspaces 108.2 MB incl. `default.home` satellite; runs 443 KB;
image 98 KB; checkpoints 37 KB), mode `0700`, credential-bearing by filename
evidence (`auth.secret`, `sessions.json`, `token`, `vault.enc`, `vault.key`
present). That absence *is* the finding: backups don't exist until someone
runs 42/46/16 — this inventory is the tool you run the day after.

## Bootstrap proof (temp dests; real home read-only, cleaned up after)

Created real stores under a temp root with the actual sibling CLIs —
42 backup of `default` (4 files, 25,240 B, 4 blobs) and **46 core backup**
(315 files, 10,411,872 B in 67 ms, 208 blobs) — plus a fake `.wkenc` header
file, then inventoried:

```
── ws42 ──    bytes=27.2 KB files=6 manifests=1 blobs=4  enc=plaintext-store
             credentialBearing=false
── core46 ──  bytes=9.9 MB files=209 manifests=1 blobs=208  enc=plaintext-store mode=0700
             credentialBearing=true
               [manifest credentialBearing: auth.json; auth.secret; local-pair;
                run/default/proxy-token; token; vault.enc; vault.key; …]
── wkenc ──   bytes=318 B  enc=encrypted-bundle  mode=0644 ⚠ accessible
             header={"v":1,"kdf":"scrypt","createdAt":"…","tool":"sprint/58"}

ROLLUP
  total backup bytes: 9.9 MB (10431417)
  duplicate-blob waste across CAS stores: 0 B     (42/46 contents are disjoint — no shared shas)
  unencrypted credential-bearing stores (ACTIONABLE RISK LIST): 1
    ! core46 … [auth.json; auth.secret; local-pair; run/default/proxy-token; token; vault.enc; vault.key]
```

This is the inventory working as intended **on first contact with real
stores**: the 42 workspace-content store is clean (42 excludes secrets by
construction), while the 46 core store — which deliberately captures
credential files for bootability — is flagged plaintext + credential-bearing
with the exact seven paths, i.e. precisely the store that should live on an
encrypted volume or be wrapped with sprint/58's `.wkenc` before it leaves
the machine. Temp dests were deleted after quoting; nothing under the real
`~/.winkit` was modified.

## Limits

- Inventory is only as complete as its search roots: dests outside
  `--dest`/`--extra-root`/`<home>/backups` are invisible by design (no
  whole-filesystem scans).
- Credential flags are heuristics except where a manifest states them
  (46); a plaintext store whose manifests list innocuous names could still
  contain credential *contents* — the state-home filename check has the
  same shape. Treat "not flagged" as "no evidence", not "clean".
- `.wkenc` classification trusts only line 1; a garbage-body fake (as in
  the drill) classifies `encrypted-bundle` exactly like a real bundle —
  distinguishing them requires decryption, which is deliberately out of
  scope (no passphrase handling in a read-only inventory).
- Sizes are `lstat` walks (symlinks counted, never followed); sparse files
  report apparent size. Ages use manifest timestamps with dirname/mtime
  fallbacks, shown per record in `--json`.
