# FIRST BACKUP BUILDER-64 — first-backup ceremony orchestrator

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/64-firstbackup.mjs` (pure Node builtins)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/64-firstbackup.test.mjs` (`node --test`, temp-home fixture)
**Status:** built, unit-tested, temp-home ceremony **proven end-to-end (apply PASS + verify PASS + 58-import hash match)**.
Real-home `apply` was **not** run in this assignment — deliberate first ceremony is the user's/orchestrator's to trigger.

## 1. Sibling reuse (read first, then wired exactly as documented)

| Tool | Used as | API relied on | Notes |
|---|---|---|---|
| `sprint/16-update.mjs` | **import** (step 1 + plan estimates + verify) | `createSnapshot(home, snapshotParent)` → `{snapshotDir, manifest}`; `verifyManifest(dir)` → `{ok, checked, errors}`; `buildManifest(home)`; `hashFile` | Snapshot parent is `<dest>/state-snapshots` by default — the update train's `<home>/snapshots` is touched **only** with `--in-place`. Import-safe (`isMain` guard). |
| `sprint/46-corebackup.mjs` | **subprocess** (steps 2/5) + import for plan estimate | CLI `backup --home H --dest D --json`, `verify --dest D --json` (exit 0 iff ok); import `buildCoreManifest(home)` for read-only scope/size estimate | Core store = content-addressed `_blobs/` + timestamped `manifest.json`. |
| `sprint/42-wsbackup.mjs` | **subprocess only** (step 3/5) | CLI `backup --workspace <id> --home H --dest <root> --json`, `verify --dest <root> --json`; source is `<home>/workspaces/<id>` | **Never imported**: its `main()` runs unconditionally at module load (`sprint/42-wsbackup.mjs:571`). |
| `sprint/58-encbundle.mjs` | **subprocess** (step 4/5) | CLI `export --dest <D> --out <file.wkenc>`, `verify --bundle <file>`; passphrase env default `WINKIT_BACKUP_PASSPHRASE`; `--passphrase` on argv refused by 58 itself | Format enumerates ONE store dest (`_blobs/*` + `<snap>/manifest.json`). |
| `sprint/60-stores.mjs` | **checked, deliberately not depended on** | — | Exists (645 lines, plus its own test). The ceremony's formats are exactly 16/42/46/58 above; adding a fifth dependency was unnecessary. Recorded here so nobody assumes an oversight. |

## 2. Ceremony (apply, in order, halt-on-first-failure)

1. **State snapshot** — `createSnapshot` import → `<dest>/state-snapshots/<stamp>-<sha7>/`, immediately `verifyManifest`-checked.
2. **Core backup** — `46 backup --dest <dest>/core` (subprocess, JSON parsed; non-zero/unparseable = fail).
3. **Workspace backups** — one `42 backup` subprocess per discovered workspace dir under `<home>/workspaces/`
   (dirs ending `.home` are VM homes, listed as skipped — see §5), dest `<dest>/ws/`. Any failure halts; completed workspaces named.
4. **Encrypted bundle** — `58 export --dest <dest>/core --out <dest>/bundle-<ts>.wkenc`, passphrase from env
   `WINKIT_BACKUP_PASSPHRASE` only (inherited by the subprocess; never printed, never stored, `--passphrase*` flags refused by this tool too).
   **Decision (documented): the bundle covers the core dest, not the whole `backups/` tree** — 58's
   `enumerateDest` reads `_blobs/` + top-level `<snap>/manifest.json` of a single store; `<dest>/core` is
   that store and is the credential-bearing one. Workspace stores remain plaintext content-addressed
   stores on local disk; export one off-box the same way (`58 export --dest <dest>/ws --out …`).
5. **Verify pass** — 46 verify + 42 verify + snapshot `verifyManifest` + 58 bundle verify + spot blob hashes
   (5 sampled core blobs re-hashed vs manifest) + per-store inventory (bytes/files). Any sub-check failing = ceremony FAIL.

**Halt policy:** first failure/block stops the sequence; output lists every step as
`ok | fail | blocked | skipped | not-run` with the completed-steps summary. Stores already written are kept
(they are content-addressed/incremental, so a re-run after fixing the halt is safe), the bundle path is
pre-checked non-existent and 58 writes atomically, so **a halted ceremony never leaves a partial `.wkenc`**.
Exit codes: `0` ok · `1` step failure/blocked/verify failure · `2` usage.

**`plan`** (default) is read-only: sizes via symlink-safe lstat walk + 16/46 manifest builders (which hash
included files in memory only), exact step commands printed, per-step byte estimates, total estimate, and
step 4 shown **BLOCKED with instructions** when the passphrase env is unset. It creates nothing — not even `<dest>`.
**`verify`** re-runs checks 46/42/snapshot/58/spot-hashes on existing `<dest>` and creates nothing;
a present-but-unverifiable bundle (no passphrase) is a FAIL, as is a missing store/bundle.

## 3. Temp-home ceremony proof (judge-run, 2026-12-15)

Fixture: minimal `~/.winkit` (sessions/scheduler/token/auth/vault.enc, `runs/`, `workspaces/ws1` incl.
`.env` + `node_modules`, `workspaces/ws2`, `workspaces/ws1.home`).

```
FIRST BACKUP CEREMONY — PASS
  [ok] state-snapshot: 7 files, 213 bytes -> …/backups/state-snapshots/20261216T030951Z-386d664 (verified 7)
  [ok] core-backup: 7 files, 213 bytes (newBlobs=7)
  [ok] ws:ws1 / ws:ws2 manifests written
  [ok] encrypted-bundle: …/backups/bundle-20261216T030951Z.wkenc (4526 bytes, core dest encrypted)
  [ok] verify: 46 OK checked=7 | 42 PASS | snapshot OK checked=7 | 58 OK | spot hashes checked=5 errors=0
FIRST BACKUP VERIFY — PASS   (standalone verify, post-apply)
58 import back: 8 entries, 2534 bytes (all hashes verified before any write)
  sessions.json blob sha match: True · content match vs original: True
```

Blocked path (manual + tested): steps 1–3 complete and are kept, `[blocked] encrypted-bundle`,
verify `not-run`, exit 1, zero `.wkenc` files in dest.

**Tests:** `node --test sprint/64-firstbackup.test.mjs` → **5 pass / 0 fail** (1.9s):
plan-no-passphrase (BLOCKED + zero writes incl. home hash-tree unchanged), full apply (+58 import hash/content
match on sampled `sessions.json` + `runs/run1.ndjson`, 42 `.env` exclusion asserted), apply-no-passphrase
(steps 1–3 kept, no partial bundle), verify post-apply PASS + verify-on-empty FAIL-with-no-writes,
passphrase-never-on-argv/never-printed.

## 4. REAL-HOME PROOF — `plan` against `~/.winkit` (read-only, quoted)

Run: `env -u WINKIT_BACKUP_PASSPHRASE node sprint/64-firstbackup.mjs plan --home ~/.winkit` → exit 0;
`~/.winkit/backups` still **absent afterwards** (plan wrote nothing).

- Home total **110.17 MiB**; top-level state files incl. `campaigns.json 1.04MiB`, `dev.log 209.78KiB`,
  `sessions.json 3.06KiB`, `token`, `vault.key`, `vault.enc`.
- **Core scope (46 rules): 315 files, 9.93 MiB, 7 credential-bearing, excluded 69 paths / 100.24 MiB.**
- **Snapshot scope (16 rules): 100 files, 7.14 MiB, skipped 57** (largely overlapping core — the
  27.10 MiB total estimate sums both, so it is an upper bound, not unique bytes).
- Workspaces: `default` 42.33 KiB (9 files); `u1f4bdb74a8d7-default` and `ws1` are **0-byte shells**.
- **VM home `default.home` is 108.20 MiB and is NOT 42-backed** (transcripts under `.claude/projects`
  ride in 16/46 scope only). First real ceremony therefore protects state + core + small workspace
  content — full VM-home content backup is a follow-up decision, not silently included.
- Bundle estimate **10.00 MiB** (core plaintext + per-entry headers); manifest hash pass measured
  **34 ms for 17.07 MiB** (hashing is fast; copy pass same order).
- **Step 4 status: BLOCKED** — `WINKIT_BACKUP_PASSPHRASE` unset in the judge shell. Steps 1–3, 5 READY.

### To run the first real ceremony (user/orchestrator, deliberate)

```bash
export WINKIT_BACKUP_PASSPHRASE='…'   # in your shell only — never commit, never paste into argv/logs
node sprint/64-firstbackup.mjs apply --home ~/.winkit
node sprint/64-firstbackup.mjs verify --home ~/.winkit
```

Expected: ~27 MiB written under `~/.winkit/backups/` (`state-snapshots/`, `core/`, `ws/`, `bundle-<ts>.wkenc`),
seconds-scale runtime at the measured hash rate.

## 5. Known gaps (stated, not hidden)

- **VM-home content** (`workspaces/*.home/**`, 108.20 MiB on the real home) is outside 42's
  `<home>/workspaces/<id>` addressing; only its `.claude/projects` transcripts + `.claude.json` ride
  in 16/46 scope. A `*.home` content pass needs its own tool decision.
- **Legacy `<home>/workspace/`** (if present) is likewise unaddressable by 42; plan flags it by name when present.
- Size estimates: workspace bytes are pre-exclusion upper bounds; snapshot∩core overlap double-counts
  in the total; bundle estimate is plaintext + ~220 B/entry.
- `verify` uses the **latest** snapshot/bundle under dest; multiple ceremony runs accumulate stores
  incrementally (by design — 46/42 are content-addressed), old bundles are never deleted by this tool.

## 6. Verification log (this build)

- `node --check sprint/64-firstbackup.mjs` + `.test.mjs` → OK.
- Incremental order honoured: plan on temp fixture first (BLOCKED shown, no `backups/` created) → read back →
  apply + verify + 58-import on temp → blocked-apply manual check → test suite → real-home plan.
- `node --test sprint/64-firstbackup.test.mjs` → **5 pass / 0 fail**.
- Real-home plan quoted in §4; `~/.winkit/backups` absent before and after. **No apply against the real home.**
- No source edits outside `sprint/64-firstbackup.mjs`, `sprint/64-firstbackup.test.mjs`, this file.
