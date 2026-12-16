"use client";

import { Layers, Search, Settings2, Sparkles } from "lucide-react";
import type { DaemonState, Link } from "@/lib/daemon";
import { deriveStatus, type StatusSignals, type StatusTone } from "@/lib/statusView";
import { AccountButton } from "./AuthModal";
import { updateSettings, type Settings } from "@/lib/settings";

export type SettingsTab = "model" | "compute" | "tools" | "account";

/**
 * Adapter: real polled shapes (Link + DaemonState + agent run signal) →
 * canonical statusView signals (P0-1: one vocabulary for TopBar/Telemetry/
 * VmScreen/radar). Divergences from statusView inputs, handled here:
 *  - link "unpaired" has no canonical equivalent → caller special-cases it.
 *  - dockerRuntime "unavailable" → "down" (canonical danger; port alone
 *    would read it as unknown).
 *  - approvals/preview come from the Workspace-owned polls lifted in
 *    BUILDER-66 Patch A (statusPolls.ts); null = poll has no data yet.
 */
function signalsFor(
  link: Link,
  state: DaemonState | null,
  lastSeenMs: number | null,
  run?: { running: boolean; runState?: string; lastTool?: string } | null,
  approvalsPending?: number | null,
  previewPort?: number | null,
): StatusSignals {
  const diskFreePct =
    state?.diskQuota?.usedPct != null
      ? 100 - state.diskQuota.usedPct
      : state?.vmStats.diskTotal
        ? Math.round(100 * (1 - state.vmStats.diskUsed / state.vmStats.diskTotal))
        : null;
  return {
    daemon:
      link === "online"
        ? { reachable: true, lastSeenMs }
        : link === "auth"
          ? { reachable: false, lastSeenMs, auth: true }
          : link === "offline"
            ? { reachable: false, lastSeenMs }
            : null,
    docker: state?.dockerRuntime
      ? {
          status: state.dockerRuntime.status === "unavailable" ? "down" : state.dockerRuntime.status,
          provider: state.dockerRuntime.provider,
          error: state.dockerRuntime.error,
        }
      : state
        ? { status: state.docker ? "running" : "stopped", error: state.dockerError || undefined }
        : null,
    vm: state ? { state: state.vm, detail: state.build || undefined } : null,
    agent: run ?? null,
    approvals: approvalsPending == null ? null : { pending: approvalsPending },
    preview: previewPort === undefined ? null : { port: previewPort ?? null },
    context: state?.context ? { pct: state.context.usedPct } : null,
    disk: {
      freePct: diskFreePct,
      exceeded: state?.diskQuota?.exceeded,
      paused: state?.diskQuota?.paused,
    },
  };
}

const DOT_COLOR: Partial<Record<StatusTone, string>> = {
  danger: "#f87171",
  unknown: "rgb(148 163 184)",
  idle: "rgb(255 255 255 / 0.25)",
};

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
  lastSeenMs = null,
  run = null,
  approvalsPending = null,
  previewPort = null,
  open,
  onAccount,
  onPalette,
}: {
  s: Settings;
  link: Link;
  state: DaemonState | null;
  /** ms since last successful daemon poll (statusView stale input). */
  lastSeenMs?: number | null;
  /** Agent run signal for the pill's run-aware label (agent running/paused). */
  run?: { running: boolean; runState?: string; lastTool?: string } | null;
  /** Pending HITL approvals (Workspace-lifted poll); null = no HITL signal yet. */
  approvalsPending?: number | null;
  /** Detected dev-server port (Workspace-lifted poll); null = none detected. */
  previewPort?: number | null;
  open: (t: SettingsTab) => void;
  onAccount: () => void;
  /** Opens the global command palette (⌘K). */
  onPalette: () => void;
}) {
  // Unpaired has no canonical statusView state — keep the old call-to-action.
  const unpaired = link === "unpaired";
  const view = unpaired ? null : deriveStatus(signalsFor(link, state, lastSeenMs, run, approvalsPending, previewPort));
  const host = state?.host;
  const machine = host
    ? `${host.platform === "darwin" ? "Mac" : host.platform === "win32" ? "Windows" : "Linux"} · ${host.cores} cores`
    : "No compute paired";
  const st = {
    tone: (unpaired ? "idle" : view!.pill.tone) as StatusTone,
    label: unpaired ? "Connect compute" : view!.pill.label,
    detail: unpaired
      ? "Pair a machine to run the VM"
      : link === "online"
        ? `${view!.pill.detail} · ${machine}`
        : view!.pill.detail,
  };
  const dotTone = st.tone === "ok" ? "on" : st.tone === "warn" || st.tone === "danger" ? "warn" : "off";
  const workspace = s.workspaceId || "default";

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
          <span className="hidden max-w-[140px] truncate min-[420px]:inline">{workspace}</span>
        </button>
      </div>

      <div className="flex flex-none items-center gap-1.5">
        <button
          type="button"
          onClick={() => open("compute")}
          className="neo-btn !h-7 gap-2 !rounded-full !px-2.5 !text-[11.5px]"
          title={st.detail}
          aria-label={`Compute status: ${st.label}. ${st.detail}`}
        >
          <i className="dot" data-tone={dotTone} style={DOT_COLOR[st.tone] ? { color: DOT_COLOR[st.tone] } : undefined} />
          <span className="max-w-[34vw] truncate text-white/70">{st.label}</span>
        </button>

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
