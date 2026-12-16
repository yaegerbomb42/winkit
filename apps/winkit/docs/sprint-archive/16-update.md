# 16 — Safe self-update train (`16-update.mjs`)

A guarded implementation of the update flow in `08-service.md` §6
("git pull + restart"). **Dry-run is the default**: without `--apply` the
script prints the full plan and changes nothing.

```bash
# Dry-run (default): full plan, zero side effects
node sprint/16-update.mjs

# Real update, macOS launchd units from sprint/08-service.mjs
node sprint/16-update.mjs --apply --platform launchd

# Real update, Linux systemd, daemon-only (no web rebuild)
node sprint/16-update.mjs --apply --platform systemd --skip-build

# Custom checkout / state home / health gate
node sprint/16-update.mjs --repo /opt/winkit/apps/winkit --home /var/lib/winkit \
  --health-timeout 60 --port 7777
```

Flags: `--apply`, `--platform launchd|systemd|none`,
`--skip-build`, `--health-timeout <s>` (default 30), `--port` (7777),
`--repo` (default: parent of `sprint/`), `--home` (default `~/.winkit`),
`--snapshot-dir` (default `<home>/snapshots`), `-h/--help`.

Exit codes: `0` success or dry-run plan printed · `1` refused/aborted, or
update failed and rollback completed · `2` bad arguments, or rollback itself
incomplete (manual intervention required).

## The train

| # | Step | What happens | Failure behaviour |
|---|---|---|---|
| 1 | **Preflight** | Read-only git inspection (`GIT_OPTIONAL_LOCKS=0`, so even the index is not refreshed): record `HEAD` sha + branch, parse `git status --porcelain=v1`, check upstream divergence (`rev-list --left-right --count`). **Refuses** if dirty beyond `sprint/`, diverged, no upstream, or not a repo. | Abort before anything changes. |
| 2 | **Snapshot** | Copy (never move) the state-critical parts of `--home` into `<snapshotParent>/<timestamp>-<head7>/` with a `manifest.json` (per-file path, bytes, sha256, mode). Staged then atomically renamed; every copied file re-hashed. | Abort; partial staging dir removed; originals untouched. |
| 3 | **Pull** | `git fetch --quiet`, re-run preflight against fresh refs, then `git pull --ff-only`. | Rollback (below). |
| 4 | **`npm ci`** | Clean install from the lockfile in `--repo`. Only ever runs with `--apply`. | Rollback. |
| 5 | **Build** | `npm run build` (`next build`), unless `--skip-build`. | Rollback. |
| 6 | **Restart** | `--platform launchd` → `launchctl kickstart -k gui/<uid>/com.winkit.daemon` (+ `.web` when built); `systemd` → `sudo systemctl restart winkit-daemon` (+ `winkit-web`). | Rollback. |
| 7 | **Health gate** | Poll `GET http://127.0.0.1:<port>/ping` every 1s until `{winkit:true}` or `--health-timeout`. | Rollback. |
| 8 | **Rollback** | On **any** failure at/after pull: `git checkout <recorded sha>`, re-`npm ci` + rebuild (unless the failure was at pull-before-deps, or `--skip-build`), restore the snapshot **after verifying every hash** (refuses on mismatch), restart attempt, then exit non-zero with a rollback report. | Report marks each rollback step OK/FAIL. |

### Restart semantics (important)

- `--platform none` (the default) means the restart commands are **printed
  exactly, never executed** — even with `--apply`. The operator (or their
  service manager of choice) runs them. "Restart attempt" during rollback is
  likewise print-only in this mode, and the report says so.
- With `--platform launchd|systemd`, restarts only execute under `--apply`.
- The web unit is restarted/rebuilt only when the build ran (not
  `--skip-build`); the daemon always restarts.

### Preflight details

- `sprint/` dirtiness is **allowed** (untracked sprint deliverables ride
  along; both this repo's workflow and the test fixtures rely on it). Any
  other modified/staged/untracked path blocks the apply run — commit, stash,
  or clean it first. The dry-run prints the exact offending paths.
- Divergence is checked locally in dry-run (no fetch, no network — refs may
  be stale, and the plan says so). Under `--apply` it fetches first and
  re-checks before pulling; ahead-only is allowed with a warning (local
  commits are preserved by `--ff-only`).
- Porcelain parsing is deliberately fussy: leading-space statuses (`" M …"`)
  are preserved (trimming stdout would clip paths), renames are split, and
  `--untracked-files=all` is used so untracked dirs list real files.

## Snapshot policy

Manifest shape (hashes and sizes only — never contents):

```json
{ "version": 1, "kind": "winkit-update-snapshot", "createdAt": "…",
  "home": "/Users/…/.winkit", "headSha": "…", "fileCount": 12,
  "totalBytes": 34567,
  "files": [{ "path": "sessions.json", "bytes": 812, "sha256": "…", "mode": 384 }],
  "skipped": [{ "path": "logs", "reason": "…" }] }
```

Snapshot directory: `manifest.json` + `files/<relpath>…`, directories `0700`,
files `0600` inside the snapshot regardless of source mode (restore reapplies
the recorded mode). Originals are copied with `fs.copyFileSync`, never moved
or deleted.

| Included | Why |
|---|---|
| Top-level state files (`sessions.json`, `autonomous.json`, `scheduler.json`, `token`, …) | Pairings, 24/7 supervisors, scheduler — the restart-survival state from 08 §5 |
| `runs/**` | Run journals + meta (replay/resume evidence) |
| `run/<workspace>/**` (except secret/socket-shaped) | Per-workspace daemon metadata (GPU fallback, proxy port, …) |
| `workspaces/<id>/.winkit/**`, `workspaces/<id>/*.json` | Autonomous handoffs, context index/state |
| `workspaces/<id>.home/.claude/projects/**`, `.claude.json` | Claude transcripts needed for `--resume` after an incident |
| `checkpoints/**/*.json` | Checkpoint manifests (payloads excluded) |

| Excluded (listed in `manifest.skipped` with a reason) | Why |
|---|---|
| `logs/`, `pool/`, `image/`, `snapshots/` | Non-state / recreatable / self-reference |
| `agent-env/`, `.env*`, `*.pass`, `*.sock`, `…secret…/…credential…` (in `run/`) | Secret values — never snapshotted (see below) |
| Workspace content (`workspaces/<id>/src/…`, caches, VM home outside `.claude/projects`) | User project data is not this tool's to duplicate; code updates don't touch `~/.winkit` anyway |
| Symlinks | Never followed (a planted link can't exfiltrate outside `--home`) |

Restore copies back only manifest paths (creating parent dirs), verifies each
destination hash after copying, and **never deletes** files that appeared
after the snapshot.

### Secrets

This tool never reads, prints, or logs secret *values*. Secret-shaped files
above are excluded outright — the script does not even hash them. The
remaining credential-adjacent state (`sessions.json` holds token *digests*;
`token` is the operator token) is copied byte-for-byte without inspection;
only its sha256, size, and mode enter the manifest. Treat snapshot dirs as
sensitive anyway (`chmod 700` is applied; keep them on encrypted disk).

## Limits (read before trusting it on a production box)

- **`--ff-only` safety is the whole safety story for code.** No merges, no
  force-push/reset tricks in the forward path, no tag/branch switching.
  Rollback is a plain `git checkout <recorded sha>`, which **detaches HEAD**:
  the branch ref still points at the pulled tip (nothing is lost — reflog and
  the branch both survive). To return: `git checkout <branch>` and, if you
  want the branch itself rewound, `git reset --hard <recorded sha>` — a
  deliberate manual step, because local ahead-commits must never be silently
  discarded by an automated tool.
- Rollback cannot fix a checkout blocked by dirt you allowed: tracked
  modifications *inside* `sprint/` are tolerated by preflight, but if the
  pull/checkout would overwrite them, git refuses and the rollback step
  reports FAIL (exit 2). Commit scratch work before a real update.
- The snapshot is **not a full backup** (see exclude table). It protects the
  daemon's restart-critical metadata, not user workspace content. Keep real
  backups (`restic`/`borg`/Time Machine) for that.
- `npm ci` deletes `node_modules` before reinstalling; a failure mid-ci
  leaves the tree bare until rollback re-runs `npm ci`. `next build` rewrites
  `.next/` in place (same caveat as 08 §6 — stop the web unit first for
  zero-risk rebuilds on a busy box).
- The health gate proves only that the *daemon* answers `/ping`. A broken web
  build can still pass it — curl `:3000/` after a real update (08 §4).
- No locking: don't run two update trains concurrently; don't update while an
  interactive run is active (08 §5 — it will not survive the restart step).
- No service-definition refresh: if an update changes node paths or unit
  needs, re-run `sprint/08-service.mjs` separately.
- Targets macOS/Linux with `node`, `git`, `npm` on `PATH`. `--platform` is an
  explicit operator choice; the script never guesses sudo/polkit behaviour
  beyond printing/executing the documented commands.

## API (exported for tests and other sprint tools)

`hashFile`, `buildManifest`, `createSnapshot`, `verifyManifest`,
`restoreSnapshot`, `getPreflight`, `parseStatusPorcelain`, `classifyDirty`,
`restartCommands`, `planSteps`, `shouldRollback`, `pollHealth`,
`resolveConfig`, `parseArgs`, `runCommand`, `ROLLBACK_PHASES`, `PHASES`.
`shouldRollback` is the pure decision used by both the CLI and the tests:
true only for phases `pull|npm-ci|build|restart|health`, never in dry-run,
never twice.

## Tests

`node --test sprint/16-update.test.mjs` — temp git fixture (local init +
commit, no pull/network), fake state home with sentinel files (including
secret-shaped decoys that must be excluded), and a toggleable loopback health
stub on an ephemeral port. Covers: hash vector, manifest include/exclude +
hash verification, snapshot→restore round-trip, tamper detection/refusal,
copy-only originals, porcelain/classification, preflight on a real fixture
repo, the rollback decision table, plan shape for dry/apply/skip-build,
dry-run CLI leaving HEAD+files byte-identical, and health down→failure /
up→`{winkit:true}`. Real pull/restart execution is intentionally not tested.
