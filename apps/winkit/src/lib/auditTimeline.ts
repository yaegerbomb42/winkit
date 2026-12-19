/**
 * Adapter audit events in the run trajectory.
 *
 * The daemon records every adapter invocation to .winkit/adapter-audit.jsonl
 * (GET /plugins/audit, newest first). Until now that log only lived in the
 * Adapters settings panel, detached from the run that caused it. This module
 * normalizes those events and interleaves the ones that fall inside the
 * visible session's time window into the ActivityLog stream, so an approval,
 * denial, or adapter failure reads in place, next to the tool call around it.
 *
 * Honesty rules:
 * - Only events with a parseable timestamp can be placed; untimed events stay
 *   in the Adapters panel (which lists everything) rather than being guessed
 *   into the trajectory.
 * - Only events inside the session window are shown. The window is the span
 *   of timed entries, widened by a small slack for clock skew between the
 *   daemon (audit timestamps) and the browser (entry timestamps). Entries
 *   hydrated from older sessions carry no timestamp — with no timed entries
 *   there is no window and nothing is interleaved.
 * - Severity comes only from what the daemon recorded: a scope denial or an
 *   error outcome. Nothing is inferred from the adapter or action name.
 */

import type { AdapterAuditEvent } from "./daemon";

export type AuditSeverity = "denied" | "error" | "ok" | "info";

export type AuditTimelineItem = {
  /** Stable identity for React keys; derived from event content, not index. */
  id: string;
  /** Epoch ms the daemon recorded the event. */
  at: number;
  adapterId: string;
  action: string | null;
  /** Scope decision as recorded ("allow" / "deny" / …), null when absent. */
  decision: string | null;
  severity: AuditSeverity;
  surface: string | null;
  outcome: string | null;
  durationMs: number | null;
  /** Human detail: approval tier, scope reasons, or the recorded reason. */
  detail: string | null;
  /** Lowercased haystack for the trajectory search box. */
  searchText: string;
};

/** Clock-skew slack around the session window, each side. */
export const AUDIT_WINDOW_SLACK_MS = 120_000;

const clean = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Epoch ms from an audit timestamp (ISO string or epoch number), else null. */
export function auditEventTime(t: unknown): number | null {
  if (typeof t === "number" && Number.isFinite(t) && t > 0) return t;
  if (typeof t === "string" && t.trim()) {
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function severityOf(e: AdapterAuditEvent): AuditSeverity {
  if (e.scope?.decision === "deny") return "denied";
  const outcome = clean(e.outcome)?.toLowerCase() ?? "";
  if (outcome === "error" || outcome === "failed" || outcome === "failure") return "error";
  if (e.scope?.decision === "allow" || outcome === "ok" || outcome === "success") return "ok";
  return "info";
}

/**
 * Normalize raw daemon audit events (newest first) into timeline items,
 * oldest first. Untimed events are dropped (see header), exact duplicates
 * (same time/adapter/action/decision/outcome — e.g. a poll overlapping a
 * refetch) collapse to one.
 */
export function normalizeAuditEvents(events: readonly AdapterAuditEvent[]): AuditTimelineItem[] {
  const seen = new Set<string>();
  const items: AuditTimelineItem[] = [];
  for (const e of events) {
    const at = auditEventTime(e.t);
    if (at === null) continue;
    const adapterId = clean(e.adapterId) ?? "adapter";
    const action = clean(e.action);
    const decision = clean(e.scope?.decision);
    const outcome = clean(e.outcome);
    const id = `${at}|${adapterId}|${action ?? ""}|${decision ?? ""}|${outcome ?? ""}|${clean(e.event) ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const reasons = Array.isArray(e.scope?.reasons) ? e.scope.reasons.map(clean).filter(Boolean) : [];
    const approval = e.approval?.tier ? `approval ${e.approval.tier}${e.approval.action ? `/${e.approval.action}` : ""}${e.approval.decidedBy ? ` by ${e.approval.decidedBy}` : ""}` : null;
    const detailParts = [approval, reasons.length ? reasons.join("; ") : clean(e.reason)].filter(Boolean);
    const surface = clean(e.surface);
    const durationMs = typeof e.durationMs === "number" && Number.isFinite(e.durationMs) && e.durationMs >= 0 ? Math.round(e.durationMs) : null;
    items.push({
      id,
      at,
      adapterId,
      action,
      decision,
      severity: severityOf(e),
      surface: surface ? `${surface}${clean(e.surfaceSource) ? ` (${clean(e.surfaceSource)})` : ""}` : null,
      outcome,
      durationMs,
      detail: detailParts.length ? detailParts.join(" — ") : null,
      searchText: [adapterId, action, decision, outcome, surface, clean(e.event), clean(e.riskTier), ...detailParts]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    });
  }
  return items.sort((a, b) => a.at - b.at);
}

/**
 * The session window from timed entries, or null when no entry is timed.
 * `now` extends the end while a run is live so an adapter call that just
 * happened (after the last rendered entry) still lands in the stream.
 */
export function auditWindow(
  entryTimes: readonly (number | null | undefined)[],
  opts: { now?: number; running?: boolean; slackMs?: number } = {},
): { start: number; end: number } | null {
  const times = entryTimes.filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  if (!times.length) return null;
  const slack = opts.slackMs ?? AUDIT_WINDOW_SLACK_MS;
  const end = Math.max(...times, opts.running && opts.now ? opts.now : -Infinity);
  return { start: Math.min(...times) - slack, end: end + slack };
}

/** Items inside the session window; empty when there is no window. */
export function auditItemsInWindow(
  items: readonly AuditTimelineItem[],
  entryTimes: readonly (number | null | undefined)[],
  opts: { now?: number; running?: boolean; slackMs?: number } = {},
): AuditTimelineItem[] {
  const w = auditWindow(entryTimes, opts);
  if (!w) return [];
  return items.filter((i) => i.at >= w.start && i.at <= w.end);
}

/** Trajectory search + errors-only filtering, mirroring filterActionLog. */
export function filterAuditItems(
  items: readonly AuditTimelineItem[],
  opts: { query?: string; errorsOnly?: boolean } = {},
): AuditTimelineItem[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  return items.filter((i) => {
    if (opts.errorsOnly && i.severity !== "denied" && i.severity !== "error") return false;
    if (q && !i.searchText.includes(q)) return false;
    return true;
  });
}

export type TimelineRow<B> = { kind: "block"; block: B } | { kind: "audit"; item: AuditTimelineItem };

/**
 * Interleave audit items into rendered blocks by time. Blocks keep their
 * order; an audit item lands before the first block that starts after it.
 * Untimed blocks never attract audit items in front of them — items wait for
 * the next timed block or fall to the end — so replay/filter order of the
 * entries themselves is untouched.
 */
export function mergeAuditIntoBlocks<B>(
  blocks: readonly B[],
  blockAt: (block: B) => number | null,
  items: readonly AuditTimelineItem[],
): TimelineRow<B>[] {
  const rows: TimelineRow<B>[] = [];
  let next = 0;
  for (const block of blocks) {
    const at = blockAt(block);
    if (at !== null) {
      while (next < items.length && items[next].at <= at) rows.push({ kind: "audit", item: items[next++] });
    }
    rows.push({ kind: "block", block });
  }
  while (next < items.length) rows.push({ kind: "audit", item: items[next++] });
  return rows;
}
