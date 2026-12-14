/**
 * Gradient: scoreboard-driven selection pressure for 24/7 autonomous mode.
 * The state machine lives host-side in public/winkit.mjs (GradientTracker);
 * the pure math here mirrors the daemon copies exactly and is covered by
 * tests/gradient.test.mjs. UI reads the daemon's gradient status view.
 */

export type ScoreboardMetric = {
  name: string;
  command: string;
  extract: string | null;
  direction: "higher" | "lower";
  weight: number;
  regressionTolerancePct: number;
};

export type Scoreboard = { minImprovementPct: number; metrics: ScoreboardMetric[] };

export type MetricDelta = {
  name: string;
  direction: "higher" | "lower";
  before: number | null;
  after: number | null;
  improvementPct: number | null;
  regressed: boolean;
};

export type ScoreboardDelta = {
  compositePct: number | null;
  perMetric: MetricDelta[];
  regressions: string[];
  missing: string[];
};

export type Rfc = {
  hypothesis: string;
  targetMetric: string;
  expectedDeltaPct: number | null;
  approach: string;
  risk: string;
};

export type GradientMetricView = {
  name: string;
  direction: "higher" | "lower";
  weight: number;
  value: number | null;
  baseline: number | null;
  deltaPct: number | null;
};

export type GradientVerdict = {
  cycle: number;
  keep: boolean;
  compositePct: number | null;
  reason: string;
  at?: string;
};

export type GradientBetView = { id: string; label: string; keep: boolean; compositePct: number | null; tokens: number };

export type GradientStatus = {
  enabled: boolean;
  hasScoreboard: boolean;
  minImprovementPct?: number | null;
  metrics?: GradientMetricView[];
  compositePct?: number | null;
  plateau?: boolean;
  cyclesSinceImprovement?: number;
  currentRfc?: Rfc | null;
  queuedRfcs?: number;
  lastVerdict?: GradientVerdict | null;
  lastBets?: { cycle: number; rfc: string | null; winner: string | null; bets: GradientBetView[]; at?: string } | null;
  graveyardCount?: number;
  latestGraveyard?: string | null;
  focus?: FocusStatus | null;
  auction?: AuctionStatus | null;
  taste?: TasteStatus | null;
  latent?: LatentPrePass | null;
};

/* ── Phase 2 shapes: focus supervisor, opportunity auction, taste, latent ── */

export type FocusVerdictKind = "CONTINUE" | "PIVOT" | "STOP_ASK";

export type FocusStatus = {
  lastVerdict: FocusVerdictKind | null;
  reason: string;
  question: string | null;
  cycle: number;
  needsInput: boolean;
};

export type AuctionCandidate = {
  lens: string;
  hypothesis: string;
  targetMetric: string;
  userVisibleImpact: number;
  confidence: number;
  cost: number;
  priority: number;
  justification: string;
  approach: string;
  risk: string;
};

export type AuctionStatus = {
  cycle: number;
  winner: (AuctionCandidate & { preMortem?: string }) | null;
  candidates: AuctionCandidate[];
  ignored: { hypothesis: string; why: string }[];
  preMortem: string;
  disqualified: string | null;
};

export type TasteStatus = { rules: string[]; eventCount: number };

export type LatentPrePass = { literal: string; latent: string; successFeel: string };

/* ── pure mirrors (daemon: public/winkit.mjs gradient section) ── */

const metricName = (v: unknown, i: number): string =>
  String(v || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "metric-" + (i + 1);

export function normalizeScoreboard(input: unknown): Scoreboard | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const obj = input as Record<string, unknown>;
  const raw = Array.isArray(obj.metrics) ? obj.metrics : [];
  const seen = new Set<string>();
  const metrics: ScoreboardMetric[] = [];
  for (const m of raw.slice(0, 12)) {
    if (!m || typeof m !== "object") continue;
    const rec = m as Record<string, unknown>;
    const command = String(rec.command || "").trim().slice(0, 1000);
    if (!command) continue;
    let name = metricName(rec.name, metrics.length);
    while (seen.has(name)) name = name + "-x";
    seen.add(name);
    const weight = Number(rec.weight);
    const tol = Number(rec.regressionTolerancePct);
    metrics.push({
      name,
      command,
      extract: typeof rec.extract === "string" && rec.extract.trim() ? rec.extract.trim().slice(0, 300) : null,
      direction: rec.direction === "lower" ? "lower" : "higher",
      weight: Number.isFinite(weight) && weight > 0 ? Math.min(100, weight) : 1,
      regressionTolerancePct: Number.isFinite(tol) ? Math.min(100, Math.max(0, tol)) : 0,
    });
  }
  if (!metrics.length) return null;
  const min = Number(obj.minImprovementPct);
  return { minImprovementPct: Number.isFinite(min) ? Math.min(100, Math.max(0, min)) : 1, metrics };
}

export function metricImprovementPct(
  metric: Pick<ScoreboardMetric, "direction"> | null | undefined,
  baseline: number | null | undefined,
  value: number | null | undefined,
): number | null {
  const b = Number(baseline);
  const v = Number(value);
  if (baseline === null || baseline === undefined || value === null || value === undefined) return null;
  if (!Number.isFinite(b) || !Number.isFinite(v)) return null;
  const signed = metric && metric.direction === "lower" ? b - v : v - b;
  if (b === 0) return Math.max(-100, Math.min(100, signed));
  return (signed / Math.abs(b)) * 100;
}

export function scoreboardDelta(
  scoreboard: Scoreboard | null,
  beforeValues: Record<string, number | null> = {},
  afterValues: Record<string, number | null> = {},
): ScoreboardDelta {
  const perMetric: MetricDelta[] = [];
  const regressions: string[] = [];
  const missing: string[] = [];
  let weighted = 0;
  let weightSum = 0;
  for (const metric of scoreboard?.metrics ?? []) {
    const before = beforeValues?.[metric.name];
    const after = afterValues?.[metric.name];
    const hasBefore = before !== null && before !== undefined && Number.isFinite(Number(before));
    const hasAfter = after !== null && after !== undefined && Number.isFinite(Number(after));
    if (!hasBefore || !hasAfter) {
      missing.push(metric.name);
      perMetric.push({
        name: metric.name,
        direction: metric.direction,
        before: hasBefore ? Number(before) : null,
        after: hasAfter ? Number(after) : null,
        improvementPct: null,
        regressed: false,
      });
      continue;
    }
    const improvementPct = metricImprovementPct(metric, before, after) ?? 0;
    const regressed = improvementPct < -metric.regressionTolerancePct;
    if (regressed) regressions.push(metric.name);
    weighted += improvementPct * metric.weight;
    weightSum += metric.weight;
    perMetric.push({ name: metric.name, direction: metric.direction, before: Number(before), after: Number(after), improvementPct, regressed });
  }
  return { compositePct: weightSum > 0 ? weighted / weightSum : null, perMetric, regressions, missing };
}

export const TRIVIAL_RFC_RE =
  /\b(docstrings?|documentation|comments?|type ?hints?|type annotations?|lint|formatting|renames?|error messages?|readme|typos?|whitespace|import order)\b/i;

export function normalizeRfcs(
  input: unknown,
  metricNames: string[] = [],
): { rfcs: Rfc[]; rejected: { hypothesis: string; reason: string }[] } {
  const raw = Array.isArray(input)
    ? input
    : input && typeof input === "object" && Array.isArray((input as Record<string, unknown>).rfcs)
      ? ((input as Record<string, unknown>).rfcs as unknown[])
      : [];
  const known = new Set(metricNames.map((n) => metricName(n, 0)));
  const rfcs: Rfc[] = [];
  const rejected: { hypothesis: string; reason: string }[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    const hypothesis = String(rec.hypothesis || rec.title || "").trim().slice(0, 500);
    const approach = String(rec.approach || "").trim().slice(0, 1000);
    const targetMetric = metricName(rec.targetMetric || rec.metric || "", 0);
    const reject = (reason: string) => rejected.push({ hypothesis: hypothesis || "(untitled)", reason });
    if (!hypothesis) { reject("missing hypothesis"); continue; }
    if (!rec.targetMetric && !rec.metric) { reject("no target metric named"); continue; }
    if (known.size && !known.has(targetMetric)) { reject("target metric '" + targetMetric + "' is not on the scoreboard"); continue; }
    if (TRIVIAL_RFC_RE.test(hypothesis + " " + approach)) { reject("trivial ticket (cosmetic work is banned)"); continue; }
    if (rfcs.length >= 3) { reject("over the 3-RFC cap"); continue; }
    const expectedRaw = rec.expectedDeltaPct ?? rec.expectedDelta;
    const expected = expectedRaw === null || expectedRaw === undefined ? NaN : Number(expectedRaw);
    rfcs.push({
      hypothesis,
      targetMetric,
      expectedDeltaPct: Number.isFinite(expected) ? Math.min(1000, Math.max(-100, expected)) : null,
      approach,
      risk: String(rec.risk || "").trim().slice(0, 500),
    });
  }
  return { rfcs, rejected };
}

/** Opportunity-cost priority, recomputed daemon-side — never trust model arithmetic. */
export function auctionPriority(c: { userVisibleImpact: number; confidence: number; cost: number }): number {
  const impact = Math.min(10, Math.max(1, Number(c.userVisibleImpact) || 1));
  const confidence = Math.min(10, Math.max(1, Number(c.confidence) || 1));
  const cost = Math.min(10, Math.max(1, Number(c.cost) || 1));
  return Math.round(((impact * confidence) / cost) * 100) / 100;
}

/* ── display helpers ── */

export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "n/a";
  const v = Number(n);
  return (v >= 0 ? "+" : "") + v.toFixed(2) + "%";
}

export function gradientSummaryLine(g: GradientStatus | null | undefined): string | null {
  if (!g || !g.enabled) return null;
  if (!g.hasScoreboard) return "scoreboard: not authored yet";
  const parts = [`composite ${fmtPct(g.compositePct)} vs baseline`];
  if (g.plateau) parts.push("plateau");
  if (g.lastVerdict) parts.push(`cycle ${g.lastVerdict.cycle} ${g.lastVerdict.keep ? "kept" : "rolled back"}`);
  if (g.graveyardCount) parts.push(`${g.graveyardCount} in graveyard`);
  return parts.join(" · ");
}
