# Math Core I (ChatGPT report integration, 2026-12-19)
Objective: max Pr(verified completion before deadline) s.t. hard quotas.
## Adopted (implemented `daemon/runs/intelligence/math-core.mjs`, tests `tests/math-core.test.mjs`)
- Hard quota reservation ledger: upper-bound reserve before dispatch, settle actuals, release only when terminated. In-process atomic; multi-process needs transactional store (not faked).
- Cascade vs race exact economics + p/cost ordering; cascade default, race only when sequential misses deadline.
- Log-success token allocation (KKT water-filling on log p_i) + verification reserve quantile + union-bound stage reserves. Reserve first, allocate flexible second.
- Context eviction value-density + exact min-loss selection (small n), protected set never evicted.
- Shared shadow-price dual update + action score.
## Already existed (not duplicated)
Thompson routing + CUSUM drift + quota shadow (routing-brain), cascade gate (pillar3), value water-filling allocateBudget + auction (trajectory-compiler), ARC/CLOCK/cost eviction (context-os), learning loop.
## Rejected / deferred
- LinUCB replacing Thompson: no evidence better here; regret bound does not transfer to nonstationary constrained router — do not advertise.
- Exact DP knapsack for large n: greedy density used, labeled heuristic.
- Distributed quota ledger, learned success curves: need telemetry/calibration data first.
Invariant: never spend resources required to prove completion before completion is proven.

## Controller Spec v1 (executable)
`daemon/runs/intelligence/controller.mjs`: single central controller, invariants I1-I10 (reserve-before-dispatch, hard quotas, protected verify reserve/context, replay events, deterministic replay, UNCERTAIN honesty, feasible exploration, bounded shadow prices, settle exactly once), router plan enumeration (direct/cascade/race/hedge), discrete token allocation, context pager DP, unified loop, event schema + acceptance tests `tests/controller.test.mjs`. Milestones: ledger -> deterministic-router -> token-market -> context-pager -> calibration -> learning -> rollout. Adapted to JS daemon, not TS copy-paste.
