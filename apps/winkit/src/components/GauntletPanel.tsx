"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, ChevronDown, Gauge, History, Play, X } from "lucide-react";
import type { GauntletRun, RunDelta } from "@/lib/gauntlet";

type RunMeta = { runId: string; startedAt: string; mode: string; gauntletScore: number; metrics: GauntletRun["metrics"] };

const fmtMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`);
const fmtScore = (s: number) => `${s}`;
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${n >= 0 ? "+" : ""}${n}%`);

function MetricRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="truncate text-[12px] text-white/45">{label}</span>
      <span className="inline-field font-mono text-[12px] tabular-nums text-white/85">
        {value}
        {hint ? <span className="ml-1.5 text-white/35">{hint}</span> : null}
      </span>
    </div>
  );
}

function DeltaTag({ value, invert }: { value: number | null | undefined; invert?: boolean }) {
  if (value === null || value === undefined) return <span className="text-white/30">—</span>;
  const up = value > 0;
  const good = invert ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums ${value === 0 ? "text-white/35" : good ? "text-emerald-300/90" : "text-rose-300/90"}`}>
      <Icon className="h-3 w-3" />
      {Math.abs(value)}%
    </span>
  );
}

export default function GauntletPanel({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<RunMeta[]>([]);
  const [baseline, setBaseline] = useState<{ runId: string; gauntletScore: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [compareTo, setCompareTo] = useState<string>("baseline");
  const [delta, setDelta] = useState<RunDelta | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/gauntlet");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = (await res.json()) as { runs: RunMeta[]; baseline: { runId: string; gauntletScore: number } | null };
      setRuns(data.runs);
      setBaseline(data.baseline);
      setSelected((s) => s ?? data.runs[data.runs.length - 1]?.runId ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "failed to load scoreboard");
    }
  }, []);

  // Lazy: the floating button is mounted on every page, so don't hit
  // /api/gauntlet until the user actually opens the panel.
  const loadedRef = useRef(false);
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const selectedRun = useMemo(() => runs.find((r) => r.runId === selected) ?? null, [runs, selected]);

  const runNow = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/gauntlet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "fast" }) });
      const data = (await res.json()) as { run?: GauntletRun; error?: string };
      if (!res.ok || !data.run) throw new Error(data.error ?? "run failed");
      await refresh();
      setSelected(data.run.runId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "run failed");
    } finally {
      setRunning(false);
    }
  }, [refresh]);

  const compare = useCallback(async () => {
    setError(null);
    const a = selected;
    if (!a) return;
    const body = compareTo === "baseline" ? {} : { b: compareTo };
    try {
      const res = await fetch("/api/gauntlet/compare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a, ...body }) });
      const data = (await res.json()) as { delta?: RunDelta; error?: string };
      if (!res.ok || !data.delta) throw new Error(data.error ?? "compare failed");
      setDelta(data.delta);
    } catch (e) {
      setError(e instanceof Error ? e.message : "compare failed");
    }
  }, [selected, compareTo]);

  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        className={`fixed right-5 bottom-5 z-40 inline-flex max-lg:right-3 max-lg:bottom-24 items-center gap-2 rounded-2xl border border-white/10 bg-black/70 px-4 py-3 text-sm font-medium text-white/85 shadow-2xl backdrop-blur-xl transition hover:border-white/20 hover:text-white ${open ? "opacity-40" : ""}`}
        aria-label="Toggle Winkit Gauntlet scoreboard" aria-expanded={open}
      >
        <Gauge className="h-4 w-4 text-emerald-300/80" />
        Gauntlet
        {baseline ? <span className="font-mono text-[11px] text-emerald-300/90">{baseline.gauntletScore}</span> : null}
      </button>

      {open ? (
        <div className="fixed inset-0 z-30 bg-black/40 backdrop-blur-[2px]" onClick={() => setOpen(false)} aria-hidden="true" />
      ) : null}

      <aside className={`fixed bottom-5 right-5 z-40 max-h max-lg:bottom-24-[82vh] w-[min(92vw,420px)] overflow-hidden rounded-3xl border border-white/10 bg-[#0b0c0f]/95 shadow-2xl backdrop-blur-2xl transition-all duration-300 ${open ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-4 opacity-0"} ${className}`}>
        <header className="flex items-center justify-between border-b border-white/8 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-emerald-300/80" />
            <span className="text-sm font-semibold tracking-tight text-white">Gauntlet</span>
            <span className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] text-white/45">bench</span>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => void runNow()} disabled={running} className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white/85 transition hover:bg-white/15 disabled:opacity-50">
              <Play className="h-3 w-3" />
              {running ? "Running…" : "Run now"}
            </button>
            <button onClick={() => setOpen(false)} className="rounded-full p-1.5 text-white/50 transition hover:bg-white/8 hover:text-white" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="max-h-[calc(82vh-56px)] overflow-y-auto px-5 py-4">
          {error ? <div className="mb-3 rounded-2xl border border-rose-400/20 bg-rose-400/8 px-3 py-2 text-xs text-rose-200/90">{error}</div> : null}

          {selectedRun ? (
            <section className="mb-4 rounded-2xl border border-white/8 bg-white/[0.02] p-4">
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-xs font-medium text-white/60">Composite score</span>
                <span className="font-mono text-3xl font-semibold tabular-nums text-emerald-200">{fmtScore(selectedRun.gauntletScore)}<span className="text-base text-white/30">/100</span></span>
              </div>
              <div className="space-y-1.5">
                <MetricRow label="Cold boot" value={fmtMs(selectedRun.metrics.coldBootMs)} />
                <MetricRow label="Avg turnaround" value={fmtMs(selectedRun.metrics.avgTurnaroundMs)} />
                <MetricRow label="Completion rate" value={`${Math.round(selectedRun.metrics.completionRate * 100)}%`} />
                <MetricRow label="Context token overhead" value={`${Math.round(selectedRun.metrics.contextTokenOverhead * 100)}%`} />
                <MetricRow label="Rollback integrity" value={`${Math.round(selectedRun.metrics.rollbackIntegrityRate * 100)}%`} />
                <MetricRow label="Error recovery" value={`${Math.round(selectedRun.metrics.errorRecoveryRate * 100)}%`} />
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-white/6 pt-2.5">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-white/40">
                  <History className="h-3 w-3" />
                  {new Date(selectedRun.startedAt).toLocaleString()}
                </span>
                <span className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] capitalize text-white/45">{selectedRun.mode}</span>
              </div>
            </section>
          ) : (
            <div className="mb-4 rounded-2xl border border-white/8 p-4 text-center text-xs text-white/40">No scoreboard yet — press “Run now”.</div>
          )}

          <section className="mb-4">
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-white/55">
              <Activity className="h-3.5 w-3.5" /> Compare runs
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select value={selected ?? ""} onChange={(e) => setSelected(e.target.value)} className="inline-field rounded-xl border border-white/10 bg-black/30 px-2.5 py-1.5 text-xs text-white/85 outline-none focus:border-emerald-300/40">
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.gauntletScore} · {new Date(r.startedAt).toLocaleString()}
                  </option>
                ))}
              </select>
              <ArrowRight className="h-3.5 w-3.5 text-white/35" />
              <select value={compareTo} onChange={(e) => setCompareTo(e.target.value)} className="inline-field rounded-xl border border-white/10 bg-black/30 px-2.5 py-1.5 text-xs text-white/85 outline-none focus:border-emerald-300/40">
                <option value="baseline">Baseline</option>
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.gauntletScore} · {new Date(r.startedAt).toLocaleString()}
                  </option>
                ))}
              </select>
              <button onClick={() => void compare()} className="rounded-xl bg-white/8 px-3 py-1.5 text-xs font-medium text-white/85 transition hover:bg-white/15">
                Delta
              </button>
            </div>
            {delta ? (
              <div className="mt-3 space-y-1.5 rounded-2xl border border-white/8 bg-white/[0.02] p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-white/40">Score</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-white/70">{delta.scoreBefore}</span>
                    <ChevronDown className="h-3 w-3 -rotate-90 text-white/30" />
                    <span className="font-mono text-xs text-white/90">{delta.scoreAfter}</span>
                    <DeltaTag value={delta.scoreDeltaPct} />
                  </div>
                </div>
                {delta.metrics.map((m) => (
                  <div key={m.name} className="flex items-center justify-between">
                    <span className="text-[11px] text-white/40">{m.name}</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-white/70">{m.before}</span>
                      <ArrowRight className="h-3 w-3 text-white/25" />
                      <span className="font-mono text-[11px] text-white/90">{m.after}</span>
                      <DeltaTag value={m.deltaPct} invert />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section>
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-white/55">
              <History className="h-3.5 w-3.5" /> Recent runs
            </div>
            {runs.length === 0 ? (
              <div className="text-xs text-white/35">No saved runs yet.</div>
            ) : (
              <ul className="space-y-1.5">
                {runs.map((r) => (
                  <li key={r.runId}>
                    <button onClick={() => setSelected(r.runId)} className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left transition ${r.runId === selected ? "border-emerald-300/25 bg-emerald-300/5" : "border-white/6 bg-white/[0.015] hover:bg-white/[0.04]"}`}>
                      <span className="inline-flex flex-col">
                        <span className="font-mono text-xs text-white/85">{r.gauntletScore}<span className="text-[10px] text-white/35">/100</span></span>
                        <span className="text-[10px] text-white/40">{new Date(r.startedAt).toLocaleString()}</span>
                      </span>
                      <span className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] capitalize text-white/45">{r.mode}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
