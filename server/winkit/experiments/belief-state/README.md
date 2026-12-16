# Belief-State Runtime (BSR) — wildcard experiment

**Thesis: the transcript is a cache, not the source of truth.**

Winkit already compiles a shrinking transcript into four tiers (`src/lib/contextEngine.ts`) and mirrors facts into memory (`src/lib/memory.ts`). BSR asks the wildcard question: *if we threw away the transcript-first assumption and rebuilt context around what the agent currently believes, what would that look like?*

The answer is a small typed belief store that is folded deterministically from events, plus a pure projection function that renders the current beliefs (and a reserved raw window) into a prompt under a hard token budget.

## The model

A belief is a `(subject, attribute)` pair. Two event kinds feed it:

| event | meaning | rule |
| --- | --- | --- |
| `assert` | a decision or fact the agent commits to | newest assertion wins; the old value is kept as *superseded*, never silently destroyed |
| `observe` | evidence from a tool or the environment | never overwrites a decision; if it is newer and disagrees, the belief becomes **disputed** and both values are projected |
| `resolve` | a deliberate decision after seeing evidence | records the resolution as the new decision and clears the dispute |
| `retract` / `pin` / `unpin` | drop a claim / protect it in the projection | |

`experiments/belief-state/beliefs.ts` is the whole store (~200 lines). `project.ts` renders it:

```
task > constraints > disputes > decisions > latest file states > recent window > superseded digest
```

The recent raw window is **reserved up front** (30% of budget by default) so a large belief store can never starve the model of the immediate conversation. `used` never exceeds `budget`, for any budget including 0.

## Benchmark

`demo.mjs` replays one seeded 160-turn coding session (`simulate.ts`) and compares four context methods at 1k / 2k / 4k tokens, at checkpoints 40/80/120/160:

- **Sliding window** — the naive "keep the newest turns" baseline.
- **4-tier compiler** — the real `compilePromptContext()` from `src/lib/contextEngine.ts`.
- **4-tier + memory** — the same compiler with up-to-date memories mirrored from the *same* belief events (superseded memories retired), so the comparison isolates the context model rather than memory hygiene.
- **Belief runtime** — this experiment.

Every method gets the same task, the same pinned rules and the same budget. Probes are the active beliefs at each checkpoint: does the prompt contain the current value (retention), does a superseded value appear while the current one does not (stale-only), and does a disputed belief show both sides (disputes).

### Results (seed 7, mean over 4 checkpoints)

| budget | method | retention | stale-only | disputes shown | tokens |
| --- | --- | --- | --- | --- | --- |
| 1000 | sliding window | 4% | 0.0 | 0/0.8 | 1000 |
| 1000 | 4-tier compiler | 38% | 0.8 | 0/0.8 | 1000 |
| 1000 | 4-tier + memory | 60% | 0.5 | 0/0.8 | 1000 |
| 1000 | **belief runtime** | **100%** | **0.0** | **0.8/0.8** | 999 |
| 2000 | sliding window | 8% | 0.0 | 0/0.8 | 2000 |
| 2000 | 4-tier compiler | 41% | 0.8 | 0/0.8 | 2000 |
| 2000 | 4-tier + memory | 66% | 0.5 | 0/0.8 | 2000 |
| 2000 | **belief runtime** | **100%** | **0.0** | **0.8/0.8** | 2000 |
| 4000 | sliding window | 20% | 0.5 | 0.3/0.8 | 4000 |
| 4000 | 4-tier compiler | 43% | 0.8 | 0/0.8 | 4000 |
| 4000 | 4-tier + memory | 66% | 0.5 | 0/0.8 | 4000 |
| 4000 | **belief runtime** | **100%** | 0.0 | **0.8/0.8** | 4000 |

At the final checkpoint (2k tokens) the current stack forgets 10 of 21 active facts (`user.name`, `project.stack`, `auth.strategy`, `dev.cmd`, `cache.ttl`, …) and leaks the superseded `npm run dev`; BSR forgets none.

Robustness: the story beats are deterministic and only the noise is seeded; retention is identical (66% vs 100%) for seeds 7, 11 and 23. Raising the compiler's `topK` from 8 to 100 only moves the final checkpoint from 11/19 to 14/19 because the retrieved tier is capped at 20% of budget.

## What this proves and what it does not

**Proven here:** given the same information, a belief-shaped context model retains every active fact at 1k tokens, never shows a stale value without the current one, and surfaces decision/evidence conflicts that the transcript stack hides. It is also simpler to reason about: one store, one projection, no tier-packing heuristics.

**Assumed, not proven:** that beliefs can be extracted reliably. The benchmark feeds BSR typed events directly (as if the agent asserted them). The realistic protocol is the next step: the agent emits `assert` / `observe` / `resolve` as part of its turn, with a small extractor as a fallback. The current app already does best-effort memory extraction, so this is an evolution, not a new capability.

**Circularity check:** the probes are the beliefs themselves, so BSR is measured on its own representation. The baseline gets the same facts mirrored as memories, and the stale/dispute metrics are independent of representation. The honest claim is *"the projection is lossless given the beliefs"*, not *"the beliefs are free"*.

**Not measured:** real model quality. Probes are answerability proxies (substring presence), not LLM judgements. The next experiment should A/B the same tasks with real models.

## Swap-in interface

The projection is pure and isomorphic, so it can replace the compiler on the send path without touching the daemon:

```ts
import { applyEvent, createBeliefState } from "./beliefs.ts";
import { projectBeliefs } from "./project.ts";

const state = createBeliefState();
for (const event of runEvents) applyEvent(state, event);

const { promptText, used, sections } = projectBeliefs(state, {
  budget: plan.memory.maxContextPerTurn,
  task: currentTask,
  pinnedRules,
  turns,
  recentWindowShare: 0.3,
});
```

The store is append-only, so it journals naturally next to the existing run events and replays deterministically after a browser refresh.

## Pre-mortem (from the CLAIM)

*If this fails, it will be because the projection drops narrative nuance the model relies on.* Mitigations already in the prototype: the reserved raw window, the "open questions" implicit in the disputes section, and the superseded digest (opt-in). The benchmark shows the failure mode for the transcript stack, not for BSR; a live A/B with a real model is the missing half.

## Run it

```bash
node --import ./tests/register-ts-loader.mjs experiments/belief-state/demo.mjs
node --import ./tests/register-ts-loader.mjs --test experiments/belief-state/belief-state.test.mjs
```

10/10 unit tests pass (supersession, disputes, retract, pin, budget invariants at budgets 0–1000, file dedupe, determinism). The demo asserts budget and determinism invariants on every run. `tsc` is not installed in this worktree, so the experiment has not been through the repo typecheck; it runs clean under Node's type stripping.

## Files

| file | role |
| --- | --- |
| `beliefs.ts` | event types, fold, supersession/dispute/retract/pin, stats |
| `project.ts` | budgeted deterministic projection + section reports |
| `simulate.ts` | seeded 160-turn session with revisions, traps, disputes, noise |
| `compare.ts` | replays the session and measures all methods against the real compiler |
| `demo.mjs` | the benchmark, invariants and side-by-side prompt excerpt |
| `belief-state.test.mjs` | 10 unit tests for the algebra and the projection |
| `real-transcripts.ts` / `real-transcripts.mjs` | replay of the daemon's own run journals (entity durability, no user data committed) |
| `extract.ts` / `extract-demo.mjs` / `extract.test.mjs` | mechanical belief extraction from a raw transcript and its measured recall against ground truth |
| `GO_NO_GO.md` | decision page: GO as experiment / NO-GO for integration, with the integration surface named |
