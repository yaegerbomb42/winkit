# VM HOME BUILDER-78 — `.home` discovery, backup, restore, verify

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/78-vmhome.mjs` (pure Node builtins, 42-pattern discipline)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/78-vmhome.test.mjs` — **4 pass / 0 fail** (temp fixtures, judge-run)
**Real proof:** `discover` on `~/.winkit` + real `default.home` backup→restore→spot-hash to temp, cleaned up, source untouched (hashes below).

## 1. Discovery map (daemon evidence, `public/winkit.mjs`)

| Layout | Construction | Cite |
|---|---|---|
| Satellite VM home | `homeDir = <home>/workspaces/<id>.home`, `ensurePrivateDir` | `:456-471` (`resolveWorkspace`, homeDir `:469`) |
| Work dir (sibling, **not** a VM home) | `work = <home>/workspaces/<id>`; legacy `<home>/workspace` only for `default` when the new dir is absent | `:460-462` |
| Run dir (sibling) | `<home>/run/<id>` (sockets, `vnc.pass`, proxy token) | `:466-471` |
| Container mounts | `work→/workspace`, `homeDir→/home/winkit`, `runDir→/run/winkit`; `/home/winkit/.cache` is a 512MiB tmpfs inside the VM | `:2620-2624` |
| Pool VM homes | `<home>/pool/slot-<n>/home` (+ sibling `work/`, `run/`); claimed pool home swaps into the workspace homeDir slot | `:3101-3104`, `:3435` |
| Claude state inside VM home | daemon writes hook config to `<homeDir>/.claude/settings.json` | `:9463` |

`discover` enumerates exactly these: satellites `workspaces/*.home` (key = id without `.home`) and pool
`pool/slot-<n>/home` (key = `slot-<n>`), each with total bytes, file count, newest mtime, and a depth-2
breakdown (top entries + their largest immediate children). `<home>/workspace` is reported only as the
legacy *work* dir — never mistaken for a VM home. Read-only; `--json` everywhere.

## 2. Exclusion policy (measured, never silent)

Every run's manifest records `excludedByRule` (paths) + `excludedBytesByRule` (bytes) + `overlapFindings`.
First match wins, in this order:

| Rule | What | Why |
|---|---|---|
| `excluded-secret` | `.env*`, `*.pem`, `*.pass`, `*.key` basenames (42's set); `.gnupg/**` trees | Private key material is never copied into a backup store (42 discipline, extended to GnuPG private keys). |
| `workspace-overlap` | top-level `workspace/` inside a `.home` tree; symlinks resolving into the sibling work dir | Work content is 42's single source; a leak copy inside `.home` would diverge. Recorded in `overlapFindings`, excluded here. |
| `excluded-symlink` / `excluded-nonregular` | all symlinks (never followed), sockets/fifos/devices | 42/46 discipline. |
| `excluded-socket-pid` | `*.sock`, `*.pid`, Chromium `Singleton*`, `LOCK` | Runtime rendezvous/lock artefacts, recreatable. |
| `excluded-log` | `*.log` | Regenerable output. |
| `excluded-cache` | see below | The bulk of a VM home is re-downloadable Chromium payload. |
| `excluded-vcs` | `.git/`, `node_modules/`, `.next/`, `__pycache__/` trees if found | 42 builtins spirit. |

`excluded-cache` (the measured big win): home-root `.cache/**` wholesale (the daemon mounts tmpfs there in-VM,
`:2624`, so host copies are shadowed/stale); Chromium regenerable downloads at `.config/chromium/<dir>`
(`component_crx_cache`, `extensions_crx_cache`, `WasmTtsEngine`, `CertificateRevocation`,
`OnDeviceHeadSuggestModel`, `ActorSafetyLists`, `hyphen-data`, `ZxcvbnData`, `OptimizationHints`,
`PKIMetadata`, `Subresource Filter`, `Crowd Deny`, `SafetyTips`, `OptimizationGuideModelsManifest`, …);
any `*cache*` path segment inside `.config/chromium/` (`GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache`,
`GPUPersistentCache`, `Code Cache`, `Shared Dictionary/cache`, …); `BrowserMetrics*.pma`.
**Kept:** Chromium `Default/` profile minus caches (History, Login Data, Sessions, Web Data, dictionaries),
`.claude/**` (projects transcripts + `settings.json`), `.claude.json`, `.config/xfce4`, `.local/share`, other dotfiles.
Justification for keeping nothing under `~/.cache`: it is tmpfs-shadowed in-VM and wholesale regenerable;
the *profile* dirs worth keeping live under `.config/chromium/Default`, which is retained (minus its cache segments).

Backup layout mirrors 42 exactly: `<dest>/_blobs/<sha256>` shared content-addressed store,
`<dest>/<key>/manifests/<takenAt>.json` per run (millisecond stamp — same-second runs cannot collide),
`<dest>/<key>/manifest.json` latest pointer. Torn-file strategy is 42's: hash → copy to temp blob →
re-hash → retry once on mismatch → loud per-file FAIL in `manifest.failures`, no blob kept, exit 1.
Restore verifies **all** blob hashes before writing, refuses unsafe rel paths and
nonempty/non-dir targets, copies `COPYFILE_EXCL`, re-hashes every destination file.
Verify audits every manifest in the dest: missing/corrupt blobs fail, orphans/foreign files reported (not fatal).

Implementation note (honest): 46's exported `hashFile` (via 16) reads whole files synchronously — unsuitable
for multi-MiB blobs — so 78 reuses 42's streaming-hash pattern instead of importing 46. 42 itself is CLI-only
(its `main()` runs on import), so nothing is imported from it either; patterns and store layout are shared, code is its own.

## 3. Real-home numbers (`~/.winkit`, judged 2026-12-15)

`discover` (tool output): `default` satellite **113,457,611 B (108.20 MiB), 433 files**, newest
2026-12-14; `.config/chromium` 107,670,274 B of it; `.claude` 5,690,104 B (`projects` 5,689,699 B);
the other two satellites are 0-byte shells.

Inside Chromium (depth-2, judge-measured): `component_crx_cache` 46.81 MiB, `WasmTtsEngine` 23.86 MiB,
`CertificateRevocation` 9.20 MiB, `OnDeviceHeadSuggestModel` 7.56 MiB, `BrowserMetrics-spare.pma` 4.00 MiB,
`Default` profile only **2.97 MiB** (182 files; its GPU/Dawn caches ≈1.6 MiB of that), plus ~7 MiB of
small downloadable data packs. Meaningful state is `.claude` + `Default/` profile + desktop config ≈ **7 MiB**.

Real backup of `default` to a temp dest (208 files retained):

```
retained: 208 files / 7,451,034 B (115 distinct blobs after content dedup)
excluded: 106,006,577 B  {excluded-cache: 105,895,536, excluded-log: 110,982, excluded-symlink: 59, excluded-secret: 0}
failures: []   overlapFindings: []   duration: 0.19s
restore verdict PASS (208 files) · verify PASS (115 referenced, 115 checked, 0 missing/corrupt/orphan)
```

Spot-hash (3 largest retained files, manifest == source == restored): `Dictionaries/en-US-10-2.bdic`
(451,982 B), `.claude/projects/…/f93d2e43….jsonl` (449,948 B), `.claude/projects/…/99cb6eb5….jsonl` (392,102 B) — all match.
Real-home untouched proof: sha256 of 5 critical source files (3 largest `.claude` transcripts, Chromium
`History`, `.claude.json`) identical before/after; temp dest + staging then **deleted and verified gone**.

## 4. Composition: complete home recovery

**16 snapshot** (state metadata) + **46 core** (sessions/auth/runs/vault/checkpoints/transcript metadata)
+ **42 workspaces** (work content) + **78 VM homes** (Chromium profile, `.claude` transcripts incl. hook
settings, desktop config) = a bootable home with its VMs' homes restored. Overlap is deliberate and
bounded: `.claude/projects` transcripts appear in both 46-core scope and 78 (different stores, dedup
within each); work content appears only in 42 (78's overlap guard enforces the boundary).

## 5. Retention guidance (ties to `sprint/51-retention`)

78 stores are content-addressed and incremental: first run retains ~7.45 MB here, later runs add only
changed blobs (fixture v2: 1 new / 5 reused). The excluded ~101 MiB never enters the store, so retention
pressure is modest — but Chromium `Default/` churn (History, cookies, cache-adjacent profile files that
*are* kept) plus transcript growth will accumulate. 78's layout intentionally mirrors 42's
(`<key>/manifests/<ts>.json` + shared `_blobs/`), which is the shape `51-retention` discovers as `ws42`
series; **confirm with a 51 `plan` before the first 51 `apply` over a 78 dest** (not run in this assignment),
keep the default policy (last 5 + 7 daily + 4 weekly, always newest), and never share one `_blobs/` dir
between a 78 dest and a 42 dest (51 decides per owning store).

## 6. Honest limits

- Exclusion is policy, not proof: a "regenerable" Chromium component is re-downloaded on next VM boot
  (needs network); a wrongly-classified *cache*-named dir loses that data from backup (manifest lists it —
  audit `excludedByRule` after first real runs).
- Restore does not recreate permissions beyond stored `mode & 0o777`, and restores into a *fresh* target
  only — live-overlay restore over a mounted `/home/winkit` is out of scope (stop the VM first, by hand).
- Pool-slot homes are discoverable/backable by key (`slot-<n>`), but a live pool slot's home may be
  swapped into a workspace homeDir by the daemon (`:3435`) — back up idle slots, and expect churn.
- Not tested: torn-file retry under a genuinely mutating writer (logic mirrors 42's tested path; fixture
  covers the deterministic paths), and GC (orphan blobs accumulate; 51-retention owns reclamation).

## 7. Verification log (this build)

- `node --check` OK (caught + fixed one duplicate-export parse error on first fixture run).
- `discover`+`backup` on fixture first, read back manifest: retained 6 files/82 B; excluded-cache
  10,300 B, secret 22 B, log 8 B, overlap 17 B — all exact; v2 incremental 1 new/5 reused blobs.
- `node --test sprint/78-vmhome.test.mjs` → **4 pass / 0 fail**: exact v1 counts-by-rule, secret absent
  from store+manifest, v2 incremental-only-changed, restore byte-identical, tampered blob refused naming
  `notes.txt` with nothing written, verify reports the corrupt sha, discover satellite+pool read-only.
- Real proof per §3 (discover → backup 0.19s → restore PASS → verify PASS → spot-hash 3/3 → pre/post
  source hashes unchanged → temp deleted+verified). No writes to real `~/.winkit`; no edits outside `sprint/78-*`.
