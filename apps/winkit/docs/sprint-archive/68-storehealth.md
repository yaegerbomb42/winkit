# 68 — Store health: snapshot-diff + sampled integrity over every backup store

**Deliverables:** `sprint/68-storehealth.mjs` (385 lines, pure Node builtins,
read-only on stores) and `sprint/68-storehealth.test.mjs` (**4 tests, 4 pass**).
Built incrementally: snapshot+diff core first (run against the real home,
read back), then the full rule set + sampled health checks.

**Integration choice (documented):** sprint/60-stores exports nothing and
self-executes `main()`/`process.exit` on import, so it cannot be imported
safely. 68 therefore **shell-runs `node sprint/60-stores.mjs --json`**
(forwarding `--home`/`--dest`/`--extra-root`/`--now`) and parses its output.
CAS sample-verification reads manifest files directly, because 60's JSON
does not expose per-manifest blob refs.

```bash
node sprint/68-storehealth.mjs snapshot [--home H] [--dest D …] [--extra-root D …] [--out file] [--now ISO] [--json]
node sprint/68-storehealth.mjs check    […same inventory flags…] [--snapshot file] [--sample N]
                                        [--fail-on-warn] [--fail-no-backups] [--json]
```

Default snapshot path: **`sprint/68-health-snapshot.json`** (beside this
file); `--snapshot`/`--out` override. Snapshot file format:
`{tool,version,takenAt,stores:[{kind,path,bytes,manifests,blobs,
credentialBearing,encrypted,encryption,newestManifestAt}],
rollup{totalBackupBytes,riskList}}`, stores sorted by `(kind,path)`.

## Diff rules (snapshot → live)

| Rule | Level | Meaning |
|---|---|---|
| `NEW` | WARN | store appeared since snapshot |
| `VANISHED` | WARN | `vanished (deleted or moved?)` — may be legit retention, hence WARN |
| `SIZE-DELTA` | WARN | bytes changed >20% vs snapshot |
| `AGE>7d` | WARN | no new backup in >7d (backup kinds only) |
| `AGE>30d` | FAIL | no new backup in >30d |
| `RISK-NEW` | FAIL | store newly entered 60's unencrypted-credential-bearing risk list |
| `ENC-REGRESSION` | FAIL | was `encrypted-bundle`, now plaintext/unknown at same kind+path |
| `NO-BACKUPS-EXIST` | WARN (FAIL w/ `--fail-no-backups`) | named rule: no backup-kind store exists at all |

**Semantics choice (documented):** absence of *all* backups is **WARN, not
FAIL** — the live state home is the system itself, not a backup; a fresh
install legitimately has nothing to protect yet. `--fail-no-backups`
upgrades it for sites that have crossed that line. Note the corollary:
`RISK-NEW` only fires for risk appearing *after* the snapshot — a snapshot
taken after a credentialed plaintext store already existed records it as
known risk (visible in the snapshot's `riskList` and via `60 --fail-on-
unencrypted-credentialed`), it doesn't re-alarm. First-snapshot discipline
matters: snapshot early, or audit with 60 directly.

Exit: `1` iff any FAIL (or any WARN with `--fail-on-warn`); else `0`.

## Health checks (sampled integrity, run on every `check`)

| Kind | Check | Outcomes |
|---|---|---|
| `ws42`/`core46` | sample up to `--sample` blobs (default 5), deterministic oldest-manifest-first (takenAt asc, then sha), hash vs manifest | missing/corrupt ⇒ FAIL naming store+sha+rel |
| `wkenc` | header line parses as v1 scrypt bundle (58 format; no passphrase) | bad header ⇒ FAIL |
| `home16` | per snapshot: manifest present+parseable, `files/` payload count > 0 | missing/unparseable ⇒ FAIL; empty payload ⇒ WARN |
| `arch25` | `ARCHIVE-MANIFEST.json` parses; ≥1 listed file exists (existence, sampled by manifest list) | missing listed file ⇒ FAIL |
| `state-home`, `plain-backup`, `unknown-dest` | — | `SKIP` with reason |

Sampling is oldest-first deliberately: the oldest referenced blobs are the
ones most likely touched by bit-rot, media migration, or an over-eager
partial restore — and determinism (same manifests ⇒ same sample) keeps
checks comparable run over run. It is a *sample*, not a full audit: 42/46
`verify` remain the exhaustive tools; 68 is the cheap always-on tripwire
over the whole fleet.

## Tests (real results: 4 pass, 0 fail)

Fixture built with the **real 42 and 46 CLIs** on a temp home (46 core
store includes `auth.json`/`vault.enc` ⇒ credential-bearing by construction):

1. **Clean** — snapshot→check `PASS`, health PASS/PASS/PASS/SKIP(SKIP only state-home).
2. **NEW / VANISHED** — adding the bundles root after snapshot lists `NEW wkenc` WARN; omitting coreDest at check lists `VANISHED core46 … (deleted or moved?)` WARN; both exit 0.
3. **RISK-NEW FAIL** — snapshot taken with only the 42 dest, check adds the
   credentialed 46 dest ⇒ FAIL naming it, exit 1 (60's fail-on semantics).
4. **AGE FAIL + tamper FAIL** — core manifest `takenAt` aged 31d in a copied
   dest ⇒ `AGE>30d` FAIL; appended byte to a sampled 42 blob ⇒ health FAIL
   naming the ws42 store + corrupt sha (blob repaired afterwards in-fixture).

## Real proof

**Real home (today):** snapshot contains only `state-home`; check verdict is
`PASS-WITH-WARNINGS` with the single named finding
`WARN NO-BACKUPS-EXIST … only the live state home`, health `SKIP state-home`,
exit 0 — and exit 1 with `--fail-no-backups`. This machine has no backup
stores yet (consistent with 51/60 findings); the warning is the honest,
actionable output: *run a first 42/46 backup*.

**Bootstrap (temp dests, cleaned after):** real 42 backup of `default`
(4 files/25,240 B) + real 46 core backup (315 files, 10,411,872 B, 208
blobs, manifest dir `20261216T030906Z`) + a fake-header `.wkenc`, then
snapshot→check:

```
DIFF FINDINGS   (no changes)
HEALTH CHECKS
  PASS core46 …/core46 — sampled 5/208 blob(s) oldest-first, all hash-verified
  SKIP state-home … — live state home — sampled integrity n/a
  PASS wkenc …/demo.wkenc — wkenc v1 scrypt tool=sprint/58 …
  PASS ws42 …/ws42 — sampled 4/4 blob(s) oldest-first, all hash-verified
VERDICT PASS (0 fail, 0 warn)        exit 0
```

No snapshot file was written into the real home; the only snapshot written
by the drill lived in the (removed) temp dir.

## Limits

- Diff identity is `(kind, path)`: moving a store to a new path reads as
  VANISHED + NEW (both WARN) — rename-aware matching would need store UUIDs
  in manifests, which the current formats don't all carry.
- Age rules key off the newest *manifest* timestamp 60 reports; a store
  whose manifests lack timestamps falls back to mtimes (60's documented
  behaviour), so a freshly *touched* old manifest can look young.
- Sampling bounds cost but bounds assurance too: corruption outside the
  oldest-first sample is invisible to `check` (run 42/46 `verify` for the
  full audit; run 68 for the tripwire).
- `check` re-inventories live every run (60 walks the stores) — on very
  large CAS dests the walk, not the hashing, dominates; still read-only.
- Snapshot JSON is plaintext metadata (paths/sizes/hashes only — no file
  contents, no secrets beyond the credential *flags* 60 already computes);
  keep it with the repo/sprint dir as documented default, or point
  `--snapshot` at a private location.
