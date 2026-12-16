"use client";

import type { DaemonState, History, Link } from "@/lib/daemon";
import { deriveStatus, type StatusTone } from "@/lib/statusView";
import { vmPersistenceLabel, type VmPersistence } from "@/lib/vmPersistence";
import { fmtBytes, fmtRate } from "./ui";

/** Canonical pill tone → the strip's existing rgb-triplet dot colours. */
const TONE_RGB: Record<StatusTone, string> = {
  ok: "52 211 153",
  warn: "251 191 36",
  danger: "248 113 113",
  idle: "255 255 255",
  unknown: "148 163 184",
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-baseline gap-1 whitespace-nowrap">
      <span className="text-[9.5px] uppercase tracking-wide text-white/35">{label}</span>
      <span className="font-mono text-[11.5px] tabular-nums text-white/85">{value}</span>
    </span>
  );
}

/**
 * Compact single-line VM status strip. Status word/dot now come from the
 * canonical deriveStatus pill (BUILDER-66 Patch B — same vocabulary as the
 * TopBar pill, incl. "Daemon stale · 3s" / "Daemon offline · …" instead of
 * a bare "Offline" contradicted by last-known numbers). Unique telemetry
 * (persistence chip, CPU/RAM/Net/Disk stats, latency) is unchanged.
 * Unpaired keeps its "No compute" label (no canonical equivalent).
 */
export function Telemetry({ state, link, hist, rate, persistence, lastSeenMs = null }: { state: DaemonState | null; link: Link; hist: History; rate: { rx: number; tx: number }; persistence: VmPersistence; lastSeenMs?: number | null }) {
  const view = deriveStatus({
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
    context: state?.context ? { pct: state.context.usedPct } : null,
    disk: {
      freePct:
        state?.diskQuota?.usedPct != null
          ? 100 - state.diskQuota.usedPct
          : state?.vmStats.diskTotal
            ? Math.round(100 * (1 - state.vmStats.diskUsed / state.vmStats.diskTotal))
            : null,
      exceeded: state?.diskQuota?.exceeded,
      paused: state?.diskQuota?.paused,
    },
  });
  const statusLabel = link === "unpaired" ? "No compute" : view.pill.label;
  const statusTone: StatusTone = link === "unpaired" ? "idle" : view.pill.tone;
  const fresh = link === "online";
  // Numbers are fresh only while online; while stale they are the last-known
  // values (kept by useDaemon) and are dimmed + labelled, never bare.
  const showStats = state?.vm === "running" && (fresh || view.stale);
  const v = state?.vmStats;
  const dash = "—";
  const lat = hist.lat[hist.lat.length - 1];
  const cap = state?.diskQuota?.diskGb;
  return (
    <div className="glass flex h-9 flex-none items-center gap-3 overflow-hidden rounded-xl px-3" aria-label="VM status">
      <span className="flex items-center gap-1.5 text-[11.5px] text-white/75">
        <i
          className="dot"
          data-tone={statusTone === "ok" ? "on" : statusTone === "warn" || statusTone === "danger" ? "warn" : "off"}
          style={{
            color: "rgb(" + TONE_RGB[statusTone] + " / " + (statusTone === "idle" ? 0.3 : 1) + ")",
            boxShadow: statusTone === "ok" ? "0 0 8px rgb(52 211 153)" : undefined,
          }}
        />
        {statusLabel}
      </span>
      <span
        className="flex-none rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[9.5px] uppercase tracking-wide text-white/40"
        title={persistence === "reset" ? "The VM is discarded after every task" : "The VM and /workspace stay between tasks"}
      >
        {vmPersistenceLabel(persistence)}
      </span>
      <span className="flex items-center gap-3" style={view.stale ? { opacity: 0.6 } : undefined}>
        <Stat label="CPU" value={showStats && v ? v.cpu.toFixed(0) + "%" : dash} />
        <Stat label="RAM" value={showStats && v ? fmtBytes(v.memUsed) : dash} />
        <Stat label="Net" value={showStats ? "↓" + fmtRate(rate.rx) : dash} />
        <Stat label="Disk" value={showStats && v && v.diskTotal ? fmtBytes(v.diskUsed) + (cap ? " / " + cap + " GB cap" : "") : cap ? cap + " GB cap" : dash} />
      </span>
      {view.stale && (
        <span
          className="flex-none rounded-full border border-amber-300/25 bg-amber-300/[0.07] px-2 py-0.5 text-[9.5px] uppercase tracking-wide text-amber-200/80"
          title={view.pill.detail}
        >
          stale · last known
        </span>
      )}
      <span className="ml-auto font-mono text-[10.5px] text-white/35">{link === "online" && lat !== undefined ? Math.round(lat) + " ms" : ""}</span>
    </div>
  );
}
