# VM as-needed + persistence

Compute exists only while needed; the user's work persists regardless.
(Container, not microVM — no nested KVM on the VPS; local Docker on user
hardware. Flag: `WINKIT_COMPUTER=on`, idle threshold
`WINKIT_IDLE_SUSPEND_MS`, default 5 min.)

## Lifecycle (`daemon/computer/lifecycle.mjs`, routes in `routes.mjs`)

- `POST /computer/ensure` — on-demand start/resume. Idempotent and
  concurrent-deduped per user; safe on every UI open / task start.
  Running → returned; paused → unpaused; suspended → recreated mounting
  the same workspace; queued → 202 with fair-queue position.
- `POST /computer/sessions/:id/suspend` — checkpoint + journal, then
  stop+remove the container and yield the slot. Zero compute/RAM while
  suspended. Desktop app state does **not** survive suspend (workspace
  persistence, not a RAM snapshot — pause remains for short-term RAM hold).
- `POST /computer/sessions/:id/resume` — unpause, or re-queue + recreate.
- Idle sweep (daemon 30s interval): idle running/paused sessions suspend
  instead of expiring to stopped; waiters get the freed slot.
- Suspend failure keeps the container running — never yield into an
  unrestorable state.

## Persistence (`daemon/computer/persistence.mjs`)

- One user = one workspace: `~/.winkit/workspaces/<userKey>/work`, the
  only container mount **and** Claude Code's cwd (previously per-session
  computer dirs orphaned files on every new session, and Claude wrote
  elsewhere). Legacy `workspaces/<sanitized>/work` dirs are adopted, not
  orphaned. `userKey` = sanitized + sha256 suffix (traversal/collision-safe).
- Journal + checkpoints in the sibling `state/` dir, never mounted, so
  code inside the computer cannot rewrite its own history.
- Journal: append-only NDJSON, monotonic seq, sha256 hash chain, fsync.
  Tamper/corruption fails closed (append/start refused, seq named).
- Lifecycle effects journal intent-before / outcome-after and checkpoint
  (reusing `runs/checkpoints.mjs`) bound to the journal head. A crash
  between intent and outcome reconciles as UNCERTAIN on next ensure:
  an orphan container from a previous daemon life is stopped before a
  fresh start on the same workspace; if its state is unknown, the start
  is refused rather than risking two writers on one workspace.
- `GET /computer/state` exposes the durable phase/journal/checkpoint.

## Not yet proven

Live Docker start/suspend/resume on user hardware and the VPS redeploy
remain unverified (Mac/VPS operator). Tests use an injected docker runner:
`server/winkit/tests/vm-lifecycle-persistence.test.mjs` (7 tests).
