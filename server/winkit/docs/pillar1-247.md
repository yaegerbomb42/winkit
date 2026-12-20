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
