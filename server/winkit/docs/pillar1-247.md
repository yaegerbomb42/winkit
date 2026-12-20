# Pillar 1 — 24/7 operation
Systems: HonestyLedger (UNCERTAIN FSM) + QuotaPacer + BarrierGovernor +
StallDetector + checkpoint economics in `daemon/runs/pillar1.mjs`, wired
into PersistentRunEngine (stall replan, barrier output reserve) and the
daemon launch path. Journal hash-chain/subscribe-before-replay in
`daemon/runs/journal.mjs`; checkpoints in `daemon/runs/checkpoints.mjs`.
Constants/formulas per audited research notes; proof sketches are design
rationale, not user-facing guarantees. Stall threshold
log((1-beta)/(alpha0*rho^eta)) rises as rho->0 (patient endgame);
late detection is the tested risk.
Chaos protocol (full): S1 split-brain drop, S2 quota exhaustion/header
skew, S3 bit-rot+SIGKILL, S4 semantic stall at low budget, S5 heavy-tail
jump; N=200/scenario, gates: 0 duplicate mutations, 100% reconcile
<=30s, pacer >=82% capacity, MTTR p99 <=1500ms, false-alarm <=0.5%,
graceful solvency 100%. CI runs the labeled subset in
tests/pillar1-247.test.mjs.

## Coding-LLM zip audit (winkit-247-operation-core, 2026-12-19)
Zip tests run via Node type-stripping: 24/25 pass (1 harness ESM
`require` failure in its SIGKILL test; SIGKILL->UNCERTAIN verified
manually, exit 137). Next.js scaffold/console ignored per brief.
Adopted (ported TS->pillar1.mjs, tests in pillar1-247.test.mjs):
- Strict recursive canonical JSON. The merged replacer-array form
  dropped nested keys: payloads differing only in nested fields
  collided to one idempotency key/approval hash (demonstrated).
  Note: key/hash values change vs PR #140; ledger has no live call
  site yet, so no persisted production keys are orphaned.
- Crash after DISPATCHED recovers as UNCERTAIN on load (merged code
  threw DISPATCHED->DISPATCHED); in-flight duplicate execute returns
  existing record instead of throwing/re-invoking.
- Ledger load fails closed on malformed complete lines and verifies
  a new per-record hash chain; only unterminated torn tail truncated
  (merged code silently ignored any malformed line = state loss =
  duplicate-effect risk). Legacy unchained records accepted once.
- Optional verifyReceipt: unverified success/rejection claims stay
  UNCERTAIN instead of settling on caller assertion.
- Pacer: Retry-After cooldown enforced in tryAcquire (was recorded
  but ignored), EWMA provider clock offset, multi-provider max-min
  water-filling rates() with expiring-quota-first, queued=0 => 0.
- Governor: phases must fit barrier headroom, positive gain, ranked
  gain/sec when durations supplied; ActiveClock (active-time budget,
  suspend/sleep gaps discarded) exported, not yet wired into engine.
- Stall: Bernoulli LLR coefficients (.8/.7/.7 vs .2/.3/.3), absent
  features = negative evidence, normalized entropy, windowed revisit
  (merged revisit memory never expired). Threshold formula unchanged.
- UCB: unseen branches sort first (UCB1 exploration).
Rejected: zip Journal/snapshot-compaction (RunJournal already covers
hash-chain/subscribe-replay; second journal = duplicate system —
its torn-tail/fail-closed ideas were ported to the ledger instead);
zip stall threshold alpha0*rho^eta (inverts audited direction —
threshold must rise as rho->0); zip AIMD constants (merged
gamma=0.30/beta per text review; zip x0.5/+0.1 uncalibrated);
checkpoint interval throwing on invalid input (daemon path prefers
clamp-to-max over crash); unbounded power-of-two thinning (merged
bounded maxKeep safer); zip FSM without PROBING/ESCALATED_MANUAL and
probe backoff/EMA (merged superset); ASSUMPTIONS.md scope limits
(primitives only, caller-enforced) — merged wiring is ahead.
