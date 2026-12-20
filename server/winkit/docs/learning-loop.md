# Learning loop — ML/RL-steered harness (2026-12-19)

Positioning: Winkit is the first 24/7 agent harness whose routing,
token economy, stall detection, and budget governor are steered by
measured verified outcomes — not another chat agent with static
priors. This lane closes the loop end to end.

## Loop

Verified outcome (repo-check gate, chain completion, stall trigger)
→ `LearningStore.recordOutcome` (MEASURED provenance only; fixtures
never teach) → per-workspace `.winkit/learning/state.json`
(versioned, atomic rename, corrupt/unknown-version quarantined and
failed closed to priors) → hydrated on next run:

- **Pillar 3 posteriors**: Capability snapshot/restore +
  Router export/import beliefs; imported once per workspace in
  `pillar3OrderCandidates`, persisted in `pillar3Observe`.
- **Pillar 2 sufficiency**: ToolEconomy alpha/beta/calls hydrated at
  creation; verified failure after slicing counts as over-slicing
  evidence (proxy attribution — last-candidate caveat applies).
- **Pillar 1 calibration**: stall alpha0 calibrated from labeled
  triggers (false-alarm share target ≤10%, bounded [0.001, 0.05],
  ≥5 labels to move); governor jump-reserve samples from real chain
  durations (`recordStepCost` in PersistentRunEngine), hydrated at
  launch.

## Offline eval + defaults gate

`syntheticTrajectories` (FIXTURE_TABLE, seeded, silent-swap drift,
stale priors) or recorded trajectories in the same step shape →
`replayPolicy` learned vs static, paired → `pairedBootstrap` CIs
(quality, quota) → `evaluateDefaults` frontier gate: candidate
defaults promote only if quality CI lower bound > 0 with quota
≤ +10%, or quality non-inferior within 2pts with quota ≤ 85%;
false-accept regression ≤ 0.5pt. `promoteDefaults` records every
decision in `gateHistory` either way. Shipped defaults never change
without a passing gate.

Measured (synthetic, seed 42, 600 steps): learned quality 0.710 vs
static-reference 0.652; candidate alphaUcb 0.15 vs shipped 0.40:
quality 0.723 vs 0.710, quota 600 vs 855, gate PASS. Synthetic
numbers — not live claims.

## Unverified

Real-trajectory replay (no recorded corpus yet), sufficiency proxy
attribution, stall false-alarm labeling (needs human/outcome labels
beyond trigger counts), defaults promotion on live data, VPS daemon
redeploy (workers don't deploy).
