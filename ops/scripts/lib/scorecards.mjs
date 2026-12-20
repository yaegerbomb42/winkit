// Scorecard builders for the live-proof harness.
//
// Two audiences, one honesty rule (see proof-core.mjs):
//   - stranger scorecard: the headless P0 stranger test (real daemon/pair/run,
//     stubbed Ollama + agent CLI) is wiring evidence only. It is PASS for
//     wiring, and always UNCERTAIN for the live stranger claim until a real
//     model, VM and browser were exercised.
//   - weekly strategist scorecard: every metric in the Astra scorecard shape
//     is either measured (with direction and target) or explicitly missing.
//     Missing metrics make the week UNCERTAIN, never green by omission.
//
// Pure and dependency-free (the two imports are pure shared modules), so
// tests/e2e can exercise every rule with fixtures.

import { SCORECARD_METRICS } from "../../../server/winkit/daemon/runs/intelligence/strategy-core.mjs";
import { evaluateP0Gate, formatP0Gate, P0_STEPS } from "../../../server/winkit/shared/p0-gate.mjs";
import { VERDICT, aggregateVerdicts } from "./proof-core.mjs";

const num = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const fmt = (v, digits = 4) => {
  if (v == null) return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return String(Number(n.toFixed(digits)));
};

/* ───────────────────────── weekly strategist scorecard ───────────────────────── */

const STATUS_PRIORITY = Object.freeze({
  worsening: 0,
  "target-missed": 1,
  missing: 2,
  measured: 3,
  improving: 4,
  "target-met": 5,
});

/**
 * Build the weekly strategist scorecard.
 *
 * input = { week?, metrics?, previous?, targets? }
 * metrics/targets are keyed by SCORECARD_METRICS names; previous is last
 * week's metrics for deltas.
 */
export function buildWeeklyScorecard(input = {}) {
  const metrics = input.metrics && typeof input.metrics === "object" ? input.metrics : {};
  const previous = input.previous && typeof input.previous === "object" ? input.previous : {};
  const targets = input.targets && typeof input.targets === "object" ? input.targets : {};

  const rows = SCORECARD_METRICS.map(([metric, direction]) => {
    const value = num(metrics[metric]);
    const prev = num(previous[metric]);
    const target = num(targets[metric]);
    const delta = value != null && prev != null ? value - prev : null;
    const improving = delta == null ? null
      : delta === 0 ? "flat"
        : (direction === "up" ? delta > 0 : delta < 0) ? "improving" : "worsening";
    const targetMet = value != null && target != null
      ? (direction === "up" ? value >= target : value <= target)
      : null;
    const status = value == null ? "missing"
      : targetMet === false ? "target-missed"
        : improving === "worsening" ? "worsening"
          : targetMet === true ? "target-met"
            : improving === "improving" ? "improving"
              : "measured";
    return { metric, direction, value, previous: prev, delta, target, improving, targetMet, status };
  });

  const missing = rows.filter((r) => r.status === "missing").map((r) => r.metric);
  const offTrack = rows.filter((r) => r.status === "worsening" || r.status === "target-missed");
  const verdict = aggregateVerdicts(rows.map((r) => {
    if (r.status === "missing") return VERDICT.UNCERTAIN;
    if (r.status === "worsening" || r.status === "target-missed") return VERDICT.FAIL;
    return VERDICT.PASS;
  }));

  const decisions = [...rows]
    .filter((r) => ["worsening", "target-missed", "missing"].includes(r.status))
    .sort((a, b) => (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9))
    .slice(0, 3)
    .map((r) => {
      if (r.status === "missing") {
        return `${r.metric}: not measured this week — instrument it or mark the week UNCERTAIN (no silent zero).`;
      }
      const dir = r.direction === "up" ? "higher is better" : "lower is better";
      const target = r.target == null ? "no target set" : `target ${fmt(r.target)}`;
      return `${r.metric}: ${r.status} at ${fmt(r.value)} (${dir}, ${target}) — investigate before scaling spend.`;
    });

  return {
    kind: "weekly-strategist-scorecard",
    week: input.week ?? null,
    verdict,
    rows,
    decisions,
    summary: {
      metrics: rows.length,
      measured: rows.filter((r) => r.status !== "missing").length,
      missing: missing.length,
      offTrack: offTrack.length,
      onTrack: rows.filter((r) => r.status === "improving" || r.status === "target-met").length,
      missingMetrics: missing,
    },
  };
}

/** Markdown for a weekly scorecard; verdict and gaps stay in the first lines. */
export function formatWeeklyScorecard(card = {}) {
  const lines = [];
  lines.push(`# Weekly strategist scorecard${card.week ? ` — ${card.week}` : ""}`);
  lines.push("");
  lines.push(`**Verdict: ${card.verdict ?? VERDICT.UNCERTAIN}**` +
    ` (${card.summary?.measured ?? 0}/${card.summary?.metrics ?? 0} measured, ` +
    `${card.summary?.missing ?? 0} missing, ${card.summary?.offTrack ?? 0} off track)`);
  lines.push("");
  lines.push("| Metric | Value | Prev | Δ | Direction | Target | Status |");
  lines.push("|---|---:|---:|---:|---|---:|---|");
  for (const r of card.rows || []) {
    const arrow = r.direction === "up" ? "↑ better" : "↓ better";
    lines.push(`| ${r.metric} | ${fmt(r.value)} | ${fmt(r.previous)} | ${r.delta == null ? "—" : (r.delta > 0 ? "+" : "") + fmt(r.delta)} | ${arrow} | ${fmt(r.target)} | ${r.status} |`);
  }
  lines.push("");
  lines.push("## Strategist decisions");
  if (!(card.decisions || []).length) lines.push("- Nothing off track and nothing missing: keep the current plan for one more week.");
  else for (const d of card.decisions) lines.push(`- ${d}`);
  lines.push("");
  lines.push("_Generated by `ops/scripts/weekly-scorecard.mjs`. Missing is never zero; a metric without data keeps the week UNCERTAIN._");
  return lines.join("\n");
}

/* ───────────────────────── stranger-test scorecard ───────────────────────── */

// Only steps that correspond to a P0 gate step are fed to the gate. `pair`
// and `saved-work` have no P0 equivalent, and landing/size are never measured
// by the headless test, so the gate stays honestly unverified.
const P0_ALIAS = Object.freeze({
  detect: "detect",
  model: "model",
  boot: "boot",
  "first-task": "first-task",
});
const P0_IDS = new Set(P0_STEPS.map((s) => s.id));

/**
 * Score a stranger-test result (the JSON returned by runStrangerTest).
 * Returns wiring/live verdicts, the P0 gate evaluation, and the explicit
 * unverified list the test itself reports.
 */
export function buildStrangerScorecard(result = {}, { budgetMs = 120_000 } = {}) {
  const steps = (Array.isArray(result.steps) ? result.steps : []).map((s) => ({
    id: String(s?.id ?? "?"),
    ok: s?.ok === true,
    ms: Number.isFinite(Number(s?.ms)) ? Number(s.ms) : null,
    detail: s?.detail != null ? String(s.detail) : "",
  }));
  const failed = steps.filter((s) => !s.ok);
  const totalMs = Number.isFinite(Number(result.totalMs))
    ? Number(result.totalMs)
    : steps.reduce((a, s) => a + (s.ms ?? 0), 0);
  const budget = Number.isFinite(Number(result.budgetMs)) ? Number(result.budgetMs) : budgetMs;
  const budgetOk = totalMs <= budget;

  const wiring = result.ok === true && failed.length === 0 && budgetOk
    ? VERDICT.PASS
    : (result.ok === false || failed.length > 0 || !budgetOk)
      ? VERDICT.FAIL
      : VERDICT.UNCERTAIN;

  const stubbed = Array.isArray(result.stubbed) ? result.stubbed.map(String) : [];
  const unverified = Array.isArray(result.unverified) ? result.unverified.map(String) : [];
  // A stubbed dependency can never produce a live pass, even when wiring is green.
  const live = wiring !== VERDICT.PASS
    ? wiring
    : stubbed.length || unverified.length
      ? VERDICT.UNCERTAIN
      : VERDICT.PASS;

  const timings = steps
    .filter((s) => P0_ALIAS[s.id] && P0_IDS.has(P0_ALIAS[s.id]) && s.ms != null)
    .map((s) => ({ id: P0_ALIAS[s.id], ms: s.ms, source: "live" }));
  const p0 = evaluateP0Gate(timings);

  return {
    kind: "winkit-stranger-scorecard",
    wiring,
    live,
    budget: { totalMs, budgetMs: budget, ok: budgetOk },
    p0,
    steps,
    failed: failed.map((s) => s.id),
    stubbed,
    unverified,
    model: result.model ?? null,
    vmPreset: result.vmPreset ?? null,
    runId: result.runId ?? null,
    error: result.error ?? null,
  };
}

/** Markdown for a stranger scorecard. */
export function formatStrangerScorecard(card = {}) {
  const lines = [];
  lines.push("# Stranger-test scorecard");
  lines.push("");
  lines.push(`**Wiring: ${card.wiring ?? VERDICT.UNCERTAIN}** · **Live stranger claim: ${card.live ?? VERDICT.UNCERTAIN}**`);
  lines.push("");
  lines.push(`Budget: ${((card.budget?.totalMs ?? 0) / 1000).toFixed(2)}s / ${((card.budget?.budgetMs ?? 0) / 1000).toFixed(2)}s ${card.budget?.ok ? "(in budget)" : "(OVER BUDGET)"}`);
  if (card.model) lines.push(`Model: ${card.model}${card.vmPreset ? ` · VM preset: ${card.vmPreset}` : ""}`);
  if (card.runId) lines.push(`Run: ${card.runId}`);
  if (card.error) lines.push(`Error: ${card.error}`);
  lines.push("");
  lines.push("| Step | Result | Time | Detail |");
  lines.push("|---|---|---:|---|");
  for (const s of card.steps || []) {
    lines.push(`| ${s.id} | ${s.ok ? "ok" : "FAIL"} | ${s.ms == null ? "—" : `${(s.ms / 1000).toFixed(2)}s`} | ${String(s.detail || "").replace(/\|/g, "\\|")} |`);
  }
  lines.push("");
  if ((card.stubbed || []).length) lines.push(`Stubbed (harness only): ${card.stubbed.join(", ")}`);
  if ((card.unverified || []).length) lines.push(`Still unverified: ${card.unverified.join(", ")}`);
  lines.push("");
  lines.push("```");
  lines.push(formatP0Gate(card.p0 || evaluateP0Gate([])));
  lines.push("```");
  lines.push("");
  lines.push("_Generated by `ops/scripts/stranger-score.mjs`. A stub success proves wiring, not model quality, a real VM boot or a real browser._");
  return lines.join("\n");
}
