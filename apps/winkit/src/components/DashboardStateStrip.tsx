"use client";

import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { isHosted } from "@/lib/apiBase";
import {
  dashboardStatePath,
  normalizeDashboardState,
  type DashboardStateView,
} from "@/lib/dashboardState";

type Load =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "offline" }
  | { kind: "ok"; view: DashboardStateView };

const PHASES = ["Plan", "Work", "Checkpoint", "Proof"] as const;

function verdictClass(verdict: string): string {
  if (verdict === "Verified") return "text-emerald-300/90";
  if (verdict === "Failed") return "text-red-300/90";
  return "text-amber-200/90"; // UNCERTAIN / Unverified stay amber, never green
}

function markClass(state: string): string {
  if (state === "pass") return "text-emerald-300/80";
  if (state === "fail") return "text-red-300/90";
  return "text-amber-200/80";
}

/**
 * One-line run truth from GET /dashboard/state: phase groups, needs-you,
 * routing reason, receipt verdict, context plugs. Everything renders
 * verbatim from the daemon contract — null reasons and UNCERTAIN marks
 * are shown as recorded, never smoothed over.
 */
export function DashboardStateStrip({ running }: { running: boolean }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);

  const fetchLoad = useCallback(async (): Promise<Load> => {
    try {
      const r = await fetch(dashboardStatePath(isHosted()), {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (r.status === 401 || r.status === 403) return { kind: "auth" };
      if (!r.ok) return { kind: "offline" };
      const view = normalizeDashboardState(JSON.parse(await r.text()));
      return view ? { kind: "ok", view } : { kind: "offline" };
    } catch (e) {
      console.warn("winkit: dashboard state fetch failed, offline", e);
      return { kind: "offline" };
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoad(await fetchLoad());
  }, [fetchLoad]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = await fetchLoad();
      if (!cancelled) setLoad(next);
    })();
    return () => { cancelled = true; };
  }, [fetchLoad, running]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void refresh(), 15000);
    return () => clearInterval(t);
  }, [refresh, running]);

  const shell =
    "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-white/[0.06] bg-[#0a0a09]/80 px-3 py-2 text-[11.5px] text-white/60";

  if (load.kind === "loading") {
    return <div className={shell} aria-label="Run state">Loading run state…</div>;
  }
  if (load.kind === "auth") {
    return (
      <div className={shell} aria-label="Run state">
        Sign in to see routing, receipt, and what needs you.
      </div>
    );
  }
  if (load.kind === "offline") {
    return (
      <div className={shell} aria-label="Run state">
        <span>Run state unavailable offline.</span>
        <button type="button" onClick={() => void refresh()} className="inline-flex items-center gap-1 text-amber-200/80 hover:text-amber-100">
          <RefreshCw size={11} /> Retry
        </button>
      </div>
    );
  }

  const v = load.view;
  if (!v.hasRun) {
    return (
      <div className={shell} aria-label="Run state">
        <span className="font-medium text-white/75">No run yet</span>
        <span>Routing reason, receipt, and needs-you appear here after your first run.</span>
      </div>
    );
  }

  const counts = new Map(v.groups.map((g) => [g.phase, g.count]));
  return (
    <section className={shell} aria-label="Run state">
      <span className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Trajectory phases">
        {PHASES.map((phase) => (
          <span
            key={phase}
            className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] ${
              v.phase === phase
                ? "bg-amber-300/15 text-amber-100"
                : "bg-white/[0.04] text-white/45"
            }`}
          >
            {phase} {counts.get(phase) ?? 0}
          </span>
        ))}
        {v.truncatedLabel && <span className="text-white/35">({v.truncatedLabel})</span>}
      </span>

      {v.needsYou.length > 0 && (
        <span className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Needs you">
          {v.needsYou.map((need, i) => (
            <span key={`${need.kind}-${i}`} title={need.detail ?? undefined}
              className="rounded-md bg-amber-300/15 px-1.5 py-0.5 font-medium text-amber-100">
              Needs you · {need.label}
            </span>
          ))}
        </span>
      )}

      {v.routing && (
        <span className="min-w-0 truncate" title={v.routing.source ?? undefined}>
          <span className="text-white/35">routed</span>{" "}
          <span className="font-mono text-white/80">{v.routing.model ?? "model unrecorded"}</span>
          <span className="text-white/35"> — </span>
          <span>{v.routing.line}</span>
        </span>
      )}

      {v.receipt && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1 hover:text-white/85">
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          Receipt{" "}
          <span className={`font-medium ${verdictClass(v.receipt.verdict)}`}>{v.receipt.verdict}</span>
          {v.receipt.artifactsCount > 0 && (
            <span className="text-white/35">
              · {v.receipt.artifactsCount} artifact{v.receipt.artifactsCount === 1 ? "" : "s"}
            </span>
          )}
        </button>
      )}

      {v.plugs.available && v.plugs.total > 0 && (
        <button type="button" aria-expanded={budgetOpen} onClick={() => setBudgetOpen((o) => !o)}
          className="inline-flex min-w-0 items-center gap-1 hover:text-white/85">
          {budgetOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span className="truncate">
            <span className="text-white/35">context</span>{" "}
            {v.plugs.enabled}/{v.plugs.total} plugs
            {v.plugs.tokensRecorded
              ? <> · {v.plugs.residentTokens.toLocaleString("en-US")} tok</>
              : <> · tokens unrecorded</>}
            {v.plugs.capUsedPct !== null && <> · {v.plugs.capUsedPct}% of turn cap</>}
            {v.plugs.sourceLabel && <span className="text-white/35"> · {v.plugs.sourceLabel}</span>}
          </span>
        </button>
      )}

      <button type="button" onClick={() => void refresh()} aria-label="Refresh run state"
        className="ml-auto inline-flex items-center gap-1 text-white/35 hover:text-amber-100">
        <RefreshCw size={11} />
      </button>

      {budgetOpen && v.plugs.available && v.plugs.total > 0 && (
        <div className="flex w-full min-w-0 flex-col gap-1.5 border-t border-white/[0.06] pt-1.5" aria-label="Context budget">
          <span className="text-white/40">
            Context budget
            {v.plugs.tokensRecorded && v.plugs.budgetTokens > 0 && (
              <> · {v.plugs.residentTokens.toLocaleString("en-US")} / {v.plugs.budgetTokens.toLocaleString("en-US")} tok resident</>
            )}
          </span>
          {v.plugs.tokensRecorded && v.plugs.residentTokens > 0 && (
            <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.05]" aria-hidden="true">
              {v.plugs.rows.filter((r) => (r.sharePct ?? 0) > 0).map((r, i) => (
                <span key={r.id} title={`${r.id} ${r.sharePct}%`}
                  style={{ width: `${r.sharePct}%`, opacity: Math.max(0.25, 1 - i * 0.18) }}
                  className="h-full bg-amber-300" />
              ))}
            </span>
          )}
          <ul className="flex min-w-0 flex-col gap-0.5">
            {v.plugs.rows.map((r) => (
              <li key={r.id} className={`flex min-w-0 flex-wrap items-center gap-x-2 ${r.enabled ? "" : "opacity-45"}`}>
                <span className="w-20 truncate font-mono text-white/75">{r.id}</span>
                {r.barPct !== null && (
                  <span className="h-1 w-24 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
                    <span style={{ width: `${r.barPct}%` }}
                      className={`block h-full ${r.overBudget ? "bg-red-300" : "bg-amber-300/80"}`} />
                  </span>
                )}
                {r.residentTokens !== null ? (
                  <span>
                    {r.residentTokens.toLocaleString("en-US")}
                    {r.budgetTokens !== null && <> / {r.budgetTokens.toLocaleString("en-US")}</>} tok
                    {r.budgetUsedPct !== null && (
                      <span className={r.overBudget ? "text-red-300/90" : "text-white/40"}> · {r.budgetUsedPct}% of budget</span>
                    )}
                    {r.sharePct !== null && r.sharePct > 0 && <span className="text-white/40"> · {r.sharePct}% of resident</span>}
                    {(r.dedupedTokens ?? 0) > 0 && (
                      <span className="text-emerald-300/80"> · deduped {(r.dedupedTokens ?? 0).toLocaleString("en-US")}</span>
                    )}
                  </span>
                ) : (
                  <span className="text-white/40">tokens unrecorded</span>
                )}
                {!r.enabled && <span className="text-white/35">off</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {open && v.receipt && (
        <ul className="flex w-full min-w-0 flex-col gap-0.5 border-t border-white/[0.06] pt-1.5" aria-label="Receipt marks">
          {v.receipt.marks.map((mark) => (
            <li key={mark.label} className="flex min-w-0 flex-wrap gap-x-2">
              <span className={markClass(mark.state)}>{mark.state}</span>
              <span className="text-white/75">{mark.label}</span>
              {mark.note && <span className="min-w-0 truncate text-white/40">{mark.note}</span>}
            </li>
          ))}
          {v.receipt.marks.length === 0 && <li className="text-white/40">No receipt marks recorded.</li>}
        </ul>
      )}
    </section>
  );
}
