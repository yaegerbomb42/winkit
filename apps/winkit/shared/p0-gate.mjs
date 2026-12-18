/**
 * P0 gate: clean machine, landing -> agent working, < 2 minutes, no
 * terminal knowledge (docs: winkit focus plan 2026-12-18).
 *
 * Pure evaluator over measured step timings. A step that was not measured
 * is "unverified", never silently counted as fast: the gate only passes
 * when every required step was measured inside its budget and the total
 * is under the limit. Fixture/simulated timings must be labelled as such
 * by the caller (source: "fixture"); they can never produce a live pass.
 */

export const P0_TOTAL_BUDGET_MS = 120_000;

/** Required landing->first-task steps with per-step budgets (sum < total). */
export const P0_STEPS = [
  { id: "landing", label: "Landing page interactive", budgetMs: 10_000 },
  { id: "detect", label: "Hardware + Ollama/helper detection", budgetMs: 15_000 },
  { id: "model", label: "Model ready (present or pulled)", budgetMs: 45_000 },
  { id: "size", label: "VM size chosen (pre-selected default)", budgetMs: 10_000 },
  { id: "boot", label: "VM/runner boot + pairing", budgetMs: 30_000 },
  { id: "first-task", label: "First task accepted, agent working", budgetMs: 10_000 },
];

const STEP_IDS = new Set(P0_STEPS.map((s) => s.id));

/**
 * Evaluate measured timings: [{ id, ms, source?: "live"|"fixture" }].
 * Returns { pass, livePass, totalMs, budgetMs, steps, blockers }.
 * pass = all required steps measured, each in budget, total in budget.
 * livePass = pass with every step source "live" (the real P0 gate).
 */
export function evaluateP0Gate(timings = []) {
  const byId = new Map();
  const blockers = [];
  for (const t of Array.isArray(timings) ? timings : []) {
    if (!t || !STEP_IDS.has(t.id)) { blockers.push(`unknown step: ${t?.id ?? "?"}`); continue; }
    if (byId.has(t.id)) { blockers.push(`duplicate step: ${t.id}`); continue; }
    if (!Number.isFinite(t.ms) || t.ms < 0) { blockers.push(`invalid timing for ${t.id}`); continue; }
    byId.set(t.id, { ms: t.ms, source: t.source === "live" ? "live" : "fixture" });
  }
  let totalMs = 0;
  const steps = P0_STEPS.map((step) => {
    const got = byId.get(step.id);
    if (!got) {
      blockers.push(`unverified step: ${step.id} (${step.label}) was not measured`);
      return { ...step, ms: null, source: null, status: "unverified" };
    }
    totalMs += got.ms;
    const status = got.ms <= step.budgetMs ? "ok" : "over-budget";
    if (status === "over-budget") blockers.push(`${step.id} took ${got.ms}ms, budget ${step.budgetMs}ms`);
    return { ...step, ms: got.ms, source: got.source, status };
  });
  if (totalMs > P0_TOTAL_BUDGET_MS) blockers.push(`total ${totalMs}ms exceeds ${P0_TOTAL_BUDGET_MS}ms gate`);
  const pass = blockers.length === 0;
  const livePass = pass && steps.every((s) => s.source === "live");
  const slowest = steps.filter((s) => s.ms != null).sort((a, b) => b.ms - a.ms)[0] ?? null;
  return { pass, livePass, totalMs, budgetMs: P0_TOTAL_BUDGET_MS, steps, blockers, slowest: slowest?.id ?? null };
}

/** Human report; fixture results are labelled, never dressed as live. */
export function formatP0Gate(result) {
  const lines = [`P0 gate: landing -> agent working < ${result.budgetMs / 1000}s`];
  for (const s of result.steps) {
    const t = s.ms == null ? "not measured" : `${(s.ms / 1000).toFixed(1)}s (${s.source})`;
    lines.push(`  ${s.status === "ok" ? "✓" : s.status === "over-budget" ? "✗" : "?"} ${s.id}: ${t} / budget ${s.budgetMs / 1000}s — ${s.label}`);
  }
  lines.push(`  total measured: ${(result.totalMs / 1000).toFixed(1)}s${result.slowest ? ` · slowest: ${result.slowest}` : ""}`);
  if (result.livePass) lines.push("  LIVE PASS: clean-machine gate met with live timings.");
  else if (result.pass) lines.push("  FIXTURE PASS ONLY: budgets fit, but live clean-machine run is still unverified.");
  else lines.push(`  NOT MET: ${result.blockers.join("; ")}`);
  return lines.join("\n");
}
