# 71 — Grand restore drill: 16 + 46 + 42 in one encrypted bundle, boot-proven

The capstone composition BUILDER-65 left open ("42 workspace content completes
the picture"). One drill now runs the **complete** encrypted disaster-recovery
chain against the real home: three stores → one `.wkenc` → wipe everything →
import → compose → boot → verify workspace content, sessions, and journals.

```
real ~/.winkit (read-only)
 ├─ 16 snapshot ──────────────┐
 ├─ 46 core backup ───────────┤
 └─ 42 workspace backup ×3 ws ┴─► ONE .wkenc (320 entries)
        WIPE all three temp stores (asserted gone)
        wrong-passphrase import ─► refused              [negative control]
        import → destB → compose homeR:
            16 restore → 46 overlay → 42 restore (scratch+merge, see below)
        boot daemon on homeR → /ping, pair, /runs=24,
            workspace spot-hash equal, sessions 17=17
        SIGTERM · real home byte-identical · temps verified gone
```

```bash
node sprint/71-grandrestore.mjs                  # real-home grand drill
node sprint/71-grandrestore.mjs --fixture        # synthetic home (2 ws, secret planted)
node sprint/71-grandrestore.mjs --json --port 17995
```

Reuse, no reimplementation: 16 `createSnapshot`/`verifyManifest`/
`restoreSnapshot`/`hashFile`/`pollHealth`, 46 `backupCore`/`restoreCore`/
`verifyStore`, 58 `encodeBundle`/`importBundle`/`verifyBundle`. **42-wsbackup
has no exports — it is CLI-only** — so it is driven via subprocess
`node sprint/42-wsbackup.mjs backup|restore … --json` and its manifest JSON
is consumed directly (documented here per the assignment). Boot/pair pattern
from 38; temp-cleanup/critical-hash pattern from 31. Tests:
`node --test sprint/71-grandrestore.test.mjs` — **4/4 pass** (fixture chain
end-to-end, bundle layout incl. both restore paths, wrong-passphrase
wipe-safety, argv-passphrase refusal).

Bundle layout (58 format, entries sorted): 46 blobs and 42 blobs **merged
into one `_blobs/<sha256>` namespace** (identical sha ⇒ identical bytes,
deduplicated with a consistency check), 46 manifest at
`manifests/<ts>/manifest.json`, 42 manifests at `<ws>/manifest.json` +
`<ws>/manifests/<takenAt>.json` (42's own dest layout, so the imported dest
works directly as a 42 dest root), 16 snapshot at `snap16/` (manifest + files).
The 16∩46 overlap is intentional (65 doc): each restore path inside the
bundle is independently complete.

**Compose-order note:** 42's restore requires a nonexistent-or-empty target
(its safety contract), but 16+46 restore first leaves `.winkit` metadata in
`workspaces/<id>/`. The drill therefore restores 42 to a scratch dir and
merges it in (identical-bytes files skipped, conflicts FAIL) — preserving the
16 → 46 → 42 order. On a bare-metal recovery you can equally restore 42
first into the empty home (see runbook).

## Real drill results (this machine, real `~/.winkit`)

**PASS, 19/19 steps**, drill total 1,175ms, **recovery clock 936ms**
(drill start → daemon answering `/ping` on the composed home):

| Phase | ms | Result |
|---|---|---|
| 46 core backup | 67 | 315 files / 10,411,872B, 208 blobs |
| 16 snapshot | 29 | 100 files / 7,484,206B, verify 100/100 |
| 42 workspace backup ×3 | 142 | `default`: 4 files / 25,240B · `u1f4bdb74a8d7-default`: empty · `ws1`: empty |
| encrypt (one bundle) | 54 | **320 entries** (212 merged blobs + 1 core manifest + 6 ws manifests + 101 snap16), 17,946,559 plaintext bytes → **18,020,793-byte `.wkenc`** |
| wipe | 16 | all three stores deleted, asserted gone |
| negative control | 26 | wrong passphrase refused (`auth`), dest untouched |
| import (+verify) | 99 | 320 hash matches, imported to fresh destB |
| verify-store (46) | 9 | 315 blobs hash-OK in destB |
| restore16 → overlay46 | 23 + 61 | 100 + 315 files into homeR |
| restore42 (scratch+merge) | 134 | default: 4 merged; two empty workspaces noted |
| workspace spot check | 0 | largest ws file `default/snake/index.html` (13,092B) hash-equal source=42-manifest=restored |
| sessions preserved | 0 | 17 == 17 (counts only) |
| boot-ping | 275 | v0.2.0 in 275ms; recovery clock 936ms |
| pair + `/runs` | 17 | 200 listing **24 runs** = source ndjson count |
| shutdown / original-unchanged / cleanup | — | SIGTERM clean, real home byte-identical, temps gone (JSON re-run also PASS, 1,012ms, leak-scan clean) |

**Delta vs BUILDER-65 (732ms, state+core only), stated plainly:** grand
recovery is **936ms — a net +204ms** for adding the 42 layer. Gross 42 phases
are 276ms (backup 142ms + restore 134ms across 3 workspace subprocesses);
the remainder is run-to-run variance and a slightly larger bundle
(320 vs 310 entries). On this home workspace content is tiny (25KB in one
workspace, two empty), so the 42 cost is almost entirely subprocess/spawn
overhead — it scales with actual workspace bytes hashed/copied on a loaded
home, which the per-workspace manifest totals now report every drill.

## Operator runbook — real disaster, your own passphrase

The drill bundle is deleted with the drill (it proves recoverability; it is
not retention). Produce retained bundles with the 58 runbook
(`46 backup` + `42 backup` per workspace into shared dests, then
`58-encbundle export` — or run this drill's builder via a retained variant).
Recovery sequence:

```bash
export WINKIT_BACKUP_PASSPHRASE='…'   # from your password manager; NEVER argv, never the drill default

# 1. Import the bundle into an EMPTY dest:
node sprint/58-encbundle.mjs import --bundle winkit-grand-YYYYMMDD.wkenc --to /recovery/destB

# 2a. Bare-metal (empty ~/.winkit): 42 first (its restore needs empty targets)…
for ws in $(ls ~/.winkit/workspaces 2>/dev/null); do :; done   # discover ids from the bundle instead:
for ws in $(ls /recovery/destB | grep -v -E '_blobs|manifests|snap16'); do
  node sprint/42-wsbackup.mjs restore --dest /recovery/destB --workspace "$ws" --to ~/.winkit/workspaces/"$ws"
done
# 2b. …then 16 metadata, then 46 overlay:
node --input-type=module -e "import('/…/sprint/16-update.mjs').then(m=>{console.log(m.verifyManifest('/recovery/destB/snap16').ok); m.restoreSnapshot('/recovery/destB/snap16', process.env.HOME+'/.winkit')})"
node sprint/46-corebackup.mjs restore --dest /recovery/destB --to ~/.winkit --manifest manifests/<ts>

# 3. Boot via the service (08-service.md) and verify:
launchctl kickstart -k gui/$(id -u)/com.winkit.daemon   # macOS
curl -fsS http://127.0.0.1:7777/ping                    # then re-pair in the browser
```

(If ~/.winkit is only *partially* damaged, use the drill's order instead:
16 → 46 → 42-to-scratch-and-merge, so existing metadata is never clobbered
by a workspace restore that must start from empty.)

**Retention:** prune the underlying stores with `sprint/51-retention.mjs`
(unified last-N across 16/42/46 stores — manifests first, then per-store
`gc --apply`), and keep the newest **plus previous** `.wkenc` bundle off-box;
only delete the older bundle after a newer one has passed a 65/71-style
import+boot drill. Re-run this drill after any change to the 16/42/46/58
policies before trusting bundles made under the old policy. If compromise is
suspected, rotate credentials after restore (46/58 guidance).

## Limits

- Proves composition to a booting, pairing, journal-listing daemon with
  workspace content present. Still unproven everywhere: actual VM/run
  execution inside the composed home (Docker start deferred, as in 38/46/65),
  and web recovery (16-update build step).
- Workspace content is exactly what 42 backed up at bundle time — edits after
  the bundle are not in it (same staleness contract as every store here).
- Bundle entries are memory-resident (~18MB here); multi-GB homes would
  need the streaming v2 the 58 doc flags.
- The overlap between `snap16/files/**` and `_blobs/**` costs ~7.5MB of the
  18MB bundle; it buys two independently-complete restore paths. Deduplicating
  across systems is a format-v2 decision, deliberately not made silently here.
