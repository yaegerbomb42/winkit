"use client";

import { useEffect, useState } from "react";
import type { Entry, Stats } from "@/lib/agent";
import { fetchRails, type RunRails } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import { buildTrace, clock, compact, headAt } from "@/lib/runTrace";
import type { RunLimits } from "@/lib/runLimits";

const W = 720, PAD = 10, LANE = 14;

/** Live telemetry: a trace that grows toward its deadline and forks once per context. */
export function RunTrace({ entries, running, stats, limits, free }: { entries: Entry[]; running: boolean; stats: Stats; limits: RunLimits; free: boolean }) {
  const [now, setNow] = useState(0);
  const [rails, setRails] = useState<RunRails | null>(null);
  const runId = [...entries].reverse().find((e) => e.runId)?.runId;

  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [running]);
  useEffect(() => {
    if (!running || !runId) return;
    let live = true;
    const poll = () => void fetchRails(getSettings(), runId).then((r) => { if (live) setRails(r.live ? r : null); }, () => {});
    poll();
    const t = setInterval(poll, 5000);
    return () => { live = false; clearInterval(t); };
  }, [running, runId]);

  const trace = buildTrace(entries, running);
  if (!trace) return null;
  const main = trace.lanes[0];
  const end = main.to ?? Math.max(now, trace.startedAt);
  const elapsed = end - trace.startedAt;
  // The run's own limits once the daemon reports them; the dials only until then.
  const left = rails?.remainingMs, deadline = running ? (left === undefined ? limits.minutes * 60_000 : elapsed + left) : 0;
  const cap = rails?.capUsd ?? limits.usd, nothing = free && !(cap > 0);
  const past = headAt(elapsed, deadline) * (W - PAD * 2);
  const x = (at: number) => PAD + (Math.min(Math.max(0, at - trace.startedAt), elapsed) / Math.max(1, elapsed)) * past;
  const h = 12 + trace.lanes.length * LANE;
  const spent = running ? rails?.spentUsd : stats.cost;
  const contexts = trace.lanes.length;

  return (
    <div className="wk-trace" role="group" aria-label="Run telemetry">
      <svg viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" style={{ height: h }} aria-hidden="true">
        {deadline > 0 && <path className="ahead" d={`M${x(end)} 10H${W - PAD}`} />}
        {deadline > 0 && <circle className="pad" cx={W - PAD} cy={10} r={3} />}
        {trace.lanes.slice(1).map((l, i) => {
          const y = 10 + (i + 1) * LANE, a = x(l.from), b = Math.max(a + 6, x(l.to ?? end));
          return <path key={l.id} className={l.to === null ? "lane live" : "lane"} d={`M${a} 10L${a + 5} ${y}H${b}${l.to === null ? "" : `L${Math.min(b + 5, W - PAD)} 10`}`} />;
        })}
        <path className={running ? "lane live" : "lane"} d={`M${PAD} 10H${Math.max(PAD + 1, x(end))}`} />
        {main.marks.slice(-160).map((m, i) => m.kind === "saved"
          ? <circle key={i} className="saved" cx={x(m.at)} cy={10} r={3} />
          : <path key={i} className={"mark " + m.kind} d={`M${x(m.at)} ${m.kind === "step" ? 7.5 : 5}V${m.kind === "step" ? 12.5 : 15}`} />)}
        {running && <circle className="head" cx={x(end)} cy={10} r={3.5} />}
      </svg>
      <dl>
        <div><dt>Time</dt><dd>{clock(elapsed)}{running && <span>, {clock(Math.max(0, deadline - elapsed))} left</span>}</dd></div>
        <div><dt>Spent</dt><dd>{nothing ? "$0" : spent === undefined ? "—" : "$" + spent.toFixed(2)}{running && !nothing && <span> of ${cap.toFixed(2)}</span>}</dd></div>
        <div><dt>Tokens</dt><dd>{compact(stats.tokens)}</dd></div>
        <div><dt>Contexts</dt><dd>{contexts}</dd></div>
        <div><dt>Steps</dt><dd>{trace.steps}</dd></div>
      </dl>
    </div>
  );
}
