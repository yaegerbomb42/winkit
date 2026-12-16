"use client";

import { deriveStatus, type StatusTone } from "@/lib/statusView";
import type { Link } from "@/lib/daemon";

/**
 * Global run pill (P0-3): a slim strip under the TopBar that is visible ONLY
 * while the agent is running (or blocked on the human: approvals pending,
 * human control, paused/error runs). Driven entirely by the canonical
 * statusView output — same vocabulary as the TopBar pill, so the two can
 * never disagree. Approvals count + daemon age are the real Workspace-lifted
 * signals (BUILDER-66/72): lastSeenMs is useDaemon's true poll age, so the
 * stale→offline transition fires at the real 30s boundary (statusView),
 * identical to the TopBar pill.
 */
const DOT_COLOR: Partial<Record<StatusTone, string>> = {
  danger: "#f87171",
  unknown: "rgb(148 163 184)",
  idle: "rgb(255 255 255 / 0.25)",
};

export function RunPill({
  link,
  vmState = null,
  running,
  runState = null,
  lastTool = null,
  approvalsPending = null,
  lastSeenMs = null,
}: {
  link: Link;
  vmState?: string | null;
  running: boolean;
  runState?: string | null;
  lastTool?: string | null;
  approvalsPending?: number | null;
  /** True ms since the last successful daemon poll (useDaemon via Workspace). */
  lastSeenMs?: number | null;
}) {
  const view = deriveStatus({
    daemon:
      link === "online"
        ? { reachable: true, lastSeenMs }
        : link === "auth"
          ? { reachable: false, lastSeenMs, auth: true }
          : link === "offline"
            ? { reachable: false, lastSeenMs }
            : null,
    vm: vmState ? { state: vmState } : null,
    agent: { running, runState, lastTool },
    approvals: approvalsPending === null ? null : { pending: approvalsPending },
  });
  const agent = view.nodes.find((n) => n.id === "agent");
  const approvals = view.nodes.find((n) => n.id === "approvals");
  const blocked =
    runState === "human-control" ||
    runState === "waiting-approval" ||
    runState === "paused" ||
    runState === "error" ||
    (approvalsPending ?? 0) > 0;
  if (!agent || (!running && !blocked)) return null;

  const tone: StatusTone = approvals?.tone === "warn" ? "warn" : agent.tone;
  const label =
    (approvalsPending ?? 0) > 0 ? view.pill.label : agent.label;
  const detail = (approvalsPending ?? 0) > 0 ? view.pill.detail : agent.detail;
  const dotTone = tone === "ok" ? "on" : tone === "warn" || tone === "danger" ? "warn" : "off";

  return (
    <div
      role="status"
      aria-label={`${label}. ${detail}`}
      className="glass flex h-8 flex-none items-center gap-2 rounded-xl px-3 text-[11.5px]"
    >
      <i
        className={`dot ${running || blocked ? "dot-live" : ""}`}
        data-tone={dotTone}
        style={DOT_COLOR[tone] ? { color: DOT_COLOR[tone] } : undefined}
      />
      <span className="font-medium text-white/85">{label}</span>
      <span className="min-w-0 truncate text-white/45">{detail}</span>
      <span className="ml-auto min-w-0 truncate font-mono text-[10px] text-white/30">{view.headline}</span>
    </div>
  );
}
