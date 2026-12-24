# Winkit daemon core: durable admission, journal and recovery

Local PR draft: astra/wk-daemon-core → winkit-source, base fe7d0cf602356e84761b478dcd9876321491c1b8. No main or mirror edits. No runtime dependencies added. Source AGENTS.md and main MASTER-TODO.md were consulted; the latter is absent from winkit-source.

## Architecture verdict

Keep the registry and synchronous reservation, exact candidate claims after async readiness, per-boot ownership, admission gate, once-only release, and subscribe-before-replay. Each addresses a real concurrency boundary. The source already splits out daemon/runs/{registry,scheduler,journal}. Replacing those contracts or treating the mirror as authoritative would add risk.

The dangerous complexity was at the seams. public/winkit.mjs owned a second terminal-state list, wrote status directly despite an existing transition table, swallowed onReserved failures, and persisted the run ID after handing off to the runner. The boot normalizer could report a recovered terminal state without committing it or billing usage. goalsTick could enqueue a reminder and then have that row erased by a stale schedulerTick write. A malformed scheduler file looked like a new installation. Atomic rename alone did not make the queue durable on power loss.

The live ring was bounded, not the on-disk run. An unsynced append could be delivered before persistence. Chunk decoding could split UTF-8; invalid or repeated sequences and a torn first frame could disappear without a diagnostic. Replay could skip buffered frames on reentrant emit. Closed runs incurred a second parse even for small files.

## What changed

Storage: daemon/runs/storage.mjs syncs each successful append, syncs the parent at creation and after atomic replacement on POSIX, and isolates a prior torn tail before another append. It scans in 64 KiB chunks, accepts only increasing positive safe sequences, counts bad rows and reports gaps. When a write would exceed 64 MiB, a same-directory atomic replacement keeps complete recent lines plus the new frame without renumbering. This is a bounded replay window, not a permanent audit archive. The existing journal-gap event exposes dropped ranges. Frames above 16 MiB use the degraded-recording path. A write failure does not stop a live run: recordingDegraded distinguishes live delivery from confirmed recording.

Journal: terminal probes reuse one validated scan up to 4 MiB. Live replay subscribes before history and stays buffered through drain. A terminal journal rejects new frames. Result accounting is stored with completion metadata so recovery can finish billing without reconstructing a potentially compacted result event.

Queue: daemon/runs/queue-store.mjs rejects malformed JSON instead of replacing it. Receipt and job share a single synced snapshot. Manual POST /queue and /jobs under the existing scheduler routes accept Idempotency-Key or body.idempotencyKey (1–256 characters, nonblank). SHA-256 of workspace and key indexes a normalized-request fingerprint and job ID. A retry returns the same row, even after completion. Different payload or pruned history returns 409; no silent key reuse. Legacy dedupeKey remains active-only. The two hash inputs are not credentials; never put credentials in prompts or keys.

Lifecycle: mutations go through the frozen transition table. Queued → running requires a claim; paused → queued requires explicit resume; terminal rows cannot be reopened. Wire error maps to failed, stopped to cancelled, journal completed to done. Claim clears stale run IDs. The synchronous reservation callback durably binds attempt and run ID before setup, under the existing release-on-failure boundary. On first read after a different boot, a claimed-only attempt can return to the queue. A reserved keyed attempt with no terminal proof pauses for reconciliation, even with repeatSafe set. Terminal proof goes through the ordinary finish/usage path and is committed once. Non-keyed legacy retry policy remains compatible. The scheduler saves before goalsTick.

## Exactly-once boundary

One writer and an intact scheduler snapshot give one logical admission per workspace/key across restarts. This is not unconditional exactly-once execution of an arbitrary external process. A kill after binding but before spawn and a kill after an external mutation but before a terminal record may leave identical local evidence. Retrying one automatically could duplicate the other. The safe outcome is paused, not fabricated success. Inspect the effect before explicit resume. End-to-end exactly-once effects require a transactional participant or provider-side deduplication and a queryable receipt. Unkeyed submissions are not covered.

## Proof and gates

Node 24.24.0, Linux. npm test: 1,372 discovered, 1,371 passed, 0 failed, 1 skipped (Docker Compose unavailable). 15 new tests; the one-off proactive fixture now asserts rejection of queued → done, then performs a real claim before its original history assertions. No assertion removed. The initial unmodified run lacked Pillow (1,352 passed, 3 failed, 2 skipped); the final run used isolated Pillow for the existing VM tests. Node 20 could not load the source TypeScript. No Winkit manifest or lockfile edits.

Nine real SIGKILL child-process cases, two fresh Node boots each, injected runner with real store/journal: queued → queued, claimed → queued, reserved → paused, running → paused, paused → paused, cancelled → cancelled, terminal journal before queue commit → done, done → done, error → failed. Each boot checks one ID and one row, and terminal result cases check one accounting entry, nine tokens and $0.25 synthetic spend. These are process crashes, not physical power-loss tests or real provider executions.

100 identical deliveries invoke enqueue once; altered payload and expired history reject. Five independent replay folds match the expected SHA-256 on a UTF-8 boundary with malformed, duplicate, regressing and torn rows. 100 writes stay within a 1,024-byte test budget after each write. Additional assertions cover nested replay drain, torn first record, transition rejection and malformed snapshots.

npm run build: exit 0. npm run typecheck: exit 0. npm run lint: exit 0, three existing hook warnings in ActivityLog.tsx and agent.ts. A separate prerequisite commit fixes two baseline set-state-in-effect errors in MobileInstallBanner.tsx; its 24 PWA tests passed. git diff --check: clean. Tracked-text grep for swarm(kit)? followed by .ai/.app/.dev/.com/.net/.io/.org/.xyz/.sh/.co: 0 matches.

## 10k replay benchmark

node scripts/benchmark-journal.mjs, same harness on base and branch. 10,000 NDJSON frames with 128-byte text, fresh journalFor plus replay(0), sequence and count assertions, 5 warm-ups and 31 timed samples. Warm filesystem cache, not an fsync benchmark. Baseline median 13.37 ms, p95 16.99 ms. Branch median 7.03 ms, p95 9.45 ms. Median fell 47.4% in this sample. Shared host timing varies; no SLA implied.

## Compatibility and rollout

HTTP paths, /run/winkit files, NDJSON frames, run UUIDs and scheduler version 1 stay intact. Added snapshot fields: receipts, keyed, phase. Old snapshots default to no receipts and legacy recovery. No backfill of past requests. Run only one writer per home. Stop the old daemon and back up scheduler.json and runs together before rollout. Do not downgrade a live writer: old normalizers discard new receipt fields. Compacted prefixes cannot be recovered from the current file. No change to proxy sanitization, HITL takeover, checkpoints/rollback, compute ceilings, redirect policy, pairing exception, or workspace fallback.

## Remaining risks, ranked

1. High: unknown external effects require manual reconciliation. A second daemon writing the same home is outside the single-writer model. Do not run overlapping versions.

2. High: losing the scheduler snapshot loses receipts. Invalid JSON fails closed, but deletion and syntactically valid corruption are not a replicated log. Back up and monitor the store.

3. Medium: receipts grow with distinct keys even after job pruning. A future transactional index needs an explicit contract for retention. Synchronous fsync and snapshot replacement can delay the event loop on slow disks. Benchmark write latency separately.

4. Medium: Windows directory fsync is unavailable through these Node handles. A hard kill can also orphan a temporary replacement file. Legacy oversized logs shrink on a subsequent write or ordinary retention. Stream backpressure may drop historical frames; clients should reconnect using their last confirmed sequence.

5. Lower: Docker Compose was not available in this sandbox. Run that check and an actual runner integration under deployment conditions before merge.
