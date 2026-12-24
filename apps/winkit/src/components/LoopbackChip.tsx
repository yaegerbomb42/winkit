"use client";

import { useEffect, useRef, useState } from "react";
import { isHosted } from "@/lib/apiBase";
import { useComputeRoute, type DaemonState, type Link } from "@/lib/daemon";
import { buildLoopbackView } from "@/lib/loopback";
import type { Settings } from "@/lib/settings";

/**
 * Where-work-runs chip + panel. Renders the pure loopback view model from
 * state the workspace already holds (route, link, settings, last daemon
 * state, last measured daemon-check round-trip). It probes nothing itself.
 */
export function LoopbackChip({
  s,
  link,
  state,
  lastRttMs,
  onOpenCompute,
}: {
  s: Settings;
  link: Link;
  state: DaemonState | null;
  lastRttMs?: number | null;
  onOpenCompute: () => void;
}) {
  const route = useComputeRoute();
  const [openPanel, setOpenPanel] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openPanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenPanel(false);
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpenPanel(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [openPanel]);

  const view = buildLoopbackView({
    route,
    link,
    daemonUrl: s.daemonUrl,
    hostedPage: isHosted(),
    paired: !!s.daemonToken,
    state,
    lastRttMs,
  });

  return (
    <div ref={wrapRef} className="relative flex-none">
      <button
        type="button"
        onClick={() => setOpenPanel((v) => !v)}
        className="neo-btn !h-7 min-w-0 gap-1.5 !rounded-full !px-2.5 !text-[11.5px]"
        title={view.headline}
        aria-label={`Where work runs: ${view.chipLabel}. ${view.headline}`}
        aria-expanded={openPanel}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className="flex-none" style={{ color: "#ffc43d" }}>
          <rect x="3" y="4" width="18" height="12" rx="2" stroke="currentColor" strokeWidth="1.8" />
          <path d="M8 20h8M12 16v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <span className="max-w-[150px] truncate text-white/70">{view.chipLabel}</span>
        <i className="dot" data-tone={view.tone} />
      </button>
      {openPanel && (
        <div
          role="dialog"
          aria-label="Where work runs"
          className="absolute right-0 top-[calc(100%+8px)] z-50 w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl border border-white/[0.09] bg-[#0a0a09] p-3.5 shadow-2xl"
        >
          <p className="text-[13px] font-medium leading-snug text-white/90">{view.headline}</p>
          <dl className="mt-2.5 space-y-1.5">
            {view.rows.map((row) => (
              <div key={row.label} className="flex min-w-0 items-baseline justify-between gap-3">
                <dt className="flex-none font-mono text-[9.5px] uppercase tracking-wide text-white/30">{row.label}</dt>
                <dd className="min-w-0 break-words text-right text-[11.5px] leading-snug text-white/75">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2.5 border-t border-white/[0.07] pt-2.5 text-[11.5px] leading-relaxed text-amber-100/80">{view.nextStep}</p>
          <button
            type="button"
            onClick={() => {
              setOpenPanel(false);
              onOpenCompute();
            }}
            className="neo-btn mt-2.5 !h-7 !rounded-full !px-3 !text-[11.5px]"
          >
            Compute settings
          </button>
        </div>
      )}
    </div>
  );
}
