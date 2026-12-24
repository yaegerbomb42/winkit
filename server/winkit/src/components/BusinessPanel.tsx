"use client";

/**
 * Business view (CEO metrics lane): funnel, north star (second_task),
 * per-channel UTM breakdown, cohort retention D1/D7/D30, and run outcomes
 * from the daemon's flag-gated /metrics/summary. Honest states only:
 * metrics off, daemon offline, and zero events each say so plainly —
 * this panel never renders placeholder numbers.
 */
import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import type { Link } from "@/lib/daemon";
import type { Settings } from "@/lib/settings";
import { fetchExperiments, fetchMetricsSummary, metricsExportUrl, type ExperimentResult, type MetricsSummary } from "@/lib/metricsClient";

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
const STAGE_LABEL: Record<string, string> = {
  visit: "Visit",
  connect: "Connect",
  first_run: "First run",
  second_task: "Second task ★",
  retained_7d: "Retained 7d",
  waitlist: "Waitlist",
  paid: "Paid",
};

export function BusinessPanel({ s, link }: { s: Settings; link: Link }) {
  const [summary, setSummary] = useState<MetricsSummary | null>(null);
  const [experiments, setExperiments] = useState<ExperimentResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(() => {
    if (link !== "online") return;
    setLoading(true);
    fetchMetricsSummary(s)
      .then((next) => {
        setSummary(next);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "metrics unavailable"))
      .finally(() => setLoading(false));
    fetchExperiments(s)
      .then((next) => setExperiments(next.experiments))
      .catch((e) => console.warn("[winkit:metrics] experiments unavailable", e instanceof Error ? e.message : e));
  }, [s, link]);

  useEffect(() => {
    if (link !== "online") return;
    let alive = true;
    fetchExperiments(s)
      .then((next) => {
        if (alive) setExperiments(next.experiments);
      })
      .catch((e) => console.warn("[winkit:metrics] experiments unavailable", e instanceof Error ? e.message : e));
    fetchMetricsSummary(s)
      .then((next) => {
        if (!alive) return;
        setSummary(next);
        setError(null);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : "metrics unavailable");
      });
    return () => {
      alive = false;
    };
  }, [s, link]);

  if (link !== "online") {
    return <p className="px-4 py-3 text-[12px] text-white/45">Connect the daemon to see funnel metrics. Nothing is collected while offline.</p>;
  }
  if (error) return <p className="px-4 py-3 text-[12px] text-red-300/80">{error}</p>;
  if (!summary) return <p className="px-4 py-3 text-[12px] text-white/45">{loading ? "Loading metrics…" : "No metrics loaded yet."}</p>;
  if (!summary.enabled) {
    return (
      <p className="px-4 py-3 text-[12px] leading-relaxed text-white/45">
        Metrics are <span className="text-white/70">off</span> on this daemon (default). Set{" "}
        <code className="font-mono text-white/70">WINKIT_METRICS=1</code> to collect allowlisted funnel events — type, anonymous id, UTM slug,
        run outcome class only. No task text, keys, or PII.
      </p>
    );
  }
  if (summary.empty) {
    return <p className="px-4 py-3 text-[12px] text-white/45">Metrics on, zero events yet. The funnel fills as visits and runs are recorded.</p>;
  }

  return (
    <div className="space-y-4 px-4 py-3 text-[12px] text-white/70">
      <div className="flex items-center justify-between gap-3">
        <p>
          North star <span className="text-white/90">second_task</span>: {summary.northStar.users} users · {pct(summary.northStar.rateFromFirstRun)} of
          first runs · {summary.uniqueUsers} unique · {summary.eventCount} events
        </p>
        <span className="flex shrink-0 gap-1.5">
          <button onClick={refresh} className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" aria-label="Refresh metrics">
            <RefreshCw size={12} />
          </button>
          <a href={metricsExportUrl(s)} className="neo-btn flex h-7 items-center rounded-lg px-2.5 text-[11px]" aria-label="Export metrics JSON">
            <Download size={12} />
          </a>
        </span>
      </div>

      {summary.st7 && (
        <p className="tabular-nums">
          ST7 (2nd task within 7d):{" "}
          {summary.st7.qualifiedRate == null && summary.st7.rate == null
            ? `n/a yet — ${summary.st7.immatureFirstTaskUsers} first-task user(s) still inside the 7d window, 0 eligible`
            : `${summary.st7.qualifiedSecondTask7dUsers ?? 0}/${summary.st7.qualifiedEligibleFirstTaskUsers ?? summary.st7.eligibleFirstTaskUsers} qualified = ${pct(summary.st7.qualifiedRate)} (quotable) · plain ${summary.st7.secondTask7dUsers}/${summary.st7.eligibleFirstTaskUsers} = ${pct(summary.st7.rate)}`}
        </p>
      )}

      <table className="w-full tabular-nums">
        <thead>
          <tr className="text-left text-white/35">
            <th className="pb-1 font-normal">Funnel</th>
            <th className="pb-1 text-right font-normal">Users</th>
            <th className="pb-1 text-right font-normal">From visit</th>
          </tr>
        </thead>
        <tbody>
          {summary.funnel.map((row) => (
            <tr key={row.stage} className="border-t border-white/[0.05]">
              <td className="py-1">{STAGE_LABEL[row.stage] ?? row.stage}</td>
              <td className="py-1 text-right">{row.users}</td>
              <td className="py-1 text-right">{pct(row.conversionFromVisit)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div>
        <p className="pb-1 text-white/35">Runs</p>
        <p className="tabular-nums">
          {summary.runs.total} finished · success {pct(summary.runs.successRate)} · UNCERTAIN {pct(summary.runs.uncertainRate)} · median
          time-to-first-output{" "}
          {summary.runs.medianTimeToFirstOutputMs === null ? "—" : `${(summary.runs.medianTimeToFirstOutputMs / 1000).toFixed(1)}s`}
        </p>
      </div>

      <p className="tabular-nums">
        Feedback: {summary.feedback.count} ratings{summary.feedback.averageRating === null ? "" : ` · avg ${summary.feedback.averageRating}/5`}
      </p>
      {summary.clientErrors && (
        <p className="tabular-nums">
          Client errors: {summary.clientErrors.total} from {summary.clientErrors.users} users
          {" "}({pct(summary.clientErrors.rateFromVisit)} of visits) · script {summary.clientErrors.categories.script_error ?? 0}
          {" "}· unhandled {summary.clientErrors.categories.unhandled_rejection ?? 0}
          {" "}· resource {summary.clientErrors.categories.resource_error ?? 0}
        </p>
      )}
      {summary.channels.length > 0 && (
        <table className="w-full tabular-nums">
          <thead>
            <tr className="text-left text-white/35">
              <th className="pb-1 font-normal">Channel (utm_source)</th>
              <th className="pb-1 text-right font-normal">Visit</th>
              <th className="pb-1 text-right font-normal">2nd task</th>
              <th className="pb-1 text-right font-normal">Rate</th>
            </tr>
          </thead>
          <tbody>
            {summary.channels.map((ch) => (
              <tr key={ch.source} className="border-t border-white/[0.05]">
                <td className="py-1 font-mono text-[11px]">{ch.source}</td>
                <td className="py-1 text-right">{String(ch.visit ?? 0)}</td>
                <td className="py-1 text-right">{String(ch.second_task ?? 0)}</td>
                <td className="py-1 text-right">{pct(ch.secondTaskRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {summary.cohorts.length > 0 && (
        <table className="w-full tabular-nums">
          <thead>
            <tr className="text-left text-white/35">
              <th className="pb-1 font-normal">Cohort (first visit)</th>
              <th className="pb-1 text-right font-normal">Size</th>
              <th className="pb-1 text-right font-normal">D1</th>
              <th className="pb-1 text-right font-normal">D7</th>
              <th className="pb-1 text-right font-normal">D30</th>
            </tr>
          </thead>
          <tbody>
            {summary.cohorts.slice(-14).map((c) => (
              <tr key={c.day} className="border-t border-white/[0.05]">
                <td className="py-1 font-mono text-[11px]">{c.day}</td>
                <td className="py-1 text-right">{c.size}</td>
                <td className="py-1 text-right">{pct(c.d1Rate)}</td>
                <td className="py-1 text-right">{pct(c.d7Rate)}</td>
                <td className="py-1 text-right">{pct(c.d30Rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {experiments.map((exp) => (
        <div key={exp.id}>
          <p className="pb-1 text-white/35">
            Experiment {exp.id} · {exp.state}
            {exp.winner ? ` · winner: ${exp.winner}` : ""} · kill: &lt;{(exp.killCriteria.killIfSecondTaskRateBelow * 100).toFixed(0)}% second-task after{" "}
            {exp.killCriteria.minFirstRunsPerVariant} first runs/variant
          </p>
          <table className="w-full tabular-nums">
            <thead>
              <tr className="text-left text-white/35">
                <th className="pb-1 font-normal">Variant</th>
                <th className="pb-1 text-right font-normal">Visit</th>
                <th className="pb-1 text-right font-normal">Votes</th>
                <th className="pb-1 text-right font-normal">1st run</th>
                <th className="pb-1 text-right font-normal">2nd task</th>
                <th className="pb-1 text-right font-normal">Rate</th>
                <th className="pb-1 text-right font-normal">Verdict</th>
              </tr>
            </thead>
            <tbody>
              {exp.variants.map((v) => (
                <tr key={v.id} className="border-t border-white/[0.05]">
                  <td className="py-1">{v.label}</td>
                  <td className="py-1 text-right">{v.visit}</td>
                  <td className="py-1 text-right">{v.votes}</td>
                  <td className="py-1 text-right">{v.firstRun}</td>
                  <td className="py-1 text-right">{v.secondTask}</td>
                  <td className="py-1 text-right">{pct(v.secondTaskRate)}</td>
                  <td className="py-1 text-right">{v.verdict}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <p className="text-[11px] text-white/30">Cohort windows that have not fully elapsed show — (unknown), never 0%.</p>
    </div>
  );
}
