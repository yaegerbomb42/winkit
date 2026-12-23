"use client";

import { AlertTriangle, Check, Flag, Pause, Play, ShieldAlert, Square, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  BUDGET_PRESETS,
  budgetLabel,
  burnState,
  enableWarning,
  fmtCost,
  fmtDuration,
  fmtTokens,
  parseCeilings,
  reportLines,
  type MeasuredBurn,
  type PersistentBudget,
  type PersistentReport,
  type PersistentRun,
  type SupplyKind,
} from "@/lib/persistentMode";

/**
 * Persistent Mode — honesty UI.
 *
 * Props-driven and defensive: handlers are wired to the engine API by the
 * Workspace container (src/lib/persistentClient.ts). With no `onEnable`
 * (unpaired/older daemon), the panel says plainly that the backend isn't
 * available instead of pretending to start a run.
 * Approval prompts render ONLY when the governor reports a pending approval.
 * No number is shown that didn't come from the run/report or a measured rate.
 */
export type PersistentModePanelProps = {
  supply: SupplyKind;
  /** Measured burn from real usage; omit when unknown (estimate then says so). */
  measured?: MeasuredBurn | null;
  run?: PersistentRun | null;
  report?: PersistentReport | null;
  busy?: boolean;
  error?: string | null;
  onEnable?: (budget: PersistentBudget, objective: string, alwaysOn?: boolean) => void;
  onPause?: () => void;
  onResume?: () => void;
  onKill?: () => void;
  onApprove?: (approvalId: string) => void;
  onDeny?: (approvalId: string) => void;
};

const clock = (at: number | null) =>
  at === null ? "" : new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function BurnBar({ fraction, over }: { fraction: number | null; over: boolean }) {
  if (fraction === null) {
    return <p className="text-[11px] text-white/35">Budget burn isn’t measurable yet — no capped dimension has reported usage.</p>;
  }
  const pct = Math.min(100, Math.round(fraction * 100));
  return (
    <div
      className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]"
      role="progressbar"
      aria-label="Persistent Mode budget burn"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full transition-[width] duration-500 ${over ? "bg-red-300/80" : pct >= 80 ? "bg-amber-300/80" : "bg-teal-200/60"}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function LiveRun({ run, busy, onPause, onResume, onKill, onApprove, onDeny }: {
  run: PersistentRun;
  busy?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onKill?: () => void;
  onApprove?: (id: string) => void;
  onDeny?: (id: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [killArmed, setKillArmed] = useState(false);
  useEffect(() => {
    if (run.status !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [run.status]);

  // Elapsed: prefer the backend's consumed figure; fall back to wall clock
  // from startedAt only while running. Never invent one from nothing.
  const elapsedMs =
    run.consumed.elapsedMs ?? (run.status === "running" && run.startedAt !== null ? Math.max(0, now - run.startedAt) : null);
  const burn = burnState(run.budget, { ...run.consumed, elapsedMs });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.14em] text-white/45">
          <i className={`dot ${run.status === "running" ? "dot-live" : ""}`} />
          {run.status}
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-white/45">{budgetLabel(run.budget)}</span>
      </div>

      <BurnBar fraction={burn.fraction} over={burn.overBudget.length > 0} />
      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10.5px] tabular-nums text-white/50">
        <span>{elapsedMs !== null ? `${fmtDuration(elapsedMs)} elapsed` : "elapsed not reported"}</span>
        {burn.remainingMs !== null && <span>{fmtDuration(burn.remainingMs)} left</span>}
        <span>{fmtTokens(run.consumed.tokens)} tokens</span>
        <span>{fmtCost(run.consumed.cost)}</span>
        {burn.fraction !== null && <span>{Math.round(burn.fraction * 100)}% of budget</span>}
      </div>
      {burn.overBudget.length > 0 && (
        <p className="flex items-start gap-1.5 text-[11px] leading-snug text-red-200/90">
          <AlertTriangle size={12} className="mt-0.5 flex-none" />
          Over budget on {burn.overBudget.join(", ")} — the governor should be stopping this run.
        </p>
      )}

      {run.pendingApproval && (
        <div className="rounded-xl border border-amber-200/20 bg-amber-200/[0.05] px-3 py-2.5" role="alertdialog" aria-label="Approval needed">
          <p className="flex items-start gap-1.5 text-[12px] leading-snug text-amber-100/90">
            <ShieldAlert size={13} className="mt-0.5 flex-none" />
            <span>
              The governor paused for your approval: {run.pendingApproval.label}
              {run.pendingApproval.detail && <span className="block text-white/50">{run.pendingApproval.detail}</span>}
            </span>
          </p>
          <div className="mt-2 flex gap-1.5">
            <button type="button" className="seg !h-7 !px-3 text-[11.5px]" disabled={busy || !onApprove} onClick={() => onApprove?.(run.pendingApproval!.id)}>
              <Check size={12} /> Approve
            </button>
            <button type="button" className="seg !h-7 !px-3 text-[11.5px]" disabled={busy || !onDeny} onClick={() => onDeny?.(run.pendingApproval!.id)}>
              <X size={12} /> Deny
            </button>
          </div>
          {!onApprove && !onDeny && <p className="mt-1.5 text-[10.5px] text-white/35">Approval controls aren’t wired to the backend yet.</p>}
        </div>
      )}

      <div>
        <p className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Trajectory</p>
        {run.events.length ? (
          <ol className="mt-1.5 max-h-44 space-y-1 overflow-y-auto pr-1">
            {run.events.map((e, i) => (
              <li key={i} className="flex gap-2 text-[11.5px] leading-snug text-white/60">
                <span className="flex-none font-mono text-[10px] tabular-nums text-white/30">{clock(e.at) || "—"}</span>
                <span className="min-w-0">
                  <span className="text-white/35">{e.kind} · </span>
                  {e.label}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-1 text-[11px] text-white/35">No trajectory events reported yet.</p>
        )}
      </div>

      <div>
        <p className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Checkpoints</p>
        {run.checkpoints.length ? (
          <ol className="mt-1.5 space-y-1">
            {run.checkpoints.map((c, i) => (
              <li key={i} className="flex items-center gap-2 text-[11.5px] text-white/60">
                <Flag size={11} className="flex-none text-teal-200/60" />
                <span className="min-w-0 truncate">{c.label}</span>
                <span className="ml-auto flex-none font-mono text-[10px] tabular-nums text-white/30">{clock(c.at)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-1 text-[11px] text-white/35">No checkpoints reported yet.</p>
        )}
      </div>

      {(run.status === "running" || run.status === "paused") && (
        <div className="flex gap-1.5">
          {run.status === "running" ? (
            <button type="button" className="seg !h-7 !px-3 text-[11.5px]" disabled={busy || !onPause} onClick={onPause}>
              <Pause size={12} /> Pause
            </button>
          ) : (
            <button type="button" className="seg !h-7 !px-3 text-[11.5px]" disabled={busy || !onResume} onClick={onResume}>
              <Play size={12} /> Resume
            </button>
          )}
          <button
            type="button"
            className="seg !h-7 !px-3 text-[11.5px]"
            disabled={busy || !onKill}
            onClick={() => (killArmed ? onKill?.() : setKillArmed(true))}
          >
            <Square size={12} /> {killArmed ? "Click again to kill" : "Kill"}
          </button>
          {!onPause && !onResume && !onKill && <span className="self-center text-[10.5px] text-white/35">Controls aren’t wired to the backend yet.</span>}
        </div>
      )}
    </div>
  );
}

export function PersistentModePanel({ supply, measured, run, report, busy, error, onEnable, onPause, onResume, onKill, onApprove, onDeny }: PersistentModePanelProps) {
  const [presetId, setPresetId] = useState("1h");
  const [tokenCeiling, setTokenCeiling] = useState("");
  const [costCeiling, setCostCeiling] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [objective, setObjective] = useState("");
  const [alwaysOn, setAlwaysOn] = useState(false);

  const ceilings = useMemo(() => parseCeilings(tokenCeiling, costCeiling), [tokenCeiling, costCeiling]);
  const budget: PersistentBudget = useMemo(() => {
    const base = BUDGET_PRESETS.find((p) => p.id === presetId)?.budget ?? { durationMs: 60 * 60_000 };
    return { ...base, tokenCeiling: ceilings.tokenCeiling, costCeiling: supply === "local" ? undefined : ceilings.costCeiling };
  }, [presetId, ceilings, supply]);
  const warning = useMemo(() => enableWarning(budget, supply, measured), [budget, supply, measured]);
  const active = run && (run.status === "running" || run.status === "paused");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
      <p className="text-[12px] leading-snug text-white/60">
        Give the agent a time budget instead of one turn. It loops plan → execute → inspect → verify on its own, checkpointing as it goes, and only
        interrupts you for approvals the governor gates.
      </p>

      {error && (
        <p className="mt-2.5 flex items-start gap-1.5 rounded-xl border border-red-200/20 bg-red-200/[0.05] px-3 py-2 text-[11.5px] leading-snug text-red-100/90">
          <AlertTriangle size={12} className="mt-0.5 flex-none" /> {error}
        </p>
      )}

      {active ? (
        <div className="mt-3">
          <LiveRun run={run} busy={busy} onPause={onPause} onResume={onResume} onKill={onKill} onApprove={onApprove} onDeny={onDeny} />
        </div>
      ) : (
        <>
          <label className="mt-3.5 block">
            <span className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Objective</span>
            <textarea
              value={objective}
              onChange={(e) => { setObjective(e.target.value); setConfirming(false); }}
              placeholder="What should it keep working on until the budget ends or it's verifiably done?"
              rows={3}
              className="mt-1 w-full resize-none rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1.5 text-[12px] leading-snug text-white/80 outline-none placeholder:text-white/25 focus:border-white/25"
            />
          </label>
          <p className="mt-3.5 text-[9.5px] uppercase tracking-[0.16em] text-white/30">Budget</p>
          <div className="mt-1.5 flex flex-wrap gap-1" role="radiogroup" aria-label="Persistent Mode budget">
            {BUDGET_PRESETS.map((p) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={presetId === p.id}
                className="seg !h-7 !px-2.5 text-[11.5px]"
                data-on={presetId === p.id}
                onClick={() => { setPresetId(p.id); setConfirming(false); }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Token ceiling (optional)</span>
              <input
                value={tokenCeiling}
                onChange={(e) => { setTokenCeiling(e.target.value); setConfirming(false); }}
                placeholder="e.g. 500k"
                inputMode="text"
                className="mt-1 h-8 w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 font-mono text-[12px] text-white/80 outline-none placeholder:text-white/25 focus:border-white/25"
              />
            </label>
            {supply !== "local" && (
              <label className="block">
                <span className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Cost ceiling $ (optional)</span>
                <input
                  value={costCeiling}
                  onChange={(e) => { setCostCeiling(e.target.value); setConfirming(false); }}
                  placeholder="e.g. 5"
                  inputMode="decimal"
                  className="mt-1 h-8 w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 font-mono text-[12px] text-white/80 outline-none placeholder:text-white/25 focus:border-white/25"
                />
              </label>
            )}
          </div>
          {ceilings.error && <p className="mt-1.5 text-[11px] text-red-200/90">{ceilings.error}</p>}
          <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
            <input type="checkbox" checked={alwaysOn} onChange={(e) => { setAlwaysOn(e.target.checked); setConfirming(false); }} className="mt-0.5" />
            <span className="text-[11.5px] leading-snug text-white/70">
              <span className="font-medium text-white/90">Always-on 24/7</span> — when verified done, it writes itself the next
              highest-value improvement prompt and keeps working (memory carries across chains/restarts) until budget ends,
              you stop it, or it pauses itself for no new value.
            </span>
          </label>

          {!confirming ? (
            <button
              type="button"
              className="neo-btn mt-3 flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px]"
              disabled={!!ceilings.error || !objective.trim()}
              onClick={() => setConfirming(true)}
            >
              <Play size={12} /> Enable Persistent Mode · {budgetLabel(budget)}
            </button>
          ) : (
            <div className="rise mt-3 rounded-xl border border-amber-200/20 bg-amber-200/[0.04] px-3 py-2.5" role="alertdialog" aria-label={warning.headline}>
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-amber-100/95">
                <AlertTriangle size={13} /> {warning.headline}
              </p>
              {warning.lines.map((line, i) => (
                <p key={i} className="mt-1.5 text-[11.5px] leading-snug text-white/65">{line}</p>
              ))}
              {warning.estimate && <p className="mt-1.5 text-[11.5px] leading-snug text-white/50">{warning.estimate}</p>}
              {onEnable ? (
                <div className="mt-2.5 flex gap-1.5">
                  <button
                    type="button"
                    className="seg !h-7 !px-3 text-[11.5px]"
                    disabled={busy || !!ceilings.error}
                    onClick={() => { onEnable(budget, objective.trim(), alwaysOn); setConfirming(false); }}
                  >
                    I understand — start {budgetLabel(budget)}
                  </button>
                  <button type="button" className="seg !h-7 !px-3 text-[11.5px]" onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <p className="mt-2.5 text-[11.5px] leading-snug text-white/45">
                  Persistent Mode isn’t reachable right now (daemon unpaired or offline), so there’s nothing to start. Pair this machine and
                  your objective + budget above will start it.
                </p>
              )}
            </div>
          )}
        </>
      )}

      {report && !active && (
        <div className="mt-4 border-t border-white/[0.06] pt-3">
          <p className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Final report</p>
          <dl className="mt-1.5 space-y-1.5">
            {reportLines(report).map((row) => (
              <div key={row.label} className="flex gap-2 text-[11.5px] leading-snug">
                <dt className="w-24 flex-none text-white/35">{row.label}</dt>
                <dd className="min-w-0 text-white/70">{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {!report && !active && run && (
        <p className="mt-4 border-t border-white/[0.06] pt-3 text-[11px] text-white/35">
          Last run ended ({run.status}) but no final report was reported.
        </p>
      )}
    </div>
  );
}
