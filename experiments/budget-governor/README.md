# Run Budget Governor (wildcard experiment)

**Status: experiment on `swarm/6-wildcard`.** Self-contained in `experiments/budget-governor/`, zero app edits, no integration.

## Problem

A run's only bound today is `maxTurns` (plus parallel tool calls) from `plan.limits`. There is no token, cost or wall-clock cap, and no graceful stop: a runaway retry loop can keep spending until the turn limit, and if it is killed, the work is not checkpointed.

## Design

`governor.ts` is a pure state machine with an injectable clock:

- limits: `maxInputTokens`, `maxOutputTokens`, `maxCostUsd`, `maxWallMs` (invalid/zero limits are ignored), `warnAt` (default 0.8);
- `recordTurn(state, usage)` folds one completed turn (pure, returns a new state);
- `evaluate(state)` returns one of `continue | warn | checkpoint | stop`:
  - a hard cap reached → `checkpoint` once, then `stop`;
  - the **next** turn predicted to cross a cap (EWMA of per-turn cost/time) → `checkpoint` *before* the crossing;
  - over the warning line → `warn`;
  - otherwise `continue`.

`checkpoint` means "save the run now and stop"; it is emitted exactly once, and the saved state is inside the budget.

## Measured tradeoff (cost cap $1.00, synthetic trajectories)

| trajectory | policy | turns | spend | overshoot | headroom left | checkpoint | premature |
| --- | --- | --- | --- | --- | --- | --- | --- |
| steady | none | 200 | $2.889 | $1.889 | $0 | no | no |
| steady | reactive | 104 | $1.007 | $0.007 | $0 | no | no |
| steady | pred-ewma | 103 | $0.992 | **$0** | $0.008 | **yes** | no |
| spiky | pred-ewma | 31 | $0.852 | $0 | $0.148 | yes | **YES** |
| spiky | pred-median | 60 | $1.000 | $0 | $0 | yes | no |
| runaway | none | 100 | $64,344,469 | $64,344,468 | $0 | no | no |
| runaway | reactive | 20 | $1.122 | **$0.122** | $0 | no | no |
| runaway | pred-ewma | 19 | $0.894 | **$0** | $0.106 | yes | no |

(Full table in the demo output; steady also shows the median policy identical to EWMA.)

## Findings

1. **Reactive caps always overshoot by up to one turn and never checkpoint.** On the runaway that is $0.122 over, with nothing saved. Prediction is what moves the checkpoint *before* the overspend.
2. **EWMA is spike-sensitive.** After one genuine $0.70 turn, it predicts a large next turn and stops with $0.148 of budget unused, although 29 cheap turns would have fit. This is the pre-mortem failure, demonstrated rather than argued.
3. **A median of the last 5 turn costs removes both failures** in these trajectories: zero overshoot and no premature stop. Recommendation if this is ever integrated: use the robust median as the forecast, keep the EWMA only as a trend/warning signal.
4. Prediction cannot prevent overshoot caused by a single turn larger than the remaining budget; it only prevents *choosing* to start one. The checkpoint limit is "inside the budget at the last completed turn".

## What is not measured

- Real usage distributions (these are synthetic trajectories with injected spikes).
- The cost of taking a checkpoint (the shadow-git engine is fast, but not free).
- Interaction with the scheduler queue or sub-agents.

## Integration surface (if it ever wins)

`plan.limits` in `src/lib/agentConfigCompiler.ts` → the daemon's run loop (`public/winkit.mjs`) calls `recordTurn`/`evaluate` per turn and emits a `run:budget` event; `ShadowCheckpointEngine` performs the checkpoint; `Telemetry`/`ActivityLog` render `budgetLabel(state)`. No app edits were made here.

## Run

```bash
node --import ./tests/register-ts-loader.mjs experiments/budget-governor/demo.mjs
node --import ./tests/register-ts-loader.mjs --test experiments/budget-governor/governor.test.mjs   # 11/11
```

`tsc --noEmit` is clean with these files present.
