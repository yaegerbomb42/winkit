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
