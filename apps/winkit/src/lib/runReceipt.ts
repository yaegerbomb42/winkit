/**
 * Run receipt: a calm cost/time summary of the most recent run, built only
 * from data the daemon actually recorded — per-turn served-model badges on
 * trajectory entries (model, provider, token split) and entry timestamps.
 *
 * Honesty rules, same as the savings ledger:
 * - A turn whose price is unknown (no known list price, not free/local, or
 *   no recorded input/output split to price) is excluded from every $ total
 *   and counted in `unknownCostTurns` — never posed as $0.
 * - Free/local turns are $0 actual API fees and counted separately.
 * - Duration comes from entry timestamps; when they are absent (older
 *   hydrated sessions) it is null, not estimated.
 * - No measured turns → no receipt (null), rather than an empty card.
 */
import { costForTokens, formatUsd, isFreeModel, priceInfoForModel } from "./modelRouter";

/** Structural slice of a trajectory entry the receipt reads. */
export type ReceiptEntry = {
  kind?: string;
  at?: number;
  err?: boolean;
  turn?: {
    provider?: string | null;
    model: string;
    tokens?: number;
    inputTokens?: number;
    outputTokens?: number;
  } | null;
};

export type ModelMixRow = {
  /** Display label, provider-prefixed unless the model id already carries it. */
  label: string;
  model: string;
  provider: string | null;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Share of the run's measured tokens, 0–100 (by turns when no tokens). */
  sharePct: number;
  /** Known spend for this model; null when every turn was unpriced. */
  costUsd: number | null;
  freeLocalTurns: number;
  unknownCostTurns: number;
};

export type RunReceipt = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** False when some turn recorded only a token total (no in/out split). */
  splitKnown: boolean;
  /** Known spend across priced turns; null when no turn could be priced. */
  costUsd: number | null;
  knownCostTurns: number;
  unknownCostTurns: number;
  freeLocalTurns: number;
  toolCalls: number;
  errors: number;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  /** Per-model rows, largest token share first. */
  models: ModelMixRow[];
};

const TOOL_KINDS = new Set(["bash", "file", "computer", "browser", "tool"]);
const nonNeg = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const validAt = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/**
 * Entries of the most recent run: from the last user prompt to the end.
 * With no user entry (hydrated/partial sessions) the whole list is one run.
 */
export function latestRunEntries<T extends ReceiptEntry>(entries: readonly T[] | null | undefined): T[] {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
  let start = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].kind === "user") { start = i; break; }
  }
  return list.slice(start);
}

/**
 * Aggregates the latest run's measured turns into a receipt, or null when
 * the run recorded no served-model turns (nothing measured to summarize).
 * `running` + `now` make the duration tick with the live run.
 */
export function buildRunReceipt(
  entries: readonly ReceiptEntry[] | null | undefined,
  opts: { running?: boolean; now?: number } = {},
): RunReceipt | null {
  const segment = latestRunEntries(entries);
  if (!segment.length) return null;

  const byModel = new Map<string, ModelMixRow & { pricedTurns: number }>();
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let splitKnown = true;
  let costUsd = 0;
  let knownCostTurns = 0;
  let unknownCostTurns = 0;
  let freeLocalTurns = 0;
  let toolCalls = 0;
  let errors = 0;

  for (const entry of segment) {
    if (entry.kind && TOOL_KINDS.has(entry.kind)) toolCalls++;
    if (entry.err || entry.kind === "error") errors++;
    const badge = entry.turn;
    if (!badge || typeof badge.model !== "string" || !badge.model) continue;

    turns++;
    const provider = typeof badge.provider === "string" && badge.provider ? badge.provider : null;
    const hasSplit = badge.inputTokens !== undefined || badge.outputTokens !== undefined;
    const input = nonNeg(badge.inputTokens);
    const output = nonNeg(badge.outputTokens);
    const total = hasSplit ? input + output : nonNeg(badge.tokens);
    if (!hasSplit) splitKnown = false;
    inputTokens += input;
    outputTokens += output;
    totalTokens += total;

    const freeLocal = isFreeModel({ model: badge.model, profileId: "" }, { providerId: provider ?? undefined });
    let turnCost: number | null = null;
    if (freeLocal) {
      turnCost = 0;
      freeLocalTurns++;
    } else if (hasSplit) {
      const { price } = priceInfoForModel(badge.model, { freeLocal: false });
      if (price) turnCost = costForTokens({ inputTokens: input, outputTokens: output }, price);
    }
    if (turnCost === null) unknownCostTurns++;
    else { knownCostTurns++; costUsd += turnCost; }

    const key = `${provider ?? ""}\n${badge.model}`;
    let row = byModel.get(key);
    if (!row) {
      const label = provider && !badge.model.toLowerCase().startsWith(provider.toLowerCase() + "/")
        ? `${provider}/${badge.model}`
        : badge.model;
      row = {
        label, model: badge.model, provider, turns: 0,
        inputTokens: 0, outputTokens: 0, totalTokens: 0, sharePct: 0,
        costUsd: null, freeLocalTurns: 0, unknownCostTurns: 0, pricedTurns: 0,
      };
      byModel.set(key, row);
    }
    row.turns++;
    row.inputTokens += input;
    row.outputTokens += output;
    row.totalTokens += total;
    if (freeLocal) row.freeLocalTurns++;
    if (turnCost === null) row.unknownCostTurns++;
    else { row.pricedTurns++; row.costUsd = (row.costUsd ?? 0) + turnCost; }
  }

  if (turns === 0) return null;

  const models = [...byModel.values()]
    .map(({ pricedTurns: _priced, ...row }) => ({
      ...row,
      sharePct: totalTokens > 0
        ? Math.round((row.totalTokens / totalTokens) * 100)
        : Math.round((row.turns / turns) * 100),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.turns - a.turns || a.label.localeCompare(b.label));

  const startedAt = validAt(segment[0].at);
  const lastAt = validAt(segment[segment.length - 1].at);
  const endedAt = opts.running ? validAt(opts.now) ?? lastAt : lastAt;
  const durationMs = startedAt !== null && endedAt !== null && endedAt >= startedAt ? endedAt - startedAt : null;

  return {
    turns, inputTokens, outputTokens, totalTokens, splitKnown,
    costUsd: knownCostTurns > 0 ? costUsd : null,
    knownCostTurns, unknownCostTurns, freeLocalTurns,
    toolCalls, errors, startedAt, endedAt, durationMs, models,
  };
}

/** One measured turn on the receipt scrubber, with run totals up to it. */
export type ReceiptScrubPoint = {
  /** 1-based measured-turn number within the latest run. */
  turn: number;
  /** Provider-prefixed model label, same as receipt model rows. */
  label: string;
  model: string;
  provider: string | null;
  /** Turn timestamp; null when the entry recorded none. */
  at: number | null;
  /** Ms from run start to this turn; null when either timestamp is absent. */
  elapsedMs: number | null;
  turnTokens: number;
  cumTokens: number;
  cumInputTokens: number;
  cumOutputTokens: number;
  /** Known spend up to this turn; null until a priced/free turn lands. */
  cumCostUsd: number | null;
  /** Unpriced turns up to this point — excluded from $, never $0. */
  unknownCostTurns: number;
  freeLocal: boolean;
  toolCalls: number;
  errors: number;
};

/**
 * Scrub points for the latest run: one per measured turn, cumulative
 * tokens/cost/tools/errors as of that turn. Same honesty rules as the
 * receipt — unpriced turns keep cumCostUsd null until a priced turn
 * lands, and elapsed is null rather than estimated. The final point's
 * totals agree with buildRunReceipt. Empty when nothing was measured.
 */
export function buildReceiptScrub(
  entries: readonly ReceiptEntry[] | null | undefined,
): ReceiptScrubPoint[] {
  const segment = latestRunEntries(entries);
  const startedAt = segment.length ? validAt(segment[0].at) : null;
  const points: ReceiptScrubPoint[] = [];
  let cumTokens = 0;
  let cumInputTokens = 0;
  let cumOutputTokens = 0;
  let cumCostUsd: number | null = null;
  let unknownCostTurns = 0;
  let toolCalls = 0;
  let errors = 0;

  for (const entry of segment) {
    if (entry.kind && TOOL_KINDS.has(entry.kind)) toolCalls++;
    if (entry.err || entry.kind === "error") errors++;
    const badge = entry.turn;
    if (!badge || typeof badge.model !== "string" || !badge.model) continue;

    const provider = typeof badge.provider === "string" && badge.provider ? badge.provider : null;
    const hasSplit = badge.inputTokens !== undefined || badge.outputTokens !== undefined;
    const input = nonNeg(badge.inputTokens);
    const output = nonNeg(badge.outputTokens);
    const total = hasSplit ? input + output : nonNeg(badge.tokens);
    cumInputTokens += input;
    cumOutputTokens += output;
    cumTokens += total;

    const freeLocal = isFreeModel({ model: badge.model, profileId: "" }, { providerId: provider ?? undefined });
    let turnCost: number | null = null;
    if (freeLocal) {
      turnCost = 0;
    } else if (hasSplit) {
      const { price } = priceInfoForModel(badge.model, { freeLocal: false });
      if (price) turnCost = costForTokens({ inputTokens: input, outputTokens: output }, price);
    }
    if (turnCost === null) unknownCostTurns++;
    else cumCostUsd = (cumCostUsd ?? 0) + turnCost;

    const at = validAt(entry.at);
    points.push({
      turn: points.length + 1,
      label: provider && !badge.model.toLowerCase().startsWith(provider.toLowerCase() + "/")
        ? `${provider}/${badge.model}`
        : badge.model,
      model: badge.model,
      provider,
      at,
      elapsedMs: startedAt !== null && at !== null && at >= startedAt ? at - startedAt : null,
      turnTokens: total,
      cumTokens,
      cumInputTokens,
      cumOutputTokens,
      cumCostUsd,
      unknownCostTurns,
      freeLocal,
      toolCalls,
      errors,
    });
  }
  return points;
}

/** Compact token count: "999", "4.2k", "128k", "1.24M". */
export function formatTokens(n: number): string {
  const v = nonNeg(n);
  if (v < 1000) return String(v);
  if (v < 1_000_000) {
    const k = v / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return `${Number((v / 1_000_000).toFixed(2))}M`;
}

/** Calm duration: "42s", "3m 12s", "1h 04m"; "—" when unmeasured. */
export function formatRunDuration(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.floor(ms / 1000);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${String(total % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** One-line headline, omitting whatever was not measured. */
export function receiptHeadline(receipt: RunReceipt, opts: { showCost?: boolean } = {}): string {
  const parts: string[] = [];
  if (opts.showCost !== false) parts.push(receipt.costUsd === null ? "cost unknown" : formatUsd(receipt.costUsd));
  parts.push(`${formatTokens(receipt.totalTokens)} tok`);
  if (receipt.durationMs !== null) parts.push(formatRunDuration(receipt.durationMs));
  parts.push(`${receipt.turns} turn${receipt.turns === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** Plain-text receipt for the clipboard — same numbers, same honesty notes. */
export function receiptText(receipt: RunReceipt, opts: { showCost?: boolean; running?: boolean } = {}): string {
  const showCost = opts.showCost !== false;
  const lines = [
    `Winkit run receipt${opts.running ? " (so far)" : ""}`,
    receiptHeadline(receipt, { showCost }),
  ];
  if (receipt.splitKnown) lines.push(`in ${receipt.inputTokens.toLocaleString("en-US")} · out ${receipt.outputTokens.toLocaleString("en-US")} tok`);
  if (receipt.toolCalls > 0) lines.push(`${receipt.toolCalls} tool call${receipt.toolCalls === 1 ? "" : "s"}${receipt.errors > 0 ? ` · ${receipt.errors} error${receipt.errors === 1 ? "" : "s"}` : ""}`);
  for (const row of receipt.models) {
    const cost = !showCost ? "" : row.costUsd === null ? " · cost unknown" : ` · ${formatUsd(row.costUsd)}`;
    lines.push(`- ${row.label} — ${row.sharePct}% · ${formatTokens(row.totalTokens)} tok · ${row.turns} turn${row.turns === 1 ? "" : "s"}${cost}${row.freeLocalTurns > 0 ? " · free-local" : ""}`);
  }
  if (showCost && receipt.unknownCostTurns > 0) {
    lines.push(`${receipt.unknownCostTurns} turn${receipt.unknownCostTurns === 1 ? "" : "s"} unpriced — excluded from $ totals, never counted as $0.`);
  }
  if (!receipt.splitKnown) lines.push("Some turns recorded only a token total (no in/out split).");
  return lines.join("\n");
}
