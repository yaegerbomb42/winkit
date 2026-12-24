"use client";

/**
 * Mind drawer (Cmd+M): Soul / Memory / Why / Contexts on one calm
 * surface. Memory + Contexts are the real existing panels; Why renders
 * recorded decision evidence from GET /dashboard/state (routing reason,
 * receipt marks, needs-you, plugs) as a searchable timeline — verbatim,
 * UNCERTAIN stays amber, never invented. Soul has no daemon contract
 * yet, so it renders an honest empty state.
 */
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Search, X } from "lucide-react";
import { MemoryPanel } from "./MemoryPanel";
import { ContextPanel } from "./ContextPanels";
import { isHosted } from "@/lib/apiBase";
import {
  dashboardStatePath,
  normalizeDashboardState,
  type DashboardStateView,
} from "@/lib/dashboardState";
import { buildWhyEntries, filterWhyEntries, type WhyTone } from "@/lib/whyTimeline";
import type { DaemonState } from "@/lib/daemon";
import type { CtxItem, Entry } from "@/lib/agent";

type MindTab = "soul" | "memory" | "why" | "contexts";
const TABS: { id: MindTab; label: string }[] = [
  { id: "soul", label: "Soul" },
  { id: "memory", label: "Memory" },
  { id: "why", label: "Why" },
  { id: "contexts", label: "Contexts" },
];

function HonestEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="px-4 py-6">
      <h4 className="text-[13px] font-medium text-white/80">{title}</h4>
      <p className="mt-1 max-w-md text-[12px] leading-relaxed text-white/40">{body}</p>
    </div>
  );
}

type WhyLoad =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "offline" }
  | { kind: "ok"; view: DashboardStateView };

const TONE_DOT: Record<WhyTone, string> = {
  pass: "bg-emerald-300/80",
  fail: "bg-red-300/90",
  amber: "bg-[#ffc43d]",
  neutral: "bg-white/30",
};
const TONE_TEXT: Record<WhyTone, string> = {
  pass: "text-emerald-300/90",
  fail: "text-red-300/90",
  amber: "text-amber-200/90",
  neutral: "text-white/75",
};

function WhyPanel({ running }: { running: boolean }) {
  const [load, setLoad] = useState<WhyLoad>({ kind: "loading" });
  const [query, setQuery] = useState("");

  const fetchLoad = useCallback(async (): Promise<WhyLoad> => {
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
      console.warn("winkit: why timeline fetch failed, offline", e);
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

  if (load.kind === "loading") {
    return <HonestEmpty title="Why" body="Loading recorded decisions…" />;
  }
  if (load.kind === "auth") {
    return <HonestEmpty title="Why" body="Sign in to see routing reasons, receipt marks, and what needs you." />;
  }
  if (load.kind === "offline") {
    return (
      <div className="px-4 py-6">
        <h4 className="text-[13px] font-medium text-white/80">Why</h4>
        <p className="mt-1 text-[12px] leading-relaxed text-white/40">
          Decision evidence unavailable offline.
        </p>
        <button type="button" onClick={() => void refresh()} className="mt-2 inline-flex items-center gap-1 text-[12px] text-amber-200/80 hover:text-amber-100">
          <RefreshCw size={11} /> Retry
        </button>
      </div>
    );
  }

  const { entries, emptyReason } = buildWhyEntries(load.view);
  if (emptyReason) return <HonestEmpty title="Why" body={emptyReason} />;
  const shown = filterWhyEntries(entries, query);

  return (
    <div className="min-w-0 px-4 py-4">
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5">
        <Search size={12} className="flex-none text-white/35" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search decisions…"
          aria-label="Search decisions"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-white/85 outline-none placeholder:text-white/30"
        />
        <span className="flex-none font-mono text-[10px] text-white/30">
          {shown.length}/{entries.length}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 text-[12px] text-white/40">No recorded decision matches “{query}”.</p>
      ) : (
        <ol className="relative mt-4 space-y-3 border-l border-white/[0.08] pl-4">
          {shown.map((entry, i) => (
            <li key={`${entry.kind}-${i}`} className="relative min-w-0">
              <span className={`absolute -left-[21px] top-[5px] h-[9px] w-[9px] rounded-full ${TONE_DOT[entry.tone]}`} aria-hidden />
              <p className={`break-words text-[12.5px] font-medium leading-snug ${TONE_TEXT[entry.tone]}`}>
                {entry.title}
              </p>
              {entry.detail && (
                <p className="mt-0.5 break-words text-[11.5px] leading-relaxed text-white/45">
                  {entry.detail}
                </p>
              )}
              <p className="mt-0.5 font-mono text-[9.5px] uppercase tracking-wide text-white/25">
                {entry.kind}
              </p>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-4 text-[10.5px] leading-relaxed text-white/30">
        Recorded evidence only — routing, receipt, needs-you, and plugs as the daemon reported them.
      </p>
    </div>
  );
}

export function MindDrawer({ entries, running, sessionId, ctx, state, onClose }: {
  entries: Entry[]; running: boolean; sessionId: string | null;
  ctx: CtxItem[]; state: DaemonState | null; onClose: () => void;
}) {
  const [tab, setTab] = useState<MindTab>("memory");
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" role="dialog" aria-label="Mind" onClick={onClose}>
      <aside className="flex h-full w-full max-w-xl flex-col border-l border-white/[0.08] bg-[#0a0a09]" onClick={(e) => e.stopPropagation()}>
        <header className="flex h-12 flex-none items-center gap-1 border-b border-white/[0.06] px-3">
          <span className="mr-2 text-[12px] font-medium text-white/80">Mind</span>
          {TABS.map((t) => (
            <button key={t.id} className="seg !h-7 !px-2.5 text-[11.5px]" data-on={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
          <span className="flex-1" />
          <span className="font-mono text-[10px] text-white/25">⌘M</span>
          <button className="seg !h-7 !px-2" aria-label="Close Mind" onClick={onClose}><X size={13} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "soul" && <HonestEmpty title="Soul" body="No soul document is wired to this daemon yet. When the contract lands, the agent's standing character doc renders here as a readable card with visible diffs — nothing is invented in the meantime." />}
          {tab === "why" && <WhyPanel running={running} />}
          {tab === "memory" && <MemoryPanel standalone entries={entries} running={running} sessionId={sessionId} />}
          {tab === "contexts" && <ContextPanel embedded ctx={ctx} entries={entries} running={running} sessionId={sessionId} state={state} />}
        </div>
      </aside>
    </div>
  );
}
