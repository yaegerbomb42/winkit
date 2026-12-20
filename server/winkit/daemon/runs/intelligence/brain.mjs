// Intelligence Core — the operating system layer above pillars 1-3.
//
// Other agent systems run a loop: prompt -> model -> tool -> repeat, with
// context as an ever-growing string and routing as a static config.
// Winkit compiles instead:
//   task -> TrajectoryCompiler (DAG IR + optimization passes)
//        -> TokenMarket allocates budget across the DAG by marginal value
//        -> ContextOS pages working set in/out under a token budget
//        -> RoutingBrain picks each step's model (learned, quota-aware)
//        -> VerifierSociety gates claims before they become "done"
//        -> MemoryGraph consolidates episodes into long-horizon knowledge
//        -> every outcome teaches the brain; every decision is journaled.
// Deadline is a first-class input: exploration, speculation, verification
// depth and checkpoint cadence all scale with remaining slack.
import { RoutingBrain } from "./routing-brain.mjs";
import { BarrierGovernor, StallDetector } from "../pillar1.mjs";
import { estimateTokens } from "../pillar2.mjs";

export const BRAIN_VERSION = 1;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

export class IntelligenceCore {
  /**
   * Injected organs (all optional, duck-typed):
   *  contextOS: {write(page), faultIn(query,budget), snapshot(), stats()}
   *  compiler:  {compile(task,opts)->plan, replan(plan,event)->plan}
   *  memory:    {recall(query,k), remember(episode), consolidate()}
   *  verifiers: {judge(claim,evidence)->{verdict,confidence,...}}
   *  market:    {allocate(plan,budget)->allocations}
   *  executor:  async (step, ctx) -> {output, success, tokens, evidence}
   */
  constructor({ models = [], executor = null, contextOS = null, compiler = null,
    memory = null, verifiers = null, market = null, seed = 42,
    tokenBudget = 200_000, deadlineMs = 30 * 60_000, now = Date.now } = {}) {
    this.routing = new RoutingBrain({ models, seed });
    this.governor = new BarrierGovernor({});
    this.stall = new StallDetector({});
    this.executor = executor; this.contextOS = contextOS;
    this.compiler = compiler; this.memory = memory;
    this.verifiers = verifiers; this.market = market;
    this.tokenBudget = tokenBudget; this.deadlineMs = deadlineMs;
    this.now = now; this.journal = []; this.runs = 0;
    this.totals = { steps: 0, verified: 0, unverified: 0, uncertain: 0,
      tokensSpent: 0, replans: 0, stalls: 0 };
  }
  _log(kind, data) {
    const e = { t: this.now(), kind, ...data };
    this.journal.push(e); if (this.journal.length > 10_000) this.journal.shift();
    return e;
  }
  /** Compile a task into an executable plan (falls back to linear plan). */
  plan(task, opts = {}) {
    if (this.compiler?.compile) {
      const plan = this.compiler.compile(task, { deadlineMs: this.deadlineMs, ...opts });
      this._log("plan.compiled", { nodes: plan?.nodes?.length ?? plan?.steps?.length ?? 0 });
      return plan;
    }
    const steps = (opts.steps ?? [{ kind: "reasoning", prompt: String(task) }])
      .map((s, i) => ({ id: `s${i}`, deps: i ? [`s${i - 1}`] : [], ...s }));
    return { task: String(task), steps, nodes: steps };
  }
  _stepsOf(plan) { return plan.steps ?? plan.nodes ?? []; }
  _ready(steps, done) {
    return steps.filter((s) => !done.has(s.id) &&
      (s.deps ?? []).every((d) => done.has(d)));
  }
  /**
   * Run a task to completion, deadline, or honest UNCERTAIN.
   * Returns {status, outputs, journal, totals} — never fabricates success:
   * steps without a verifier pass are 'unverified', ambiguous executor
   * failures are 'uncertain' and trigger replan, not silent retry-as-done.
   */
  async run(task, opts = {}) {
    if (!this.executor) throw new Error("IntelligenceCore needs an executor");
    const started = this.now();
    const deadline = started + (opts.deadlineMs ?? this.deadlineMs);
    const budget = opts.tokenBudget ?? this.tokenBudget;
    let plan = this.plan(task, opts);
    const allocations = this.market?.allocate?.(plan, budget) ?? null;
    const recalled = this.memory?.recall?.(String(task), 8) ?? [];
    if (recalled.length) this._log("memory.recall", { hits: recalled.length });
    const done = new Map(); const outputs = [];
    let spent = 0, guard = 0;
    this.runs++;
    while (guard++ < 10_000) {
      const steps = this._stepsOf(plan);
      const ready = this._ready(steps, done);
      if (!ready.length) break;
      const remainingMs = deadline - this.now();
      const gov = this.governor.step({ remainingMs,
        anyProviderFeasible: this.routing.feasible({ tokens: 1000 }).length > 0 });
      if (gov === "OUTPUT_FINALIZE" || remainingMs <= 0) {
        this._log("deadline.finalize", { remainingMs }); break;
      }
      if (gov === "SLEEP_UNTIL_NEXT_WINDOW") {
        this._log("quota.sleep", {}); break; // caller reschedules; no burn
      }
      // Highest marginal-value ready step first (market allocation aware).
      const step = ready.sort((a, b) =>
        ((allocations?.[b.id] ?? b.value ?? 1) - (allocations?.[a.id] ?? a.value ?? 1)))[0];
      const context = this.contextOS?.faultIn?.(step.prompt ?? String(task),
        Math.max(0, budget - spent)) ?? null;
      const choice = this.routing.choose(
        { kind: step.kind ?? "reasoning", tokens: step.tokens ?? 4000, tools: step.tools },
        { now: this.now(), deadlineMs: remainingMs });
      if (!choice) { this._log("routing.none", { step: step.id }); break; }
      const t0 = this.now();
      let result;
      try {
        result = await this.executor(step, { model: choice.model, context,
          recalled, budgetLeft: budget - spent, deadlineMs: remainingMs,
          priorOutputs: outputs });
      } catch (e) {
        // Ambiguous failure: mark UNCERTAIN, replan around it, never claim.
        this.totals.uncertain++;
        this._log("step.uncertain", { step: step.id, error: String(e?.message ?? e).slice(0, 200) });
        done.set(step.id, { status: "uncertain" });
        if (this.compiler?.replan) {
          plan = this.compiler.replan(plan, { type: "uncertain", stepId: step.id });
          this.totals.replans++; this._log("plan.replan", { step: step.id });
        }
        continue;
      }
      const tokens = result.tokens ?? estimateTokens(result.output ?? "");
      spent += tokens; this.totals.tokensSpent += tokens; this.totals.steps++;
      // Verification gate: society judges; no judge => unverified, honestly.
      let verdict = { verdict: "unverified", confidence: 0 };
      if (this.verifiers?.judge) {
        verdict = await this.verifiers.judge(
          { claim: result.output, step }, result.evidence ?? []);
      }
      const verified = verdict.verdict === "accept" || verdict.verdict === "verified";
      const success = result.success !== false && verdict.verdict !== "reject";
      this.routing.observe({ modelId: choice.model.id, kind: step.kind ?? "reasoning",
        success, verified, latencyMs: this.now() - t0, now: this.now() });
      if (verified) this.totals.verified++; else this.totals.unverified++;
      const stall = this.stall.observe({ action: step.id,
        stateHash: String(result.output ?? "").slice(0, 64),
        progress: done.size / Math.max(1, steps.length),
        rho: clamp01(remainingMs / (opts.deadlineMs ?? this.deadlineMs)) });
      if (stall?.stalled || stall === true) { this.totals.stalls++; this._log("stall", { step: step.id }); }
      this.contextOS?.write?.({ type: "evidence", stepId: step.id,
        text: String(result.output ?? ""), verified });
      this.memory?.remember?.({ task: String(task), step: step.id,
        output: String(result.output ?? "").slice(0, 2000), verified,
        model: choice.model.id, t: this.now() });
      const record = { step: step.id, model: choice.model.id, tokens,
        status: verified ? "verified" : "unverified",
        confidence: verdict.confidence ?? 0, output: result.output };
      done.set(step.id, record); outputs.push(record);
      this._log("step.done", { step: step.id, model: choice.model.id, tokens,
        status: record.status });
      if (spent >= budget) { this._log("budget.exhausted", { spent }); break; }
    }
    this.memory?.consolidate?.();
    const all = this._stepsOf(plan);
    const status = outputs.length === 0 ? "uncertain"
      : done.size >= all.length && outputs.every((o) => o.status === "verified")
        ? "verified-done"
        : done.size >= all.length ? "done-unverified" : "partial";
    this._log("run.end", { status, spent, elapsedMs: this.now() - started });
    return { status, outputs, spent, elapsedMs: this.now() - started,
      journal: this.journal.slice(), totals: { ...this.totals } };
  }
  /** Explainability surface for the dashboard. */
  explain(kind = "reasoning") {
    return { version: BRAIN_VERSION, runs: this.runs, totals: { ...this.totals },
      routing: this.routing.explain(kind),
      context: this.contextOS?.stats?.() ?? null,
      journalTail: this.journal.slice(-50) };
  }
  snapshot() {
    return { version: BRAIN_VERSION, routing: this.routing.snapshot(),
      totals: this.totals, runs: this.runs,
      context: this.contextOS?.snapshot?.() ?? null,
      memory: this.memory?.snapshot?.() ?? null };
  }
  restore(snap) {
    if (!snap || snap.version !== BRAIN_VERSION) return false;
    this.routing.restore(snap.routing);
    this.totals = { ...this.totals, ...(snap.totals ?? {}) };
    this.runs = snap.runs ?? 0;
    this.contextOS?.restore?.(snap.context);
    this.memory?.restore?.(snap.memory);
    return true;
  }
}
