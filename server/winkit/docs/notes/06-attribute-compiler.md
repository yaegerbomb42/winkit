# Implementation Note 06: Attribute-to-Runtime Compiler (`TopographicField.tsx` -> `agent.ts` -> `winkit.mjs`)

> Source: Architecture & code spec for `src/lib/agentConfigCompiler.ts`, `src/lib/agent.ts`, `src/components/TopographicField.tsx`, and `public/winkit.mjs`.

## Core Design
A zero-dependency, isomorphic TypeScript compiler (`compileAgentConfig(rawAttrs, options)`) that deterministically translates the 12 normalized attributes (`0..100`) into a `CompiledRuntimePlan` tagged with an FNV-1a hex `fingerprint`.

---

## 1. Attribute-to-Runtime Mapping Formulas
- **Model Tier Routing (`Quality`, `Effort`, `Rigor` vs. `Speed`, `Throughput`)**:
  - `speedIndex = 0.55 * Speed + 0.45 * Throughput`
  - `capabilityIndex = 0.40 * Quality + 0.35 * Effort + 0.25 * Rigor`
  - `tierScore = capabilityIndex - 0.55 * speedIndex` -> `< 15` (`fast`), `< 55` (`balanced`), `>= 55` (`frontier`).
- **Sampling (`Creativity`, `Determinism`)**:
  - `temperature = clamp(0.60 * c + 0.40 * (1 - d), 0, 1)` (`effectiveTemperature = 1.0` when Anthropic extended thinking is enabled).
  - `topP = clamp(0.50 + 0.50 * (0.55 * c + 0.45 * (1 - d)), 0.50, 1.0)`.
  - `seed = Determinism >= 95 ? 42 : null`.
- **Reasoning & Turn Budgets**:
  - `reasoningScore = 0.50 * Effort + 0.30 * Rigor + 0.20 * Quality` -> enables thinking when `Effort >= 30 && reasoningScore >= 40` (`budgetTokens` snapped to 256 from `1024..32768`; `effort` = `low | medium | high`).
  - `maxTurns` (`3..50`) from `Effort`, `Tool Depth`, `Autonomy`.
- **Behavioral `<runtime_policy>` Directives**:
  - Deterministic, priority-sorted directives (`verify_before_done`, `confirm_mutations`, `execute_end_to_end`, `strict_evidence`, `minimal_diff`, `explore_alternatives`, `parallel_tool_depth`, `terse_output`, `deep_rationale`), appended at the *tail* of the system prompt to preserve prompt-cache prefixes.
- **HITL Guardrails (`Autonomy`, `Rigor`)**:
  - `cautionIndex = 0.70 * (100 - Autonomy) + 0.30 * Rigor` -> `strict | guarded | delegated | autonomous`.
  - **Hard Safety Floor**: `destructive_or_external` always remains in `approvalRequiredFor` even at `Autonomy = 100`.
- **Memory & Compaction (`Context Breadth`)**:
  - `effectiveContextCap` (`24k..180k` capped at 90% of model window), split across `STM` / `LTM` / `History`, with `compactionTargetTokens` strictly 25 percentage points below `compactionTriggerTokens` to prevent thrashing.

---

## 2. Preset Calibration Matrix (Anthropic)
- **Balanced**: `balanced`, temp `0.44`, thinking `medium (9,216)`, `guarded`, `127k`
- **Architect**: `frontier`, temp `0.39`, thinking `high (28,160)`, `guarded`, `164k`
- **Spark**: `balanced`, temp `0.92`, thinking `medium (6,656)`, `autonomous`, `154k`
- **Agentic**: `frontier`, temp `0.58`, thinking `high (19,200)`, `delegated`, `151k`
- **Precision**: `frontier`, temp `0.11`, thinking `high (23,296)`, `strict`, `127k`
- **Flash**: `fast`, temp `0.21`, thinking `off`, `strict`, `66k`
- **Stream**: `fast`, temp `0.38`, thinking `off`, `guarded`, `75k`
- **Lean**: `balanced`, temp `0.37`, thinking `medium (5,376)`, `guarded`, `109k`

---

## 3. Event Bridge & Execution Wiring
- `src/lib/agent.ts` subscribes to `agent-config-change` from `TopographicField.tsx`, exposes `subscribeRuntimePlan()` for live inspector badges (`plan.inspectorSummary`), and provides `classifyToolRisk()` + `evaluateToolApproval()`.
- `public/winkit.mjs` consumes `runtimePlan` inside `startRun()` to emit `run:policy_applied`, hydrate LTM, enforce `maxParallelToolCalls`, trigger pre-write checkpoints when `checkpointBeforeWrite` is true, and gate on `APPROVAL_PENDING`.
