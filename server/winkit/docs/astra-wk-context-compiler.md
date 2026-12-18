# PR: Verify compiled context at dispatch and chain run trajectories

Base: `winkit-source` at `fe7d0cf602356e84761b478dcd9876321491c1b8`. Head: `astra/wk-context-compiler`. No changes to the Pages mirror, main, schema or deployment.

## Audit, ranked by impact

1. **High — false confidence at dispatch.** The gateway emitted a dispatched receipt before building the provider request. Sanitization could fall back to an unverified block and still send. Block hashes were not checked against actual text slices. Native Anthropic forwarding bypassed the translator. Workspace-scoped receipt state could outlive a run.
2. **High — trajectory divergence.** Attached NDJSON only sent through a local callback, omitting journal-only events. Tool verdicts could precede their source assistant/user frame. Approval resolution wrote a file, not a trajectory event. Reentrant listener callbacks could deliver N+1 before N. Disk recovery accepted modified or reordered frames and decoded split UTF-8 characters independently.
3. **High — controls and evidence.** Filtering after top-K wasted slots. The wrapper truncated research's 14 results to 8. Editing memory removed its inferred label. Raw phase handoff could reintroduce excluded content and older turns could be summarized before exclusion.
4. **Medium — unstable ranking and waste.** Omitted time read the clock, ties used locale collation, the changing ask interrupted pins, and repeated system scaffolding and consecutive identical tool observations spent live budget. Separator fitting taxed the newest item regardless of priority.

## Design

- Preserve the four tiers, bubble contract, content SHA-256 addresses, and legacy token estimator. The I/O wrapper snapshots time and profile; the pure compiler uses explicit time or a deterministic epoch, and code-unit tie breaks. Apply controls, order within tiers by pin and weight, reserve task space, emit stable protected content first, and fit the joined string. Collapse exact rendered context duplicates and consecutive same-tool observations, never user/assistant actions. Keep source events intact.
- Verify UTF-8 text SHA-256, exact byte-length slices, ordered block digests and separators. Reject mismatches before forwarding. Inspect actual serialized system fields after sampling, compaction and adapter conversion. Record attempt ID and SHA-256 of the exact fetch body only after upstream headers arrive. Native pass-through retains fixed origins and manual redirects. Worktree runs carry a trailing correlation tag. No request bodies, credentials or approval notes added to receipts.
- Exclusive NDJSON creation, JSON snapshots and a synchronous notification queue give one ordered writer. Each hash covers a version tag, run ID and frame including sequence, time and previous hash. Finished metadata anchors the final sequence/head. Stream readers subscribe before replay, use disk for lossy ring payloads, and report journal-gap rather than replaying an invalid chain. `RunJournal.exportVerified()` checks the entire chain and head; existing UI timeline JSON/Markdown remain projection exports, not cryptographic archives. Tool blocks retain `(runId, seq, blockIndex)` identity. Approvals use existing status rows.
- A small unrelated lint fix schedules install-banner hydration on a cancellable animation frame and derives visibility from eligibility. No new dependencies or UI controls. Existing tests unchanged.

## Measurements

Node 22.23.4. Run `node --import ./tests/register-ts-loader.mjs scripts/bench-compiler.mjs /path/to/clean/base` with Python tiktoken 0.14.0 available. Counts are `cl100k_base` on complete compiled prompt text, **not** estimated budget units, model billing, runtime tools or network traffic. Each timing is compile plus receipt, 50 warmups then 500 samples per version in alternating order, median ms. Timings vary by host.

| Synthetic fixture | Base tokens | New tokens | Base ms | New ms | Delta ms |
|---|---:|---:|---:|---:|---:|
| Repeated scaffolding | 891 | 275 | 0.5605 | 0.4013 | -0.1592 |
| Repeated polling | 4667 | 987 | 0.9824 | 0.4742 | -0.5082 |
| Unique history control | 2468 | 2468 | 0.9732 | 0.9851 | +0.0119 |

Total **8,026 → 3,730**, saving **4,296 (53.53%)**. Duplicate-heavy synthetic inputs are not a prediction for production sessions. No provider latency or cache-hit claim.

## Proofs and gates

- Source baseline 1,357 tests; initial environment lacked Pillow (three failures). Installed Pillow and mss outside the repo. Final `npm test`: 1,365 total, 1,364 pass, 0 fail, 1 skipped (Docker unavailable). Eight new tests in `tests/compiler-chain.test.mjs`.
- 100 independent compiles → one ordered block/text digest pair, immutable inputs, identity and prefix assertions. Clock forbidden during retrieval. All four adapters checked; body mutation and forged boundaries rejected. Native and translated negative tests: HTTP 422 and zero fetch calls. Positive native check hashes captured fetch bytes.
- Exclusive writer and reentrant ordering, byte-exact restart export including multi-chunk Unicode, deep-equal projected entries and ledger. Mutation, gap, reorder, suffix deletion and hash stripping each reject verified export and signal replay gap. Fast approval and retry produce one pending and one decision with no private note/input.
- Next typegen, `tsc --noEmit`, `npm run build` exit 0 (30 Turbopack warnings). `npm run lint` exits 0 (three hook warnings). Forbidden swarm-domain grep: zero. No changes to path decoding, HITL lock protocol, checkpoint rollback, compute ceilings, request validation, workspace fallback or synchronous run reservation.

## Remaining limits

- Local hash chains detect corruption, not an attacker who can replace both the journal and metadata. Unfinished logs have no durable final anchor. Legacy logs replay without proof; torn tails and degraded writes are not verified exports. Existing 16 MiB scan guard still applies.
- Receipts prove what the daemon submitted, not provider-side processing, use or successful completion. Legacy sends without a compiled receipt cannot prove browser identity. Missing/ambiguous context on a receipt-bearing model request is rejected, including delegated requests that drop the system block. The UI retains the existing last-send snapshot model.
- The VM's legacy approval files do not always identify a run. Unattributed decisions use the primary workspace run; pure VM-side timeout or crash without a daemon event is not a guaranteed resolution. Journal ordering is observation order, not proof of unobserved external actions. No live VM/provider end-to-end run was performed.

## Integration notes (coordinator, 2026-12-18)
Unioned with daemon-core journal: hash chain over fsync'd bounded storage
(appendSynced/scan), terminal-meta anchor only (unfinished meta lags disk;
checking it voided crash-recovery replay — fixed + regression test),
compacted-prefix chain anchoring with gap reporting, corrupt/reorder
detection, EEXIST exclusive writer preserved, other fs errors degrade.
Delegated/helper model calls with no brain block are allowed unverified
(journaled model:attempt unverified=delegated-no-brain-block, no dispatched
badge) instead of 422; present-but-mismatched block still 422s.
MobileInstallBanner hunk dropped (already fixed on main).
Token bench not re-run locally (no tiktoken); arithmetic audited.
