/* Trajectory Compiler + deadline scheduler + token market (intelligence core).
 *
 * A task is compiled, not improvised. This module is the compiler backend for
 * agent trajectories: a task DAG intermediate representation (IR), a pass
 * pipeline that optimizes it (dead-code elimination, common-subexpression
 * dedup, bounded loop unrolling, speculation / verification / checkpoint
 * placement), a deadline-aware list scheduler that respects quota windows and
 * supports preemption/resume, and a token-economy market that auctions nodes
 * to model bids and allocates a token budget by marginal value. Replanning
 * rewrites the DAG on failure or observation instead of restarting blind.
 *
 * Pure JS ESM, no dependencies, deterministic: no wall clock, no randomness —
 * every time is injected by the caller, every tie is broken by node id, so
 * the same plan always compiles and schedules identically (replayable).
 * All passes are pure: inputs are never mutated.
 */

export const PLAN_VERSION = 1;
export const NODE_TYPES = Object.freeze(["think", "tool", "verify", "branch", "merge", "checkpoint"]);
export const NODE_STATUSES = Object.freeze(["pending", "running", "done", "failed", "cancelled"]);
const STRUCTURAL = new Set(["branch", "merge", "checkpoint"]);
const TERMINAL_BAD = new Set(["failed", "cancelled"]);

/* Per-type defaults. Tokens are the cost currency; estMs is derived from
 * tokens at a nominal generation rate unless the caller measured better. */
const TYPE_DEFAULTS = {
  think:      { tokens: 1000, msPerToken: 20, value: 1, uncertainty: 0.3 },
  tool:       { tokens: 200,  msPerToken: 2,  value: 1, uncertainty: 0.15 },
  verify:     { tokens: 400,  msPerToken: 10, value: 0.5, uncertainty: 0.1 },
  branch:     { tokens: 100,  msPerToken: 0.1, value: 0, uncertainty: 0.2 },
  merge:      { tokens: 50,   msPerToken: 0.2, value: 0, uncertainty: 0.05 },
  checkpoint: { tokens: 20,   msPerToken: 2.5, value: 0, uncertainty: 0.01 },
};
const FIXED_MS = { branch: 10, merge: 10, checkpoint: 50 };

/* ------------------------------------------------------------------ utils */

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const byIdAsc = (a, b) => String(a).localeCompare(String(b));

/** Canonical JSON: sorted keys, undefined dropped. Digest-stable. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort((a, b) => a.localeCompare(b));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/** FNV-1a 32-bit, hex. Content identity, not a security primitive. */
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export class PlanError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "PlanError";
    this.errors = errors;
  }
}

/* --------------------------------------------------------------------- IR */

/**
 * Normalize one node spec into canonical IR form. Accepts aliases
 * (cost/costTokens for tokens, durationMs for estMs) so producers in
 * different lanes converge on one shape. Unknown fields land in meta.
 */
export function createNode(spec = {}) {
  if (!isObj(spec)) throw new PlanError("node spec must be an object");
  const type = spec.type ?? "think";
  const d = TYPE_DEFAULTS[type] ?? TYPE_DEFAULTS.think;
  const tokens = Math.max(0, finite(spec.tokens ?? spec.costTokens ?? spec.cost, d.tokens));
  const estMs = Math.max(0, finite(
    spec.estMs ?? spec.durationMs,
    FIXED_MS[type] ?? Math.round(tokens * d.msPerToken),
  ));
  const known = new Set(["id", "type", "label", "deps", "tokens", "costTokens", "cost",
    "estMs", "durationMs", "value", "uncertainty", "sideEffect", "output",
    "minQuality", "modelHint", "status", "optional", "guard", "meta"]);
  const meta = { ...(isObj(spec.meta) ? clone(spec.meta) : {}) };
  for (const [k, v] of Object.entries(spec)) if (!known.has(k) && meta[k] === undefined) meta[k] = clone(v);
  return {
    id: spec.id != null ? String(spec.id) : null,
    type,
    label: spec.label != null ? String(spec.label) : (spec.id != null ? String(spec.id) : type),
    deps: [...new Set((Array.isArray(spec.deps) ? spec.deps : []).map(String))],
    tokens,
    estMs,
    value: Math.max(0, finite(spec.value, d.value)),
    uncertainty: clamp(finite(spec.uncertainty, d.uncertainty), 0, 1),
    sideEffect: spec.sideEffect === true,
    output: spec.output === true,
    optional: spec.optional === true,
    minQuality: clamp(finite(spec.minQuality, 0), 0, 1),
    modelHint: spec.modelHint != null ? String(spec.modelHint) : null,
    status: NODE_STATUSES.includes(spec.status) ? spec.status : "pending",
    guard: isObj(spec.guard) && spec.guard.branchId != null
      ? { branchId: String(spec.guard.branchId), arm: spec.guard.arm ?? true }
      : null,
    meta,
  };
}

/**
 * Build a plan. Nodes without ids get deterministic ids (n1, n2, ... in
 * declaration order, skipping collisions). The plan is plain JSON data.
 */
export function createPlan(spec = {}) {
  if (!isObj(spec)) throw new PlanError("plan spec must be an object");
  const nodes = (Array.isArray(spec.nodes) ? spec.nodes : []).map(createNode);
  const used = new Set(nodes.map((n) => n.id).filter(Boolean));
  let counter = 1;
  for (const n of nodes) {
    if (n.id) continue;
    while (used.has(`n${counter}`)) counter++;
    n.id = `n${counter}`;
    if (n.label === n.type) n.label = n.id;
    used.add(n.id);
  }
  return {
    version: PLAN_VERSION,
    id: spec.id != null ? String(spec.id) : "plan",
    goal: spec.goal != null ? String(spec.goal) : "",
    deadline: finite(spec.deadline, null),
    budgetTokens: finite(spec.budgetTokens ?? spec.budget, null),
    nodes,
    meta: isObj(spec.meta) ? clone(spec.meta) : {},
  };
}

export const nodeIndex = (plan) => new Map(plan.nodes.map((n) => [n.id, n]));
export const activeNodes = (plan) => plan.nodes.filter((n) => !TERMINAL_BAD.has(n.status));

/** id -> [dependent ids], declaration order. */
export function dependentsMap(plan) {
  const map = new Map(plan.nodes.map((n) => [n.id, []]));
  for (const n of plan.nodes) for (const dep of n.deps) if (map.has(dep)) map.get(dep).push(n.id);
  return map;
}

/** Transitive dependents of a node (its blast radius), topo-friendly set. */
export function downstreamOf(plan, nodeId) {
  const deps = dependentsMap(plan);
  const seen = new Set();
  const stack = [...(deps.get(nodeId) ?? [])];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(deps.get(id) ?? []));
  }
  return seen;
}

/** Transitive dependencies of a node. */
export function upstreamOf(plan, nodeId) {
  const idx = nodeIndex(plan);
  const seen = new Set();
  const stack = [...(idx.get(nodeId)?.deps ?? [])];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !idx.has(id)) continue;
    seen.add(id);
    stack.push(...idx.get(id).deps);
  }
  return seen;
}

/** One concrete cycle as [a, b, ..., a], or null. Iterative DFS. */
export function findCycle(plan) {
  const idx = nodeIndex(plan);
  const state = new Map(); // 1 = on stack, 2 = done
  for (const root of plan.nodes) {
    if (state.has(root.id)) continue;
    const stack = [{ id: root.id, next: 0 }];
    const path = [root.id];
    state.set(root.id, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const deps = (idx.get(frame.id)?.deps ?? []).filter((d) => idx.has(d));
      if (frame.next >= deps.length) {
        state.set(frame.id, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const dep = deps[frame.next++];
      if (state.get(dep) === 1) return [...path.slice(path.indexOf(dep)), dep];
      if (!state.has(dep)) {
        state.set(dep, 1);
        path.push(dep);
        stack.push({ id: dep, next: 0 });
      }
    }
  }
  return null;
}

/**
 * Topological order (deps before dependents), deterministic: among ready
 * nodes, declaration order wins. Throws PlanError naming the cycle.
 */
export function topoOrder(plan, { activeOnly = false } = {}) {
  const nodes = activeOnly ? activeNodes(plan) : plan.nodes;
  const ids = new Set(nodes.map((n) => n.id));
  const indegree = new Map(nodes.map((n) => [n.id, n.deps.filter((d) => ids.has(d)).length]));
  const dependents = dependentsMap(plan);
  const order = [];
  const ready = nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const next of dependents.get(id) ?? []) {
      if (!ids.has(next)) continue;
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) {
        // keep declaration order among newly-ready nodes
        const pos = nodes.findIndex((n) => n.id === next);
        let at = ready.length;
        while (at > 0 && nodes.findIndex((n) => n.id === ready[at - 1]) > pos) at--;
        ready.splice(at, 0, next);
      }
    }
  }
  if (order.length !== nodes.length) {
    const cycle = findCycle(plan);
    throw new PlanError(`plan has a dependency cycle: ${cycle ? cycle.join(" -> ") : "unknown"}`);
  }
  return order;
}

/* ------------------------------------------------------------- validation */

/**
 * Structural + semantic validation. Errors make the plan unexecutable;
 * warnings are smells a compiler pass or a human should look at.
 * Returns { ok, errors: [{code, nodeId?, message}], warnings: [...] }.
 */
export function validatePlan(plan, { startAt = 0 } = {}) {
  const errors = [];
  const warnings = [];
  const err = (code, message, nodeId) => errors.push({ code, message, ...(nodeId ? { nodeId } : {}) });
  const warn = (code, message, nodeId) => warnings.push({ code, message, ...(nodeId ? { nodeId } : {}) });
  if (!isObj(plan) || !Array.isArray(plan.nodes)) {
    return { ok: false, errors: [{ code: "not-a-plan", message: "plan must be an object with a nodes array" }], warnings };
  }
  if (plan.version !== undefined && plan.version !== PLAN_VERSION) {
    err("bad-version", `unsupported plan version ${plan.version} (expected ${PLAN_VERSION})`);
  }
  const seen = new Set();
  for (const n of plan.nodes) {
    if (!n.id) err("missing-id", "node without an id");
    else if (seen.has(n.id)) err("duplicate-id", `duplicate node id "${n.id}"`, n.id);
    seen.add(n.id);
    if (!NODE_TYPES.includes(n.type)) err("bad-type", `unknown node type "${n.type}"`, n.id);
    if (!(n.tokens >= 0) || !Number.isFinite(n.tokens)) err("bad-tokens", "tokens must be a finite number >= 0", n.id);
    if (!(n.estMs >= 0) || !Number.isFinite(n.estMs)) err("bad-duration", "estMs must be a finite number >= 0", n.id);
    if (!(n.value >= 0) || !Number.isFinite(n.value)) err("bad-value", "value must be a finite number >= 0", n.id);
    if (!(n.uncertainty >= 0 && n.uncertainty <= 1)) err("bad-uncertainty", "uncertainty must be in [0, 1]", n.id);
    if (n.deps?.includes(n.id)) err("self-dep", "node depends on itself", n.id);
    for (const dep of n.deps ?? []) if (!seen.has(dep) && !plan.nodes.some((m) => m.id === dep)) {
      err("unknown-dep", `depends on unknown node "${dep}"`, n.id);
    }
    if (n.guard && !plan.nodes.some((m) => m.id === n.guard.branchId)) {
      err("unknown-guard", `guard references unknown branch "${n.guard.branchId}"`, n.id);
    }
    const loop = n.meta?.loop;
    if (loop !== undefined) {
      if (!isObj(loop) || !(loop.iterations >= 1)) err("bad-loop", "meta.loop.iterations must be >= 1", n.id);
      if (isObj(loop) && loop.maxIterations !== undefined && loop.maxIterations < 1) {
        err("bad-loop", "meta.loop.maxIterations must be >= 1", n.id);
      }
    }
  }
  const cycle = errors.length ? null : findCycle(plan);
  if (cycle) err("cycle", `dependency cycle: ${cycle.join(" -> ")}`);
  if (!errors.length) {
    const dependents = dependentsMap(plan);
    const idx = nodeIndex(plan);
    for (const n of plan.nodes) {
      if (TERMINAL_BAD.has(n.status)) continue;
      const kids = (dependents.get(n.id) ?? []).filter((id) => !TERMINAL_BAD.has(idx.get(id).status));
      if (n.type === "merge" && n.deps.length < 2) warn("merge-arity", "merge with fewer than 2 deps joins nothing", n.id);
      if (n.type === "branch" && kids.length === 0) warn("branch-sink", "branch decides nothing: no dependents", n.id);
      if (n.type === "verify" && n.deps.length === 0) warn("verify-nothing", "verify node has nothing to verify", n.id);
      if (n.type === "checkpoint" && kids.length === 0 && !n.output) warn("checkpoint-sink", "checkpoint at a sink saves state nobody resumes from", n.id);
      if (n.type === "think" && n.tokens === 0) warn("free-think", "think node budgeted 0 tokens", n.id);
      if (!STRUCTURAL.has(n.type) && n.uncertainty >= 0.6 && !n.output
          && !kids.some((id) => idx.get(id).type === "verify")) {
        warn("unverified-risk", `uncertainty ${n.uncertainty} with no verify dependent`, n.id);
      }
      if (n.deps.length === 0 && kids.length === 0 && plan.nodes.length > 1 && !n.output) {
        warn("isolated", "node is disconnected from the rest of the plan", n.id);
      }
    }
    const metrics = estimatePlan(plan);
    if (plan.budgetTokens != null && metrics.totalTokens > plan.budgetTokens) {
      warn("over-budget", `plan costs ${metrics.totalTokens} tokens, budget is ${plan.budgetTokens}`);
    }
    if (plan.deadline != null && startAt + metrics.criticalPathMs > plan.deadline) {
      warn("deadline-infeasible",
        `critical path ${metrics.criticalPathMs}ms cannot fit before deadline ${plan.deadline} from ${startAt}`);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function assertValid(plan) {
  const { ok, errors } = validatePlan(plan);
  if (!ok) throw new PlanError(`invalid plan: ${errors.map((e) => e.message).join("; ")}`, errors);
}

/* --------------------------------------------------------------- analysis */

/** Expected value of a node: value discounted by its own uncertainty. */
export const expectedValue = (node) => node.value * (1 - node.uncertainty);
/** Value per token — the density every greedy decision here ranks by. */
export const valueDensity = (node) => expectedValue(node) / Math.max(1, node.tokens);

/**
 * Critical-path analysis over active nodes (failed/cancelled excluded).
 * durationOf(node) overrides estMs (e.g. a faster assigned model).
 * Returns path, length, per-node earliest/latest windows, slack, and the
 * upward rank (longest path from node to a sink, inclusive) used as the
 * scheduler's list priority.
 */
export function criticalPath(plan, { durationOf = null, deadline = null } = {}) {
  const dur = (n) => Math.max(0, finite(durationOf?.(n), n.estMs));
  const order = topoOrder(plan, { activeOnly: true });
  const idx = nodeIndex(plan);
  const dependents = dependentsMap(plan);
  const active = new Set(order);
  const earliestStart = {}, earliestFinish = {}, predecessor = {};
  for (const id of order) {
    const node = idx.get(id);
    let start = 0, pred = null;
    for (const dep of node.deps) {
      if (active.has(dep) && earliestFinish[dep] >= start) { start = earliestFinish[dep]; pred = dep; }
    }
    earliestStart[id] = start;
    earliestFinish[id] = start + dur(node);
    predecessor[id] = pred;
  }
  const length = order.reduce((m, id) => Math.max(m, earliestFinish[id]), 0);
  const horizon = deadline ?? length;
  const latestFinish = {}, latestStart = {}, rank = {};
  for (const id of [...order].reverse()) {
    const node = idx.get(id);
    const kids = (dependents.get(id) ?? []).filter((k) => active.has(k));
    latestFinish[id] = kids.length ? Math.min(...kids.map((k) => latestStart[k])) : horizon;
    latestStart[id] = latestFinish[id] - dur(node);
    rank[id] = dur(node) + (kids.length ? Math.max(...kids.map((k) => rank[k])) : 0);
  }
  const slack = {};
  for (const id of order) slack[id] = latestStart[id] - earliestStart[id];
  let tail = order.find((id) => earliestFinish[id] === length) ?? null;
  const path = [];
  while (tail) { path.unshift(tail); tail = predecessor[tail]; }
  return { path, length, earliestStart, earliestFinish, latestStart, latestFinish, slack, rank };
}

/** Whole-plan estimates: cost, value, risk, shape. */
export function estimatePlan(plan) {
  const active = activeNodes(plan);
  const cp = active.length ? criticalPath(plan) : { path: [], length: 0 };
  const byType = {};
  for (const n of active) byType[n.type] = (byType[n.type] ?? 0) + 1;
  const totalTokens = active.reduce((s, n) => s + n.tokens, 0);
  const totalValue = active.reduce((s, n) => s + n.value, 0);
  const totalExpectedValue = active.reduce((s, n) => s + expectedValue(n), 0);
  // P(all succeed) under independence; a floor, since failures correlate.
  const successProb = active.reduce((p, n) => p * (1 - n.uncertainty), 1);
  return {
    nodeCount: active.length,
    byType,
    totalTokens,
    totalValue,
    totalExpectedValue,
    criticalPathMs: cp.length,
    criticalPath: cp.path,
    successProb,
    outputs: active.filter((n) => n.output).map((n) => n.id),
    sideEffects: active.filter((n) => n.sideEffect).map((n) => n.id),
  };
}

/* ---------------------------------------------------------- compiler core */

const clonePlan = (plan) => ({ ...clone(plan), nodes: plan.nodes.map((n) => clone(n)) });

function uniqueId(plan, base) {
  const used = new Set(plan.nodes.map((n) => n.id));
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/** Point every dependent of `fromId` at `toId` instead (deduped, no self). */
function rewireDependents(plan, fromId, toId) {
  for (const n of plan.nodes) {
    if (n.id === toId || !n.deps.includes(fromId)) continue;
    n.deps = [...new Set(n.deps.map((d) => (d === fromId ? toId : d)))].filter((d) => d !== n.id);
  }
}

/**
 * Splice `inserted` between `nodeId` and its dependents. If the node was a
 * plan output and now has a successor, the output flag moves downstream —
 * the plan's product is whatever comes last.
 */
function insertAfter(plan, nodeId, inserted) {
  const idx = nodeIndex(plan);
  const node = idx.get(nodeId);
  inserted.deps = [nodeId];
  plan.nodes.push(inserted);
  rewireDependents(plan, nodeId, inserted.id);
  if (node.output) { node.output = false; inserted.output = true; }
  return inserted;
}

const passResult = (name, plan, changes) => ({ name, plan, changes });

/* ------------------------------------------------------------- DCE pass */

/**
 * Dead-code elimination. Live roots: output nodes, side-effecting nodes
 * (the world must see them happen), and sinks carrying value. Everything
 * upstream of a live node is live. Nodes guarded by a decided branch arm
 * that lost are dead regardless, and their dependents are rewired onto the
 * branch itself so the graph stays connected. Failed/cancelled nodes are
 * dead by definition. Returns the pruned plan + removed ids.
 */
export function passDeadCode(plan) {
  assertValid(plan);
  const next = clonePlan(plan);
  const idx = nodeIndex(next);
  const dependents = dependentsMap(next);
  const guardDead = new Set();
  for (const n of next.nodes) {
    if (!n.guard) continue;
    const branch = idx.get(n.guard.branchId);
    if (branch && branch.meta?.decided !== undefined && branch.meta.decided !== n.guard.arm) {
      guardDead.add(n.id);
    }
  }
  // Guard death is transitive downstream through guarded chains.
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of next.nodes) {
      if (!guardDead.has(n.id) && n.deps.length && n.deps.every((d) => guardDead.has(d))
          && n.guard && guardDead.has(n.guard.branchId) === false
          && n.deps.some((d) => idx.get(d)?.guard)) {
        guardDead.add(n.id); grew = true;
      }
    }
  }
  const live = new Set();
  const stack = [];
  for (const n of next.nodes) {
    if (TERMINAL_BAD.has(n.status) || guardDead.has(n.id)) continue;
    const isSink = (dependents.get(n.id) ?? []).every((id) => TERMINAL_BAD.has(idx.get(id).status) || guardDead.has(id));
    if (n.output || n.sideEffect || (isSink && n.value > 0)) stack.push(n.id);
  }
  while (stack.length) {
    const id = stack.pop();
    if (live.has(id) || guardDead.has(id)) continue;
    const node = idx.get(id);
    if (!node || TERMINAL_BAD.has(node.status)) continue;
    live.add(id);
    stack.push(...node.deps);
    if (node.guard) stack.push(node.guard.branchId);
  }
  const removed = next.nodes.filter((n) => !live.has(n.id)).map((n) => n.id);
  for (const n of next.nodes) {
    if (!live.has(n.id)) continue;
    n.deps = [...new Set(n.deps.flatMap((d) => {
      if (live.has(d)) return [d];
      const dead = idx.get(d);
      // A live node that depended on a guard-dead node now depends on the
      // branch that decided against it (the decision is the real input).
      if (dead?.guard && live.has(dead.guard.branchId)) return [dead.guard.branchId];
      return [];
    }))].filter((d) => d !== n.id);
  }
  next.nodes = next.nodes.filter((n) => live.has(n.id));
  return passResult("dead-code", next, { removed, guardPruned: [...guardDead].filter((id) => removed.includes(id)) });
}

/* ------------------------------------------------------------- CSE pass */

/**
 * Structural signature: type + work identity + signatures of inputs, so two
 * nodes are common subexpressions only if they compute the same thing from
 * the same inputs. Work identity is meta.signature, else prompt/tool+args,
 * else the label. Only pure think/tool nodes participate — deduping a
 * side effect would change the world, not just the bill.
 */
export function nodeSignature(plan, nodeId, memo = new Map()) {
  if (memo.has(nodeId)) return memo.get(nodeId);
  const idx = nodeIndex(plan);
  const node = idx.get(nodeId);
  if (!node) throw new PlanError(`unknown node "${nodeId}"`);
  memo.set(nodeId, "…"); // cycle guard; validatePlan rejects cycles upstream
  const work = node.meta?.signature
    ?? (node.meta?.tool !== undefined ? { tool: node.meta.tool, args: node.meta.args ?? null }
      : node.meta?.prompt !== undefined ? { prompt: node.meta.prompt }
      : { label: node.label });
  const inputs = node.deps.map((d) => nodeSignature(plan, d, memo)).sort();
  const sig = fnv1a(stableStringify({ type: node.type, work, inputs }));
  memo.set(nodeId, sig);
  return sig;
}

/**
 * Common-subexpression elimination: keep the first (topo-earliest) node of
 * each signature class, rewire dependents of duplicates onto it, drop the
 * duplicates. The keeper inherits the max value/output flag of the class.
 */
export function passCommonSubexpression(plan) {
  assertValid(plan);
  const next = clonePlan(plan);
  const idx = nodeIndex(next);
  const memo = new Map();
  const keeperBySig = new Map();
  const merged = {}; // duplicateId -> keeperId
  for (const id of topoOrder(next)) {
    const node = idx.get(id);
    if (!["think", "tool"].includes(node.type) || node.sideEffect || node.meta?.pure === false) continue;
    if (TERMINAL_BAD.has(node.status)) continue;
    const sig = nodeSignature(next, id, memo);
    const keeper = keeperBySig.get(sig);
    if (!keeper) { keeperBySig.set(sig, id); continue; }
    merged[id] = keeper;
    const keep = idx.get(keeper);
    keep.value = Math.max(keep.value, node.value);
    keep.output = keep.output || node.output;
    keep.uncertainty = Math.min(keep.uncertainty, node.uncertainty);
  }
  for (const [dup, keeper] of Object.entries(merged)) rewireDependents(next, dup, keeper);
  next.nodes = next.nodes.filter((n) => !(n.id in merged));
  const savedTokens = Object.keys(merged).reduce((s, id) => s + idx.get(id).tokens, 0);
  return passResult("common-subexpression", next, { merged, savedTokens });
}

/* ----------------------------------------------------- loop unroll pass */

/**
 * Bounded loop unrolling. A node with meta.loop = { iterations,
 * maxIterations?, perIteration? } becomes a chain of single-iteration
 * copies so the scheduler/market see real work instead of a black box.
 * Unrolling is capped (default 8, hard 64): beyond the cap the remainder
 * stays as one residual loop node carrying its bound, so compile time and
 * plan size stay predictable. Cost/value split across iterations unless
 * perIteration says the node's figures already are per-iteration.
 * Uncertainty compounds: per-copy u' satisfies (1-u')^k = 1-u.
 */
export function passLoopUnroll(plan, { maxUnroll = 8 } = {}) {
  assertValid(plan);
  const cap = clamp(Math.floor(finite(maxUnroll, 8)), 1, 64);
  const next = clonePlan(plan);
  const unrolled = [];
  for (const node of [...next.nodes]) {
    const loop = node.meta?.loop;
    if (!isObj(loop) || !(loop.iterations > 1)) continue;
    if (STRUCTURAL.has(node.type) || TERMINAL_BAD.has(node.status)) continue;
    const bound = Math.max(1, Math.floor(finite(loop.maxIterations, loop.iterations)));
    const total = Math.min(Math.floor(loop.iterations), bound);
    const copies = Math.min(total, cap);
    const residual = total - copies;
    const per = loop.perIteration === true;
    const chainIds = [];
    let prevDeps = node.deps;
    for (let i = 0; i < copies; i++) {
      const copy = clone(node);
      copy.id = uniqueId(next, `${node.id}#${i}`);
      copy.label = `${node.label} [${i + 1}/${total}]`;
      copy.deps = [...prevDeps];
      copy.output = false;
      copy.tokens = per ? node.tokens : Math.ceil(node.tokens / total);
      copy.estMs = per ? node.estMs : Math.ceil(node.estMs / total);
      copy.value = per ? node.value : node.value / total;
      copy.uncertainty = 1 - Math.pow(1 - node.uncertainty, 1 / total);
      copy.meta = { ...clone(node.meta), loopIteration: i, unrolledFrom: node.id };
      delete copy.meta.loop;
      next.nodes.push(copy);
      chainIds.push(copy.id);
      prevDeps = [copy.id];
    }
    let tailId = chainIds[chainIds.length - 1];
    if (residual > 0) {
      const rest = clone(node);
      rest.id = uniqueId(next, `${node.id}#rest`);
      rest.label = `${node.label} [${copies + 1}..${total}]`;
      rest.deps = [tailId];
      rest.output = false;
      rest.tokens = per ? node.tokens * residual : Math.ceil((node.tokens * residual) / total);
      rest.estMs = per ? node.estMs * residual : Math.ceil((node.estMs * residual) / total);
      rest.value = per ? node.value * residual : (node.value * residual) / total;
      rest.uncertainty = 1 - Math.pow(1 - node.uncertainty, residual / total);
      rest.meta = { ...clone(node.meta), loop: { ...loop, iterations: residual }, unrolledFrom: node.id, residualLoop: true };
      next.nodes.push(rest);
      chainIds.push(rest.id);
      tailId = rest.id;
    }
    const tail = next.nodes.find((n) => n.id === tailId);
    tail.output = node.output;
    rewireDependents(next, node.id, tailId);
    next.nodes = next.nodes.filter((n) => n.id !== node.id);
    unrolled.push({ from: node.id, into: chainIds, iterations: total, residual });
  }
  return passResult("loop-unroll", next, { unrolled });
}

/* ------------------------------------------------------ speculation pass */

/**
 * Speculation insertion (hedged execution). For high-uncertainty,
 * high-value nodes on/near the critical path, insert a speculative twin
 * running the same inputs plus a merge that takes whichever result lands
 * first / verifies. Only where the expected gain beats the token cost:
 *   gain = uncertainty * value  vs  cost = tokens * tokenPrice
 * Side-effecting nodes are never speculated unless meta.idempotent.
 * Deterministic: candidates ranked by gain/cost, capped count, and an
 * optional speculation token budget.
 */
export function passSpeculation(plan, {
  minUncertainty = 0.4, maxSpeculations = 4, tokenPrice = 0.001,
  speculationBudgetTokens = Infinity, criticalSlackMs = Infinity,
} = {}) {
  assertValid(plan);
  const next = clonePlan(plan);
  const cp = criticalPath(next);
  const idx = nodeIndex(next);
  const candidates = next.nodes
    .filter((n) => ["think", "tool"].includes(n.type) && !TERMINAL_BAD.has(n.status)
      && n.uncertainty >= minUncertainty
      && (!n.sideEffect || n.meta?.idempotent === true)
      && n.meta?.speculativeOf === undefined
      && (cp.slack[n.id] ?? Infinity) <= criticalSlackMs)
    .map((n) => ({ node: n, gain: n.uncertainty * n.value, cost: n.tokens * tokenPrice }))
    .filter((c) => c.gain > c.cost)
    .sort((a, b) => (b.gain / Math.max(b.cost, 1e-9)) - (a.gain / Math.max(a.cost, 1e-9)) || byIdAsc(a.node.id, b.node.id));
  const inserted = [];
  let spent = 0;
  for (const { node, gain } of candidates) {
    if (inserted.length >= maxSpeculations) break;
    if (spent + node.tokens > speculationBudgetTokens) continue;
    if (!idx.has(node.id)) continue;
    const twin = clone(node);
    twin.id = uniqueId(next, `${node.id}~spec`);
    twin.label = `${node.label} (speculative)`;
    twin.output = false;
    twin.meta = { ...clone(node.meta), speculativeOf: node.id, hedged: true };
    next.nodes.push(twin);
    const merge = createNode({
      id: uniqueId(next, `${node.id}~race`), type: "merge",
      label: `first of ${node.label}`, deps: [node.id, twin.id],
      meta: { raceOf: node.id, speculative: true },
    });
    // Dependents (and output flag) move to the merge; twin keeps raw deps.
    const original = idx.get(node.id);
    const wasOutput = original.output;
    original.output = false;
    merge.output = wasOutput;
    next.nodes.push(merge);
    rewireDependents(next, node.id, merge.id);
    merge.deps = [node.id, twin.id];
    spent += node.tokens;
    inserted.push({ nodeId: node.id, twinId: twin.id, mergeId: merge.id, expectedGain: gain, costTokens: node.tokens });
  }
  return passResult("speculation", next, { inserted, spentTokens: spent });
}

/* ----------------------------------------------------- verification pass */

/**
 * Verification placement. Insert a verify node after work whose failure
 * would be expensive to discover late: score = uncertainty * value, plus
 * a side-effect bonus (irreversible actions get checked). Skips nodes that
 * already feed a verify, structural nodes, and — unless requireFinal —
 * pure sinks with no downstream to protect. Verify cost is a fraction of
 * the checked node's tokens, uncertainty low (checking is easier than doing).
 */
export function passVerification(plan, {
  threshold = 1, maxInsertions = 16, verifyCostFraction = 0.35, requireFinal = false,
} = {}) {
  assertValid(plan);
  const next = clonePlan(plan);
  const dependents = dependentsMap(next);
  const idx = nodeIndex(next);
  const scored = next.nodes
    .filter((n) => !STRUCTURAL.has(n.type) && n.type !== "verify" && !TERMINAL_BAD.has(n.status))
    .map((n) => ({
      node: n,
      score: n.uncertainty * Math.max(n.value, 0.1) + (n.sideEffect ? 0.3 : 0),
      kids: (dependents.get(n.id) ?? []).filter((id) => !TERMINAL_BAD.has(idx.get(id).status)),
    }))
    .filter(({ node, score, kids }) => score >= threshold
      && !kids.some((id) => idx.get(id).type === "verify")
      && (kids.length > 0 || (requireFinal && node.output)))
    .sort((a, b) => b.score - a.score || byIdAsc(a.node.id, b.node.id))
    .slice(0, maxInsertions);
  const inserted = [];
  for (const { node, score } of scored) {
    const verify = createNode({
      id: uniqueId(next, `${node.id}~verify`), type: "verify",
      label: `verify ${node.label}`,
      tokens: Math.max(20, Math.round(node.tokens * verifyCostFraction)),
      value: node.value * 0.25,
      uncertainty: Math.min(0.1, node.uncertainty / 3),
      minQuality: node.minQuality,
      meta: { verifies: node.id, placementScore: score },
    });
    insertAfter(next, node.id, verify);
    inserted.push({ nodeId: node.id, verifyId: verify.id, score, costTokens: verify.tokens });
  }
  return passResult("verification", next, { inserted });
}

/* ------------------------------------------------------ checkpoint pass */

/**
 * Checkpoint placement. Walk the DAG tracking tokens of work since the
 * last checkpoint on the longest incoming path; when a node's completion
 * crosses the interval (or it precedes an irreversible side effect, or it
 * is a merge join worth snapshotting), splice a checkpoint after it.
 * Bounds lost work on crash/preemption to ~one interval. Never stacks two
 * checkpoints, never checkpoints a sink, caps total insertions.
 */
export function passCheckpoints(plan, {
  intervalTokens = 4000, maxInsertions = 16, beforeSideEffects = true,
} = {}) {
  assertValid(plan);
  const next = clonePlan(plan);
  const order = topoOrder(next, { activeOnly: true });
  const idx = nodeIndex(next);
  const dependents = dependentsMap(next);
  const sinceCheckpoint = {};
  const wanted = [];
  for (const id of order) {
    const node = idx.get(id);
    const incoming = node.deps.filter((d) => d in sinceCheckpoint);
    const base = node.type === "checkpoint" ? 0
      : (incoming.length ? Math.max(...incoming.map((d) => sinceCheckpoint[d])) : 0);
    sinceCheckpoint[id] = base + node.tokens;
    const kids = (dependents.get(id) ?? []).filter((k) => !TERMINAL_BAD.has(idx.get(k).status));
    if (!kids.length || node.type === "checkpoint") continue;
    const feedsSideEffect = beforeSideEffects && kids.some((k) => idx.get(k).sideEffect);
    const isJoin = node.type === "merge" && node.deps.length >= 2;
    if (sinceCheckpoint[id] >= intervalTokens || feedsSideEffect || (isJoin && sinceCheckpoint[id] >= intervalTokens / 2)) {
      wanted.push({ nodeId: id, reason: feedsSideEffect ? "before-side-effect" : isJoin ? "merge-join" : "interval", accrued: sinceCheckpoint[id] });
      sinceCheckpoint[id] = 0;
      if (wanted.length >= maxInsertions) break;
    }
  }
  const inserted = [];
  for (const w of wanted) {
    const node = idx.get(w.nodeId);
    const kids = dependentsMap(next).get(w.nodeId) ?? [];
    if (kids.some((k) => nodeIndex(next).get(k)?.type === "checkpoint")) continue;
    const checkpoint = createNode({
      id: uniqueId(next, `${w.nodeId}~ckpt`), type: "checkpoint",
      label: `checkpoint after ${node.label}`,
      meta: { checkpointOf: w.nodeId, reason: w.reason, accruedTokens: w.accrued },
    });
    insertAfter(next, w.nodeId, checkpoint);
    inserted.push({ nodeId: w.nodeId, checkpointId: checkpoint.id, reason: w.reason });
  }
  return passResult("checkpoint", next, { inserted });
}

/* --------------------------------------------------------- compilePlan */

/**
 * Full pipeline: unroll -> CSE -> DCE -> speculation -> verification ->
 * checkpoint -> DCE again (placement can orphan nothing, but decided
 * guards introduced upstream get swept). Each pass can be tuned or
 * disabled via options.passes = { speculation: false | {...} }.
 * Returns { plan, report } with per-pass changes and before/after metrics.
 */
export function compilePlan(plan, options = {}) {
  assertValid(plan);
  const before = estimatePlan(plan);
  const opts = options.passes ?? {};
  const pipeline = [
    ["loop-unroll", (p) => passLoopUnroll(p, isObj(opts.loopUnroll) ? opts.loopUnroll : {})],
    ["common-subexpression", (p) => passCommonSubexpression(p)],
    ["dead-code", (p) => passDeadCode(p)],
    ["speculation", (p) => passSpeculation(p, isObj(opts.speculation) ? opts.speculation : {})],
    ["verification", (p) => passVerification(p, isObj(opts.verification) ? opts.verification : {})],
    ["checkpoint", (p) => passCheckpoints(p, isObj(opts.checkpoint) ? opts.checkpoint : {})],
    ["dead-code-final", (p) => ({ ...passDeadCode(p), name: "dead-code-final" })],
  ];
  const aliases = { loopUnroll: "loop-unroll", commonSubexpression: "common-subexpression", deadCode: "dead-code" };
  const disabled = new Set(Object.entries(opts).filter(([, v]) => v === false)
    .flatMap(([k]) => [k, aliases[k] ?? k]));
  let current = createPlan(clone(plan));
  const passes = [];
  for (const [name, run] of pipeline) {
    const key = name.replace(/-final$/, "");
    if (disabled.has(key) || disabled.has(name)) { passes.push({ name, skipped: true }); continue; }
    const result = run(current);
    current = result.plan;
    passes.push({ name, changes: result.changes, nodeCount: current.nodes.length });
  }
  const validation = validatePlan(current);
  if (!validation.ok) throw new PlanError("compiler produced an invalid plan", validation.errors);
  return {
    plan: current,
    report: { before, after: estimatePlan(current), passes, warnings: validation.warnings },
  };
}

/* -------------------------------------------------------------- scheduler */

/**
 * Deadline-aware list scheduling.
 *
 * Event-driven simulation: at any instant, ready nodes (deps finished) are
 * started in priority order — upward rank (critical-path length to a sink)
 * first, then least slack against the deadline, then value density, then
 * id — until worker slots or the current quota window fill up. Time then
 * jumps to the next event (a finish, or the next quota window opening).
 *
 * Quota windows: [{ start, end, tokenCap, concurrency? }] in the same clock
 * as startAt/deadline. A node's tokens are charged to the window it starts
 * in; if the window cannot afford it, the node waits for the next window.
 * Outside every window nothing starts. A node larger than every window's
 * cap is reported unschedulable unless allowQuotaOverdraft.
 *
 * Deadline shedding (opt-in): if the critical path cannot fit, optional
 * nodes (or, with shedAny, any non-output work node) are dropped lowest
 * value-density first, dependents rewired around them, until it fits or
 * nothing droppable remains. Dropped work is reported, never silent.
 *
 * durationOf(node) overrides estMs (assigned-model speed, resumed partial
 * work). completedIds are treated as already finished at startAt.
 */
export function schedulePlan(plan, options = {}) {
  assertValid(plan);
  const {
    startAt = 0, deadline = plan.deadline ?? null, concurrency = 2,
    quotaWindows = null, durationOf = null, completedIds = [],
    shedToDeadline = false, shedAny = false, allowQuotaOverdraft = false,
  } = options;
  let work = clonePlan(plan);
  const dropped = [];
  const dur = (n) => Math.max(0, finite(durationOf?.(n), n.estMs));

  if (shedToDeadline && deadline != null) {
    for (;;) {
      const cp = criticalPath(work, { durationOf: dur });
      // Resource-constrained makespan, not just the critical path: with
      // one worker, off-path work still delays the deadline.
      const trial = schedulePlan(work, {
        startAt, deadline, concurrency, quotaWindows, durationOf: dur,
        completedIds, allowQuotaOverdraft,
      });
      if (trial.makespan <= deadline && trial.unscheduled.length === 0) break;
      const onPath = new Set(cp.path);
      const idx = nodeIndex(work);
      const candidates = activeNodes(work)
        .filter((n) => !n.output && !STRUCTURAL.has(n.type) && !onPath.has(n.id)
          && (n.optional || shedAny) && !completedIds.includes(n.id))
        .sort((a, b) => valueDensity(a) - valueDensity(b) || byIdAsc(a.id, b.id));
      if (!candidates.length) break;
      const victim = candidates[0];
      for (const n of work.nodes) {
        if (!n.deps.includes(victim.id)) continue;
        n.deps = [...new Set([...n.deps.filter((d) => d !== victim.id), ...victim.deps])]
          .filter((d) => d !== n.id && idx.has(d));
      }
      work.nodes = work.nodes.filter((n) => n.id !== victim.id);
      dropped.push({ nodeId: victim.id, reason: "deadline-shed", valueDensity: valueDensity(victim) });
    }
  }

  const windows = quotaWindows
    ? [...quotaWindows].map((w, i) => ({
        index: i, start: finite(w.start, startAt), end: finite(w.end, Infinity),
        tokenCap: finite(w.tokenCap, Infinity),
        concurrency: Math.max(1, Math.floor(finite(w.concurrency, concurrency))),
        tokensUsed: 0,
      })).sort((a, b) => a.start - b.start)
    : null;
  const windowAt = (t) => windows?.find((w) => t >= w.start && t < w.end) ?? null;

  const idx = nodeIndex(work);
  const cp = criticalPath(work, { durationOf: dur, deadline: deadline != null ? deadline - startAt : null });
  const pending = new Set(activeNodes(work).map((n) => n.id).filter((id) => !completedIds.includes(id)));
  const finishedAt = new Map(completedIds.filter((id) => idx.has(id)).map((id) => [id, startAt]));
  const assignments = [];
  const unscheduled = [];
  let running = []; // { nodeId, finish, worker }
  const freeWorkers = new Set(Array.from({ length: Math.max(1, concurrency) }, (_, i) => i));
  let now = startAt;
  let guard = 0;
  const maxIterations = 10000 + pending.size * 100;

  const priority = (a, b) => (cp.rank[b] - cp.rank[a])
    || ((cp.slack[a] ?? Infinity) - (cp.slack[b] ?? Infinity))
    || (valueDensity(idx.get(b)) - valueDensity(idx.get(a)))
    || byIdAsc(a, b);

  while ((pending.size || running.length) && guard++ < maxIterations) {
    // Retire finished work.
    for (const r of running.filter((r) => r.finish <= now)) {
      finishedAt.set(r.nodeId, r.finish);
      freeWorkers.add(r.worker);
    }
    running = running.filter((r) => r.finish > now);

    const win = windows ? windowAt(now) : null;
    const slotCap = windows ? (win ? Math.min(concurrency, win.concurrency) : 0) : concurrency;
    const ready = [...pending]
      .filter((id) => idx.get(id).deps.every((d) => finishedAt.has(d) || !idx.has(d)
        || TERMINAL_BAD.has(idx.get(d).status)))
      .sort(priority);

    let startedAny = false;
    for (const id of ready) {
      if (running.length >= slotCap || freeWorkers.size === 0) break;
      const node = idx.get(id);
      if (windows) {
        if (!win) break;
        const fits = win.tokensUsed + node.tokens <= win.tokenCap;
        if (!fits && allowQuotaOverdraft
            && windows.some((w) => w.start > now && node.tokens <= w.tokenCap)) {
          continue; // a future window can afford it; overdraft is last resort
        }
        if (!fits && !allowQuotaOverdraft) {
          const futureFits = windows.some((w) => w.start > now && node.tokens <= w.tokenCap);
          if (futureFits) continue; // wait; a smaller ready node may fit now
          // No future window can afford it: say exactly why. Tokens used
          // in a window only grow, so waiting here cannot help.
          pending.delete(id);
          unscheduled.push({
            nodeId: id,
            reason: windows.every((w) => node.tokens > w.tokenCap)
              ? "exceeds-quota-window" : "quota-exhausted",
            tokens: node.tokens,
          });
          startedAny = true; // progress: keep loop moving
          continue;
        }
        // Overdraft allowed: start now, charging the window past its cap
        // on the record (quota[].tokensUsed shows the overage).
        win.tokensUsed += node.tokens;
      }
      const worker = Math.min(...freeWorkers);
      freeWorkers.delete(worker);
      const finish = now + dur(node);
      assignments.push({
        nodeId: id, worker, start: now, finish, durationMs: dur(node),
        tokens: node.tokens, windowIndex: win ? win.index : null,
        slackMs: cp.slack[id] ?? null, onCriticalPath: cp.path.includes(id),
      });
      pending.delete(id);
      startedAny = true;
      if (finish <= now) { finishedAt.set(id, finish); freeWorkers.add(worker); }
      else running.push({ nodeId: id, finish, worker });
    }
    if (!pending.size && !running.length) break;
    // Zero-duration completions may have unblocked more work at this same
    // instant; only advance time when nothing else can start now.
    const winNow = windows ? windowAt(now) : null;
    const capNow = windows ? (winNow ? Math.min(concurrency, winNow.concurrency) : 0) : concurrency;
    const canStartNow = running.length < capNow && freeWorkers.size > 0 && [...pending].some((id) => {
      const node = idx.get(id);
      return node.deps.every((d) => finishedAt.has(d) || !idx.has(d) || TERMINAL_BAD.has(idx.get(d).status))
        && (!windows || (winNow && (winNow.tokensUsed + node.tokens <= winNow.tokenCap
          || (allowQuotaOverdraft && !windows.some((w) => w.start > now && node.tokens <= w.tokenCap)))));
    });
    if (canStartNow) continue;

    // Advance to the next event that could change readiness.
    const events = [];
    for (const r of running) if (r.finish > now) events.push(r.finish);
    if (windows) for (const w of windows) if (w.start > now) events.push(w.start);
    if (!events.length) {
      // Nothing running, no future window: remaining work is quota-blocked
      // or waiting on unscheduled deps. Report precisely, never spin.
      for (const id of [...pending].sort(byIdAsc)) {
        const blockedBy = idx.get(id).deps.filter((d) => pending.has(d) || unscheduled.some((u) => u.nodeId === d));
        unscheduled.push({
          nodeId: id,
          reason: blockedBy.length ? "blocked-by-unscheduled" : "quota-exhausted",
          ...(blockedBy.length ? { blockedBy } : {}),
        });
      }
      pending.clear();
      break;
    }
    const nextEvent = Math.min(...events);
    if (nextEvent <= now && !startedAny) break; // defensive; should not happen
    now = Math.max(now, nextEvent);
  }

  const makespan = assignments.reduce((m, a) => Math.max(m, a.finish), startAt);
  const busyMs = assignments.reduce((s, a) => s + a.durationMs, 0);
  return {
    assignments: assignments.sort((a, b) => a.start - b.start || a.worker - b.worker || byIdAsc(a.nodeId, b.nodeId)),
    startAt,
    makespan,
    deadline,
    deadlineMet: deadline == null ? null : makespan <= deadline && unscheduled.length === 0,
    slackMs: deadline == null ? null : deadline - makespan,
    criticalPath: cp.path,
    criticalPathMs: cp.length,
    utilization: makespan > startAt ? busyMs / ((makespan - startAt) * Math.max(1, concurrency)) : 0,
    totalTokens: assignments.reduce((s, a) => s + a.tokens, 0),
    quota: windows ? windows.map(({ index, start, end, tokenCap, tokensUsed }) =>
      ({ index, start, end, tokenCap, tokensUsed })) : null,
    dropped,
    unscheduled,
  };
}

/* ---------------------------------------------- execution / preemption */

/**
 * Execution state is plain JSON: which nodes finished (with outputs),
 * which are in flight (startedAt + progress), which failed. It snapshots
 * cleanly into a checkpoint and resumes after preemption, crash, or a
 * quota window closing — completed work is never redone.
 */
export function createExecution(plan, { now = 0 } = {}) {
  assertValid(plan);
  return {
    planId: plan.id, planDigest: planDigest(plan), status: "running",
    startedAt: now, completed: {}, running: {}, failed: {}, events: [],
  };
}

export function executionStart(state, plan, nodeId, { now = 0 } = {}) {
  const node = nodeIndex(plan).get(nodeId);
  if (!node) throw new PlanError(`unknown node "${nodeId}"`);
  if (state.completed[nodeId] || state.running[nodeId]) throw new PlanError(`node "${nodeId}" already started`);
  const unmet = node.deps.filter((d) => !state.completed[d] && nodeIndex(plan).has(d)
    && !TERMINAL_BAD.has(nodeIndex(plan).get(d).status));
  if (unmet.length) throw new PlanError(`node "${nodeId}" has unfinished deps: ${unmet.join(", ")}`);
  state.running[nodeId] = { startedAt: now, estMs: node.estMs, progress: 0 };
  state.events.push({ type: "start", nodeId, at: now });
  return state;
}

export function executionComplete(state, nodeId, { now = 0, output = null } = {}) {
  if (!state.running[nodeId]) throw new PlanError(`node "${nodeId}" is not running`);
  delete state.running[nodeId];
  state.completed[nodeId] = { finishedAt: now, output: clone(output) };
  state.events.push({ type: "complete", nodeId, at: now });
  return state;
}

export function executionFail(state, nodeId, { now = 0, error = "failed" } = {}) {
  delete state.running[nodeId];
  state.failed[nodeId] = { failedAt: now, error: String(error) };
  state.events.push({ type: "fail", nodeId, at: now, error: String(error) });
  return state;
}

/** Nodes whose deps are all complete and that have not started. */
export function executionReady(state, plan) {
  const idx = nodeIndex(plan);
  return activeNodes(plan)
    .filter((n) => !state.completed[n.id] && !state.running[n.id] && !state.failed[n.id])
    .filter((n) => n.deps.every((d) => state.completed[d] || !idx.has(d) || TERMINAL_BAD.has(idx.get(d).status)))
    .map((n) => n.id);
}

/**
 * Preempt: freeze in-flight progress into a resumable snapshot.
 * Progress is measured against estMs; a node may report finer progress
 * via state.running[id].progress (0..1), which wins when present.
 */
export function preemptExecution(state, { now = 0, reason = "preempted" } = {}) {
  const snapshot = clone(state);
  snapshot.status = "preempted";
  snapshot.preemptedAt = now;
  snapshot.preemptReason = reason;
  for (const [id, run] of Object.entries(snapshot.running)) {
    const timed = run.estMs > 0 ? (now - run.startedAt) / run.estMs : 1;
    run.progress = clamp(Math.max(run.progress ?? 0, timed), 0, 1);
    run.preemptedAt = now;
  }
  snapshot.events.push({ type: "preempt", at: now, reason });
  return snapshot;
}

/**
 * Resume from a snapshot: schedule only the remaining subgraph.
 * Checkpointable in-flight nodes keep their progress (remaining duration
 * scaled); others restart from zero and are named in `restarted`.
 * Failed nodes stay failed unless retryFailed. A digest mismatch means
 * the plan changed under the snapshot — surfaced, not silently trusted.
 */
export function resumeExecution(plan, snapshot, options = {}) {
  assertValid(plan);
  const { now = 0, retryFailed = false, ...scheduleOptions } = options;
  const idx = nodeIndex(plan);
  const completedIds = Object.keys(snapshot.completed ?? {}).filter((id) => idx.has(id));
  const resumed = [], restarted = [];
  const remainingFraction = new Map();
  for (const [id, run] of Object.entries(snapshot.running ?? {})) {
    const node = idx.get(id);
    if (!node) continue;
    if (node.meta?.checkpointable === false) { restarted.push(id); remainingFraction.set(id, 1); }
    else {
      resumed.push(id);
      remainingFraction.set(id, clamp(1 - (run.progress ?? 0), 0, 1));
    }
  }
  const failedIds = Object.keys(snapshot.failed ?? {}).filter((id) => idx.has(id));
  const excluded = new Set(retryFailed ? [] : failedIds);
  const durationOf = (node) => node.estMs * (remainingFraction.get(node.id) ?? 1);
  const schedulable = clonePlan(plan);
  for (const n of schedulable.nodes) if (excluded.has(n.id)) n.status = "failed";
  const schedule = schedulePlan(schedulable, {
    startAt: now, completedIds, durationOf, ...scheduleOptions,
  });
  return {
    schedule,
    completedIds,
    resumed,
    restarted,
    failedIds: retryFailed ? [] : failedIds,
    digestMismatch: snapshot.planDigest !== undefined && snapshot.planDigest !== planDigest(plan),
  };
}

/* ----------------------------------------------------------- token market */

/**
 * A model bid: what it charges, how good it is, how fast, how much it can
 * take. pricePerToken is in the same currency as node value (value is the
 * node's worth in token-equivalent units), quality in [0,1], capacityTokens
 * the quota it will sell in this clearing round, capabilities the node
 * types it accepts (null = all).
 */
export function createBid(spec = {}) {
  if (!isObj(spec) || spec.modelId == null) throw new PlanError("bid requires a modelId");
  return {
    modelId: String(spec.modelId),
    pricePerToken: Math.max(0, finite(spec.pricePerToken ?? spec.price, 0)),
    quality: clamp(finite(spec.quality, 0.5), 0, 1),
    speedTokPerSec: Math.max(0, finite(spec.speedTokPerSec ?? spec.speed, 0)),
    latencyMs: Math.max(0, finite(spec.latencyMs, 0)),
    capacityTokens: spec.capacityTokens == null ? Infinity : Math.max(0, finite(spec.capacityTokens, 0)),
    capabilities: Array.isArray(spec.capabilities) ? spec.capabilities.map(String) : null,
  };
}

/** Utility of assigning `node` to `bid`: quality-discounted value minus cost. */
export function bidUtility(node, bid) {
  return node.value * bid.quality - bid.pricePerToken * node.tokens;
}

function eligibleBids(node, bids) {
  return bids.filter((b) => (b.capabilities === null || b.capabilities.includes(node.type))
    && b.quality >= node.minQuality
    && (node.modelHint === null || node.meta?.modelPinned !== true || b.modelId === node.modelHint));
}

/**
 * Auction every active work node to the bidding models.
 *
 * Winner per node = highest utility (value*quality - price*tokens), but
 * payment is second-price procurement: the clearing price is the
 * runner-up's price scaled to the winner's quality
 * (p_runner * q_winner / q_runner), floored at the winner's ask and
 * capped at what the node is worth (value*quality / tokens). The winner
 * is thus paid for beating the alternative, not for inflating its ask —
 * raising the ask only risks losing — while the plan never pays more
 * than the work is worth or more than the quality-adjusted alternative.
 * A lone bidder clears at its ask. Capacity is respected greedily in
 * regret order — nodes where the
 * best-vs-second gap is largest claim scarce capacity first, because they
 * lose most if displaced. Structural nodes (branch/merge/checkpoint) are
 * not auctioned; they run on the harness itself for free.
 *
 * Returns assignments with clearing prices, per-model totals, unassigned
 * nodes with reasons, and total spend vs the optional money budget.
 */
export function runAuction(plan, bidSpecs, { reservePrice = 0, budget = null } = {}) {
  assertValid(plan);
  const bids = (bidSpecs ?? []).map(createBid);
  const remainingCapacity = new Map(bids.map((b) => [b.modelId, b.capacityTokens]));
  const work = activeNodes(plan).filter((n) => !STRUCTURAL.has(n.type) && n.status !== "done");
  const ranked = work.map((node) => {
    const options = eligibleBids(node, bids)
      .map((bid) => ({ bid, utility: bidUtility(node, bid) }))
      .sort((a, b) => b.utility - a.utility || a.bid.pricePerToken - b.bid.pricePerToken
        || byIdAsc(a.bid.modelId, b.bid.modelId));
    const regret = options.length
      ? options[0].utility - Math.max(0, options[1]?.utility ?? 0)
      : -Infinity;
    return { node, options, regret };
  }).sort((a, b) => b.regret - a.regret || byIdAsc(a.node.id, b.node.id));

  const assignments = [];
  const unassigned = [];
  let totalSpend = 0;
  for (const { node, options } of ranked) {
    if (!options.length) { unassigned.push({ nodeId: node.id, reason: "no-eligible-bid" }); continue; }
    const viable = options.filter((o) => o.utility > 0
      && remainingCapacity.get(o.bid.modelId) >= node.tokens);
    if (!viable.length) {
      const anyPositive = options.some((o) => o.utility > 0);
      unassigned.push({ nodeId: node.id, reason: anyPositive ? "capacity-exhausted" : "negative-utility" });
      continue;
    }
    const winner = viable[0];
    const runner = options.filter((o) => o !== winner)
      .sort((a, b) => b.utility - a.utility)[0] ?? null;
    const worthCap = node.tokens > 0
      ? (node.value * winner.bid.quality) / node.tokens
      : winner.bid.pricePerToken;
    const secondPrice = runner
      ? runner.bid.pricePerToken * (winner.bid.quality / Math.max(runner.bid.quality, 1e-9))
      : winner.bid.pricePerToken;
    const clearingPrice = clamp(secondPrice,
      Math.max(winner.bid.pricePerToken, reservePrice),
      Math.max(worthCap, winner.bid.pricePerToken));
    const payment = clearingPrice * node.tokens;
    if (budget != null && totalSpend + payment > budget) {
      unassigned.push({ nodeId: node.id, reason: "over-budget", payment });
      continue;
    }
    remainingCapacity.set(winner.bid.modelId, remainingCapacity.get(winner.bid.modelId) - node.tokens);
    totalSpend += payment;
    assignments.push({
      nodeId: node.id, modelId: winner.bid.modelId,
      askPrice: winner.bid.pricePerToken, clearingPrice,
      tokens: node.tokens, payment,
      utility: winner.utility, quality: winner.bid.quality,
      estMs: winner.bid.speedTokPerSec > 0
        ? Math.round(winner.bid.latencyMs + (node.tokens / winner.bid.speedTokPerSec) * 1000)
        : node.estMs,
    });
  }
  const byModel = {};
  for (const a of assignments) {
    byModel[a.modelId] ??= { modelId: a.modelId, nodes: 0, tokens: 0, spend: 0 };
    byModel[a.modelId].nodes++;
    byModel[a.modelId].tokens += a.tokens;
    byModel[a.modelId].spend += a.payment;
  }
  const clearingPrices = assignments.map((a) => a.clearingPrice);
  return {
    assignments: assignments.sort((a, b) => byIdAsc(a.nodeId, b.nodeId)),
    unassigned: unassigned.sort((a, b) => byIdAsc(a.nodeId, b.nodeId)),
    byModel,
    totalSpend,
    totalTokens: assignments.reduce((s, a) => s + a.tokens, 0),
    meanClearingPrice: clearingPrices.length
      ? clearingPrices.reduce((s, p) => s + p, 0) / clearingPrices.length : 0,
    budget,
    budgetRemaining: budget == null ? null : budget - totalSpend,
  };
}

/**
 * Allocate a token budget across the DAG by marginal value (water-filling).
 *
 * Each node's return on tokens is concave — value_i(x) = V_i (1 - e^{-x/s_i})
 * with scale s_i = its nominal token cost — so the first tokens (a draft, a
 * sketch) earn most and polish earns least. The optimal split equalizes
 * marginal value dV/dx across nodes at a shadow price lambda; we solve for
 * lambda by bisection, with per-node floors (critical-path nodes get at
 * least floorFraction of nominal) and caps (capMultiplier x nominal: past
 * that, more tokens are waste). Nodes below their floor at the optimum are
 * flagged starved — the budget cannot fund the plan as drawn.
 */
export function allocateBudget(plan, budgetTokens, {
  floorFraction = 0.25, capMultiplier = 2, criticalFloorFraction = 0.6,
} = {}) {
  assertValid(plan);
  if (!(budgetTokens >= 0)) throw new PlanError("budgetTokens must be >= 0");
  const cp = criticalPath(plan);
  const onPath = new Set(cp.path);
  const work = activeNodes(plan).filter((n) => !STRUCTURAL.has(n.type) && n.status !== "done");
  const items = work.map((node) => {
    const scale = Math.max(1, node.tokens);
    const worth = Math.max(0, expectedValue(node));
    return {
      node, scale, worth,
      floor: Math.floor(node.tokens * (onPath.has(node.id) ? criticalFloorFraction : floorFraction)),
      cap: Math.ceil(node.tokens * capMultiplier),
      // marginal value at x: (worth/scale) * e^{-x/scale}
      atLambda: (lambda) => (worth <= 0 || lambda <= 0 ? (worth > 0 ? Infinity : 0)
        : scale * Math.log(worth / (scale * lambda))),
    };
  });
  const clampAlloc = (item, x) => clamp(x, item.floor, item.cap);
  const totalAt = (lambda) => items.reduce((s, it) => s + clampAlloc(it, it.atLambda(lambda)), 0);
  const floorTotal = items.reduce((s, it) => s + it.floor, 0);
  const capTotal = items.reduce((s, it) => s + it.cap, 0);

  let lambda;
  if (budgetTokens <= floorTotal) lambda = Infinity; // cannot even fund floors
  else if (budgetTokens >= capTotal) lambda = 0;
  else {
    let lo = 1e-12, hi = Math.max(...items.map((it) => it.worth / it.scale), 1e-12);
    for (let i = 0; i < 200; i++) {
      const mid = Math.sqrt(lo * hi);
      if (totalAt(mid) > budgetTokens) lo = mid; else hi = mid;
    }
    lambda = Math.sqrt(lo * hi);
  }

  let allocations = items.map((item) => {
    let tokens;
    if (lambda === Infinity) {
      // Pro-rate floors: everyone starves proportionally, critical first
      // is a scheduling decision, not an allocation one.
      tokens = floorTotal > 0 ? Math.floor((item.floor / floorTotal) * budgetTokens) : 0;
    } else if (lambda === 0) tokens = item.cap;
    else tokens = Math.floor(clampAlloc(item, item.atLambda(lambda)));
    const marginal = (item.worth / item.scale) * Math.exp(-tokens / item.scale);
    return {
      nodeId: item.node.id, tokens, nominalTokens: item.node.tokens,
      floor: item.floor, cap: item.cap, onCriticalPath: onPath.has(item.node.id),
      expectedValue: item.worth * (1 - Math.exp(-tokens / item.scale)),
      marginalValue: marginal,
      starved: tokens < item.floor,
    };
  });
  // Hand out rounding remainder to the highest marginal value, under caps.
  let spent = allocations.reduce((s, a) => s + a.tokens, 0);
  const byMarginal = [...allocations].sort((a, b) => b.marginalValue - a.marginalValue || byIdAsc(a.nodeId, b.nodeId));
  for (const a of byMarginal) {
    if (spent >= budgetTokens) break;
    const add = Math.min(a.cap - a.tokens, budgetTokens - spent);
    if (add > 0) { a.tokens += add; spent += add; a.starved = a.tokens < a.floor; }
  }
  allocations = allocations.sort((a, b) => byIdAsc(a.nodeId, b.nodeId));
  return {
    allocations,
    budgetTokens,
    allocatedTokens: spent,
    unallocatedTokens: budgetTokens - spent,
    shadowPrice: lambda === Infinity ? null : lambda,
    floorTotal,
    capTotal,
    feasible: budgetTokens >= floorTotal,
    totalExpectedValue: allocations.reduce((s, a) => s + a.expectedValue, 0),
    starved: allocations.filter((a) => a.starved).map((a) => a.nodeId),
  };
}

/**
 * One clearing round of the whole token economy: allocate the budget by
 * marginal value, then auction with each node's allocation as its token
 * count (models bid on the funded plan, not the wish). Returns both halves
 * plus a durationOf-ready map for the scheduler.
 */
export function clearMarket(plan, bidSpecs, { budgetTokens = plan.budgetTokens, ...auctionOptions } = {}) {
  const allocation = budgetTokens == null ? null : allocateBudget(plan, budgetTokens);
  let funded = plan;
  if (allocation) {
    funded = clonePlan(plan);
    const fundedTokens = new Map(allocation.allocations.map((a) => [a.nodeId, a.tokens]));
    for (const n of funded.nodes) if (fundedTokens.has(n.id)) n.tokens = fundedTokens.get(n.id);
  }
  const auction = runAuction(funded, bidSpecs, auctionOptions);
  const estMsByNode = Object.fromEntries(auction.assignments.map((a) => [a.nodeId, a.estMs]));
  return { allocation, auction, plan: funded, estMsByNode };
}

/* -------------------------------------------------------------- replanning */

/**
 * Rewrite the plan in response to reality. Events:
 *   { type: "failure", nodeId, error?, retryable?, fallback? }
 *   { type: "observation", updates?: {id: {uncertainty?, value?, tokens?, estMs?}},
 *     discovered?: [nodeSpecs], branchDecision?: {branchId, arm}, surprise?: 0..1 }
 *   { type: "budget-cut", budgetTokens }   { type: "deadline-change", deadline }
 *
 * Failure with retry inserts an escalated retry (more tokens, higher
 * quality floor, attempt recorded) and rewires dependents onto it; the
 * failed node stays in the graph marked failed for audit, excluded from
 * scheduling. Non-retryable failure cancels downstream nodes that depended
 * exclusively on it and degrades shared downstream (dep removed, named in
 * changes.degraded) — or splices in a caller-supplied fallback node.
 * Observation updates estimates, splices in discovered work, records a
 * branch decision (DCE then prunes the losing arm), and propagates
 * surprise as raised uncertainty downstream, decaying with distance.
 * The result always names invalidated nodes so callers know what cached
 * results/schedules to throw away.
 */
export function replan(plan, event, { maxRetries = 3, retryTokenMultiplier = 1.5, recompile = false } = {}) {
  assertValid(plan);
  if (!isObj(event) || !event.type) throw new PlanError("replan event requires a type");
  let next = clonePlan(plan);
  const changes = { type: event.type, added: [], cancelled: [], degraded: [], updated: [], notes: [] };
  let invalidated = new Set();

  if (event.type === "failure") {
    const idx = nodeIndex(next);
    const node = idx.get(event.nodeId);
    if (!node) throw new PlanError(`failure event for unknown node "${event.nodeId}"`);
    const attempt = (node.meta?.attempt ?? 0) + 1;
    node.status = "failed";
    node.meta = { ...node.meta, failure: { error: String(event.error ?? "failed"), attempt } };
    invalidated = downstreamOf(next, node.id);
    const retryable = event.retryable !== false && attempt <= maxRetries && !node.sideEffect;
    if (event.fallback) {
      const fallback = createNode({
        ...event.fallback,
        id: uniqueId(next, event.fallback.id ?? `${node.id}~fallback`),
        deps: node.deps,
        meta: { ...(event.fallback.meta ?? {}), fallbackFor: node.id },
      });
      next.nodes.push(fallback);
      rewireDependents(next, node.id, fallback.id);
      changes.added.push(fallback.id);
      changes.notes.push(`fallback ${fallback.id} replaces failed ${node.id}`);
    } else if (retryable) {
      const retry = clone(node);
      retry.id = uniqueId(next, `${node.id}~retry${attempt}`);
      retry.label = `${node.label} (retry ${attempt})`;
      retry.status = "pending";
      retry.tokens = Math.ceil(node.tokens * retryTokenMultiplier);
      retry.estMs = Math.ceil(node.estMs * retryTokenMultiplier);
      retry.uncertainty = clamp(node.uncertainty * 0.7, 0, 1);
      retry.minQuality = clamp(node.minQuality + 0.1, 0, 1);
      retry.meta = { ...clone(node.meta), attempt, retryOf: node.id };
      delete retry.meta.failure;
      next.nodes.push(retry);
      rewireDependents(next, node.id, retry.id);
      changes.added.push(retry.id);
      changes.notes.push(`retry ${retry.id} escalated after failure of ${node.id} (attempt ${attempt}/${maxRetries})`);
    } else {
      changes.notes.push(node.sideEffect
        ? `${node.id} failed after a side effect: not auto-retried, downstream pruned`
        : `${node.id} failed non-retryably (attempt ${attempt}/${maxRetries}): downstream pruned`);
      // Cancel nodes whose every path ran through the failure; degrade the rest.
      const order = topoOrder(next);
      const dead = new Set([node.id]);
      for (const id of order) {
        if (id === node.id) continue;
        const n = nodeIndex(next).get(id);
        if (TERMINAL_BAD.has(n.status)) { dead.add(id); continue; }
        const liveDeps = n.deps.filter((d) => !dead.has(d));
        if (n.deps.length && liveDeps.length === 0) {
          n.status = "cancelled";
          dead.add(id);
          changes.cancelled.push(id);
        } else if (liveDeps.length < n.deps.length) {
          n.deps = liveDeps;
          changes.degraded.push(id);
        }
      }
    }
  } else if (event.type === "observation") {
    const idx = nodeIndex(next);
    for (const [id, update] of Object.entries(event.updates ?? {})) {
      const node = idx.get(id);
      if (!node) throw new PlanError(`observation update for unknown node "${id}"`);
      for (const field of ["value", "tokens", "estMs"]) {
        if (update[field] !== undefined) node[field] = Math.max(0, finite(update[field], node[field]));
      }
      if (update.uncertainty !== undefined) node.uncertainty = clamp(finite(update.uncertainty, node.uncertainty), 0, 1);
      changes.updated.push(id);
      invalidated.add(id);
      for (const d of downstreamOf(next, id)) invalidated.add(d);
    }
    if (event.branchDecision) {
      const branch = idx.get(event.branchDecision.branchId);
      if (!branch || branch.type !== "branch") {
        throw new PlanError(`branchDecision references unknown branch "${event.branchDecision.branchId}"`);
      }
      branch.meta = { ...branch.meta, decided: event.branchDecision.arm };
      changes.updated.push(branch.id);
      changes.notes.push(`branch ${branch.id} decided: arm ${JSON.stringify(event.branchDecision.arm)}`);
      for (const d of downstreamOf(next, branch.id)) invalidated.add(d);
    }
    for (const spec of event.discovered ?? []) {
      const node = createNode(spec);
      if (!node.id) node.id = uniqueId(next, "discovered");
      if (nodeIndex(next).has(node.id)) node.id = uniqueId(next, node.id);
      next.nodes.push(node);
      changes.added.push(node.id);
      // Splice discovered work in front of named dependents.
      for (const dependentId of spec.before ?? []) {
        const dependent = nodeIndex(next).get(dependentId);
        if (!dependent) throw new PlanError(`discovered node "${node.id}" targets unknown dependent "${dependentId}"`);
        if (!dependent.deps.includes(node.id)) dependent.deps.push(node.id);
        invalidated.add(dependentId);
      }
    }
    const surprise = clamp(finite(event.surprise, 0), 0, 1);
    if (surprise > 0) {
      const roots = new Set([...changes.updated, ...changes.added]);
      const dependents = dependentsMap(next);
      const distance = new Map([...roots].map((id) => [id, 0]));
      const queue = [...roots];
      while (queue.length) {
        const id = queue.shift();
        for (const kid of dependents.get(id) ?? []) {
          if (!distance.has(kid)) { distance.set(kid, distance.get(id) + 1); queue.push(kid); }
        }
      }
      for (const [id, dist] of distance) {
        if (dist === 0) continue;
        const node = nodeIndex(next).get(id);
        if (!node || TERMINAL_BAD.has(node.status)) continue;
        const bump = surprise * Math.pow(0.6, dist);
        node.uncertainty = clamp(1 - (1 - node.uncertainty) * (1 - bump), 0, 1);
        invalidated.add(id);
      }
      changes.notes.push(`surprise ${surprise} propagated as downstream uncertainty`);
    }
  } else if (event.type === "budget-cut") {
    next.budgetTokens = Math.max(0, finite(event.budgetTokens, next.budgetTokens ?? 0));
    changes.notes.push(`budget cut to ${next.budgetTokens} tokens`);
    invalidated = new Set(next.nodes.map((n) => n.id));
  } else if (event.type === "deadline-change") {
    next.deadline = finite(event.deadline, null);
    changes.notes.push(`deadline moved to ${next.deadline}`);
    invalidated = new Set(next.nodes.map((n) => n.id));
  } else {
    throw new PlanError(`unknown replan event type "${event.type}"`);
  }

  let compileReport = null;
  if (recompile) {
    const compiled = compilePlan(next);
    next = compiled.plan;
    compileReport = compiled.report;
  }
  const validation = validatePlan(next);
  if (!validation.ok) throw new PlanError("replan produced an invalid plan", validation.errors);
  return {
    plan: next,
    changes,
    invalidated: [...invalidated].sort(byIdAsc),
    needsReschedule: true,
    ...(compileReport ? { compileReport } : {}),
  };
}

/* ---------------------------------------------------------- serialization */

/** Content digest of the canonical plan form (identity for checkpoints). */
export function planDigest(plan) {
  const { checksum, ...rest } = plan ?? {};
  return fnv1a(stableStringify(rest));
}

/**
 * Serialize to canonical JSON with a checksum. Same plan, same bytes —
 * diffable in a journal, verifiable on load.
 */
export function serializePlan(plan) {
  assertValid(plan);
  const canonical = createPlan(clone(plan));
  canonical.meta = clone(plan.meta ?? {});
  const payload = { ...canonical, checksum: planDigest(canonical) };
  return stableStringify(payload);
}

/**
 * Parse + verify + migrate. Version 0 plans (pre-IR: nodes may lack
 * status/guard/meta, cost instead of tokens) are upgraded through
 * createNode normalization. Checksum mismatch or structural invalidity
 * throws PlanError — a corrupt plan must never execute half-read.
 */
export function deserializePlan(json) {
  let raw;
  try {
    raw = typeof json === "string" ? JSON.parse(json) : clone(json);
  } catch {
    throw new PlanError("plan payload is not valid JSON");
  }
  if (!isObj(raw) || !Array.isArray(raw.nodes)) throw new PlanError("plan payload has no nodes array");
  const version = raw.version ?? 0;
  if (version > PLAN_VERSION) throw new PlanError(`plan version ${version} is newer than supported ${PLAN_VERSION}`);
  if (raw.checksum !== undefined) {
    const { checksum, ...rest } = raw;
    if (fnv1a(stableStringify(rest)) !== checksum) {
      throw new PlanError("plan checksum mismatch: payload is corrupt or tampered");
    }
  }
  const plan = createPlan({ ...raw, nodes: raw.nodes });
  plan.meta = isObj(raw.meta) ? clone(raw.meta) : {};
  if (version < PLAN_VERSION) plan.meta.migratedFrom = version;
  const validation = validatePlan(plan);
  if (!validation.ok) throw new PlanError("deserialized plan is invalid", validation.errors);
  return plan;
}
