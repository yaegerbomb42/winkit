# Winkit real-worker task suite

End-to-end jobs through the daemon/runner seams, headlessly, with a fixture
provider. Run standalone (fast, ~2s):

```bash
npm run test:worker-tasks
```

Also included in `npm test`.

## Harness (`harness.mjs`)

- Queue: `enqueueManualRun` -> `pumpWorkspaceQueue` with an injected fixture
  `start` (the documented test seam). The fixture start reserves the runId
  synchronously via `onReserved`, registers a real `RunJournal`, and finishes
  it completed/error so the pump maps the queue item to done/error.
- Provider: `daemon.gatewayMessages` against a stubbed `fetch` returning
  scripted OpenAI-shaped responses (same pattern as `gateway-outcomes` tests).
- Gates: every tool call is evaluated by BOTH approval mirrors —
  `daemon.evaluatePreToolUse` (host) and `vm/pretool-hook.cjs` `classify`
  (VM) — plus `evaluateToolApproval`. The mirrors must agree. `ask` creates a
  real approval record in `runDir/approvals/` resolved via
  `daemon.resolveApproval`; the tool runs only after approval. `deny` never runs.
- Trajectory: `assertTrajectoryComplete` reads the journal back from disk,
  requires contiguous seqs 1..N with no gaps, and requires replay-from-0 to
  reproduce disk order exactly. Queue done + matching runId are asserted too.

## Tasks

1. **Research** — WebSearch/WebFetch over a fixture corpus, then Write a
   cited brief. Asserts >=3 independent source domains listed once each,
   every `[n]` marker resolves, every findings bullet is cited, checkpoint
   summary shows exactly the brief file.
2. **Bug fix** — seeded failing `discountTotal` in a fixture git repo.
   Bash test -> Edit fix -> Bash test, all through checkpoint snapshots.
   The checkpoint diff is reconstructed as a unified patch, applied to a
   pristine clone (`git apply`), and the pristine clone's tests pass there.
3. **Inbox triage** — fixture inbox (invoice, standup, newsletter, suspicious
   payment request). Reads/searches/drafts need no approval; `email_send`
   asks and only sends after `resolveApproval`; `email_delete` asks, is
   denied, and leaves the message untouched. Send timestamp follows approval.
4. **Schedule + remind** — `dailyAt: "09:00"` with `timeZone:
   "America/New_York"` fires 13:00Z on spring-forward Sunday and 14:00Z after
   fall-back, regardless of daemon TZ; invalid timezones are rejected, not
   silently dropped to local; Feb-29 cron is found (2028), Feb-30 cron is
   null; a Jan-31 monthly reminder clamps to Feb 28 instead of overflowing
   to Mar 3, fires once via `goalsTick`, and enqueues its agent job.
5. **Organize folder** — extension rules over a messy folder with duplicate
   basenames (collision-safe `-2` suffixes, no content loss), an oversized
   file and a `.env` that `checkpointPreflight` flags and the organizer
   refuses to move (their moves could never be undone), then checkpoint
   rollback restores every moved file to its original path.

## Live-unverified

Fixture provider only: no real LLM, no real Gmail/IMAP, no real web fetch,
no VM/computer-use, no Docker. `gatewayMessages` translation, the runner
pump, journal, checkpoints, scheduler, goals store, and both approval
mirrors are the real daemon code paths; the model and external services are
scripted stand-ins, so provider quality and live connector behavior are not
proven by this suite.
