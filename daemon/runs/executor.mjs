// Unified run executor (integration 2026-12-19): Brain + Agent Society +
// canonical Context OS as the DEFAULT daemon run path, legacy fallback.
//
// Every daemon run now passes through, in order:
//   1. TrajectoryCompiler — task compiled to a DAG plan + token-market
//      budget allocation (IntelligenceCore.plan).
//   2. AgentSociety deliberation — scout/planner/critic/archivist law:
//      proposal, dissent recorded, votes, precedent. Deterministic local
//      role functions (no extra model spend); the builder step is the
//      real agent run itself, so deliberation gates the plan, it does
//      not replace execution.
//   3. Canonical Context OS session — goal pinned, plan + findings paged
//      in, assembled working set appended to the prompt within budget.
// Flags (legacy fallback, matching pillar convention):
//   WINKIT_BRAIN=off    -> whole layer off, prompt untouched
//   WINKIT_SOCIETY=off  -> skip deliberation only
//   WINKIT_CONTEXT_OS=off -> skip context session only
// Any failure inside the layer falls back to the legacy prompt and is
// journaled as brain:fallback — integration can never break a run.
import { createIntelligenceCore, compileExecutionContract } from "./intelligence/index.mjs";
import { validateExecutionContract } from "./intelligence/strategy-core.mjs";
import { AgentSociety, deliberate, societyEnabled } from "./society.mjs";
import { createContextSession } from "./wiring.mjs";

export const brainEnabled = (env = process.env) => env.WINKIT_BRAIN !== "off";

const ROLE_MEMBERS = [
  ["scout-1", "scout", "local"], ["planner-1", "planner", "local"],
  ["builder-1", "builder", "agent"], ["critic-1", "critic", "review"],
  ["archivist-1", "archivist", "local"], ["governor-1", "governor", "local"],
];

export function createSociety(seed = 42) {
  const society = new AgentSociety({ seed });
  for (const [id, role, family] of ROLE_MEMBERS)
    society.admit(id, role, family);
  society.grantBudget(100_000);
  return society;
}

/**
 * Prepare one daemon run through Brain/society/Context OS.
 * Returns { mode, promptSuffix, state } — promptSuffix is "" in legacy
 * mode. state is dashboard-shaped (no bodies/secrets beyond task plan).
 */
export async function prepareRun({ task, runId = "run", budgetMs = null,
  tokenBudget = 200_000, models = [], env = process.env, seed = 42,
  toolRoot = null, calibrationHome = null } = {}) {
  const text = String(task ?? "");
  if (!brainEnabled(env))
    return { mode: "legacy", promptSuffix: "",
      state: { mode: "legacy", reason: "WINKIT_BRAIN=off" } };
  try {
    const core = createIntelligenceCore({ models, seed, tokenBudget,
      deadlineMs: budgetMs ?? 30 * 60_000, toolRoot, calibrationHome, env,
      contextConfig: { frameBudgetTokens: 32_000, name: runId } });
    const contract = compileExecutionContract(text, {
      tokenBudget, deadlineMs: budgetMs ?? 30 * 60_000, taskClass: "daemon-run",
    });
    const contractCheck = validateExecutionContract(contract);
    if (!contractCheck.valid) {
      return { mode: "legacy", promptSuffix: "",
        state: { mode: "legacy", reason: "invalid-contract",
          contractErrors: contractCheck.errors, contract } };
    }
    const plan = core.plan(text);
    const steps = plan.steps ?? plan.nodes ?? [];
    const allocations = core.market?.allocate?.(plan, tokenBudget) ?? null;

    let societyState = null;
    if (societyEnabled(env)) {
      const society = createSociety(seed);
      const planText = steps.map((s, i) =>
        `${i + 1}. [${s.kind ?? s.type ?? "step"}] ${s.prompt ?? s.label ?? s.id}` +
        (allocations?.[s.id] ? ` (~${allocations[s.id]} tok)` : "")).join("\n");
      const verdict = await deliberate(society, text, {
        scout: async () => `task chars=${text.length} steps=${steps.length}`,
        plan: async () => planText,
        critique: async (p) => (p.plan?.trim()
          ? "support: compiled plan is executable; dissent preserved if outcome unverified"
          : "block: empty plan"),
        build: async (p) => p.plan, // real build = the agent run that follows
        verify: async () => ({ verified: false,
          evidence: "verification happens on run outcome, not pre-flight" }),
      }, { costUnits: Math.min(1000, Math.max(10, Math.round(tokenBudget / 1000))) });
      societyState = { state: verdict.state, dissent: verdict.dissent ?? [],
        tally: verdict.tally ?? null, metrics: society.metrics() };
    }

    let contextState = null, assembled = null;
    const session = createContextSession({ runId, budgetTokens: 32_000, env });
    if (session) {
      session.os.alloc({ kind: "goal", text, pinned: true, key: "goal" });
      session.os.alloc({ kind: "plan",
        text: steps.map((s) => `- ${s.prompt ?? s.label ?? s.id}`).join("\n"),
        key: "compiled-plan" });
      assembled = session.os.assemble({ budgetTokens: 4000 });
      contextState = session.os.dashboard();
    }

    const suffix = [
      "\n\n[winkit-brain] Compiled trajectory (follow it; replan honestly if a step fails):",
      ...steps.map((s, i) => `${i + 1}. ${s.prompt ?? s.label ?? s.id}` +
        (allocations?.[s.id] ? ` [market allocation ~${allocations[s.id]} tokens]` : "")),
      societyState
        ? `[society] deliberation=${societyState.state} dissent=${societyState.dissent.length} — record dissent, never fabricate verification.`
        : "[society] off (WINKIT_SOCIETY=off)",
      assembled ? `[context-os] working set ${assembled.included} pages / ${assembled.tokens} tokens, ${assembled.stubbed} fault stubs demand-loadable.` : "",
    ].filter(Boolean).join("\n");
    return { mode: "brain", promptSuffix: suffix,
      state: { mode: "brain", runId, at: Date.now(),
        compiler: { steps: steps.length,
          report: plan.compileReport ?? null, allocations },
        contract, society: societyState, context: contextState,
        tools: core.organs?.tools?.list?.()?.length ?? 0,
        brain: core.explain() } };
  } catch (e) {
    return { mode: "legacy", promptSuffix: "",
      state: { mode: "legacy", reason: "brain-fallback",
        error: String(e?.message ?? e).slice(0, 300) } };
  }
}
