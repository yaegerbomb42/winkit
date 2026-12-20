# Pillar 3 model routing — implementation status

This document describes the initial browser-side routing slice in the Pages app. It is not a research validation report and does not certify the live gate.

## Wired in this slice

- Browser requests now choose among providers with a saved key (or local Ollama) and a successfully validated model list. The allowlist is Gemini, OpenRouter, Groq, and Ollama. Mistral remains visibly marked as having no free API tier; Cerebras remains marked as a card-required trial; neither is eligible for automatic routing.
- Selection is a low-cost local UCB score over a neutral public cold-start prior plus local **nonempty-response** observations. The task label heuristic only supplies a very small model-name capability prior. It is not verified competence.
- Per-provider/model/task state persists in the existing browser settings store. Provider pacing and a bounded virtual wait queue respond to local 429/5xx/network observations; 401/402 are quarantined for a day, 404 for 30 minutes, and observed response-shape drift triggers a temporary CUSUM quarantine. Retry-After is honored up to the local cooldown cap.
- Route choices, cooldown/fallback reasons, and score-only counterfactual rankings are journaled. Counterfactuals are explicitly labelled and are not presented as measured outcomes. Keys and prompts are not part of routing records.
- The paired-daemon request is constrained to a locally validated free route, but the daemon resolves its own credential and its server-side route outcomes are not observable or counted in this browser ledger.
- Run/export metadata distinguishes this policy from legacy runs and says plainly that task verification is unavailable. The local measurement label does not mean task success was verified.

## Not implemented / gate remains blocked

- The response-valid count is not verified task value. There is no independent verifier, postcondition evidence, cross-family reviewer pairing, or verification-gated grunt-to-pro escalation.
- No reliable context-token estimator, context compaction fallback, or context-window compatibility filter is wired into the root browser call path.
- The CUSUM input is currently limited to malformed/empty response shape. It is not a model-weight/version fingerprint monitor and cannot detect silent weight swaps when providers preserve a model ID.
- Racing/parallel requests (including the `k <= 2` cap), dual-price-based race gating, and portability chains across families are not implemented.
- There is no comparative 24-hour simulation against all-pro, cheapest, and round-robin on verified value. The added quota-cliff fixture asserts only that a cooldown does not make another eligible route unreachable; it is not evidence of a performance win.
- No live paired-task evaluation was run. There are no live provider credentials in this worktree, and provider terms/free quotas were not independently re-verified for this build. Existing provider notes are dated 2026-12-19; the setup-time models endpoint validates current availability, not legal/free-tier terms.
- The historical ledger does not yet include token-cost provenance, separately typed aborted-run outcomes, or verified counterfactual results. Existing prior runs remain labelled legacy/unknown.

## Gate decision

**Do not merge as a completed Pillar 3 release and do not claim the acceptance gate passed.** Run comparative, reproducible fixture simulations first; obtain independent verified-value measurements and live paired-task results; re-check each provider's current terms; then expand routing outcomes to the daemon path and complete the missing cascade, context, reviewer, race, and ledger features. The root Pages app deploys only when merged to `main`.
