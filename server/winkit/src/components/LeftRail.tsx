"use client";

/**
 * Left rail: slim collapsible desktop session rail. Brand, New task,
 * recent sessions from the real persisted store (same source as the
 * history drawer — honest empty state, never invented entries), and
 * shortcuts wired to existing surfaces. Hidden below lg; the mobile
 * bottom nav is unchanged. Collapses to an icon strip, persisted, so
 * the center trajectory + composer are never displaced beyond the
 * bounded rail width.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  buildRailRecents,
  parseRailCollapsed,
  RAIL_KEY,
  railWidth,
  serializeRailCollapsed,
  type RailRecent,
} from "@/lib/leftRail";
import { WinkitPersistenceClient } from "@/lib/storage";

const icon = (paths: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);
const ICONS = {
  plus: icon(<path d="M12 5v14M5 12h14" />),
  mind: icon(<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></>),
  runs: icon(<><path d="M4 6h16M4 12h16M4 18h10" /></>),
  history: icon(<><path d="M3.5 12a8.5 8.5 0 1 1 2.5 6" /><path d="M3.5 12H7M12 7.5V12l3 2" /></>),
  settings: icon(<><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></>),
  collapse: icon(<><path d="M14.5 6L8.5 12l6 6" /></>),
  expand: icon(<><path d="M9.5 6l6 6-6 6" /></>),
  pin: icon(<path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" />),
};

function RailButton({
  collapsed,
  label,
  hint,
  onClick,
  children,
  accent,
}: {
  collapsed: boolean;
  label: string;
  hint?: string;
  onClick: () => void;
  children: ReactNode;
  accent?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={hint ? `${label} (${hint})` : label}
      aria-label={label}
      className={`flex h-8 items-center gap-2 rounded-[9px] px-2 text-[12.5px] transition-colors ${
        collapsed ? "justify-center px-0" : ""
      } ${accent ? "text-[#ffc43d] hover:bg-[#ffc43d]/10" : "text-white/60 hover:bg-white/[0.05] hover:text-white/90"}`}
    >
      <span className="flex-none">{children}</span>
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
      {!collapsed && hint && <span className="flex-none font-mono text-[9.5px] text-white/25">{hint}</span>}
    </button>
  );
}

export function LeftRail({
  currentSessionId,
  activeSessionIds,
  running,
  onNewTask,
  onOpenSession,
  onMind,
  onRuns,
  onHistory,
  onSettings,
}: {
  currentSessionId: string | null;
  activeSessionIds: readonly (string | null | undefined)[];
  running: boolean;
  onNewTask: () => void;
  onOpenSession: (id: string) => void;
  onMind: () => void;
  onRuns: () => void;
  onHistory: () => void;
  onSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [recents, setRecents] = useState<RailRecent[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        setCollapsed(parseRailCollapsed(localStorage.getItem(RAIL_KEY)));
      } catch (e) {
        console.warn("left rail: collapse state unavailable", e);
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const toggle = useCallback(() => {
    setCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem(RAIL_KEY, serializeRailCollapsed(next));
      } catch (e) {
        console.warn("left rail: collapse state unavailable", e);
      }
      return next;
    });
  }, []);

  // Real recents only: the persisted session store the history drawer reads.
  // Refresh when the current session or run state changes so a finished
  // task shows up without a reload.
  useEffect(() => {
    let live = true;
    const client = new WinkitPersistenceClient();
    client
      .listSessions()
      .then((rows) => {
        if (!live) return;
        setLoadError(false);
        setRecents(buildRailRecents(rows, { currentSessionId, activeSessionIds }));
      })
      .catch(() => {
        if (live) setLoadError(true);
      });
    return () => {
      live = false;
    };
    // activeSessionIds identity churns with daemon polls; session + running
    // transitions are the meaningful refresh points.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSessionId, running]);

  return (
    <aside
      aria-label="Sessions"
      className="mr-3 hidden min-h-0 flex-none flex-col overflow-hidden rounded-[16px] border border-white/[0.06] bg-[#0a0a09]/80 lg:flex"
      style={{ width: railWidth(collapsed) }}
    >
      <div className={`flex h-11 flex-none items-center gap-2 border-b border-white/[0.05] px-3 ${collapsed ? "justify-center px-0" : ""}`}>
        <span className="grid h-5 w-5 flex-none place-items-center rounded-[6px] bg-[#ffc43d] font-mono text-[11px] font-bold text-[#0a0a09]" aria-hidden="true">
          W
        </span>
        {!collapsed && <span className="text-[13px] font-medium tracking-tight text-white/90">Winkit</span>}
        {!collapsed && (
          <button type="button" onClick={toggle} title="Collapse rail" aria-label="Collapse rail" className="ml-auto rounded-md p-1 text-white/35 transition-colors hover:bg-white/[0.05] hover:text-white/80">
            {ICONS.collapse}
          </button>
        )}
      </div>

      <div className="flex flex-none flex-col gap-0.5 p-2 pb-1">
        <RailButton collapsed={collapsed} label="New task" hint="⌘N" onClick={onNewTask} accent>
          {ICONS.plus}
        </RailButton>
      </div>

      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          <div className="px-2 pb-1 pt-2 font-mono text-[9.5px] uppercase tracking-[0.14em] text-white/25">Recent</div>
          {recents === null && !loadError && <div className="px-2 py-1 text-[12px] text-white/30">Loading sessions…</div>}
          {loadError && <div className="px-2 py-1 text-[12px] text-white/30">Sessions unavailable right now.</div>}
          {recents !== null && recents.length === 0 && !loadError && (
            <div className="px-2 py-1 text-[12px] leading-relaxed text-white/30">No sessions yet. Your tasks will appear here.</div>
          )}
          <ul className="flex flex-col gap-0.5">
            {(recents ?? []).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onOpenSession(r.id)}
                  title={r.title}
                  aria-current={r.current ? "true" : undefined}
                  className={`flex w-full items-center gap-2 rounded-[9px] px-2 py-1.5 text-left transition-colors ${
                    r.current ? "bg-[#ffc43d]/[0.09] text-white/95" : "text-white/55 hover:bg-white/[0.05] hover:text-white/90"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 flex-none rounded-full ${r.running ? "animate-pulse bg-[#ffc43d]" : r.current ? "bg-[#ffc43d]/70" : "bg-white/15"}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] leading-tight">{r.title}</span>
                    <span className="block font-mono text-[9.5px] text-white/25">
                      {r.running ? "running · " : ""}
                      {r.age}
                    </span>
                  </span>
                  {r.pinned && <span className="flex-none text-[#ffc43d]/60">{ICONS.pin}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {collapsed && <div className="min-h-0 flex-1" />}

      <div className="flex flex-none flex-col gap-0.5 border-t border-white/[0.05] p-2">
        <RailButton collapsed={collapsed} label="Mind" hint="⌘M" onClick={onMind}>
          {ICONS.mind}
        </RailButton>
        <RailButton collapsed={collapsed} label="Runs" onClick={onRuns}>
          {ICONS.runs}
        </RailButton>
        <RailButton collapsed={collapsed} label="History" onClick={onHistory}>
          {ICONS.history}
        </RailButton>
        <RailButton collapsed={collapsed} label="Settings" onClick={onSettings}>
          {ICONS.settings}
        </RailButton>
        {collapsed && (
          <RailButton collapsed label="Expand rail" onClick={toggle}>
            {ICONS.expand}
          </RailButton>
        )}
      </div>
    </aside>
  );
}
