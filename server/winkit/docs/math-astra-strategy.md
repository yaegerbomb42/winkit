# Math/strategy — Astra review integration (2026-12-19)

Thesis: cheapest reliable way to delegate another task. North star:
**qualified second task within 7 days** (distinct, user-initiated,
observable, completion-checked; retries/clarifications/subagents/splits
never qualify). Two denominators: per-visitor (primary for landing
experiments) and per-activated (retention diagnosis only — conditional
rate can rise while total retained users fall).

Adopted in `daemon/runs/intelligence/strategy-core.mjs` (+11 tests
reproducing Astra's numbers): funnel decomposition, credits 100=$1 retail
(not a token promise) with margin pricing `ceil(100*(c+b+rho)/(1-g-f))`,
plan variable budgets ($19→$6.08, $49→$15.68, $149→$47.68 at 65%/3%),
included credits 100/1500/4000/12000, free activation = task1+task2+
recovery, subsidy cap `pc*L/h`, Erlang-C capacity (3 slots×10min=432/day,
259@60%, P(wait)~35%@60% — occupancy release beats slot purchases),
2-arm sequential experiments (3-look Bonferroni |Z|≥2.394, mature cohorts,
ship/kill/continue/inconclusive, registry validator), execution-contract
validation, conditional delegation `dP*V > delegate+coordination+delay`
(standing society serial reliability 0.95^5=77%), context auth-filter-first
selection, shadow prices superseding internal token bidding for cross-job
allocation, cheapest-route-under-LCB + realistic cascade (verifier
sensitivity/false-reject/conditional recovery: $0.0775 @ 89%, not the
naive 98.75%), OCEC five policies P0–P4 minimum-sufficient + calibration
record, next-action ranking (offer, never auto-execute), provider matching
loss, Beta reliability, Sybil payoff ≤0 design, cost tails/CVaR, telemetry
entities/events, weekly scorecard shape.

Already present, not duplicated: second_task funnel + both rates
(`shared/metrics.mjs`), sticky assignment (`shared/experiments.mjs`),
society constitution (`society.mjs`, now conditional not default),
routing posteriors, token-market auction, Context OS, $19/$49/$149
waitlist tiers. Conflict noted: running `landing-abc` is 3-arm; mutating
it would break sticky assignment mid-flight — it finishes/kills under its
registered criteria, next landing experiment must pass the 2-arm
validator. No bandits on landing (7-day delayed reward).

Deferred (Astra P2/standby): external compute marketplace, public bidding,
transferable tokens, anonymous suppliers. Internal accounting now
(actual-cost / resource / customer-credit ledgers stay separate);
private owner-only compute before any managed marketplace. Stripe/Paddle
still gated on worth-buying (owner, 2026-12-19).

Build order: Phase 0 ground truth (qualified-task ids, cost ledger, slot
occupancy, funnel) → Phase 1 bounded execution (contracts, P0–P4,
deterministic verification, computer reserve/release) → Phase 2 second
task (task-first landing, persistent workspace, suggested next task,
2-task free allowance, predeclared sequential test) → Phase 3 economics
(cost forecasts, conditional escalation stats, shadow prices, credit
reserve/finalize) → Phase 4 private compute → Phase 5 marketplace only
after demand + unit economics proven.

Weekly scorecard: qualified 2nd/100 visitors ↑, /100 first-success ↑,
later-session return ↑, verified first success ↑, cost/success ↓,
cost/retained ↓, queue p95 ↓, occupied computer-sec/success ↓, cost p95 ↓,
paid margin ↑, verification disagreement ↓, unnecessary escalation ↓ —
plus biggest user failure, highest-cost class, largest uncertainty,
experiment status, proposed decision + invalidation condition.

Labels: Erlang-C/power/Beta proven under stated assumptions (Poisson,
normal approx); pricing reserve, shadow-price eta, next-action weights
are heuristics to calibrate. Illustrative $0.08/task etc. must be
replaced with telemetry before any price is published.
