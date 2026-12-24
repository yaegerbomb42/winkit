/**
 * Why timeline model: ordered decision entries for the Mind drawer "Why"
 * tab, derived ONLY from the GET /dashboard/state view model
 * (dashboardState.ts). Every entry restates recorded evidence — routing
 * reason verbatim (or unrecorded, said out loud), receipt verdict and
 * marks with UNCERTAIN kept amber (never pass), needs-you items, context
 * plug tokens/cap, phase and truncation. No run = honest empty reason;
 * a why is never invented.
 */
import type { DashboardStateView } from "./dashboardState";

export type WhyTone = "pass" | "fail" | "amber" | "neutral";
export type WhyEntry = {
  kind: "phase" | "routing" | "needs-you" | "receipt" | "mark" | "plugs";
  title: string;
  detail: string;
  tone: WhyTone;
};

const fmt = (n: number): string => n.toLocaleString("en-US");

function verdictTone(verdict: string): WhyTone {
  if (verdict === "Verified") return "pass";
  if (verdict === "Failed") return "fail";
  return "amber"; // UNCERTAIN / Unverified stay amber, never green
}

function markTone(state: string): WhyTone {
  if (state === "pass") return "pass";
  if (state === "fail") return "fail";
  return "amber";
}

export function buildWhyEntries(
  view: DashboardStateView | null | undefined,
): { entries: WhyEntry[]; emptyReason: string | null } {
  if (!view || !view.hasRun) {
    return {
      entries: [],
      emptyReason:
        "No run yet. Routing reason, receipt marks, and needs-you decisions appear here after your first run — nothing is invented in the meantime.",
    };
  }

  const entries: WhyEntry[] = [];

  const phaseDetail = [
    `${fmt(view.totalSteps)} steps recorded`,
    view.truncatedLabel,
    view.groups.length
      ? view.groups.map((g) => `${g.phase} ${g.count}`).join(" · ")
      : null,
  ].filter(Boolean).join(" — ");
  entries.push({
    kind: "phase",
    title: view.phase ? `Phase · ${view.phase}` : "Phase not recorded",
    detail: phaseDetail,
    tone: "neutral",
  });

  if (view.routing) {
    const r = view.routing;
    entries.push({
      kind: "routing",
      title: r.model ? `Model · ${r.model}` : "Model not recorded",
      detail: [r.line, r.source ? `source: ${r.source}` : null]
        .filter(Boolean).join(" — "),
      tone: r.model ? "neutral" : "amber",
    });
  }

  for (const need of view.needsYou) {
    entries.push({
      kind: "needs-you",
      title: need.label,
      detail: need.detail ?? "Waiting on you.",
      tone: "amber",
    });
  }

  if (view.receipt) {
    entries.push({
      kind: "receipt",
      title: `Receipt · ${view.receipt.verdict}`,
      detail: `${fmt(view.receipt.artifactsCount)} artifact${view.receipt.artifactsCount === 1 ? "" : "s"} on the receipt`,
      tone: verdictTone(view.receipt.verdict),
    });
    for (const mark of view.receipt.marks) {
      entries.push({
        kind: "mark",
        title: `${mark.label} · ${mark.state}`,
        detail: mark.note ?? "",
        tone: markTone(mark.state),
      });
    }
  }

  const p = view.plugs;
  entries.push({
    kind: "plugs",
    title: `Context plugs · ${p.enabled}/${p.total} enabled`,
    detail: [
      p.available
        ? `${fmt(p.residentTokens)} resident of ${fmt(p.budgetTokens)} budget tokens`
        : "plug meter unavailable",
      p.capUsedPct !== null ? `${Math.round(p.capUsedPct)}% of cap` : null,
      p.sourceLabel,
    ].filter(Boolean).join(" — "),
    tone: p.capUsedPct !== null && p.capUsedPct >= 90 ? "amber" : "neutral",
  });

  return { entries, emptyReason: null };
}

export function filterWhyEntries(entries: WhyEntry[], query: string): WhyEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) =>
    `${e.kind} ${e.title} ${e.detail}`.toLowerCase().includes(q),
  );
}
