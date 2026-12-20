# Pillar 3 — model routing (2026-12-19)

Per-step choice among user-enabled free providers. Module:
`daemon/runs/pillar3.mjs`; tests `tests/pillar3-routing.test.mjs`.
Live wiring: gateway strategy `auto` without agent override orders
candidates via `pillar3OrderCandidates` in `public/winkit.mjs`
(ordering only; ProviderHealth still owns hard quota/circuit
reservation, failover unchanged). Existing measured routing
(`shared/route-outcomes.mjs`), provider health and the free-provider
catalog (Gemini/OpenRouter/Groq free; Mistral not-free; Cerebras
trial — labels unchanged) remain the substrate.

## Systems

1. **Dual pacer + feasible UCB** — per-pool RPM/RPD/TPM/TPD windows,
   Lyapunov deficit prices `mu = w*deficit - nu*expiring*(q/B)`,
   hard feasibility with tau_slack=0.08 reserve (0.20 under clock
   jitter >120s), Retry-After reanchors reset, observed remaining
   reconciles down only (shared-key contention). UCB alpha=0.40,
   bonus capped 0.12, x0.1 when quota margin <15%; structural tasks
   get no exploration and a 0.85 quality floor; switching hysteresis
   0.025; **defer** when nothing feasible.
2. **Cascade + compaction** — grunt→pro only when verifier
   beta<=0.04 and accepted quality >= tau_gate=0.82; race k<=2,
   distinct family+pool, RPM>=50%, prices<=0.02, latency-sensitive
   only. Context compaction fallback (rho_comp=0.45) in feasibility;
   `compactState` never drops goal/constraints/corrections/verified.
3. **CUSUM capability filter + reviewer pairing** — Beta posterior
   (weak prior 0.65/4, calibrated 8, max 12), Bernoulli LLR CUSUM
   watch 2.5 / alarm h=4.5 with flake-confirmation, confirmed drift
   keeps 20% evidence, staged penalties -0.03/-0.10. Evidence weights:
   deterministic/expert 1.0, calibrated reviewer 0.2, uncalibrated/
   self/transport 0.0. Reviewer pairing blocks correlation rho>0.15
   and same family, weights measured catch rate.
4. **Breaker + fallback** — 401/402/403 auth-lock until user unlock,
   transient cooldown doubling to 1800s cap, half-open single probe,
   portability-ranked fallback chain, tool-schema normalization,
   one-shot JSON repair (caller schema-validates).
5. **Honest ledger** — provenance MEASURED/FIXTURE_TABLE/LIVE_SHADOW
   required, allowlisted fields (no prompts/keys/errors), infeasible
   all-pro labeled HYPOTHETICAL_UNCONSTRAINED, aborted rows retained,
   savings only from measured rows.

## Simulation (CI subset, seed 42, 900 steps, FIXTURE_TABLE)

| Scenario | Winkit success | vs hyp. all-pro quality | cost ratio | false-accept | aborted |
|---|---:|---:|---:|---:|---:|
| quota-cliff | 0.923 | 1.008 | 0.184 | 0.0011 | 0 |
| silent-swap | 0.930 | 1.335 | 0.271 | 0.0011 | 0 (recovery 59 steps) |
| auth-outage-storm | 0.922 | 1.007 | 0.221 | 0.0033 | 9 |
| context-squeeze | 0.980 | 1.070 | 0.266 | 0.0011 | 0 |

Beats cheapest (0.85) and round-robin (0.82–0.87) on success in all
four. Feasible all-pro aborts 624–630/900 (pro RPD binds) — that is
why the quality/cost gates use the labeled hypothetical baseline.
UCB vs TS across 12 scenario-seeds: quality 0.9416 vs 0.9388, cost
5400 vs 5283 — UCB default (deterministic, propensity-friendly).
Full protocol (25k traces/scenario, paired seeds, N≈8,622/arm for
2% non-inferiority at alpha=0.01/power 0.95, trace schema, ablation)
is documented in the review; CI subset is labeled, not a claim.

## Adopted / rejected per input

- **Gemini research**: ranked build order, constants, chaos scenarios
  adopted. Regret/proof claims treated as rationale, never product copy.
- **Text review 1**: flaw ranking (correlated reviewers, RPD
  exploration burn, reward hacking, quota-clock error, misspecification
  floor, CUSUM latency) + constants adopted. CP-IDS-QM **rejected for
  now**: no simulation evidence it beats feasible UCB; complexity and
  covariance estimation burden unjustified at current data volume.
- **Text review 2** (`pasted-text-2.txt`): staged rollout, evidence
  weights, weak priors, exploration caps by RPD, defer action,
  preservation contract, hypothetical-baseline honesty adopted.
  Full AOER mechanism and 1,600-task confirmatory suite deferred to
  protocol documentation; defaults are starting points, not optima.
- **Coding zip**: tests ran 15/15 (after import-extension fix in a
  scratch copy). Ported: dual-pacer deficit/expiring pricing,
  Retry-After anchoring, cascade race gating, reviewer catch-rate,
  diff packet, breaker half-open, ledger allowlist, simulation shape.
  Rejected: fixture fleet/catalog as production registry, dashboard/
  scaffold, logit Capability (Beta posterior per review 2 instead),
  priors table as measured fact, execute.ts (gateway already owns
  dispatch/journal), checkpointAndSleep (Pillar 1 governor owns sleep).

## Unverified tail

Real provider quota/429 behavior and reset clocks; live paired tasks
(no keys); capability learning from real verified outcomes (wiring
exists via `pillar3Observe`, no live call site feeds it yet);
reviewer correlation estimates (no paired data yet); VPS daemon not
redeployed (workers don't deploy); full simulation protocol not run.
