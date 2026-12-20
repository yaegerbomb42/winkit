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

## Review-2 deltas (2026-12-19, params version 2)
Second adversarial text review (reviewer lacked the full research doc;
its defaults are proposed starting points, not validated parameters).
Core principle adopted: **separate productive execution from the
resources/permissions required to recover from it** — admit new work
only when the resulting state remains safely recoverable. Operating
modes NORMAL / DEGRADED / RECOVERY_ONLY / BLOCKED.

Adopted (implemented + tested in tests/pillar1-review2.test.mjs):
- Recovery-Debt Barrier: cumulative due recovery demand <=
  (1-zeta)*rate-latency service at every deadline/dimension;
  affordable-but-unschedulable candidates rejected; ledger exposes
  bounded obligations (remaining probes).
- Ledger enforcement/fencing: monotonically increasing execution epoch
  per owner instance (stale epoch rejected), stateVersion, immutable
  request fingerprint, operation class/provider/entity recorded,
  crash-recovered DISPATCHED -> UNCERTAIN (never re-invoked),
  unresolved containment (soft 5 / hard 20 per provider, 1 ambiguous
  irreversible per entity -> RECOVERY_ONLY), retry-eligibility
  predicate (all contract conditions known-true; retention 0 = no retry).
- Quota separation: recovery reservation partition (20% productive
  cannot consume), mandatory-cooldown dispatch freeze with single
  post-cooldown probe, throttle-episode coalescing (one AIMD cut per
  5s), uncertainty margin grows on unexpected 429, drain-before-reset
  only with verified reset semantics + positive-value work (capped),
  multi-dimensional atomic admission with no quota refund on ambiguity.
- Governor: admission counts reserve growth (C+dR <= gamma*(B-R)),
  hard spending cap separate from probabilistic reserve, union-bound
  (delta-split) reserve instead of adding same-level quantiles.
- Stall: economic interrupt rule q > L_FP/(L_FP+L_FN(rho)) separate
  from statistical evidence (threshold falls as budget scarce);
  dependency-outage class (wait, not stall evidence); revisits count
  only without verified progress since last visit.
- Checkpoints: failure-intensity (lambda) units form, endogenous
  quadratic cost correction, simultaneous step/time/cost/
  before-irreversible triggers.
- VoC: full costs (verification/recovery/opportunity/terminal),
  selection-bias shrink over candidates, safety obligations bypass VoC.
- Journal recovery contract helpers: stability condition
  (replay rate > live rate, else backpressure), replay merge with
  dedup + explicit gap reporting.
- Joint calibration: coupled candidates evaluated on incident
  episodes; any hard-invariant violation rejects the candidate.

Rejected / deferred, with reasons:
- 3-worker + quorum journal (2-of-3 ack) + strongly consistent
  transactional DB topology: Winkit daemon is single-owner local-first;
  no such infrastructure exists to enforce it. Fencing epoch +
  provider idempotency contract is the honest local equivalent.
- USD-denominated defaults (verification cost caps, spend budgets):
  free-provider product; no paid tier. Resource units stay
  requests/tokens/time.
- Exact unvalidated defaults as policy (90-day evidence retention,
  28-day calibration windows, 2,000/10,000-observation minimums,
  RTO 30/120s): recorded as calibration targets, not shipped policy.
- 1,200 episodes/scenario (6,000 total) chaos campaign as a release
  gate now: statistically sound design (Bonferroni, hard-safety 0,
  service <=3) but no emulator/oracle harness exists yet; CI keeps
  the labeled subset. Adopt the design when the harness is built.
- Full water-filling allocation solver + priority weights: multi-dim
  atomic admission adopted; solver deferred until competing lanes
  exist in the daemon (no speculative complexity).
- Renaming ledger states to PREPARED/DISPATCHING/CONFIRMED_*: churn
  without semantic gain; existing names already encode honesty.
- Duplicate restatements of merged behavior (UNCERTAIN honesty,
  subscribe-before-replay, AIMD basics, square-root checkpoint rule,
  martingale bound): already implemented in PR #140.
