"use client";

import type { DaemonState, History, Link } from "@/lib/daemon";
import { vmPersistenceLabel, type VmPersistence } from "@/lib/vmPersistence";
import { telemetryStatsVisible } from "@/lib/firstPaint";
import { fmtBytes, fmtRate } from "./ui";

const STATUS: Record<string, [string, string]> = {
  running: ["Running", "52 211 153"],
  starting: ["Starting", "251 191 36"],
  building: ["Building", "251 191 36"],
  paused: ["Paused", "251 191 36"],
  off: ["Stopped", "255 255 255"],
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-baseline gap-1 whitespace-nowrap">
      <span className="text-[9.5px] uppercase tracking-wide text-white/35">{label}</span>
      <span className="font-mono text-[11.5px] tabular-nums text-white/85">{value}</span>
    </span>
  );
}

/** Compact single-line VM status strip. */
export function Telemetry({ state, link, hist, rate, persistence }: { state: DaemonState | null; link: Link; hist: History; rate: { rx: number; tx: number }; persistence: VmPersistence }) {
  const on = state?.vm === "running";
  const v = state?.vmStats;
  const dash = "—";
  const lat = hist.lat[hist.lat.length - 1];
  let status: [string, string];
  if (link === "online" && state) status = STATUS[state.vm] ?? STATUS.off;
  else status = [link === "unpaired" ? "No compute" : link === "auth" ? "Re-pair" : "Offline", "255 255 255"];
  const cap = state?.diskQuota?.diskGb;
  return (
    <div className="glass flex h-9 flex-none items-center gap-3 overflow-hidden rounded-xl px-3" aria-label="VM status">
      <span className="flex items-center gap-1.5 text-[11.5px] text-white/75">
        <i className="dot" style={{ color: "rgb(" + status[1] + " / " + (status[1] === "255 255 255" ? 0.3 : 1) + ")", boxShadow: on ? "0 0 8px rgb(52 211 153)" : undefined }} />
        {status[0]}
      </span>
      <span
        className="flex-none rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[9.5px] uppercase tracking-wide text-white/40"
        title={persistence === "reset" ? "The VM is discarded after every task" : "The VM and /workspace stay between tasks"}
      >
        {vmPersistenceLabel(persistence)}
      </span>
      {telemetryStatsVisible(on) && (
        <>
          <Stat label="CPU" value={v ? v.cpu.toFixed(0) + "%" : dash} />
          <Stat label="RAM" value={v ? fmtBytes(v.memUsed) : dash} />
          <Stat label="Net" value={"↓" + fmtRate(rate.rx)} />
          <Stat label="Disk" value={v && v.diskTotal ? fmtBytes(v.diskUsed) + (cap ? " / " + cap + " GB cap" : "") : cap ? cap + " GB cap" : dash} />
        </>
      )}
      <span className="ml-auto font-mono text-[10.5px] text-white/35">{link === "online" && lat !== undefined ? Math.round(lat) + " ms" : ""}</span>
    </div>
  );
}
