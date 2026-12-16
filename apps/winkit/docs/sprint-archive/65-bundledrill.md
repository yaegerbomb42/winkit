# 65 — Bundle boot drill: encrypted disaster recovery, proven end-to-end

The full chain in one drill, from the **real** `~/.winkit` (read-only) to a
booted daemon on a home that exists only inside one encrypted `.wkenc`
bundle — with the sources deliberately destroyed in between:

```
real ~/.winkit ──┬─ 46 core backup ──► destA ──┐
                 └─ 16 snapshot ─────► snap16 ─┴─► ONE .wkenc bundle (58)
        wipe destA + snap16 (asserted gone)
        wrong-passphrase import ──► refused, dest untouched   [negative control]
        import bundle ─► destB ─► verify ─► compose homeR:
            16 restoreSnapshot, then 46 restoreCore overlay
        boot real daemon on homeR ─► /ping, pair, /runs = 24 journals
        SIGTERM · cleanup verified · real home byte-identical
```

```bash
node sprint/65-bundledrill.mjs                 # human table (default drill port 17895)
node sprint/65-bundledrill.mjs --json          # JSON report
WINKIT_BACKUP_PASSPHRASE='…' node sprint/65-bundledrill.mjs --home ~/.winkit
```

Reuse, no reimplementation: `backupCore`/`restoreCore`/`verifyStore` from
`./46-corebackup.mjs`, `createSnapshot`/`verifyManifest`/`restoreSnapshot`/
`hashFile`/`pollHealth` from `./16-update.mjs`, `encodeBundle`/`importBundle`/
`verifyBundle`/`sha256buf` from `./58-encbundle.mjs`, boot/pair patterns and
`CRITICAL_JSON` from `./38-bootdrill.mjs` / `./31-backupdrill.mjs`.
Tests: `node --test sprint/65-bundledrill.test.mjs` (3/3, small fixture home,
ephemeral port — the fixture meta needs real timestamps or the daemon's
7-day journal pruner deletes it at boot, a trap found during development).

Bundle layout note: the 46 side uses 58's own entry layout
(`_blobs/<sha256>`, `manifests/<ts>/manifest.json`); the 16 snapshot rides
along as `snap16/manifest.json` + `snap16/files/**` — exactly the tree
`restoreSnapshot` consumes after import. Passphrase comes from
`WINKIT_BACKUP_PASSPHRASE` if set, else a labeled drill-only test value
(the bundle is deleted with the drill); never argv, never printed — the
JSON report was leak-scanned for both passphrase and pairing code (clean).

## Real drill results (this machine, real `~/.winkit`)

**PASS, 16/16 steps**, drill total 939ms, **recovery clock 732ms**
(drill start → daemon answering `/ping` on the composed home):

| Step | ms | Detail |
|---|---|---|
| backup46 | 79 | 315 files / 10,411,872B, 208 new blobs → destA |
| snap16 | 35 | 100 files / 7,484,206B, verify 100/100 |
| encrypt | 60 | **310 entries, 17,916,959 plaintext bytes → 17,989,060-byte bundle** (208 blobs + 1 core manifest + 101 snapshot entries; ~72KB framing overhead) |
| wipe | 16 | destA + snapshot moved to trash, deleted, asserted gone — bundle is the only copy |
| negative-control | 27 | wrong passphrase refused (`auth`), dest untouched |
| import | 124 | verify 310 hash matches; imported 310 entries to destB |
| verify-store | 11 | 46 store in destB: 315 blobs hash-OK |
| restore16 | 32 | 100 metadata files into homeR |
| overlay46 | 76 | 315 core files overlaid into homeR |
| sample-hashes | 1 | **5/5 hash-equal** source=manifest=homeR: `sessions.json`, a `runs/*.ndjson`, checkpoint `objects/06/49650f…`, a `.claude/projects/*.jsonl`, chromium `Default/Account Web Data` |
| boot-ping | 269 | `/ping` OK v0.2.0 (real daemon, `WINKIT_HOME=homeR`, port 17895) |
| pair-runs | 15 | paired via stdout code; `GET /runs` 200 listing **24 runs** (= source ndjson count) |
| shutdown | 154 | SIGTERM exit ok, port free |
| original-unchanged | 0 | real critical files byte-identical pre/post whole drill |
| cleanup | 0 | temp root gone, verified |

Context: the bundle carries the 16 metadata snapshot (7.1MiB) and the 46 core
store (9.9MiB logical) with intentional overlap — each restore path inside the
bundle is independently complete, at ~18MB total plaintext. A second JSON-mode
run also passed (676ms recovery clock).

## Operator runbook (real disaster recovery, your own passphrase)

The drill bundle is **deleted with the drill** — it proves recoverability, it
is not your retained backup. For a retained bundle, produce it with the
58 runbook (`46-corebackup backup` → `58-encbundle export` to off-box storage,
passphrase from your password manager via env/file — see `58-encbundle.md`).
Then, on the recovery machine:

```bash
# 1. Import the bundle into an EMPTY dest (refuses non-empty targets):
WINKIT_BACKUP_PASSPHRASE='…' node sprint/58-encbundle.mjs import \
  --bundle winkit-core-YYYYMMDD.wkenc --to /recovery/destB

# 2. Compose the home (16 first, then 46 overlay — same order the drill proves):
node --input-type=module -e "import('/Users/yaeger/Desktop/winkit/apps/winkit/sprint/16-update.mjs').then(m=>{console.log(m.verifyManifest('/recovery/destB/snap16').ok); m.restoreSnapshot('/recovery/destB/snap16', process.env.HOME+'/.winkit')})"
node sprint/46-corebackup.mjs restore --dest /recovery/destB \
  --to ~/.winkit --manifest manifests/<timestamp>

# 3. Workspace content (Builder-42): restore workspaces/<id>/ trees from the
#    42 store — without it the daemon boots and pairs but workspaces are empty.

# 4. Restart the real service (08-service.md), verify /ping + re-pair:
#    launchctl kickstart -k gui/$(id -u)/com.winkit.daemon   (macOS)
#    sudo systemctl restart winkit-daemon                    (Linux systemd)
```

**Retention:** manage the underlying stores with `sprint/51-retention.mjs`
(unified last-N pruning across the 16/42/46 stores — prune manifests first,
then per-store `gc --apply`), and retain bundles by keeping the newest **and**
previous `.wkenc` off-box (a bundle is a point-in-time snapshot; deleting the
previous one before a newer bundle has passed a 65-style import+boot drill is
how recoveries get lost). If compromise is suspected, rotate credentials
after restore (46/58 guidance): restored `sessions.json`/`token`/`vault.*`
are exactly as sensitive as the originals.

## Limits

- Proves 16+46 composition only; workspace content is 42's layer by design,
  and Docker/VM execution inside the composed home remains unproven
  (daemon boots with `WINKIT_DEFER_DOCKER_START=1`, as in 38/46).
- Bundle entries are held in memory (58 format limit): fine at ~18MB,
  not a streaming format for multi-GB homes.
- The drill passphrase (env or labeled default) protects a bundle that is
  deleted minutes later in the same temp root — real bundles need the
  58 threat-model discipline (entropy, scrypt cost, separate storage).
- Overlap between the snap16/ and _blobs/ entry sets is intentional
  redundancy (each restore path standalone), not dedup across systems.
