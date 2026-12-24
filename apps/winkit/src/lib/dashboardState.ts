/**
 * View model for GET /dashboard/state (daemon contract, docs/
 * workspace-contracts.md). One owner-scoped snapshot: grouped trajectory,
 * needs-you, routing reason, receipt marks, context plugs.
 *
 * Honesty rules rendered verbatim: truncated groups say so (never the
 * whole run), a null routing reason renders the daemon note (never an
 * invented why), receipt UNCERTAIN / unknown-cost survive as-is (never
 * Verified, never $0), journal-sourced plugs claim ids/tokens only, and
 * approval action bodies never reach the view.
 */

export type DashboardGroup = { phase: string; count: number };
export type DashboardNeed = { kind: string; label: string; detail: string | null };
export type DashboardMark = { label: string; state: string; note: string | null };
/** One context plug's budget row. Null tokens = unrecorded (journal
 *  source), never zero-filled; shares exist only when tokens recorded. */
export type DashboardPlugRow = {
  id: string;
  enabled: boolean;
  residentTokens: number | null;
  budgetTokens: number | null;
  dedupedTokens: number | null;
  sharePct: number | null;
  budgetUsedPct: number | null;
  barPct: number | null;
  overBudget: boolean;
};

export type DashboardStateView = {
  hasRun: boolean;
  phase: string | null;
  groups: DashboardGroup[];
  totalSteps: number;
  truncatedLabel: string | null;
  needsYou: DashboardNeed[];
  routing: { model: string | null; line: string; source: string | null } | null;
  receipt: { verdict: string; marks: DashboardMark[]; artifactsCount: number } | null;
  plugs: {
    available: boolean;
    sourceLabel: string | null;
    enabled: number;
    total: number;
    residentTokens: number;
    budgetTokens: number;
    capUsedPct: number | null;
    tokensRecorded: boolean;
    rows: DashboardPlugRow[];
  };
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const pct1 = (part: number, whole: number): number => Math.round((part / whole) * 1000) / 10;

/** Hosted dashboard talks to the daemon proxy; local dev keeps /api. */
export function dashboardStatePath(hosted: boolean): string {
  return hosted ? "/winkit/dashboard/state" : "/api/dashboard/state";
}

function needLabel(n: Record<string, unknown>): DashboardNeed {
  const kind = str(n.kind) ?? "attention";
  if (kind === "approval") {
    const tool = str(n.tool);
    return { kind, label: tool ? `Approval · ${tool}` : "Approval", detail: str(n.reason) };
  }
  if (kind === "paused-run") return { kind, label: "Paused run", detail: str(n.title) };
  if (kind === "human-control") return { kind, label: "You have control", detail: null };
  return { kind, label: kind, detail: str(n.reason) ?? str(n.title) };
}

export function normalizeDashboardState(raw: unknown): DashboardStateView | null {
  const root = obj(raw);
  if (!root || root.ok !== true) return null;

  const trajectory = obj(root.trajectory) ?? {};
  const groups = arr(trajectory.groups)
    .map(obj)
    .filter((g): g is Record<string, unknown> => g !== null)
    .map((g) => ({ phase: str(g.phase) ?? "Work", count: num(g.count) }));
  const shown = groups.reduce((sum, g) => sum + g.count, 0);
  const totalSteps = num(trajectory.totalSteps);
  const truncatedLabel = trajectory.truncated === true
    ? `showing last ${shown} of ${totalSteps} steps`
    : null;

  const routingRaw = obj(root.routing);
  const routing = routingRaw
    ? {
        model: str(routingRaw.model),
        // Reason verbatim when recorded; otherwise the daemon's own note.
        line: str(routingRaw.reason) ?? str(routingRaw.note) ?? "no routing reason recorded",
        source: str(routingRaw.source),
      }
    : null;

  const receiptRaw = obj(root.receipt);
  const receipt = receiptRaw
    ? {
        verdict: str(receiptRaw.verdict) ?? "Unverified",
        marks: arr(receiptRaw.marks)
          .map(obj)
          .filter((m): m is Record<string, unknown> => m !== null)
          .map((m) => ({
            label: str(m.label) ?? str(m.id) ?? "mark",
            state: str(m.state) ?? "unknown",
            note: str(m.note),
          })),
        artifactsCount: arr(receiptRaw.artifacts).length,
      }
    : null;

  const plugsRaw = obj(root.contextPlugs) ?? {};
  const plugRows = arr(plugsRaw.plugs)
    .map(obj)
    .filter((p): p is Record<string, unknown> => p !== null);
  const source = str(plugsRaw.source);
  const residentTotal = plugRows.reduce((sum, p) => sum + (numOrNull(p.residentTokens) ?? 0), 0);
  const rows: DashboardPlugRow[] = plugRows
    .map((p) => {
      const residentTokens = numOrNull(p.residentTokens);
      const budgetTokens = numOrNull(p.budgetTokens);
      const budgetUsedPct =
        residentTokens !== null && budgetTokens !== null && budgetTokens > 0
          ? pct1(residentTokens, budgetTokens)
          : null;
      return {
        id: str(p.id) ?? str(p.kind) ?? "plug",
        enabled: p.enabled === true,
        residentTokens,
        budgetTokens,
        dedupedTokens: numOrNull(p.dedupedTokens),
        sharePct:
          residentTokens !== null && residentTotal > 0 ? pct1(residentTokens, residentTotal) : null,
        budgetUsedPct,
        barPct: budgetUsedPct === null ? null : Math.min(100, budgetUsedPct),
        overBudget: budgetUsedPct !== null && budgetUsedPct > 100,
      };
    })
    .sort((a, b) => (b.residentTokens ?? -1) - (a.residentTokens ?? -1));
  const plugs = {
    available: plugsRaw.available === true,
    sourceLabel:
      source === "journal" ? "from journal (daemon restarted)"
      : source === "manager" ? "live"
      : null,
    enabled: plugRows.filter((p) => p.enabled === true).length,
    total: plugRows.length,
    residentTokens: residentTotal,
    budgetTokens: plugRows.reduce((sum, p) => sum + (numOrNull(p.budgetTokens) ?? 0), 0),
    capUsedPct: typeof plugsRaw.capUsedPct === "number" ? plugsRaw.capUsedPct : null,
    tokensRecorded: rows.some((r) => r.residentTokens !== null),
    rows,
  };

  return {
    hasRun: obj(root.run) !== null,
    phase: str(trajectory.phase),
    groups,
    totalSteps,
    truncatedLabel,
    // Action bodies deliberately dropped: labels/details only.
    needsYou: arr(root.needsYou)
      .map(obj)
      .filter((n): n is Record<string, unknown> => n !== null)
      .map(needLabel),
    routing,
    receipt,
    plugs,
  };
}
