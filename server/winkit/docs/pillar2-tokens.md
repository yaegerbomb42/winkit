# Pillar 2 — token efficiency

Objective: constrained frontier (max verified value subject to value
floor + separate resource ledgers), not a value/cost ratio. Local work
charges no fictional quota in product accounting; the alpha floor
(0.005) exists only inside labeled benchmark normalization.

Code: `daemon/runs/pillar2.mjs`, wired into `public/winkit.mjs`
(persistent-chain token ledger; `WINKIT_PILLAR2=off` disables).
Tests: `tests/pillar2-tokens.test.mjs` (CI subset, labeled).

## Systems
1. **Tool-result economy** — structural slicing (Lcap 1500, gamma 0.20),
   error-first, protected constraint tokens verbatim (error codes,
   indices, flags, exit status, test totals, denominators), completeness
   indicator (truncated is never exhaustive), L0 pointers. Beta
   sufficiency adaptation (target 0.98); >5% re-fetch failure trips
   head/tail 500/500 bypass. Evidence lineage L0 raw / L1 extraction /
   L2 distillation referencing L0; distilled objects cannot verify
   their own claims.
2. **Cache-aware prefix** — static/monotonic/volatile byte-stable
   blocks, semantic freshness keys independent of TTL, Beta(2,2)
   conservative hit-rate bound, eviction only when maintain >
   repack + 4096 hysteresis and savings >= 256 QNT and >= 10%.
   Free-provider cache discounts are measured, never assumed.
3. **Verification economy** — SPRT tiers deterministic→grunt→pro→
   ground-truth, residual-risk stopping UCB[P(fail)] <= epsilon(risk
   class R0 5% / R1 2% / R2 0.5% / R3 0.1%) with mandatory min tiers,
   correlated-miss blind-spot floor, FN circuit-breaker R>=2 forces
   ground truth, verify ceiling 2500 tok, Kmax 3.
   Unaffordable-but-uncertain = escalated, never passed.
4. **Token ledger** — separate immutable ledgers (quota QNT, USD, local
   device-seconds, latency, verification, human minutes), effective
   cost via explicit gamma weights, causal logging fields
   (propensity, eligible actions; epsilon_explore 0.05 safe decisions
   only), local caps (expansion <=4x, <=60 device-sec/task).
5. **Context compiler + TDGS** — retention-vs-rederivation, knapsack
   packing under risk budget, deterministic backward def/use slice
   with tombstones. TDGS is a heuristic: zero-loss holds for symbolic
   state only, not model behavior; kappa measured, no theorem claimed.
   Compression sign-inversion gate includes validation + cache
   disruption + risk (cached-raw counterexample disables).
6. **Speculation/planning gates** — defect-corrected threshold
   (draft+verify+q_A*L_A)/direct, learned acceptance/defect rates,
   planning depth k*, plan cache. **Ship off** until live acceptance
   rates are measured.
7. **Frontier harness** — floor-gated Phi, paired cluster bootstrap,
   sum(V)/sum(C). Full protocol: N=1200 tasks x 5 budgets, arms
   B0/B1/A1-A7, factorial 2^3, anti-gaming (trivial exit=0, format
   AST check, local floor in normalization only). Not run in CI.

## Measured (CI harness, deterministic synthetic tasks)
24 tasks, planted protected constraints in ~8.5k-token tool outputs:
baseline cost 204,624 tok vs candidate 35,943 tok (5.7x fewer),
protected-constraint recall 1.00 both arms, efficiency delta
5.50e-4, 95% CI [5.50e-4, 5.51e-4]. Synthetic harness only — live
provider/trajectory gains are unverified. Research effect sizes
(1.4-2.2x tool economy etc.) remain estimates.

## Coding-LLM zip audit (winkit-token-efficiency-implementation.zip)
Zip tests: 11/11 pass after tmp-only fixes (extensionless imports and
TS parameter properties don't run under node strip-types as shipped;
one type imported as value). Adopted: mandatory-line slicing with
byte pointers/reread, distill-may-only-select-original-lines guard
(embodied as protected-verbatim + lineage), strict ledger validation,
fail-closed speculation, paired bootstrap frontier, retention/risk
context compiler. Rejected: dashboard/Next scaffold, workload.ts
self-referential benchmark (measures its own source), hardcoded
static prefix literals, fictional local quota pricing.
