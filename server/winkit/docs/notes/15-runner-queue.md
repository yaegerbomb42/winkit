# Implementation Note 15: Runner Mode & the Durable Job Queue

> Source: Architecture & code spec for `public/winkit.mjs` (`runnerConfig`, `runnerCapabilities`, `pumpWorkspaceQueue`, `/runner` + `/jobs` routes), `daemon/runs/scheduler.mjs`, `src/lib/runner.ts` and `deploy/runner/`.

Winkit compute is runner-first: a **runner** is a headless daemon that keeps
agent activity going 24/7 (autonomous cycles, scheduled one-offs, swarm lanes,
watchers). The VM is an optional tool a runner attaches locally for
computer-use + live view; a server runner powers no VMs by default.

## Configuration

| Env | Meaning |
|---|---|
| `WINKIT_RUNNER=1` (or `WINKIT_COMPUTE_MODE=runner`) | Runner is the daemon default compute mode |
| `WINKIT_RUNNER_VM_ATTACH=1` | Allow `/vm/start`; needs a deliberately granted Docker socket |
| `WINKIT_RUNNER_MAX_CONCURRENT` | Job concurrency cap, clamped 1–16 (default 3) |
| `WINKIT_RUNNER_DAILY_TOKEN_CAP` | Daily token cap across jobs (0 = unlimited) |
| `WINKIT_RUNNER_DAILY_SPEND_CAP_USD` | Daily spend cap across jobs (0 = unlimited) |
| `WINKIT_BUDGET_TIMEZONE` | IANA timezone for the daily budget day (default: local) |
| `WINKIT_CLAUDE_BIN` | Agent CLI path (default `claude`) |

A run body can override the mode per run (`compute.mode` / `computeMode` /
`runner: true|false`); otherwise the daemon default applies. Deployment
details for the runner host live in [`deploy/runner/README.md`](../../deploy/runner/README.md).

## Capabilities

`GET /runner` reports honest capability flags rather than inferring them from
mode alone: `mode` (`runner`/`vm`), `headless`, `shell`, `files`,
`browserViaProxy`, `computerUse`, `liveView` and `vmAttached`. A runner drops
the desktop MCP servers (`computer`, `playwright`, `browser-local`) even when a
VM happens to be attached; `computerUse` is only true when a computer tool is
actually mounted or a validated desktop transport exists, and `liveView`
mirrors `vmAttached` (true while the workspace VM is running).

## HTTP contract

| Route | Purpose |
|---|---|
| `GET /runner` | Status snapshot: caps, queue depth, active jobs, today's usage, admission |
| `POST /runner/pause-all` | Stop claiming jobs daemon-wide (persisted) |
| `POST /runner/resume-all` | Resume claiming and tick the scheduler |
| `GET /jobs` | `{ jobs, pausedAll, runner }` for one workspace |
| `POST /jobs` | Enqueue a manual job |
| `POST /jobs/:id/cancel` | Cancel a queued/paused job, or stop a running one |
| `POST /jobs/:id/pause` | Pause a queued job (409 unless queued) |
| `POST /jobs/:id/resume` | Requeue a paused job |

Schedules are the same store: `GET /scheduler`, `POST /schedules`,
`PATCH`/`DELETE`/`GET /schedules/:id`, `POST /schedules/:id/run`, plus
`POST /queue` and `DELETE /queue/:id`. The browser clients are
`src/lib/runner.ts` and `src/lib/scheduler.ts`.

## Jobs

A queue item carries `id`, `workspaceId`, optional `scheduleId`/`watcherId`,
`trigger` (`schedule` | `manual` | `watcher` | `brief` | `follow-through`),
`kind` (`run` | `one-off` | `autonomous` | `swarm-lane`), `priority`, `prompt`,
`profileId`, `model`, `mode`, optional worktree `isolation`, `status`, `runId`,
`attempts`, `error`, `tokensUsed`, `costUsd`, `cacheTokens`, `costKnown`,
`repeatSafe`, `reconciliationRequired`, `dedupeKey`, and timestamps.

Statuses and legal transitions:

```text
queued  -> running | paused | cancelled
paused  -> queued  | cancelled
running -> queued  | paused | stopped | done | error | cancelled
done, error, stopped, cancelled  (terminal)
```

Ordering is priority descending, then FIFO, then id. A `dedupeKey` returns the
existing active job instead of enqueuing a duplicate.

## Admission and caps

- At most 500 pending (`queued`/`running`/`paused`) jobs daemon-wide; `POST /jobs` answers
  `429 { code: "queue-full" }` beyond that. Terminal history is pruned by age
  and capped at 1000 entries.
- A daemon-wide admission gate enforces `WINKIT_RUNNER_MAX_CONCURRENT`
  synchronously, so racing pumps cannot oversubscribe it.
- Per-job and daily token/spend caps are checked before claiming. The daily
  usage ledger is stored separately from the queue and kept for 31 days; jobs
  with unknown cost are counted as `unknownCostJobs`, never silently as $0.
- `GET /runner` exposes `admission.blockReason`: `paused-all`, a caps reason,
  `concurrency-cap`, `no-due-jobs` or `candidate-not-ready`.
- A waiting VM job defers with `retryAt`; it never starves runner work.

## Crash recovery

On daemon restart, an interrupted `running` item is reconciled with the run
journal: a terminal journal status wins. After 3 attempts it becomes `error`.
Otherwise `repeatSafe` items requeue, while items with uncertain external
effects become `paused` with `reconciliationRequired: true` and an explicit
message — external effects are never treated as exactly-once.

## Cancel contract

Cancel is not one action: `queued`/`paused` become `cancelled`, a `running` job
is stopped (only its own run, never neighbouring lanes), and a finished job
answers `409`. `pause` only accepts `queued`; use cancel to stop a running job.

## Troubleshooting

| Symptom | Check |
|---|---|
| `/runner` says `mode: "vm"` | `WINKIT_RUNNER` is not set — use `WINKIT_RUNNER=1` |
| Jobs stay queued | `admission.blockReason`: pause-all, caps, concurrency, or no due jobs |
| New job rejected 429 | Pending queue is at 500; finish/cancel jobs |
| Job paused after restart | `reconciliationRequired`: review effects, then resume explicitly |
| Computer-use unavailable | Expected on a runner; attach a local VM with `WINKIT_RUNNER_VM_ATTACH=1` |
| Daily cap hit early | Check `usageToday` and `WINKIT_BUDGET_TIMEZONE`; unknown-cost jobs are reported separately |
