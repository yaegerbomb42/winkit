"use client";

import { useState } from "react";
import { CONTEXT_BUDGET_PRESETS, formatContextBudget, parseContextBudget } from "@/lib/connectors";
import { TIER_META, type CompiledContext } from "@/lib/contextEngine";
import { updateSettings, type Settings } from "@/lib/settings";

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));

/**
 * Ultra-minimal context budget: one hairline bar of the compiled 4-tier split
 * plus a compact token percentage. Presets and a custom value live behind the
 * "budget" disclosure so the default view stays quiet.
 */
export function ContextBudgetControl({ s, compiled }: { s: Settings; compiled?: CompiledContext }) {
  const value = s.maxContextTokens;
  const isPreset = value !== null && (CONTEXT_BUDGET_PRESETS as readonly number[]).includes(value);
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(value !== null && !isPreset);
  const [draft, setDraft] = useState(value !== null && !isPreset ? String(value) : "");
  const parsed = parseContextBudget(draft);
  const used = compiled?.used ?? 0;
  const budget = compiled?.budget ?? value ?? 0;
  const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : 0;

  const applyCustom = () => {
    if (!parsed) return;
    updateSettings({ maxContextTokens: parsed });
    setOpen(false);
  };

  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[9.5px] uppercase tracking-[0.16em] text-white/30">Context</span>
        <span className="font-mono text-[10px] tabular-nums text-white/45">
          {compiled ? `${pct}% · ${fmtTokens(used)}/${fmtTokens(compiled.budget)}` : value ? `${formatContextBudget(value)} cap` : "auto"}
        </span>
      </div>
      <div
        className="mt-1.5 flex h-[2px] w-full gap-px overflow-hidden rounded-full bg-white/[0.07]"
        role="progressbar"
        aria-label="Compiled prompt context"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {compiled ? (
          compiled.tiers
            .filter((t) => t.used > 0)
            .map((t) => (
              <div
                key={t.tier}
                className="h-full transition-[width] duration-500"
                style={{ width: `${(t.used / Math.max(1, compiled.budget)) * 100}%`, background: `rgb(${TIER_META[t.tier].color} / 0.7)` }}
                title={`${TIER_META[t.tier].label}: ${t.used.toLocaleString()} tokens`}
              />
            ))
        ) : (
          <div className="h-full bg-amber-200/40" style={{ width: `${pct}%` }} />
        )}
      </div>
      <div className="mt-1.5 flex items-center justify-between text-[9.5px] text-white/30">
        <span>{compiled?.overflow ? "trimmed to fit" : "within budget"}</span>
        <button type="button" className="transition hover:text-white/70" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {value ? formatContextBudget(value) : "Auto"} <span className="text-white/20">·</span> {open ? "done" : "budget"}
        </button>
      </div>
      {open && (
        <div className="rise mt-2 space-y-1.5">
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Max context per turn">
            <button role="radio" aria-checked={value === null} className="seg !h-6 !px-2 text-[10.5px]" data-on={value === null} onClick={() => { setCustomOpen(false); updateSettings({ maxContextTokens: null }); }}>
              Auto
            </button>
            {CONTEXT_BUDGET_PRESETS.map((p) => (
              <button key={p} role="radio" aria-checked={value === p} className="seg !h-6 !px-2 text-[10.5px]" data-on={value === p} onClick={() => { setCustomOpen(false); updateSettings({ maxContextTokens: p }); }}>
                {formatContextBudget(p)}
              </button>
            ))}
            <button role="radio" aria-checked={customOpen || (value !== null && !isPreset)} className="seg !h-6 !px-2 text-[10.5px]" data-on={customOpen || (value !== null && !isPreset)} onClick={() => setCustomOpen(true)}>
              Custom
            </button>
          </div>
          {customOpen && (
            <div className="flex items-center gap-1.5">
              <input
                className="field !h-7 font-mono text-[11.5px]"
                value={draft}
                placeholder="e.g. 96k"
                aria-label="Custom max context per turn"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && applyCustom()}
                style={draft && !parsed ? { borderColor: "rgb(248 113 113 / 0.6)" } : undefined}
              />
              <button className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={!parsed} onClick={applyCustom}>
                Set
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
