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
  };
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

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
  const plugs = {
    available: plugsRaw.available === true,
    sourceLabel:
      source === "journal" ? "from journal (daemon restarted)"
      : source === "manager" ? "live"
      : null,
    enabled: plugRows.filter((p) => p.enabled === true).length,
    total: plugRows.length,
    residentTokens: plugRows.reduce((sum, p) => sum + num(p.residentTokens), 0),
    budgetTokens: plugRows.reduce((sum, p) => sum + num(p.budgetTokens), 0),
    capUsedPct: typeof plugsRaw.capUsedPct === "number" ? plugsRaw.capUsedPct : null,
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
