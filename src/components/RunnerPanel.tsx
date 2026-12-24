"use client";

import { Pause, Play, RefreshCw, Square, Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { DaemonState } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import {
  cancelDisposition,
  cancelJob,
  capabilityLine,
  fetchJobs,
  pauseAllJobs,
  pauseJob,
  resumeAllJobs,
  resumeJob,
  type Job,
  type JobStatus,
  type RunnerStatus,
} from "@/lib/runner";

const TONE: Record<JobStatus, string> = {
  queued: "border-white/[0.12] text-white/50",
  running: "border-teal-300/30 bg-teal-300/[0.07] text-teal-200/90",
  paused: "border-amber-300/25 text-amber-200/80",
  done: "border-emerald-300/25 text-emerald-300/80",
  error: "border-red-300/30 text-red-300/90",
  stopped: "border-amber-300/25 text-amber-200/80",
  cancelled: "border-white/[0.1] text-white/35",
};

/**
 * Runner panel: queue depth, active jobs with trajectory links, caps/usage,
 * and the pause-all kill switch. The web app works fully against a headless
 * runner — no VM screen required; the VM is an attachable tool.
 */
export function RunnerPanel({ state }: { state: DaemonState | null }) {
  const [status, setStatus] = useState<RunnerStatus | null>(state?.runner ?? null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const out = await fetchJobs(getSettings());
      setStatus(out.runner);
      setJobs(out.jobs);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "runner unreachable");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchJobs(getSettings())
        .then((out) => {
          if (!alive) return;
          setStatus(out.runner);
          setJobs(out.jobs);
          setError("");
        })
        .catch((e) => {
          if (alive) setError(e instanceof Error ? e.message : "runner unreachable");
        });
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "action failed");
    } finally {
      setBusy(false);
    }
  };

  const active = jobs.filter((j) => j.status === "running" || j.status === "queued" || j.status === "paused");
  const recent = jobs.filter((j) => !active.includes(j)).slice(-6).reverse();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[12px] text-white/80">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[13px] font-medium text-white/90">
            {status?.runnerEnabled ? "Runner" : "Compute"} · {status?.mode ?? "vm"}
          </div>
          <div className="text-[11px] text-white/45">{capabilityLine(status?.capabilities)}</div>
        </div>
        <div className="flex items-center gap-1.5">
          <button className="seg !h-7 !px-2" title="Refresh" onClick={() => void refresh()}>
            <RefreshCw size={12} />
          </button>
          {status?.pausedAll ? (
            <button className="seg !h-7 !px-2.5" disabled={busy} onClick={() => void act(() => resumeAllJobs(getSettings()))}>
              <Play size={12} /> Resume all
            </button>
          ) : (
            <button className="seg !h-7 !px-2.5" disabled={busy} title="Pauses new job claims only — running jobs keep going" onClick={() => void act(() => pauseAllJobs(getSettings()))}>
              <Square size={12} /> Pause all
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-300/25 bg-red-300/[0.06] px-2.5 py-2 text-red-200/90">{error}</div>}
      {status?.pausedAll && (
        <div className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-2.5 py-2 text-amber-200/90">
          Paused — no new jobs will be claimed until resumed. Running jobs are unaffected.
        </div>
      )}
      {status?.capsExceeded && (
        <div className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-2.5 py-2 text-amber-200/90">
          {status.capsExceeded} — queued jobs wait for tomorrow.
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-2 py-2">
          <div className="text-[15px] font-medium text-white/90">{status?.queueDepth ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wide text-white/40">queued</div>
        </div>
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-2 py-2">
          <div className="text-[15px] font-medium text-white/90">{status?.activeJobs.length ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wide text-white/40">active</div>
        </div>
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-2 py-2">
          <div className="text-[15px] font-medium text-white/90">
            {status ? `$${status.usageToday.costUsd.toFixed(2)}` : "—"}
          </div>
          <div className="text-[10px] uppercase tracking-wide text-white/40">
            today{status?.caps.dailySpendCapUsd ? ` / $${status.caps.dailySpendCapUsd}` : ""}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        {active.length === 0 && recent.length === 0 && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 text-white/45">
            No jobs yet. Autonomous cycles, scheduled one-offs, and swarm lanes queue here and survive daemon restarts.
          </div>
        )}
        {[...active, ...recent].map((j) => (
          <div key={j.id} className="flex items-start gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
            <span className={`mt-0.5 flex-none rounded-full border px-1.5 py-px font-mono text-[9px] uppercase tracking-wide ${TONE[j.status]}`}>
              {j.status}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-white/85">{j.prompt}</div>
              <div className="flex flex-wrap items-center gap-x-2 text-[10.5px] text-white/40">
                <span className="inline-flex items-center gap-0.5"><Zap size={10} />{j.kind}</span>
                {j.priority !== 0 && <span>p{j.priority}</span>}
                {j.mode && <span>{j.mode}</span>}
                {j.tokensUsed > 0 && <span>{j.tokensUsed.toLocaleString()} tok</span>}
                {j.runId && (
                  <button type="button" className="font-mono underline-offset-2 hover:text-teal-200 hover:underline"
                    title="Open this job's trajectory"
                    onClick={() => window.dispatchEvent(new CustomEvent("winkit:open-trajectory", { detail: { runId: j.runId } }))}>
                    run {j.runId.slice(0, 8)}
                  </button>
                )}
                {j.error && <span className="text-red-300/80">{j.error}</span>}
              </div>
            </div>
            <div className="flex flex-none items-center gap-1">
              {j.status === "queued" && (
                <button className="seg !h-6 !px-1.5" title="Pause job" disabled={busy} onClick={() => void act(() => pauseJob(getSettings(), j.id))}>
                  <Pause size={11} />
                </button>
              )}
              {j.status === "paused" && (
                <button className="seg !h-6 !px-1.5" title="Resume job" disabled={busy} onClick={() => void act(() => resumeJob(getSettings(), j.id))}>
                  <Play size={11} />
                </button>
              )}
              {cancelDisposition(j.status) && (
                <button className="seg !h-6 !px-1.5" title="Cancel job" disabled={busy} onClick={() => void act(() => cancelJob(getSettings(), j.id))}>
                  <Square size={11} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
