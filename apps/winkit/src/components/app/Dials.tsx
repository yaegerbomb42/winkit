"use client";

import { SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EFFORTS, MINUTES, USD, effortOf, setLimits, timeLabel, usdLabel, useLimits } from "@/lib/runLimits";

/** Budget, time and effort behind one quiet control. */
export function Dials() {
  const l = useLimits();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) { setOpen(false); if (e instanceof KeyboardEvent) e.stopPropagation(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", away, true); };
  }, [open]);
  return (
    <div className="wk-dials" ref={ref}>
      <button type="button" className="wk-text-btn" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>{effortOf(l.effort).label}</span><span className="wk-dot-sep" /><span>{timeLabel(l.minutes)}</span><span className="wk-dot-sep" /><span>{usdLabel(l.usd)}</span>
      </button>
      {open && (
        <div className="wk-pop" role="dialog" aria-label="Limits for this task">
          <fieldset>
            <legend>Effort <span>{effortOf(l.effort).hint}</span></legend>
            <div className="wk-seg">{EFFORTS.map((e) => <button key={e.id} type="button" aria-pressed={l.effort === e.id} onClick={() => setLimits({ effort: e.id })}>{e.label}</button>)}</div>
          </fieldset>
          <label>
            <span className="wk-legend">Time limit <b>{timeLabel(l.minutes)}</b></span>
            <input type="range" min={0} max={MINUTES.length - 1} step={1} value={MINUTES.indexOf(l.minutes as (typeof MINUTES)[number])} aria-valuetext={timeLabel(l.minutes)} onChange={(e) => setLimits({ minutes: MINUTES[Number(e.target.value)] })} />
          </label>
          <label>
            <span className="wk-legend">Spending limit <b>{usdLabel(l.usd)}</b></span>
            <input type="range" min={0} max={USD.length - 1} step={1} value={USD.indexOf(l.usd as (typeof USD)[number])} aria-valuetext={usdLabel(l.usd)} onChange={(e) => setLimits({ usd: USD[Number(e.target.value)] })} />
          </label>
          <p>Winkit stops at whichever limit comes first and keeps its best saved version.</p>
        </div>
      )}
    </div>
  );
}
