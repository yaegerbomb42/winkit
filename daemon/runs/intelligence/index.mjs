// Intelligence Core factory — wires every organ into one brain with
// real adapters (not duck-typed hopes): ContextOS paging, trajectory
// compiler + token market, memory graph, verifier society, routing brain.
import fs from "node:fs";
import os from "node:os";
import { IntelligenceCore } from "./brain.mjs";
import { createToolRegistry } from "../../tools/index.mjs";
// ONE canonical Context OS (union 2026-12-19): lane-B implementation;
// the intelligence-lane duplicate was deleted, its query/summarize ported.
import { ContextOS } from "../context-os.mjs";
import { createPlan, compilePlan, allocateBudget, replan } from "./trajectory-compiler.mjs";
import { MemoryGraph } from "./memory-graph.mjs";
import { VerifierSociety, schemaVerifier, arithmeticVerifier,
  citationVerifier, consistencyVerifier } from "./verifier-society.mjs";

export { IntelligenceCore, compileExecutionContract, EXECUTION_CONTRACT_VERSION } from "./brain.mjs";
export { persistCalibrationRecord, readCalibrationRecords } from "./calibration-store.mjs";
export { RoutingBrain } from "./routing-brain.mjs";
export * as mathCore from "./math-core.mjs";
export { CentralController, INVARIANTS, MILESTONES } from "./controller.mjs";
export { ContextOS } from "../context-os.mjs";
export { MemoryGraph } from "./memory-graph.mjs";
export { VerifierSociety } from "./verifier-society.mjs";
export * as compiler from "./trajectory-compiler.mjs";
export * as strategyCore from "./strategy-core.mjs";
export * as credits from "./credits.mjs";

const KIND_TO_TYPE = { reasoning: "think", code: "tool", writing: "think",
  tool: "tool", verify: "verify", plan: "think" };

const isWritableDir = (dir) => {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch { return false; }
};

/**
 * Pick the tool/artifact root for a Brain. An explicit toolRoot is honored
 * as-is (lazy tool construction makes a read-only explicit root safe).
 * Otherwise prefer calibrationHome, then $WINKIT_HOME, then the cwd when
 * writable, then os.tmpdir(). The old default — bare process.cwd() — is
 * /opt/winkit (read-only) inside the production container, which turned
 * every Brain init into an EACCES legacy fallback. Resolution never writes.
 */
export function resolveToolRoot({ toolRoot = null, calibrationHome = null,
  env = process.env, cwd = process.cwd() } = {}) {
  if (toolRoot) return toolRoot;
  for (const c of [calibrationHome, env?.WINKIT_HOME, cwd, os.tmpdir()]) {
    if (c && isWritableDir(c)) return c;
  }
  return os.tmpdir();
}

export function createIntelligenceCore({ models = [], executor = null,
  seed = 42, tokenBudget = 200_000, deadlineMs = 30 * 60_000,
  contextConfig = {}, knownFacts = [], sources = {},
  toolRegistry = null, toolRoot = null, calibrationHome = null,
  grantedPermissions = [], journal = null, env = process.env } = {}) {
  const contextOS = new ContextOS({ frameBudgetTokens: 32_000, ...contextConfig });
  const memory = new MemoryGraph();
  const society = new VerifierSociety();
  society.register(schemaVerifier({}));
  society.register(arithmeticVerifier({}));
  society.register(citationVerifier({ sources }));
  society.register(consistencyVerifier({ knownFacts }));

  const compiler = {
    compile(task, opts = {}) {
      const rawSteps = opts.steps ?? [{ id: "main", kind: "reasoning",
        prompt: String(task), output: true }];
      const nodes = rawSteps.map((s, i) => ({
        id: s.id ?? `s${i}`, type: KIND_TO_TYPE[s.kind] ?? s.type ?? "think",
        label: (s.prompt ?? s.label ?? s.id ?? `step ${i}`).slice(0, 80),
        deps: s.deps ?? (i ? [rawSteps[i - 1].id ?? `s${i - 1}`] : []),
        tokens: s.tokens ?? 4000, value: s.value ?? 1,
        uncertainty: s.uncertainty ?? 0.3, output: s.output ?? i === rawSteps.length - 1,
        meta: { kind: s.kind ?? "reasoning", prompt: s.prompt ?? String(task),
          tools: !!s.tools },
      }));
      const { plan, report } = compilePlan(createPlan({
        goal: String(task), budgetTokens: tokenBudget, nodes }));
      return { ...plan, steps: plan.nodes.map((n) => ({
        id: n.id, deps: n.deps, kind: n.meta?.kind ?? "reasoning",
        prompt: n.meta?.prompt ?? n.label, tokens: n.tokens, value: n.value,
        tools: n.meta?.tools, type: n.type })), compileReport: report };
    },
    replan(plan, event) {
      try {
        const next = replan(plan, event.type === "uncertain"
          ? { type: "failure", nodeId: event.stepId } : event);
        const p = next.plan ?? next;
        return { ...p, steps: (p.nodes ?? []).map((n) => ({
          id: n.id, deps: n.deps, kind: n.meta?.kind ?? "reasoning",
          prompt: n.meta?.prompt ?? n.label, tokens: n.tokens, value: n.value })) };
      } catch { return plan; } // replan failure keeps the honest partial plan
    },
  };
  const market = {
    allocate(plan, budget) {
      try {
        const a = allocateBudget(plan, budget);
        const rows = a.allocations ?? a.rows ?? a;
        if (Array.isArray(rows)) return Object.fromEntries(
          rows.map((r) => [r.id ?? r.nodeId, r.tokens ?? r.allocation ?? r.value]));
        return rows;
      } catch { return null; }
    },
  };
  const contextAdapter = {
    write(page) {
      try { contextOS.addPage({ type: "evidence",
        content: page.text || "(empty)", title: `step ${page.stepId}`,
        tags: [page.verified ? "verified" : "unverified"] }); } catch { /* dup/empty */ }
    },
    faultIn(query, budget) {
      try { return contextOS.query(String(query ?? ""),
        { budgetTokens: Math.min(budget, 32_000), limit: 12 }); }
      catch { return null; }
    },
    stats: () => contextOS.stats(),
    snapshot: () => contextOS.snapshot(),
    restore: () => false, // canonical restore is static (swap-backed); brain state re-derives
  };
  const memoryAdapter = {
    recall: (q, k) => { try { return memory.retrieve(q, { k }); } catch { return []; } },
    remember(ep) { try { memory.addEpisode({ title: ep.task?.slice(0, 80),
      content: ep.output, tags: [ep.verified ? "verified" : "unverified"],
      provenance: { model: ep.model, step: ep.step } }); } catch { /* tombstoned */ } },
    consolidate: () => { try { return memory.consolidate(); } catch { return null; } },
    snapshot: () => memory.snapshot(),
    restore: (s) => { try { return s ? memory.restore?.(s) : false; } catch { return false; } },
  };
  const verifierAdapter = {
    judge: async (claim, evidence) => {
      const payload = claim?.claim ?? claim;
      const r = await society.verify(payload, { evidence });
      const verdict = r.decision === "accept" ? "accept"
        : r.decision === "reject" ? "reject" : "unverified";
      return { verdict, confidence: Math.min(1, Math.abs(Number(r.margin) || 0)), raw: r };
    },
  };
  const resolvedToolRoot = resolveToolRoot({ toolRoot, calibrationHome, env });
  const registry = toolRegistry ?? createToolRegistry({ root: resolvedToolRoot, journal });
  const core = new IntelligenceCore({ models, executor, seed, tokenBudget,
    deadlineMs, contextOS: contextAdapter, compiler, memory: memoryAdapter,
    verifiers: verifierAdapter, market, toolRegistry: registry,
    calibrationHome, grantedPermissions });
  core.organs = { contextOS, memory, society, tools: registry, toolRoot: resolvedToolRoot };
  return core;
}
