# 46 — Core backup: incremental, content-addressed `~/.winkit` CORE

Everything state-critical **except workspace content** (Builder-42's domain),
in an incremental blob store — the layer that turns BUILDER-38's "restored
home boots and pairs" into "restored home boots, pairs, **and has its
checkpoints, browser profile, and transcripts**".

```bash
node sprint/46-corebackup.mjs                       # backup (default cmd) → ~/.winkit/corebackups
node sprint/46-corebackup.mjs backup --dest /backups/winkit-core
node sprint/46-corebackup.mjs verify --dest /backups/winkit-core
node sprint/46-corebackup.mjs restore --dest /backups/winkit-core --to ~/.winkit.restored
node sprint/46-corebackup.mjs gc --dest /backups/winkit-core          # dry-run: list orphan blobs
node sprint/46-corebackup.mjs gc --dest /backups/winkit-core --apply  # delete only orphans
node sprint/46-corebackup.mjs proof                                   # composition boot drill (below)
```

Pure Node builtins; `hashFile` and the proof's metadata snapshot are imported
from `./16-update.mjs`. Tests: `node --test sprint/46-corebackup.test.mjs`
(9 tests, temp fixtures only).

## Store format (incremental, content-addressed)

```
<dest>/
  _blobs/<sha256>                      immutable blobs, shared across all backups
  <timestamp>/manifest.json            one per backup (latest = lexicographically last complete)
```

Manifest: `{takenAt, home, files:[{rel,size,sha256,mode,credential}],
credentialBearing:[rel…], excludedByRule:{rule:[rel…]}, excludedBytesByRule,
workspaceDirSizes:{…}, deletedSinceLast:[rel…], delta:{newBlobs,reusedBlobs,…},
totals}`. Blobs are written via staging file + atomic rename and hash-verified
after copy; a source file changing mid-backup aborts instead of capturing a
torn copy. Unchanged files reuse existing blobs (second real backup below:
**0 new / 208 reused in 26ms**). Files deleted since the previous manifest
are listed in `deletedSinceLast`; their blobs stay referenced by the older
manifest until you prune manifests + `gc --apply`.

`restore` verifies **every** blob hash first and refuses the whole restore on
any mismatch (tamper test in the suite), refuses unsafe manifest paths
(`../`, absolute), copies, then re-hashes each restored file. It never deletes
extra files already in the target (overlay semantics — proven by `proof`).

## Scope policy

**In:** top-level state files (`sessions/auth/autonomous/scheduler/contexts`
JSONs etc.), `runs/**` journals+metas, `run/**` daemon metadata (non-secret),
`checkpoints/**` **payloads** (loose git objects — the 38 gap, now closed),
`workspaces/*/​.winkit/**` metadata, `workspaces/*/*.json`,
`<id>.home/.claude/projects/**` transcripts + `.claude.json`,
`<id>.home/.config/chromium/Default/**` — **discovered by walk**, not assumed:
the VM-home satellite's `chromium/` tree is entered and only `Default/` taken —
and `image/**` files ≤1MiB (VM build metadata; 124K on this home).

**Out — always counted and listed by rule in the manifest, never silent:**

| Rule | Meaning |
|---|---|
| `workspace-content` | `workspaces/<id>/` trees except `.winkit/` + root `*.json` — Builder-42's domain; per-workspace dir sizes recorded in `workspaceDirSizes` header instead |
| `regenerable-cache` | Chromium non-`Default` subtrees (`component_crx_cache`, `WasmTtsEngine`, …), chromium-root files like `Local State`, other `.config/` content |
| `vm-home-other` | VM home outside `.claude/projects`, `.claude.json`, `chromium/Default` |
| `secret-excluded` | `agent-env/**`, `.env*`, `*.pass`, `*.sock`, `*.pid`, secret/credential-named files in `run/` (16-update policy) |
| `logs` | `logs/` tree and any `*.log` file |
| `image-oversize` | `image/**` files > 1MiB |
| `pool`, `unknown-top-dir`, `self-reference` (`snapshots/`, `corebackups/`, `archive/`), `symlink`, `non-regular` | warm pool, unrecognized top dirs (`gauntlet/` here), backup stores themselves, links (never followed) |

**Credential-bearing ≠ excluded.** `auth.json`, `auth.secret`, `token`,
`local-pair`, `vault.enc`, `vault.key`, `run/*/proxy-token` are copied and
hashed like everything else (values never printed — only name/size/sha256/mode
reach the manifest) and flagged in `credentialBearing` so retention tooling
and humans treat the whole store as secret material. See retention below.

## Real-home run (this machine, dest in temp, cleaned up after)

| Run | Result |
|---|---|
| backup #1 | **315 files, 10,411,872 bytes (~9.9MiB), 208 distinct blobs, 78ms** |
| backup #2 (immediately after) | 315 files, same bytes, **26ms, newBlobs=0, reusedBlobs=208, deletions=0** |
| verify | OK, 315/315 checked |
| gc dry-run | 0 orphans (208 referenced kept); a planted fake orphan blob was listed alone, proving the scan |

Context vs earlier numbers: 16-update metadata snapshot = 100 files /
7,484,206B (~7.1MiB); full home = 107M. Core (9.9MiB) = metadata **plus**
checkpoint payloads (33 files), Chromium `Default/` profile (3.2M), and the
rest of the metadata overlap — in 90ms-ish wall time, the first backup being
dominated by hashing/copying only genuinely new blobs. Exclusions on this
home: `regenerable-cache`=36 entries, `vm-home-other`=12, `logs`=11,
`workspace-content`=6, `secret-excluded`=2, `unknown-top-dir`=1 (`gauntlet/`),
`non-regular`=1. Workspace sizes recorded (not backed up): `default` 43,351B,
`default.home` 113,457,552B (the excluded bulk), others 0.

## Composition proof (the point of this builder) — PASS

`node sprint/46-corebackup.mjs proof` (727ms total) executes, in one temp root:

1. **(a)** 16-update snapshot of the real home (100 files) + `verifyManifest` +
   `restoreSnapshot` into temp home **A**.
2. **(b)** Core backup of the real home, then core `restoreCore` **overlaid
   onto A** (315 files; overlay-over-readonly collision on
   `run/default/proxy-token` was found by this proof and fixed in restore).
3. **(d)** Sampled hash equality source = manifest = A for:
   `workspaces/default.home/.claude/projects/…/1e8a5b0b-….jsonl`,
   `checkpoints/69d795…​.git/objects/06/49650f…` (a true checkpoint payload
   object), and `sessions.json`; `checkpoints/` present in A (33 payload files).
4. **(c)** Boot the real daemon on A (port 17891, `WINKIT_DEFER_DOCKER_START=1`):
   `/ping` OK in 286ms (v0.2.0) → pair via stdout code → authenticated
   `GET /runs` **200 listing 24 runs** → SIGTERM exit ok, port free.
   Real-home critical hashes unchanged pre/post; temp root removed+verified.

## Full-recovery composition

```
16-update snapshot   metadata state (100 files / 7.1MiB)      ─┐
46 core backup       state + checkpoints + profile + transcr. ├─ overlay (46 wins) ─► bootable home (proven: /ping, /runs, pair)
42 workspace content workspaces/<id>/ project files            ┘   (separate builder; sizes recorded in 46 manifest header)
Docker/VM images     recreated by daemon from image/ (in 46)       (containers themselves are never in any home backup)
```

Order matters only for overwrite safety: restore 16 first, then 46 (identical
bytes on overlaps, hash-verified either way), then 42 workspace trees, then
boot. The 38 boot drill proved 16 alone boots+pairs; this proof shows
16+46 additionally restores checkpoint payloads and the Chromium profile, so
a composed recovery loses only workspace content (42) and regenerable caches.

## Retention & encryption (read this before keeping backups)

- **The store is secret material.** Blobs contain `auth.json`, `auth.secret`,
  `token`, `local-pair`, `vault.enc/key`, and `run/*/proxy-token` byte-for-byte;
  the manifest lists them under `credentialBearing` with hashes. File modes
  help (`0700` dirs, `0600` manifest, source modes on blobs) but are not
  encryption. Keep `<dest>` on an encrypted volume (FileVault/LUKS) or inside
  an encrypted backup tool (`restic`/`age`), off-box, and never commit it to
  git (default dest `<home>/corebackups` is excluded from future core walks,
  but if `--home` ever lives inside a repo, dest must live outside it).
- **Retention = manifest pruning + gc.** Keep the last N manifest dirs; blobs
  referenced by *any* remaining manifest are never collected. To prune:
  delete old `<timestamp>/` dirs, then `gc --apply` (deletes exactly the
  now-unreferenced blobs; dry-run first). Dedup means recent history is
  nearly free — the real second backup added 0 bytes.
- **After a compromise-suspected restore**, rotate credentials: the restored
  `sessions.json`/`token`/`vault.*` are exactly as secret as the originals —
  re-pair browsers and consider regenerating tokens rather than trusting a
  snapshot taken from a suspect machine.
- **No locking**: don't run two backups to the same dest concurrently, and
  don't backup/restore over a live `--apply` update window without checking
  it completed (pre/post hash mismatch fails the backup loudly — by design).

## Limits

- Workspace content is **not** in this backup (42's domain by design) — a
  core-only restore boots with empty workspaces (43K on this home's
  `default`, arbitrary elsewhere; see `workspaceDirSizes`).
- Chromium recovery is `Default/` only: profile/logins return, component
  caches (~88M here) re-download. `Local State` at the chromium root is
  excluded per the Default-only scope.
- Restore preserves bytes + modes, not mtimes; symlinks are never followed
  or copied (listed under `symlink`); live writes during backup abort it
  (hash check) rather than capturing torn files — stop/quiet the daemon for
  perfectly consistent checkpoints, or accept a retry.
- `proof` boots without Docker (`WINKIT_DEFER_DOCKER_START=1`): VM/run
  execution inside a composed home remains unproven (38's limitation stands),
  as does web-app recovery (16-update build step).

## Tests

`node --test sprint/46-corebackup.test.mjs` — **9/9 pass**: scope in/out with
rule reasons, credential header flags (and no secret values in the manifest),
exact incremental counts (touch 1 file → exactly 1 new blob; delete → listed
in `deletedSinceLast`), restore byte-equality, tampered-blob refusal,
`../`-traversal refusal, gc dry-run/apply exactness, read-only manifest build,
CLI `--json` round-trip. No real home touched by tests.
