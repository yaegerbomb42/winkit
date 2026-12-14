# Implementation Note 08: Turn-Level Shadow Git Checkpoints, Diff Viewer & Rollback

> Source: Architecture & code spec for `public/winkit.mjs` (`ShadowCheckpointEngine`) and `src/components/ActivityLog.tsx`.

## Core Architecture
Treat `/workspace` as a detached work-tree backed by a bare shadow repository at `~/.winkit/checkpoints/<workspaceId>.git` (`workspaceId = sha256(workTree).slice(0, 16)`), using `execFile` exclusively and an async mutex (`_serialized`).

### Why It Avoids Interference & Latency (<50ms)
- **Git isolation**: `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `-c core.hooksPath=/dev/null`, `-c commit.gpgsign=false`. Never touches `/workspace/.git`, user branches, staging index, hooks, or GPG signing.
- **Exclusions**: Static ignores (`.git/`, `node_modules/`, `.next/`, `dist/`, `*.log`, etc.) in `<shadowGitDir>/info/exclude` + dynamic `>10MB` file list in `winkit-large-excludes` (`core.excludesFile`), refreshed via `lstat()` only on `git ls-files --others --modified` candidates (~1–3ms).
- **Sub-50ms snapshots**: Git plumbing (`add -A` -> `write-tree` -> `commit-tree` -> `update-ref`), `index.version=4`, `core.untrackedCache=true`, `core.compression=1`, and tree-SHA short-circuit (returns `{ created: false }` on read-only turns).
- **Safe rollback**: Pre-rollback safety backup snapshot (`backupSha`) -> `unlink` only `D`-in-target files (never runs `git clean -fdx`, keeping `.git/`, `.env`, `node_modules/` intact) -> `read-tree --reset` + `checkout-index -a -f` -> append linear rollback commit so even an undo can be undone.

---

## 1. Turn Lifecycle & Daemon Endpoints (`public/winkit.mjs`)
- **`startRun()`**: Captures `preTurnSha` before spawning the agent, and **always** captures `postTurnSha` inside `finally` (even on `AbortError` / failure), emitting:
  ```json
  { "type": "winkit", "event": "checkpoint", "turnId": "...", "preSha": "...", "postSha": "...", "filesChanged": 3, "insertions": 42, "deletions": 11 }
  ```
- **`GET /workspace/diff?from=<sha>&to=<sha>[&path=...][&context=3]`**: Returns `{ from, to, stats, files: [{ path, status: "A"|"M"|"D", isBinary, insertions, deletions, hunks, truncated }] }` with `--no-renames` and line/byte caps (`400` lines/file, `512 KB` total).
- **`POST /workspace/rollback`**: Rejects with `409` if `activeRunId` is running; otherwise restores `targetSha`, saves `backupSha` by default, and emits `{ type: "winkit", event: "rollback", targetSha, backupSha, headSha, filesRestored, filesDeleted }`.

---

## 2. UI Integration (`src/components/ActivityLog.tsx`)
- Extend `Entry` with `checkpoint?: CheckpointMeta` and `EntryKind` with `"checkpoint" | "rollback"`.
- Render inline diff summary pill (`+42 -11 · 3 files` or `No file changes`), `View Diff` button, and two-step inline `Restore` / `Undo Restore` confirmation (disabled while `isRunActive` is true).
