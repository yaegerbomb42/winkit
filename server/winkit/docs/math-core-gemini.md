# Math core — Gemini report integration (2026-12-19)
Adopted in daemon/runs/intelligence/math-core.mjs: stochastic slack Cantelli/Gaussian, critical-path mean/variance, quota feasibility, preemption hysteresis, Aging-LSF+DWRR, k_eff correlation-discounted LLR + SPRT alpha/beta, Bayes escalate costs, hazard stall stopping, decorrelated jitter, recovery-debt gamma.
Rejected duplicates: exactly-once outbox/fencing (HonestyLedger), SPRT tiers (pillar2 VerifyTiers), uncapped aging (computer queue), deterministic critical path (compiler).
Labels: Cantelli/SPRT thresholds proven under assumptions; Gaussian slack, DWRR quantum, gamma=0.25 heuristic tuning.
