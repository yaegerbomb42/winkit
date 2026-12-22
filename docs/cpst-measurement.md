# CPST measurement design

Cost per successful task (CPST), measured from Winkit trajectories — not
benchmark scores. Implemented in `assets/eval-scorecards.js`
(`window.WinkitEval`), tested in `tests/agent-eval-scorecards.test.mjs`.

## Metrics

- **pass^k** (τ-bench): probability all k trials of a task succeed, averaged
  over tasks with ≥k trials, unbiased estimator `C(c,k)/C(n,k)`. Null when no
  task has enough repeats — never a fake number. Scorecards expose pass^3/pass^4.
- **Full CPST**: (inference + verifier + human cleanup + compute, summed over
  *all* attempts including failures) / verified successes. Cached prompt
  tokens bill at the cached rate (`cachedIn`, or `alphaCache × in`); unknown
  cache price bills full price, never assumed free.
- **Expected CPST** (`expectedCpst`): bounded retries with correlated
  per-attempt rates, `E[A]`, eventual success, human-cost term.
- **Fallback routing** (`fallbackRouteCpst`): cheap/local first, escalate on
  failure/verifier reject: `P = pL + (1−pL)·pF`,
  `CPST = (CL + (1−pL)(CF+Cv) + (1−P)·Ch) / P`.
- **Recovery rate**: P(verified success | error event) from journal
  error/tool-error/verifier-reject/retry/fallback/resumed events.
- **Time-to-success**: Kaplan–Meier with right-censoring — failures/timeouts
  are censored observations, never dropped. Unreached quantiles report null
  (`p90Reached: false`), not an imputed number.
- **Uncertainty**: Wilson 95% intervals on rates; cluster bootstrap (resample
  tasks, deterministic seed, 2,000 draws) on the CPST ratio; Beta(2,2)
  shrinkage so 1/1 cannot beat a proven finisher; `insufficientData` below n=5.
- **Horizon reliability**: `r^H` compounding; **zero-failure bound**
  `1 − 0.05^(1/n)`.

## Rollout gates (`evaluateGates`, heuristics — labeled as such)

Block rollout when CPST regresses >10%, pass^3 drops >3pp, or TTS p90
regresses >20% vs baseline. Recovery <65% warns. Missing CPST/pass^3 warns
"insufficient data" — absence of evidence is never a pass. Practical
heuristics (not literature): ≥30 tasks per difficulty bucket before gating,
retry cap K≤2 before escalating model tier, explicit dollar shadow price for
human cleanup.

## Attempt ledger schema

`buildAttemptLedger(runs)` emits one row per terminal attempt (every attempt
kept; survivorship-bias guard): `attempt_id, task_id, task_bucket,
parent_attempt, attempt_idx, provider_id, model_id, prompt_ver, route_tier,
tokens_in, tokens_cached, tokens_out, cost_usd, verifier_cost_usd,
human_cost_usd, compute_cost_usd, had_error, recovered, human_intervened,
outcome (auto_ok|assisted|fail|timeout|invalid), elapsed_ms`.
Equivalent SQL rollups: CPST = `SUM(cost+verifier+human+compute)/COUNT(auto_ok)`;
pass^3 = `AVG(c(c−1)(c−2)/(n(n−1)(n−2)))` over tasks with n≥3; TTS feeds
`(elapsed, outcome='auto_ok')` into Kaplan–Meier. Log token billing on the
leaf provider call keyed by request ID — nested-span double counting inflates
cost exactly 2× (observed in public harnesses).

## Claim audit (pasted research HTML, 2026-12-22)

Verified/labelled before use; unverified numbers are **not** republished in
product copy:

- pass^k definition/estimator: verified (τ-bench, arXiv:2406.12045).
- Terminal-Bench 4.0 exists (Aug 2026, 66 tasks, cost/task published), but the
  pasted figures ($1.92 GPT-6.1 Sol vs $14.30 Opus 5.5) do not match checked
  sources, which report harness-dependent values (~$1.72–1.82 vs ~$12–13.20
  per task, Vals/Artificial Analysis, Oct–Nov 2026). Treat any single figure
  as harness+effort-specific; do not quote without naming harness and date.
- τ-bench 84%→60% (Qwen3.5-397B), HAL 100× spread, OSWorld 2.0 44.3%/77.7%,
  SWE-bench Verified "archived Sep 2026", HAL Oct-2026 span bug: **unverified**
  in this pass — plausible direction, not cited as fact anywhere in Winkit.
- Formulas (horizon, retries, CPST, fallback, recovery, Kaplan–Meier, Wilson,
  bootstrap): standard probability/statistics, implemented and unit-tested
  against hand-computed values.

## Limits

Public scorecards remain n=0/insufficient until real user trajectories exist.
Cost/success needs recorded `costUsd` or catalog pricing; free/local routes
show $0 inference but still accrue verifier/human/compute terms when recorded.
