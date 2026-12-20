// Winkit Controller Spec v1 — executable, JS-native adaptation.
// Single central controller owns: resource ledger, router plan
// enumeration, token market, context pager, unified loop, replay log.
// Invariants (checked in code / acceptance tests):
// I1 reserve-before-dispatch: no dispatch without quota reservation.
// I2 hard quotas never exceeded by reservations+used+margin.
// I3 verification reserve protected until verify completes/waived.
// I4 protected context never evicted.
// I5 every decision emits a replay event (schema-validated).
// I6 deterministic replay: same events -> same decision summary.
// I7 UNCERTAIN is terminal-honest, never coerced to success.
// I8 exploration only inside feasible set.
// I9 shadow prices >=0, dual update bounded.
// I10 settle/release exactly once per reservation.
import { QuotaLedger, cascadeRace, allocateLogSuccess,
  verificationReserve, selectEviction, updateShadowPrices,
  actionScore } from "./math-core.mjs";

export const CONTROLLER_VERSION = 1;
export const INVARIANTS = Object.freeze([
  "I1 reserve-before-dispatch", "I2 hard quotas never exceeded",
  "I3 verification reserve protected", "I4 protected context never evicted",
  "I5 every decision emits replay event", "I6 deterministic replay",
  "I7 UNCERTAIN never coerced", "I8 exploration only feasible",
  "I9 shadow prices nonnegative bounded", "I10 settle/release exactly once",
]);
export const EVENT_TYPES = Object.freeze([
  "plan.enumerated", "quota.reserved", "quota.settled", "quota.released",
  "dispatch.started", "dispatch.finished", "tokens.allocated",
  "context.evicted", "verify.reserved", "run.terminal",
]);
export function validateEvent(e) {
  if (!e || !EVENT_TYPES.includes(e.type)) return { ok: false, error: "bad type" };
  if (!Number.isFinite(e.seq) || !Number.isFinite(e.t)) return { ok: false, error: "bad seq/t" };
  if (typeof e.runId !== "string" || !e.runId) return { ok: false, error: "bad runId" };
  return { ok: true };
}

export class CentralController {
  constructor({ capacities = {}, safetyMargin = {}, prices = {},
    verifySamples = [], epsilon = 0.01, now = () => Date.now() } = {}) {
    this.ledger = new QuotaLedger({ capacities, safetyMargin });
    this.prices = { ...prices };
    this.verifyReserve = verificationReserve(verifySamples, { epsilon });
    this.events = []; this.seq = 0; this.now = now;
    this.settled = new Set();
  }
  emit(type, runId, data = {}) {
    const e = { seq: ++this.seq, t: this.now(), type, runId, data };
    const v = validateEvent(e);
    if (!v.ok) throw new Error(`event schema: ${v.error}`);
    this.events.push(e); return e;
  }
  /** Enumerate router plans: direct each, cascade, race, hedge. */
  enumeratePlans(routes = [], { deadlineSec = Infinity } = {}) {
    const plans = routes.map((r) => ({ mode: "direct", routes: [r.id],
      p: r.p, expectedCost: r.cost, feasible: r.latencySec <= deadlineSec }));
    for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) {
      const cr = cascadeRace({ a: routes[i], b: routes[j], deadlineSec });
      plans.push({ mode: cr.mode, routes: cr.order,
        p: cr.mode === "race" ? cr.race.p : cr.cascade.p,
        expectedCost: cr.mode === "race" ? cr.race.reservedCost : cr.cascade.expectedCost,
        feasible: true, detail: cr });
      plans.push({ mode: "hedge", routes: cr.order, p: cr.race.p,
        expectedCost: (cr.cascade.expectedCost + cr.race.reservedCost) / 2,
        feasible: cr.race.fits });
    }
    return plans.filter((p) => p.feasible)
      .map((p) => ({ ...p, score: actionScore({ deltaValue: p.p,
        resources: { cost: p.expectedCost }, prices: { cost: this.prices.cost ?? 0 } }).score }))
      .sort((x, y) => y.score - x.score);
  }
  allocateTokens(stages, budgetTokens) {
    // I3: verification reserve carved out first.
    const flexible = Math.max(0, budgetTokens - this.verifyReserve.reserve);
    const alloc = allocateLogSuccess(stages, flexible);
    return { ...alloc, verifyReserve: this.verifyReserve.reserve,
      totalBudget: budgetTokens };
  }
  pageContext(items, freeTokens, runId = "run") {
    const r = selectEviction(items, freeTokens);
    const protectedIds = new Set(items.filter((i) => i.protected).map((i) => i.id));
    if (r.evict.some((id) => protectedIds.has(id))) throw new Error("I4 violated");
    this.emit("context.evicted", runId, { evict: r.evict, freed: r.freed, method: r.method });
    return r;
  }
  /**
   * Unified loop step. dispatch(reservation) is called ONLY after a
   * successful reservation (I1). Returns terminal-honest outcome.
   */
  async step({ runId, provider, amounts = {}, routes = [], deadlineSec = Infinity,
    dispatch, actuals = null } = {}) {
    const plans = this.enumeratePlans(routes, { deadlineSec });
    this.emit("plan.enumerated", runId, { plans: plans.map((p) => p.mode),
      best: plans[0]?.mode ?? null });
    const reservation = this.ledger.reserve({ provider, amounts, runId, now: this.now() });
    if (!reservation) {
      this.emit("run.terminal", runId, { outcome: "UNCERTAIN", reason: "quota-infeasible" });
      return { outcome: "UNCERTAIN", reason: "quota-infeasible", plans };
    }
    this.emit("quota.reserved", runId, { id: reservation.id, amounts });
    this.emit("verify.reserved", runId, { reserve: this.verifyReserve.reserve });
    this.emit("dispatch.started", runId, { plan: plans[0]?.mode ?? "direct" });
    let result;
    try { result = await dispatch(reservation); }
    catch (err) {
      if (!this.settled.has(reservation.id)) {
        this.ledger.release(reservation.id, { terminated: true });
        this.settled.add(reservation.id);
        this.emit("quota.released", runId, { id: reservation.id });
      }
      this.emit("run.terminal", runId, { outcome: "UNCERTAIN", reason: String(err?.message ?? err) });
      return { outcome: "UNCERTAIN", reason: "dispatch-error", plans };
    }
    this.emit("dispatch.finished", runId, { ok: !!result?.ok });
    if (!this.settled.has(reservation.id)) { // I10
      this.ledger.settle(reservation.id, actuals ?? amounts);
      this.settled.add(reservation.id);
      this.emit("quota.settled", runId, { id: reservation.id });
    }
    const outcome = result?.verified ? "VERIFIED_PASS"
      : result?.ok ? "PARTIAL" : "UNCERTAIN"; // I7
    this.emit("run.terminal", runId, { outcome });
    return { outcome, result, plans, reservationId: reservation.id };
  }
  updatePrices(usage, scheduled, eta = 0.1) {
    this.prices = updateShadowPrices(this.prices, usage, scheduled, eta);
    for (const k of Object.keys(this.prices))
      this.prices[k] = Math.min(1e6, Math.max(0, this.prices[k])); // I9
    return this.prices;
  }
  /** Deterministic replay: fold events into decision summary (I6). */
  static replay(events = []) {
    const summary = { runs: {}, reserved: 0, settled: 0, released: 0,
      evictions: 0, terminals: {} };
    for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
      const v = validateEvent(e);
      if (!v.ok) throw new Error(`replay schema: ${v.error}`);
      summary.runs[e.runId] ??= { events: 0 };
      summary.runs[e.runId].events++;
      if (e.type === "quota.reserved") summary.reserved++;
      if (e.type === "quota.settled") summary.settled++;
      if (e.type === "quota.released") summary.released++;
      if (e.type === "context.evicted") summary.evictions++;
      if (e.type === "run.terminal")
        summary.terminals[e.data.outcome] = (summary.terminals[e.data.outcome] ?? 0) + 1;
    }
    return summary;
  }
}
export const MILESTONES = Object.freeze([
  "ledger", "deterministic-router", "token-market", "context-pager",
  "calibration", "learning", "rollout",
]);
