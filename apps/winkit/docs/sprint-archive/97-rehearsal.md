# CEREMONY REHEARSAL BUILDER-97 — evidence pack for "run it for real"

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/97-rehearsal.mjs` (pure Node builtins; sibling CLIs as subprocesses, 16 restore imported)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/97-rehearsal.test.mjs` — **2 pass / 0 fail** (fixture, fast)
**Real rehearsal:** **PASS in 1,918 ms** against a copy of the real `~/.winkit` (judge-run 2026-12-15).
Real `~/.winkit/backups` still does **not** exist — this assignment did not create the first real ceremony.
Real-home sample hashes pre/post: **identical** (`realHomeUnchanged=true`, changed samples: none). Temp tree deleted, verified gone.

## 1. What the rehearsal does (phases)

1. **plan-copy** — read-only scope walk with the copy filter (below); exact included/excluded bytes.
2. **snapshot-copy** — manual symlink-safe copy to temp (see bug #1 for why not `fs.cpSync`), sorted order,
   non-regular files skipped+counted, byte-delta vs included scope asserted (1% tolerance for live-home races).
3. **ceremony-64** — `64-firstbackup apply` on the copy as `--home`, dest `<copy>/backups`, drill passphrase
   generated in-process (`crypto.randomBytes`, never printed/stored; labelled DRILL in output).
4. **ceremony-78** — `78-vmhome backup` for all discovered `.home` trees → `<copy>/backups/vmhome`.
   *64 alone does not content-backup `.home` trees; the rehearsal adds this step and says so.*
5. **retention-plan** — patched `51-retention plan` over `ws42` + `vmhome78` + `core46` stores (read-only).
6. **disaster-sim** — delete every top-level entry of the copy except `backups/` (state, runs, sessions,
   workspaces, `.claude`, everything).
7. **compose** — fresh home from backups only, empty-target restores first (order matters, bug #2/#3):
   58 import bundle → reconstruct 46 dest layout → **78 restore → 42 restore → 16 restoreSnapshot → 46 overlay restore**.
8. **boot-check** — real daemon booted on the composed copy only (ephemeral port, `WINKIT_DEFER_DOCKER_START=1`),
   `/ping` + pair (stdout code, drills pattern) + `GET /runs`; sessions compared **pre-boot** (pairing appends a digest);
   largest backed-up workspace file spot-hashed.
9. **stores-inventory** — `60-stores --json` over the composed home (informational).
Cleanup: whole temp tree removed and verified gone, unless `--keep-temp`.

Copy filter (copy only, documented in code `isCopyExcluded`): stale `backups/`, `gauntlet/`, `*.log`,
VM-home `.cache/**`, Chromium regenerable component dirs and any `*cache*` segment under
`.config/chromium/` (78's policy), `BrowserMetrics*.pma`, non-regular files (sockets/pipes).

## 2. Real transcript (quoted from the judge run, `--json` report)

```
CEREMONY REHEARSAL — PASS  total=1918ms
[ok] plan-copy        included 9,193,639B/360f; excluded 106,332,653B in 41 roots
[ok] snapshot-copy    copied 9,193,639B/359f (delta +0B; skippedNonregular=1 — the live vm.sock)
[ok] ceremony-64     steps ok=9; bundle=bundle-20261216T032247Z.wkenc (DRILL passphrase)
[ok] ceremony-78     3 tree(s) -> backups/vmhome (retained 7,451,034B)
[ok] retention-plan  stores classified: ws42, vmhome78, core46; keep=7 del=0
[ok] disaster-sim    deleted 16 top-level entries; remaining: backups
[ok] compose         58 import: 197 entries verified-before-write
                     78 restore default: 208 files (+2 empty shells 0)
                     42 restore default: 4 files
                     16 restore: 99 files | 46 overlay (from bundle): 291 files
[ok] boot-check      /ping v0.2.0 (ephemeral port 50174); pair=200;
                     /runs API count=24 (status 200); runs journals 24 -> 24;
                     sessions preserved=true (count 17 -> 17, sha256 2df0f3e0… identical);
                     workspace spot-hash=true (default/snake/index.html, 13,092 B, sha256 3dc41453…)
[ok] stores-inventory 60-stores kinds: state-home, home16, arch25, ws42, core46, wkenc, plain-backup
real-home unchanged=true (changed samples: none of sessions/token/vault.enc/vault.key/providers/connectors/seccomp/campaigns)
cleanup: temp tree gone=true · ~/.winkit/backups still absent
```

Largest excluded copy roots: `component_crx_cache` 49,082,746 B, `WasmTtsEngine` 25,019,317 B,
`CertificateRevocation` 9,642,747 B, `OnDeviceHeadSuggestModel` 7,930,045 B, `BrowserMetrics-spare.pma` 4,194,304 B —
the same regenerable payload 78 excludes by design (~106.3 MB of the ~110 MB home is copy-excluded cache/log/scoreboard).

## 3. Bugs the rehearsal itself found and fixed (why this assignment exists)

1. **`fs.cpSync` crashes on the live home** — `ERR_INTERNAL_ASSERTION: Unreachable code` at
   `run/default/vm.sock` (unix socket, recreated by the running daemon). Replaced with a manual
   symlink-safe walk that skips non-regular files and counts them. *Any* future copy tooling must not use cpSync against a live home.
2. **Compose-order collision A:** 16+46 restore populate `<ws>.home/.claude/**` first; 78 restore then
   correctly refuses its non-empty target. Fix: empty-target restores (78, 42) run **before** overlays (16, 46).
3. **Compose-order collision B:** 16 restores `workspaces/<id>/.winkit` metadata; 42 restore then refuses
   its non-empty workspace target. Same fix. (42's own policy excludes `.winkit/`, so the layers are disjoint by design once ordered.)
4. **Measurement bug (mine):** sessions compared after pairing (which legitimately appends a digest) —
   now compared pre-boot, byte-identical.

All four were caught first on the small fixture, then re-encountered/fixed against the real home where required (#1, #2/#3 real-home variants).

## 4. What the REAL first ceremony will do differently

```bash
export WINKIT_BACKUP_PASSPHRASE='…'   # operator's own passphrase, shell only — the rehearsal's was random per-run and is gone with the temp tree
node sprint/64-firstbackup.mjs apply --home ~/.winkit          # writes ~/.winkit/backups/{state-snapshots,core,ws,bundle-<ts>.wkenc}
node sprint/78-vmhome.mjs backup --home ~/.winkit --dest ~/.winkit/backups/vmhome   # the rehearsal-added step 64 lacks
node sprint/64-firstbackup.mjs verify --home ~/.winkit
node sprint/51-retention.mjs plan --home ~/.winkit --ws-dest ~/.winkit/backups/ws --vmhome-dest ~/.winkit/backups/vmhome --core-dest ~/.winkit/backups/core
```

Differences from rehearsal: (1) dest is the real `~/.winkit/backups` (rehearsal used the copy's);
(2) passphrase is operator-owned and must be kept with the bundle (lost passphrase = bundle unrecoverable;
the plaintext stores under `backups/` remain locally readable — the bundle is the off-box copy);
(3) the `.wkenc` bundle should be copied **off-box** by the operator (that's its purpose; rehearsal deleted it with temp);
(4) expect ~28 MB written on the real home (64 estimate) + ~7.5 MB vmhome retained, seconds-scale.

## 5. Remaining risks (honest)

- **VM execution is still gated on the image/Docker:** boot-check proves daemon boot + pairing + run-list
  on the composed home with Docker deferred. It does **not** prove a Claude Code run inside a restored VM.
- **Chromium caches excluded by design** (copy and 78 backup): first VM boot after a real disaster
  re-downloads ~106 MB of components (needs network + time); profile/state retained is the ~7.5 MB meaningful core.
- **Live-home copy race:** the real daemon was running during rehearsal (`/ping` 200 on 7777). Copy delta was
  +0 B, but a file changing mid-copy can still tear; the backup tools hash-verify and fail loudly on tears.
  A quieter window (daemon stopped or idle) is the safer first real ceremony.
- **Bundle covers only the core store** (58 format is per-store): `ws/` and `vmhome/` plaintext stores stay
  on disk; encrypt them off-box separately if the threat model requires.
- **Sessions preserved ≠ sessions valid forever:** composed home kept all 17 session digests byte-identical,
  but pairing expiry/TTL semantics still apply over time.

## 6. Verification log (this build)

- `node --check` OK; incremental order: `plan` on fixture → fixture rehearsal (caught retention-arg,
  compose-order, sessions-timing bugs) → `node --test` **2 pass / 0 fail** (plan-mode zero-writes +
  full fixture disaster/compose/boot with source untouched and temp cleaned).
- Real rehearsal quoted in §2: **PASS, 1,918 ms**, runs 24→24 (API and journals), sessions 17→17 hash-identical,
  spot-hash true, `realHomeUnchanged=true`, cleanup `gone=true`, `~/.winkit/backups` still absent.
- No writes to real `~/.winkit`; no edits outside `sprint/97-*`. Temp fixture + rehearsal trees deleted.
