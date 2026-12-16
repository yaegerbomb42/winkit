# 38 — Boot drill: snapshot → restore → boot → pair, proven end-to-end

Closes the gap BUILDER-31 left open ("daemon-boot-from-restored-home still
unproven"). This drill snapshots the **real** `~/.winkit`, restores it to a
temp home, boots the **real daemon** against that restored home only, and
proves it serves, lists restored runs, and accepts a pairing — then shuts
down and deletes everything. The real home is read-only throughout.

```bash
node sprint/38-bootdrill.mjs                 # human table, exit 0 = PASS
node sprint/38-bootdrill.mjs --json          # JSON report only
node sprint/38-bootdrill.mjs --port 17887 --home ~/.winkit --timeout 20
```

Imports (no reimplementation): `createSnapshot`/`verifyManifest`/
`restoreSnapshot`/`hashFile`/`pollHealth` from `./16-update.mjs`, and the
critical-file constant + check/halt/cleanup pattern from `./31-backupdrill.mjs`.
Snapshot primitives are the same ones a `16-update.mjs --apply` rollback uses.

## What the drill does

1. Hash real-home critical files (`sessions.json`, `autonomous.json`,
   `scheduler.json` — via imported `hashFile`) and count real sessions.
2. `createSnapshot(realHome, tempParent)` → `verifyManifest` → `restoreSnapshot`
   into a temp restored-home. (All writes inside one temp root.)
3. State checks on the **restored files**: `sessions.json` parses, every entry
   well-formed (counts only — digests are never printed); `autonomous.json` /
   `scheduler.json` parse if present, **absent = NOTE, not FAIL**.
4. Boot: `node public/winkit.mjs http://localhost:3000 --no-open` with
   `WINKIT_HOME=<restored>`, `WINKIT_PORT=17887` (`--port`), `WINKIT_HOST=127.0.0.1`,
   `WINKIT_DEFER_DOCKER_START=1`, `WINKIT_NO_AUTO_DOCKER=1` — clean env, so no
   Docker/Colima is touched. Port pre-check refuses to boot over a live listener.
5. `GET /ping` until `{winkit:true}` (imported `pollHealth`, `--timeout`).
6. `GET /runs` unauthenticated: **401 = PASS-with-note** (alive but gated),
   200 = PASS, unreachable = FAIL.
7. **Pairing write-probe:** extract the one-time code from daemon stdout,
   `POST /auth/pair`, assert the restored `sessions.json` count rises by
   exactly 1 (17 → 18 on this home). Token and code exist only in memory —
   verified absent from the `--json` report.
8. Authenticated `GET /runs` with the fresh token (lists restored journals).
9. `SIGTERM` → assert exit + port free (SIGKILL escalation = NOTE).
10. Re-hash real critical files (must be byte-identical), remove both temp
    dirs, verify gone.

Every step is timed; the report is `step | result | ms | detail`, results
`PASS` / `FAIL` / `NOTE` (absent-optional-file steps). Exit: `0` PASS,
`1` FAIL, `2` usage.

## Real results (this machine, real `~/.winkit`, JSON run)

Overall **PASS**, drill total **536ms**. Recovery clock
(snapshot 30ms + verify 5ms + restore 23ms + boot-to-ping 274ms) = **332ms**
from "snapshot the metadata home" to "daemon answering `/ping` on the
restored home" — for a 100-file / 7,484,206-byte (~7.1MiB) metadata snapshot.

| Step | Result | ms | Detail |
|---|---|---|---|
| snapshot | PASS | 30 | 100 files, 7,484,206 bytes |
| verify | PASS | 5 | 100/100 hashes OK |
| restore | PASS | 23 | 100 files, 7,484,206 bytes |
| state-sessions | PASS | 0 | 17 sessions, all well-formed (original count 17) |
| state-autonomous | NOTE | 0 | absent in restored home (absent on real home too) |
| state-scheduler | NOTE | 0 | absent in restored home (absent on real home too) |
| port-precheck | PASS | 0 | 127.0.0.1:17887 free |
| boot-ping | PASS | 274 | ping OK attempt 2, version 0.2.0 |
| runs-gated | PASS | 1 | 401 without auth — alive but gated |
| pair-probe | PASS | 4 | paired (method=code); restored sessions 17 → 18 (+1) |
| runs-auth | PASS | 11 | 200, **24 run(s) listed from restored home** |
| shutdown | PASS | 154 | exited code=0 on SIGTERM |
| port-free | PASS | 0 | connection refused |
| original-unchanged | PASS | 0 | real critical files byte-identical; `~/.winkit/snapshots/` still absent after |
| cleanup | PASS | 0 | temp root gone (no `winkit38-boot-*` residue) |

## What is now proven end-to-end

**snapshot → restore → boot → pair**, with the real daemon binary and a real
home snapshot:

- The restored home is *functional*, not just byte-identical: daemon boots,
  serves `/ping`, gates `/runs` (401 unauthenticated), accepts pairing, and
  persists the new session into the restored `sessions.json` (+1).
- Restored run journals are *listable through the API* (24 runs), i.e. the
  `runs/*.ndjson` + `.meta.json` files in the snapshot are coherent.
- Existing pairings survive: restored `sessions.json` held the same
  17 well-formed sessions as the original at drill start.
- Disaster recovery of daemon *metadata/state* is a ~0.3s mechanical op on
  this home, and the drill that proves it never writes to the real home
  (pre/post hashes + untouched `snapshots/` listing, temp verified gone).

## Remaining gaps — what a real disaster recovery would still lack

A restored home **boots and pairs**, but the 16-update snapshot policy
excludes, by design, everything below. Sizes from this real home
(`du`, total home **107M** vs snapshot **7.1MiB**):

| Excluded material | Size here | Consequence of losing it |
|---|---|---|
| `workspaces/default/` — actual project/workspace files | 68K | Booted daemon has **no workspace contents**: user files in VMs are gone. (Trivial here; grows arbitrarily with real projects.) |
| `workspaces/default.home/.config/chromium` — VM browser profile tree | 99M | VM Chromium resets. But breakdown matters: `component_crx_cache` 47M + `WasmTtsEngine` 24M + `CertificateRevocation` 9.2M + `OnDeviceHeadSuggestModel` 7.6M are **regenerable component caches**; the actual profile (`Default/`: cookies, logins, local storage) is only **3.2M**. |
| `checkpoints/*.git` payloads | 144K | Shadow-checkpoint repos lost (their `*.json` manifests *are* snapshotted). |
| `logs/`, `pool/`, `image/`, `gauntlet/`, other unknown top dirs | small here | Logs and warm-pool containers: recreatable, operational loss only. |
| Secret-shaped files (`agent-env/`, `*.pass`, `.env*`, sockets) | — | By design never snapshotted. Daemon regenerates `local-pair` on boot; VNC passwords are re-created (`loadOrCreate…`) — i.e. VM VNC passwords change after disaster restore. |
| Docker itself: VM containers/images, `~/.claude` outside `projects/` | — | Containers live in Docker, not the home. On a new machine the daemon recreates VMs from the image; `.claude/projects` transcripts (5.5M, **included**) survive for `--resume`, but browser/app state inside VMs does not. |
| mtimes | — | Restore preserves bytes + modes, not timestamps. Journal replay uses `seq`, so this is cosmetic. |

Also unproven by *this* drill (even though boot is proven): starting an actual
VM/run inside the restored home (Docker start is deliberately deferred —
`WINKIT_DEFER_DOCKER_START=1`), and web-app recovery (Next build is 16-update's
step 5, not part of a home restore).

### Closing the gap (in order of value per byte)

1. **Periodic full-home tar/rsync off-box** — 107M raw here. Excluding the
   regenerable Chromium component caches (~88M of the 99M) leaves a
   meaningful core of roughly **19M** (snapshot metadata 7.1M + Chromium
   `Default` 3.2M + remaining small components + `.claude` 5.5M already
   counted in metadata, etc.). rsync with an exclude list for
   `component_crx_cache/`, `WasmTtsEngine/`, cache dirs, `logs/`, and any
   `snapshots/` nesting is the cheapest complete answer.
2. **Dormancy-25 archive** (`sprint/25-dormancy.mjs`): copy-verify-archives
   dormant *workspace worktrees* into `<home>/archive/<id>-<date>/` with
   sha256 manifests. Closes the workspace-content gap for dormant projects
   (68K here — trivial cost) but not the active VM-home profile, and the
   archive must be moved off-box to survive disk loss.
3. **Extend the 16 snapshot policy** (separate change, needs 16-test updates):
   include checkpoint payloads (144K here — nearly free), Chromium `Default/`
   only (3.2M), and workspace trees with a cache/`node_modules` denylist.
   That would make the metadata snapshot itself a near-complete recovery
   point at ~10–11MiB on this home.

## Disaster-recovery runbook (the proven path)

```bash
# 1. Prove recoverability any time (read-only on the real home):
node /Users/yaeger/Desktop/winkit/apps/winkit/sprint/38-bootdrill.mjs --home ~/.winkit

# 2. Actual recovery after loss/corruption of ~/.winkit:
#    a. stop the service (08-service.md: launchctl bootout … / systemctl stop …)
#    b. verify the retained snapshot from the last --apply update, then restore:
node --input-type=module -e "import('/Users/yaeger/Desktop/winkit/apps/winkit/sprint/16-update.mjs').then(async m=>{const s=process.argv[1]; console.log(m.verifyManifest(s).ok); m.restoreSnapshot(s, process.env.HOME+'/.winkit')})" /path/to/snapshot
#    c. ALSO restore workspace content + VM profile from the full-home
#       tar/rsync backup (gap table above) — the 16 snapshot alone boots
#       and pairs, but workspaces arrive empty.
#    d. restart the service (08-service.md) and re-pair in the browser;
#       existing sessions.json pairings survive if the snapshot included it.
```

Flags: `--home`, `--port` (17887), `--timeout` (20s to `/ping`),
`--keep-temp`, `--temp-root`, `--json`, `-h/--help`.
