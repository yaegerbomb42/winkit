# Belief-State Runtime — Go / No-Go

**Decision: GO as an internal experiment; NO-GO for app-source integration this cycle.**

The context model is proven in isolation and worth continuing; the missing half is belief extraction on real runs, and that is not ready to touch app code.

## Evidence

| axis | result |
| --- | --- |
| Synthetic 160-turn session, 2k tokens (mean over 4 checkpoints) | belief runtime **100%** active-fact retention · **0** stale-only leaks · **0.8/0.8** disputes shown. Current 4-tier + memory: **66%** · 0.5 stale-only · **0/0.8** disputes shown. |
| Same at 1k tokens | **100%** vs 60% (4-tier + memory), 38% (compiler), 4% (sliding window). |
| Budget invariants | `used <= budget` for every method, every checkpoint, budgets 0–4000; projection deterministic across runs. |
| Seed robustness | 100% vs 66% at 2k for seeds 7 / 11 / 23. |
| Real run journals (`~/.winkit/runs`) | The single rich run replayed (115 KB journal). Durable-entity retention @2k: sliding 100% · 4-tier 100% · belief 100%. **Non-discriminating.** |
| Why real runs don't discriminate | Entity names (paths, commands) are cheap and every method keeps them. The only recurring long content lines in the real run are Node stack-trace boilerplate. The discriminating facts (why a fix was made, what was decided) are never written as structured state today. |

Reproduce: `demo.mjs` (synthetic), `real-transcripts.mjs` (real journals), `belief-state.test.mjs` (10 unit tests).

## Pre-mortem mitigations, exercised

- *Projection drops narrative nuance* → the raw recent window is **reserved up front** (30%), not leftovers. At 4k the window does include some stale text (stale-any 0.8) but a stale value never appears without the current one (stale-only 0).
- *Disagreements are hidden* → decisions and observations are separate; a newer disagreeing observation is projected as a DISPUTE with both values, never silently overwritten.
- *History is destroyed* → superseded values are kept and can be projected in an explicitly labelled digest (opt-in; off by default so it cannot mislead).
- *Budget blowups* → hard cap enforced structurally and asserted in tests at budgets 0, 1, 10, 64, 100, 500, 1000.

## Integration surface (if a later cycle proceeds)

- **Prompt assembly**: `src/lib/agent.ts` → `compileBrainContext()` and the `startRun()` context path. The daemon already journals run events; belief events (`assert` / `observe` / `resolve` / `retract`) can ride the same journal and fold deterministically after a reconnect.
- **Inspection UI**: the ContextPanels compile path (currently being unified by TURBO) would render `projectBeliefs().sections` instead of re-deriving tiers.
- **Not touched**: `public/winkit.mjs` (hotspot), the daemon protocol, and any existing context/memory module. The experiment stays inside `experiments/belief-state/`.

## Addendum: raw-transcript extraction, measured

The single biggest assumption was extraction. Tested directly on the synthetic session, where the seeded belief events are ground truth:

| budget | 4-tier compiler | BSR fed by mechanical extraction | BSR fed the seeded truth (ceiling) |
| --- | --- | --- | --- |
| 1000 | 60% | 51% | 100% |
| 2000 | **66%** | **51%** | **100%** |
| 4000 | 66% | 53% | 100% |

The extractor (file touches, shell commands, URLs, error signatures, assertion-like prose keyed by topic) produced 68 beliefs at the final checkpoint, but only **29% value-level recall** of the active facts.

**Conclusion: the NO-GO stands for raw extraction.** Mechanical sentence scraping recovers fewer than a third of the facts the agent currently holds, and it cannot tell a revised value from a stale one. The belief runtime needs the agent to emit `assert` / `observe` / `resolve` as part of its turn protocol (or a model-based extractor), not a regex over prose. That is now the only path worth testing.

Run: `node --import ./tests/register-ts-loader.mjs experiments/belief-state/extract-demo.mjs`

## Addendum 2: how strict would a belief protocol have to be?

Keeping each seeded assertion with probability `f` (observations always kept) and projecting at 2k tokens:

| f | 100% | 90% | 80% | 70% | 60% | 50% | 40% |
| --- | --- | --- | --- | --- | --- | --- | --- |
| retention | 100% | 89% | 85% | 72% | 61% | 58% | 53% |

The 4-tier compiler baseline is 66%, so the protocol must capture **more than ~70% of decisions** to be worth it. That is the adoption bar for any future belief-protocol work. Script: `protocol-fidelity.mjs`.

## What would flip the decision to GO on integration

1. A validated extractor: either the agent emits `assert` / `observe` / `resolve` as part of its turn protocol, or a heuristic extractor (decisions, errors, file states) is measured on real journals with a recall number.
2. A real-model A/B on the same tasks (belief projection vs 4-tier) showing no quality regression and equal-or-better task success at equal budget.
3. A migration story for existing memories: beliefs are a superset of the current `MemoryRecord` (subject/attribute is derivable from bucket + keywords), but supersession semantics must be reconciled.

## Honest limits

- Probes are answerability proxies (substring presence), not LLM judgements; circularity is discussed in `README.md`.
- Beliefs are supplied by the benchmark, not extracted from raw text. That is the single biggest assumption.
- `tsc` was run from the main checkout's toolchain (this worktree has no `node_modules`) and is clean; the demo and tests run under Node's type stripping.
