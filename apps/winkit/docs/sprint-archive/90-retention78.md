# RETENTION LINK BUILDER-90 — does 51-retention correctly manage 78 VM-home stores?

**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/90-retention78.patch` (119 lines, 9 hunks, applies to `apps/winkit/sprint/51-retention.mjs`)
**Verdict:** **No — not safely.** Unpatched 51 silently ignores 78 stores unless the operator guesses to
pass them as `--ws-dest`, where they are misclassified as `ws42` (and then, by layout luck, managed
correctly). The patch adds a first-class `vmhome78` kind with a proven manifest discriminator.
Real `sprint/51-retention.mjs` was **not** modified (0 `vmhome78` hits; patch generated/applied only in temp copies).

## 1. Compatibility probe (real stores, built with the actual sibling CLIs in temp)

Fixture home (temp): `workspaces/ws1` (work content), `workspaces/ws1.home` (Chromium-ish profile,
`.claude`, `.env` secret, cache junk), top-level state, `runs/`. Two backup generations per store
(one file changed between) via: `42-wsbackup backup`, `78-vmhome backup`, `46-corebackup backup` — all exit 0.

Manifest discriminators proven from the generated manifests:

| Store | Discriminator field (actual manifest) | Source |
|---|---|---|
| 42 | `tool: "42-wsbackup"`, `workspace` | `sprint/42-wsbackup.mjs:252-253` |
| 46 | `kind: "winkit-core-backup"` | `sprint/46-corebackup.mjs:214` |
| 78 | `kind: "winkit-vmhome-backup"`, `workspaceId`, `treeKind` | `sprint/78-vmhome.mjs` manifest build in `doBackupTree` |

Original 51, **Plan A** (`--ws-dest dest42 --core-dest dest46 --keep-last 1`):
stores seen = `ws42(ws1×2)`, `core46(core×2)`, `home16 absent`, `arch25 absent` — **the 78 store does not
appear at all** (no entry, no ABSENT line). Totals: keep 2 / delete 2 / reclaim 2 blobs/33 B. Silent miss.

Original 51, **Plan B** (`--ws-dest dest78` added): dest78 classified **`ws42`**, series `ws1` ×2 manifests
counted correctly, decisions correct (keep newest / delete v1), reclaim `acbea15f…` 12 B — **exactly** the
ground-truth v1-only blob (`notes.txt` v1). So the mechanics work by layout accident: 78's
`<key>/manifests/<ts>.json` + shared `_blobs/` is byte-shape-identical to 42's discovery assumptions
(`sprint/51-retention.mjs:130-141`), `entryRefs` reads 78's `{rel,size,sha256}` files (`:70-80`), and the
`ws42|core46` verify branch (`:333`) hashes `_blobs/<sha>` the same way.

## 2. Gap analysis (cited)

| # | Gap | Evidence |
|---|---|---|
| G1 | **Silent miss (worst):** no flag/entry exists for 78 dests; default plan totals exclude VM-home backups entirely, with no ABSENT marker | Discovery builds stores only from `wsDests`/`coreDests`/`home16`/`arch25` (`51:121-197`); Plan A above |
| G2 | **Misclassification:** 78 passed as `--ws-dest` is reported/planned/applied as kind `ws42` — wrong provenance in every plan, and indistinguishable in reports from real 42 stores | `:130` hardcodes `kind: "ws42"` for anything under a ws dest; Plan B output |
| G3 | **No discriminator check:** 51 never inspects `manifest.kind`/`tool`, so *any* store shape passed under a flag is trusted (a future format change would be managed blind) | `readManifestRecord` validates only `files[]` array (`:92-97`) |
| G4 | **Series semantics (accidentally right, accidentally fragile):** 78 series = per-VM-home key (`ws1`, `slot-<n>`) maps 1:1 onto 42-style per-workspace series, so counts/decisions are correct today — but only because of the G2 mislabel; nothing protects the semantics if shapes diverge | 78 `doBackupTree` key/layout vs 51 `:134-141` |
| G5 | **Blob reclaim is per-store-correct in both worlds:** reclaim uses only the owning store's `_blobs` (`:273-288`, `blobDir` per store) and kept-refs are computed per store — 78's shared `_blobs` across keys is handled correctly *provided* the dest is passed once, under one flag | Plan B reclaim math matches ground truth exactly (12 B) |
| G6 | **Double-flag hazard (latent):** passing one dest under two flags would double-discover every manifest (same record `id`), colliding in apply's decision maps (`:392-394`) and double-listing reclaim | No overlap guard in `parseArgs` (`:477-510`) |
| G7 | **Apply round-trip:** apply rebuilds roots from the plan (`:380-384`); any new dest kind must be carried in plan JSON (`:289` return) **and** reconstructed there, or planned stores vanish at apply time (loud stale-plan refusal at best) | `:380-384`, `:289-293` |

Pool homes (`slot-<n>` keys, 78 discovery) need no special casing: they are series keys like any other
once classified — probe stores used a satellite; the code path is identical per subdir.

## 3. Patch (generated from an edited temp copy; `git apply --check` clean)

`90-retention78.patch` — 9 hunks to `sprint/51-retention.mjs` only:

1. Header: document `vmhome78` kind + discriminator requirement.
2. **Discovery block** (after ws42): per `--vmhome-dest`, series per subdir key (satellite id or
   `slot-<n>`), manifests from `<key>/manifests/*.json` (fallback `<key>/manifest.json`),
   `kind:"vmhome78"`, `blobDir:<dest>/_blobs` (per-store reclaim unchanged), and a hard discriminator:
   any manifest with `kind !== "winkit-vmhome-backup"` becomes a plan-halting problem naming the file
   and pointing at `--ws-dest` for 42 stores.
3. **Verify branch:** `vmhome78` joins the CAS `_blobs` hash-verify branch (`ws42|core46|vmhome78`).
4. **Plan JSON round-trip:** `vmhomeDests` written by `buildPlan`, read back by apply's `F2` reconstruction
   (old v1 plans without the field still load: `(plan.vmhomeDests || [])`).
5. **CLI:** `--vmhome-dest` (repeatable, like the other dest flags) + overlap guard — one dest, one kind:
   the same resolved root under two different store flags is a usage error (exit 2), closing G6.
6. Usage/no-stores hint text updated. Newest-always-kept and keep-last/daily/weekly policy are inherited
   unchanged via `decideSeries` per series.

**Verification (patched copy in temp layout):**
- Existing suite: `node --test sprint/51-retention.test.mjs` → **4 pass / 0 fail** (same as unpatched baseline, also re-run 4/4).
- Compat assertions on fresh copies of the probe stores with patched 51:
  - wrong-kind probe (`--vmhome-dest` pointed at dest42) → plan exit 1, "not a vmhome78 manifest" ✓
  - overlap probe (`--ws-dest` + `--vmhome-dest` same root) → exit 2, "multiple store flags" ✓
  - patched plan: kinds `ws42`, **`vmhome78`**, `core46` each present; 78 series `ws1`×2; reclaim
    `acbea15f` 12 B exact; totals keep 3/delete 3/reclaim 3 blobs/45 B ✓
  - patched apply: **PASS**, deleted exactly 3 manifests + 3 blobs (the planned ones), dest78 v1 manifest
    and its unique blob gone, kept sets still verify via native tools (`78 verify` exit 0, `42 verify` exit 0) ✓
- `git apply --check -p1` in a fresh temp tree → exit 0. `node --check` on patched copy → OK.

## 4. Compatibility matrix (patched 51)

| Store | Flag | Series semantics | Blob reclaim | Verified |
|---|---|---|---|---|
| 42 ws | `--ws-dest` | per workspace dir | per-dest `_blobs`, kept-refs per store | probe (real CLI stores) + suite |
| **78 vmhome (new)** | `--vmhome-dest` | per VM-home key (satellite id / `slot-<n>`) | per-dest `_blobs`, discriminator-gated | probe + compat apply (above) |
| 46 core | `--core-dest` | one `core` series per dest | per-dest `_blobs` | probe (real CLI stores) |
| 16 snapshots | `--home` → `<home>/snapshots` | one series, dir units | n/a (dir units) | code-read + existing suite (not re-probed) |
| 25 archives | `--home` → `<home>/archive` | per archive id, dir units | n/a (dir units) | code-read + existing suite (not re-probed) |

Operator rule (unchanged from 51's own header, now enforceable): one dest, one kind, never share a
`_blobs/` dir across store kinds — the overlap guard makes the first half machine-checked.

## 5. Merge instructions & landing path

`sprint/51-retention.mjs` is still a sprint staging copy (not graduated). Recommended landing when the
orchestrator graduates sprint tools: apply this patch to the sprint copy as the staging truth, then land
the merged file as **`scripts/retention.mjs`** (CLI-compatible; add a `retention` npm script at graduation).
Until then: `git apply sprint/90-retention78.patch` from the repo root (paths are repo-relative
`a/apps/winkit/sprint/51-retention.mjs`), re-run `node --test sprint/51-retention.test.mjs` (expect 4/4).

## 6. Limits

- Probe used satellite keys; pool `slot-<n>` series are code-identical per-subdir handling but were not
  separately generated in this probe (78's own tests cover pool backup).
- 16/25 rows are code-read + suite-covered, not freshly probed with real CLI stores in this round.
- The discriminator is exact-match on `kind`: a future 78 format bump (`winkit-vmhome-backup-v2`) must
  land its 51 acceptance in the same change, or retention will (correctly, loudly) refuse.
- Temp probe/compat trees were deleted after verification; real `~/.winkit` untouched throughout.
