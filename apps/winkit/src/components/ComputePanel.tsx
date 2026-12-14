"use client";

import { Activity, Check, Container, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { fetchTelemetry, startDockerRuntime, updateVmResources, type DaemonState, type Link, type VmTelemetry } from "@/lib/daemon";
import { computeDiffMode, computeRecommendedResources, getSettings, pickComputeSettings, updateSettings, type GpuMode, type Settings } from "@/lib/settings";
import { connectionDot, nearestStopIndex, persistencePatch, resourcePatch, sliderStops, PERSISTENCE_OPTIONS, type ResourceKind } from "@/lib/vmSettings";

const GPU_OPTIONS: { id: GpuMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "off", label: "Off" },
  { id: "nvidia", label: "NVIDIA" },
  { id: "dri", label: "AMD / Intel" },
  { id: "sidecar", label: "Host sidecar" },
];

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

const PROVIDER_LABEL: Record<string, string> = { colima: "Colima", "docker-desktop": "Docker Desktop", orbstack: "OrbStack", systemd: "Docker", unknown: "Docker" };
const RUNTIME_STATUS: Record<string, string> = { running: "Running", starting: "Starting...", stopped: "Stopped", unavailable: "Not installed" };

export function ComputePanel({ s, link, state, refresh }: { s: Settings; link: Link; state: DaemonState | null; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [telemetry, setTelemetry] = useState<VmTelemetry | null>(null);
  const [runtimeBusy, setRuntimeBusy] = useState(false);
  const [runtimeNote, setRuntimeNote] = useState("");

  const compute = state?.compute;
  const caps = compute?.capabilities ?? null;
  const applied = compute?.applied ?? null;
  const picked = pickComputeSettings(s);
  const recommended =
    state?.recommendedCompute ??
    (state ? computeRecommendedResources({ platform: state.host.platform, hostCores: state.host.cores, hostMemGb: state.host.memTotal / 1024 ** 3 }) : null);
  const effective = picked.auto && recommended ? { ...picked, cpus: recommended.cpus, memGb: recommended.memGb } : picked;
  const mode = computeDiffMode(effective, applied, caps);
  const runtime = state?.dockerRuntime ?? null;
  const runtimeLabel = runtime ? `${PROVIDER_LABEL[runtime.provider] ?? "Docker"} · ${RUNTIME_STATUS[runtime.status] ?? runtime.status}` : state?.docker ? "Docker · Running" : "Docker · Not running";

  const startRuntime = async () => {
    setRuntimeBusy(true);
    setRuntimeNote("");
    const r = await startDockerRuntime(getSettings(), picked.auto ? {} : { cpus: s.cpus, memGb: s.memGb });
    setRuntimeNote(r.ok ? (r.log ?? []).slice(-1)[0] ?? "Docker is running" : r.error ?? "Docker could not be started");
    setRuntimeBusy(false);
    refresh();
  };
  const vmUp = state?.vm === "running" || state?.vm === "paused";
  const cpuMax = s.allowUnsafeLimits ? caps?.maxCpus ?? state?.host.cores ?? 32 : caps?.safeCpus ?? state?.host.cores ?? 32;
  const memMax = s.allowUnsafeLimits ? caps?.maxMemGb : caps?.safeMemGb;

  const apply = async (extraMemGb = 0) => {
    setBusy(true);
    setError("");
    setNotes([]);
    if (extraMemGb) updateSettings({ computeAuto: false, memGb: (picked.auto && recommended ? recommended.memGb : s.memGb) + extraMemGb });
    const lines: string[] = [];
    try {
      const err = await updateVmResources(getSettings(), (ev) => {
        if (ev.type === "clamped" || ev.type === "fallback") lines.push(ev.message);
        if (ev.type === "ready") lines.push(`${ev.action ?? "applied"}${ev.gpuBackend ? ` · GPU ${ev.gpuBackend}` : ""}`);
      });
      if (err) setError(err);
      setNotes(lines);
    } catch {
      setError("Daemon unreachable");
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const checkTelemetry = async () => {
    try {
      setTelemetry(await fetchTelemetry(getSettings()));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const dot = connectionDot(link);
  const resourceSlider = (kind: ResourceKind, label: string, value: number, max: number | null | undefined, unit: string) => {
    const stops = sliderStops(kind, max);
    const idx = nearestStopIndex(stops, value);
    return (
      <label className="block">
        <div className="label mb-1.5 flex items-baseline justify-between">
          <span>{label}</span>
          <span className="font-mono text-[11px] tabular-nums normal-case tracking-normal text-white/60">
            {stops[idx]} {unit}
            {max ? <span className="text-white/30"> · max {max}</span> : null}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={stops.length - 1}
          step={1}
          value={idx}
          aria-label={label}
          className="w-full accent-teal-300"
          onChange={(e) => updateSettings(resourcePatch(kind, stops[Number(e.target.value)], max))}
        />
        <div className="flex justify-between font-mono text-[9.5px] tabular-nums text-white/30">
          {stops.map((n) => (
            <span key={n}>{n}</span>
          ))}
        </div>
      </label>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-[12px] text-white/55">
        <i className={`dot ${dot.tone === "live" ? "dot-live text-emerald-300" : dot.tone === "warn" ? "dot-live text-amber-300" : "text-white/30"}`} />
        {dot.label}
      </div>
      {link === "online" && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-[12px] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2.5 text-white/80">
              <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.03] text-white/55">
                <Container size={14} />
              </span>
              <span className="font-medium">{runtimeLabel}</span>
              <span className="flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-black/25 px-2 py-0.5 font-mono text-[10.5px] text-white/50">
                <i className={`dot ${runtime?.status === "running" || (!runtime && state?.docker) ? "dot-live text-emerald-300" : runtime?.status === "starting" ? "dot-live text-amber-300" : "text-white/30"}`} />
                {runtime?.status === "running" || (!runtime && state?.docker) ? "ready" : runtime?.status ?? "stopped"}
              </span>
              {runtime && !runtime.autoStart && <span className="text-[11px] text-white/35">auto-start off</span>}
            </span>
            {runtime && runtime.status !== "running" && runtime.status !== "starting" && runtime.autoStart && (
              <button disabled={runtimeBusy} onClick={startRuntime} className="neo-btn h-8 rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40">
                {runtimeBusy ? "Starting..." : "Start Docker"}
              </button>
            )}
          </div>
          {runtime?.status === "starting" && runtime.log?.length ? <div className="mt-2 truncate font-mono text-[11px] tabular-nums text-white/40">{runtime.log[runtime.log.length - 1]}</div> : null}
          {runtime?.error && runtime.status !== "running" && <div className="mt-1.5 text-[11.5px] text-amber-200/75">{runtime.error}</div>}
          {runtimeNote && <div className="mt-2 font-mono text-[11px] text-white/45">{runtimeNote}</div>}
          {recommended && (
            <div className="mt-2.5 border-t border-white/[0.05] pt-2.5 font-mono text-[11px] tabular-nums text-white/40">
              Recommended: {recommended.cpus} vCPU · {recommended.memGb} GiB · {recommended.reason}
            </div>
          )}
        </div>
      )}

      <button
        onClick={() => updateSettings({ computeAuto: !picked.auto })}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl px-3 py-2 text-left text-[12.5px] text-white/85 transition hover:bg-white/[0.035]"
      >
        <span>
          Auto (Fit to my machine){" "}
          <span className="text-[11px] text-white/30">{picked.auto && recommended ? `${recommended.cpus} vCPU · ${recommended.memGb} GiB` : "choose vCPU and memory yourself"}</span>
        </span>
        <span className={`relative h-6 w-11 flex-none rounded-full shadow-[inset_0_1px_3px_rgba(0,0,0,0.4)] transition-colors ${picked.auto ? "bg-teal-300/80" : "bg-white/[0.12]"}`}>
          <i className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.45)] transition-all ${picked.auto ? "left-[22px]" : "left-0.5"}`} />
        </span>
      </button>

      <div className="space-y-4">
        {resourceSlider("cpu", "CPU", picked.auto && recommended ? recommended.cpus : s.cpus, cpuMax, "vCPU")}
        {resourceSlider("ram", "RAM", picked.auto && recommended ? recommended.memGb : s.memGb, memMax, "GB")}
        {resourceSlider("disk", "Disk", s.diskGb ?? 20, null, "GB")}
      </div>

      <div>
        <div className="label mb-1.5">Workspace</div>
        <div className="glass flex w-fit gap-0.5 rounded-full p-1" role="radiogroup" aria-label="Workspace persistence">
          {PERSISTENCE_OPTIONS.map((o) => (
            <button
              key={o.id}
              role="radio"
              aria-checked={picked.vmPersistence === o.id}
              className="seg flex h-8 items-center rounded-full px-3.5 text-[12px] font-medium"
              data-on={picked.vmPersistence === o.id}
              onClick={() => updateSettings(persistencePatch(o.id))}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <div className="label mb-1.5">Swap GB {caps && !caps.swapLimit && <span className="text-white/30">· unsupported</span>}</div>
          <input
            type="number"
            min={0}
            step={0.5}
            disabled={!!caps && !caps.swapLimit}
            className="field font-mono"
            value={s.swapGb}
            onChange={(e) => updateSettings({ swapGb: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
        <label className="block">
          <div className="label mb-1.5">/dev/shm MiB <span className="text-white/30">· blank = auto</span></div>
          <input
            type="number"
            min={64}
            step={64}
            placeholder="auto"
            className="field font-mono"
            value={s.shmMb ?? ""}
            onChange={(e) => updateSettings({ shmMb: e.target.value === "" ? null : Math.max(64, Number(e.target.value) || 64) })}
          />
        </label>
      </div>

      <div>
        <div className="label mb-1.5">GPU {applied?.gpuBackend && <span className="text-white/30">· active {applied.gpuBackend}</span>}</div>
        <div className="glass flex flex-wrap gap-0.5 rounded-full p-1">
          {GPU_OPTIONS.map((g) => (
            <button key={g.id} className="seg flex h-8 items-center rounded-full px-3.5 text-[12px] font-medium" data-on={s.gpuMode === g.id} onClick={() => updateSettings({ gpuMode: g.id })}>
              {g.label}
            </button>
          ))}
        </div>
        {caps && (
          <div className="mt-2 font-mono text-[11px] tabular-nums text-white/40">
            {caps.platform}
            {caps.wsl ? " (WSL2)" : ""} · {caps.vmBacked ? "VM-backed Docker" : "native Docker"} · nvidia {caps.gpu.nvidia ? "yes" : "no"} · dri{" "}
            {caps.gpu.dri ? "yes" : "no"}
            {caps.gpu.sidecarUrl ? ` · sidecar ${caps.gpu.sidecarUrl}` : ""}
          </div>
        )}
      </div>

      {caps?.platform === "darwin" && (
        <div className="grid grid-cols-[1fr_120px] gap-3">
          <label className="block">
            <div className="label mb-1.5">Host sidecar URL</div>
            <input
              className="field font-mono"
              spellCheck={false}
              placeholder={caps.gpu.sidecarUrl || "http://127.0.0.1:11434/v1"}
              value={s.hostSidecarUrl}
              onChange={(e) => updateSettings({ hostSidecarUrl: e.target.value.trim() })}
            />
          </label>
          <label className="block">
            <div className="label mb-1.5">Reserve GB</div>
            <input
              type="number"
              min={0}
              className="field font-mono"
              value={s.sidecarMemReserveGb}
              onChange={(e) => updateSettings({ sidecarMemReserveGb: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
        </div>
      )}

      <div className="space-y-1">
        {(
          [
            ["gpuStrict", "Strict GPU", "fail instead of falling back to software rendering"],
            ["allowUnsafeLimits", "Allow unsafe limits", "use host maximum instead of the safe ceiling"],
          ] as const
        ).map(([key, label, hint]) => (
          <button
            key={key}
            onClick={() => updateSettings({ [key]: !s[key] } as Partial<Settings>)}
            className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl px-3 py-2 text-left text-[12.5px] text-white/85 transition hover:bg-white/[0.035]"
          >
            <span>
              {label} <span className="text-[11px] text-white/30">{hint}</span>
            </span>
            <span className={`relative h-6 w-11 flex-none rounded-full shadow-[inset_0_1px_3px_rgba(0,0,0,0.4)] transition-colors ${s[key] ? "bg-teal-300/80" : "bg-white/[0.12]"}`}>
              <i className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.45)] transition-all ${s[key] ? "left-[22px]" : "left-0.5"}`} />
            </span>
          </button>
        ))}
        <button
          onClick={() => updateSettings({ thermalPolicy: s.thermalPolicy === "off" ? "auto" : "off" })}
          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl px-3 py-2 text-left text-[12.5px] text-white/85 transition hover:bg-white/[0.035]"
        >
          <span>
            Thermal throttling <span className="text-[11px] text-white/30">step CPU down when the host is throttled</span>
          </span>
          <span className="flex-none rounded-full border border-white/[0.08] bg-black/25 px-2.5 py-1 font-mono text-[11px] text-white/60">{s.thermalPolicy}</span>
        </button>
      </div>

      {link === "online" && applied && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3.5 font-mono text-[11px] tabular-nums leading-relaxed text-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
          Applied: {applied.cpus} vCPU · {applied.memGb} GiB · swap {applied.swapGb} GiB · shm {applied.shmMb} MiB · {applied.gpuBackend}
          {vmUp && mode !== "clean" && (
            <div className="mt-2 flex items-center gap-2">
              <button disabled={busy} onClick={() => apply()} className="go-btn h-8 rounded-full px-4 text-[12px] disabled:opacity-40">
                {mode === "hot-update" ? "Apply Live (No Restart)" : "Apply & Recreate VM"}
              </button>
              {mode === "recreate-required" && <span className="text-amber-200/70">workspace files are kept</span>}
            </div>
          )}
          {vmUp && mode === "clean" && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-emerald-400/[0.12] px-2 py-0.5 text-[10.5px] text-emerald-200"><Check size={11} />up to date</span>}
        </div>
      )}

      {telemetry?.oomKilled && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-red-400/[0.25] bg-red-500/[0.08] p-3.5 text-[12.5px] text-red-100">
          <span className="flex items-center gap-2"><TriangleAlert size={14} className="flex-none text-red-300" />The VM was killed for running out of memory.</span>
          <button disabled={busy} onClick={() => apply(2)} className="neo-btn h-8 flex-none rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40">
            +2 GiB &amp; Restart
          </button>
        </div>
      )}

      {link === "online" && (
        <button onClick={checkTelemetry} className="neo-btn flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium">
          <Activity size={13} /> Check VM limits
        </button>
      )}
      {telemetry && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3.5 font-mono text-[11px] tabular-nums leading-relaxed text-white/50">
          {telemetry.configured
            ? `Configured: ${telemetry.configured.cpus} vCPU · ${gb(telemetry.configured.memMb * 1024 ** 2)} GiB · shm ${telemetry.configured.shmMb} MiB`
            : "VM not created"}
          {telemetry.cgroup && (
            <div>
              cgroup: memory {telemetry.cgroup.memoryMaxBytes ? `${gb(telemetry.cgroup.memoryMaxBytes)} GiB` : "unlimited"} · cpus{" "}
              {telemetry.cgroup.cpus ?? "unlimited"} · pids {telemetry.cgroup.pidsMax ?? "unlimited"}
            </div>
          )}
          {telemetry.gpu && <div>GPU: {telemetry.gpu.backend}{telemetry.gpu.visible === false ? " (not visible inside VM)" : ""}</div>}
        </div>
      )}

      {notes.map((n, i) => (
        <div key={i} className="flex items-center gap-2 font-mono text-[11px] text-white/50"><Check size={11} className="flex-none text-emerald-300/80" />
          {n}
        </div>
      ))}
      {error && <div className="text-[12px] text-red-300/80">{error}</div>}
    </div>
  );
}
