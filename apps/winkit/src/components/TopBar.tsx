"use client";

import type { ReactNode } from "react";
import { Layers, Search, Settings2, Sparkles } from "lucide-react";
import { concurrentRunsLabel, type DaemonState, type Link } from "@/lib/daemon";
import { AccountButton } from "./AuthModal";
import { LoopbackChip } from "./LoopbackChip";
import { updateSettings, type Settings } from "@/lib/settings";

export type SettingsTab = "model" | "compute" | "tools" | "account";

type Tone = "on" | "warn" | "off";

function status(s: Settings, link: Link, state: DaemonState | null): { tone: Tone; label: string; detail: string } {
  const host = state?.host;
  const machine = host ? `${host.platform === "darwin" ? "Mac" : host.platform === "win32" ? "Windows" : "Linux"} · ${host.cores} cores` : "No compute paired";
  if (link === "unpaired") return { tone: "off", label: "Connect compute", detail: "Pair a machine to run the VM" };
  if (link === "auth") return { tone: "warn", label: "Re-pair", detail: "The pairing token expired" };
  if (link === "offline") return { tone: "off", label: "Offline", detail: `Daemon unreachable at ${s.daemonUrl}` };
  const vm = state?.vm ?? "off";
  if (vm === "running") return { tone: "on", label: "VM running", detail: machine };
  if (vm === "paused") return { tone: "warn", label: "VM paused", detail: machine };
  if (vm === "building") return { tone: "warn", label: "Building VM", detail: state?.build || machine };
  if (vm === "starting") return { tone: "warn", label: "Starting VM", detail: machine };
  return { tone: "off", label: "VM off", detail: machine };
}

function BrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 26 26" fill="none" aria-hidden className="flex-none">
      <defs>
        <linearGradient id="brand-mark" x1="0" y1="0" x2="26" y2="26">
          <stop stopColor="#99f6e4" />
          <stop offset="1" stopColor="#a5b4fc" />
        </linearGradient>
      </defs>
      <path d="M6 6l7 14 7-14M6 6l7 5 7-5" stroke="url(#brand-mark)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity=".72" />
      <circle cx="6" cy="6" r="2.5" fill="url(#brand-mark)" />
      <circle cx="20" cy="6" r="2.5" fill="url(#brand-mark)" />
      <circle cx="13" cy="20" r="2.5" fill="url(#brand-mark)" />
    </svg>
  );
}

export function TopBar({
  s,
  link,
  state,
  open,
  onAccount,
  onPalette,
  notifySlot,
  lastRttMs,
}: {
  s: Settings;
  link: Link;
  state: DaemonState | null;
  open: (t: SettingsTab) => void;
  onAccount: () => void;
  /** Opens the global command palette (⌘K). */
  onPalette: () => void;
  /** Leave-and-return run notifications bell (components/RunNotifications). */
  notifySlot?: ReactNode;
  /** Last measured daemon-check round-trip (hist.lat), when one exists. */
  lastRttMs?: number | null;
}) {
  const st = status(s, link, state);
  const workspace = s.workspaceId || "default";
  const runsLabel = concurrentRunsLabel(state);
  const runsTitle = runsLabel
    ? (state?.runs ?? []).map((r) => `${r.label || r.isolation} · ${r.cwd}`).join("\n")
    : undefined;

  return (
    <header className="flex h-12 flex-none items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <BrandMark />
        <span className="text-[15px] font-semibold tracking-[-0.02em] text-white/90">winkit</span>
        <span className="mx-0.5 h-4 w-px flex-none bg-white/10" aria-hidden />
        <button
          type="button"
          onClick={() => open("compute")}
          className="neo-btn !h-7 min-w-0 gap-1.5 !rounded-full !px-2.5 !text-[11.5px]"
          title={`Active workspace: ${workspace}`}
        >
          <Layers size={12} className="flex-none text-white/40" />
          <span className="max-w-[140px] truncate">{workspace}</span>
        </button>
      </div>

      <div className="flex flex-none items-center gap-1.5">
        <LoopbackChip s={s} link={link} state={state} lastRttMs={lastRttMs} onOpenCompute={() => open("compute")} />
        <button
          type="button"
          onClick={() => open("compute")}
          className="neo-btn !h-7 gap-2 !rounded-full !px-2.5 !text-[11.5px]"
          title={st.detail}
          aria-label={`Compute status: ${st.label}. ${st.detail}`}
        >
          <i className="dot" data-tone={st.tone} />
          <span className="hidden text-white/70 sm:inline">{st.label}</span>
        </button>
        {runsLabel && (
          <span
            className="flex h-7 flex-none items-center gap-1.5 rounded-full border border-amber-300/20 bg-amber-300/[0.06] px-2.5 text-[11.5px] text-amber-100/90"
            title={runsTitle}
            aria-label={`${runsLabel} active concurrently`}
          >
            <i className="dot dot-live" style={{ color: "#ffc43d" }} />
            {runsLabel}
          </span>
        )}

        <div
          className="flex h-7 items-center gap-0.5 rounded-full border border-white/[0.07] bg-white/[0.025] p-0.5"
          role="group"
          aria-label="Workspace view mode"
        >
          <button
            type="button"
            onClick={() => updateSettings({ uiMode: "simple" })}
            className="seg flex !h-6 items-center gap-1 !rounded-full !px-2 !text-[11px]"
            data-on={s.uiMode === "simple"}
            title="Simple view: VM screen, composer, and agent log"
            aria-pressed={s.uiMode === "simple"}
          >
            <Sparkles size={12} />
            <span className="sr-only">Simple view</span>
          </button>
          <button
            type="button"
            onClick={() => updateSettings({ uiMode: "full" })}
            className="seg flex !h-6 items-center gap-1 !rounded-full !px-2 !text-[11px]"
            data-on={s.uiMode !== "simple"}
            title="Full view: telemetry, context, and agent attributes"
            aria-pressed={s.uiMode !== "simple"}
          >
            <Layers size={12} />
            <span className="sr-only">Full view</span>
          </button>
        </div>

        {notifySlot}

        <div className="topbar-account">
          <AccountButton onOpen={onAccount} />
        </div>

        <button
          type="button"
          onClick={onPalette}
          className="neo-btn !h-7 !w-7 !rounded-full"
          aria-label="Command palette"
          title="Command palette"
        >
          <Search size={14} />
        </button>

        <button
          type="button"
          onClick={() => open("model")}
          className="neo-btn !h-7 !w-7 !rounded-full"
          aria-label="Settings"
          title="Settings"
        >
          <Settings2 size={14} />
        </button>
      </div>
    </header>
  );
}
