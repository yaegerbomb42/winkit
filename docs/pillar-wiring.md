# Pillar wiring — live call sites (2026-12-19)

Pillars 1-3 merged as modules; this lane hooks them into real paths.
Flags: `WINKIT_PILLAR1=off`, `WINKIT_PILLAR2=off`, `WINKIT_PILLAR3=off`
restore legacy behavior per pillar. PR #141 (pillar1 review2) merged
into this branch cleanly — close #141 when this lands. PR #143 (draft
arena routing) untouched; its files (index.html, UI test) don't overlap.

1. **HonestyLedger -> connector mutations.** Approval-gated actions
   (email.send/delete, calendar.delete, drive.delete, issue.create,
   pr.create/merge, repo.create) in `executeConnectorAction` run via
   `executeViaLedger` with a per-workspace ledger at
   `.winkit/honesty/`. Caller-supplied `stepId` (secret-proxy payload)
   dedupes repeats; without one each call is a fresh tx (recorded,
   never silently deduped). Ambiguous failure throws
   `LEDGER_UNCERTAIN`; provably-rejected (401/403/404/409/422/429,
   validation) is ABORTED and the original error surfaces. Reads bypass.
2. **Pillar2 slicer/compiler -> chain path.** Gateway slices single
   tool results >8000 tokens deterministically (protected lines
   verbatim, byte-stable prefix) before compaction; session-state
   summary bounds its fact pool via `compileContext` pointers.
3. **pillar3Observe <- verified outcomes.** Repo-check completion
   gate (passed/failed) feeds the last accepted gateway candidate.
   Transport success still never teaches quality. Attribution caveat:
   last candidate of the run, weight 1.
4. **ActiveClock -> PersistentRunEngine.** Optional dep; launch
   passes it (maxGap = 3x heartbeat, seeded from restored usage).
   Sleep/suspend gaps and pause excluded from budget; engine without
   the dep keeps legacy segment math.
5. **rates()/verifyReceipt.** `QuotaPacer.rates()` exposed as
   `daemonState.pacing` telemetry (queued = active run ? 1 : 0);
   connector ledger constructed with receipt-shape `verifyReceipt`
   (unverified success claims stay UNCERTAIN).

Unverified: real provider/connector ambiguous-failure behavior,
probe-based reconciliation (no probe wired; UNCERTAIN requires human
or caller retry with same stepId), VPS daemon redeploy (workers
don't deploy), slice threshold tuning on live trajectories.
