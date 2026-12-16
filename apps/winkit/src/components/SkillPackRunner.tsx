"use client";

import {
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  FileJson,
  FileText,
  Loader2,
  MapPin,
  Minus,
  Play,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FieldSpec, InputSchema, PackRunResult, SkillPackDescriptor, VerificationBadge } from "@/lib/skillPacks/sdk";
import type { VacationPlan } from "@/lib/skillPacks/vacationPlanner";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * Minimal, self-contained runner for Verified Skill Packs.
 *
 * Talks only to /api/skill-packs: no pack logic is bundled into the client.
 * While a run is in flight the invariant badges spin; afterwards they show the
 * gate's real per-invariant verdict next to the rendered artifact.
 */

export type SkillPackRunnerProps = {
  initialPackId?: string;
  /** Injectable fetch for embeds/tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  className?: string;
};

const INPUT_CLASS =
  "h-9 w-full rounded-xl border border-white/10 bg-white/[0.03] px-3 text-[12.5px] text-white/85 placeholder:text-white/20 transition-colors focus:border-teal-300/40 focus:outline-none";

const EXAMPLE: Record<string, unknown> = {
  destinations: "Kyoto, Osaka",
  startDate: "2026-10-10",
  endDate: "2026-10-14",
  budget: 3200,
  travelers: 2,
  pace: "balanced",
  transitMode: "mixed",
  dietary: "vegetarian",
  accessibility: "step-free",
};

function defaultsFor(schema: InputSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of schema.fields) {
    if (field.default === undefined) continue;
    out[field.key] = Array.isArray(field.default) ? field.default.join(", ") : field.default;
  }
  return out;
}

/** Form values (arrays kept as comma strings) → the JSON body the API expects. */
export function formValuesToInput(schema: InputSchema, values: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = { ...values };
  for (const field of schema.fields) {
    const value = input[field.key];
    if (field.type === "string[]" && typeof value === "string") {
      input[field.key] = value.split(",").map((s) => s.trim()).filter(Boolean);
    }
    if (value === "" || value === undefined) delete input[field.key];
  }
  return input;
}

const money = (amount: number, currency: string): string => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: currency === "JPY" ? 0 : 2 }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
};

const shortDate = (date: string): string => {
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
};

const asVacationPlan = (artifact: unknown): VacationPlan | null => {
  if (!artifact || typeof artifact !== "object") return null;
  const days = (artifact as { days?: unknown }).days;
  return Array.isArray(days) ? (artifact as VacationPlan) : null;
};

type BadgeState = "pending" | "running" | "ok" | "fail";

function Badge({ badge, state }: { badge: { id: string; label: string }; state: BadgeState }) {
  const tone =
    state === "ok"
      ? "border-emerald-300/25 bg-emerald-300/[0.06] text-emerald-200/85"
      : state === "fail"
        ? "border-red-300/30 bg-red-300/[0.06] text-red-200/85"
        : state === "running"
          ? "border-teal-300/25 bg-teal-300/[0.05] text-teal-200/75"
          : "border-white/[0.08] bg-white/[0.02] text-white/35";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] font-medium tracking-tight ${tone}`} title={badge.id}>
      {state === "ok" ? (
        <Check size={11} strokeWidth={3} />
      ) : state === "fail" ? (
        <X size={11} strokeWidth={3} />
      ) : state === "running" ? (
        <Loader2 size={11} className="animate-spin" />
      ) : (
        <Minus size={11} />
      )}
      {badge.label}
    </span>
  );
}

function Field({ field, value, onChange }: { field: FieldSpec; value: unknown; onChange: (value: string | boolean) => void }) {
  const common = "text-[10px] font-medium uppercase tracking-[0.14em] text-white/35";
  if (field.type === "boolean") {
    return (
      <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] text-white/70">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="accent-teal-300" />
        {field.label}
      </label>
    );
  }
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className={common}>
        {field.label}
        {field.required && <span className="text-teal-300/70"> *</span>}
      </span>
      {field.type === "enum" ? (
        <select className={INPUT_CLASS} value={text} onChange={(e) => onChange(e.target.value)}>
          {(field.enumValues ?? []).map((option) => (
            <option key={option} value={option} className="bg-[#0b0c0f]">
              {option}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={INPUT_CLASS}
          type={field.type === "date" ? "date" : field.type === "number" || field.type === "integer" ? "number" : "text"}
          inputMode={field.type === "number" || field.type === "integer" ? "decimal" : undefined}
          placeholder={field.placeholder}
          value={text}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.description && <span className="text-[10.5px] leading-snug text-white/25">{field.description}</span>}
    </label>
  );
}

function BudgetCard({ plan }: { plan: VacationPlan }) {
  const budget = plan.budget;
  const pct = budget.ceiling > 0 ? Math.min(100, (budget.total / budget.ceiling) * 100) : 0;
  return (
    <section className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
      <header className="flex items-baseline justify-between gap-2">
        <h4 className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/35">Budget</h4>
        <span className={`font-mono text-[12px] tabular-nums ${budget.withinBudget ? "text-emerald-200/85" : "text-red-200/90"}`}>
          {money(budget.total, budget.currency)} / {money(budget.ceiling, budget.currency)}
        </span>
      </header>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div className={`h-full rounded-full ${budget.withinBudget ? "bg-teal-300/70" : "bg-red-300/70"}`} style={{ width: `${pct}%` }} />
      </div>
      <ul className="mt-2.5 space-y-1">
        {budget.lines.map((line) => (
          <li key={line.id} className="flex items-baseline justify-between gap-3 text-[11.5px] text-white/50">
            <span className="truncate">{line.label}</span>
            <span className="flex-none font-mono tabular-nums text-white/65">{money(line.amount, budget.currency)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10.5px] text-white/30">
        {budget.withinBudget ? `${money(budget.remaining, budget.currency)} left under the ceiling` : `Over the ceiling by ${money(Math.max(0, -budget.remaining), budget.currency)}`}
      </p>
    </section>
  );
}

function DayCard({ day, currency }: { day: VacationPlan["days"][number]; currency: string }) {
  return (
    <details open={day.index === 0} className="group rounded-xl border border-white/[0.07] bg-white/[0.015]">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
        <span className="rounded-md bg-teal-300/10 px-1.5 py-0.5 font-mono text-[10px] text-teal-200/80">Day {day.index + 1}</span>
        <span className="text-[12.5px] text-white/75">{shortDate(day.date)}</span>
        <span className="truncate text-[11px] text-white/30">{day.destination}</span>
        <ChevronDown size={13} className="ml-auto flex-none text-white/25 transition-transform group-open:rotate-180" />
      </summary>
      <ol className="relative space-y-2 border-t border-white/[0.05] px-3.5 py-2.5 before:absolute before:bottom-3 before:left-[19px] before:top-3 before:w-px before:bg-white/[0.07]">
        {day.slots.map((slot) => (
          <li key={slot.id} className="relative flex gap-3 pl-4">
            <span
              className={`absolute left-0 top-[5px] h-[7px] w-[7px] rounded-full ring-2 ring-[#0a0b0d] ${
                slot.kind === "activity" ? "bg-teal-300/70" : slot.kind === "meal" ? "bg-amber-200/60" : slot.kind === "transit" ? "bg-sky-300/60" : "bg-white/25"
              }`}
            />
            <span className="w-[92px] flex-none font-mono text-[10.5px] leading-5 text-white/35">
              {slot.start}–{slot.end}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-[12px] text-white/80">{slot.title}</span>
                {!slot.indoor && <span className="flex-none text-[9.5px] uppercase tracking-wide text-amber-200/45">outdoor</span>}
                {slot.cost > 0 && <span className="ml-auto flex-none font-mono text-[10.5px] tabular-nums text-white/40">{money(slot.cost, currency)}</span>}
              </div>
              {slot.fallback && (
                <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-amber-200/45">
                  <Sparkles size={9} /> Plan B: {slot.fallback.title}
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function VacationArtifact({ plan }: { plan: VacationPlan }) {
  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-[15px] font-medium tracking-tight text-white/90">{plan.meta.title}</h3>
        <span className="text-[11px] text-white/35">
          {shortDate(plan.meta.startDate)} – {shortDate(plan.meta.endDate)} · {plan.meta.dayCount} days · {plan.meta.travelers} traveler(s) · {plan.meta.pace}
        </span>
      </header>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="space-y-2">
          {plan.days.map((day) => (
            <DayCard key={day.date} day={day} currency={plan.meta.currency} />
          ))}
        </div>
        <div className="space-y-3">
          <BudgetCard plan={plan} />
          {plan.bookingChecklist.length > 0 && (
            <section className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
              <h4 className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/35">Booking checklist</h4>
              <ul className="mt-2 space-y-1.5">
                {plan.bookingChecklist.slice(0, 10).map((item) => (
                  <li key={item.id} className="flex items-start gap-2 text-[11.5px] text-white/55">
                    <span className={`mt-[5px] h-2.5 w-2.5 flex-none rounded-[3px] border ${item.status === "required" ? "border-teal-300/40" : "border-white/15"}`} />
                    <span className="min-w-0">{item.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {plan.contingencies.length > 0 && (
            <section className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
              <h4 className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/35">Plan B</h4>
              <ul className="mt-2 space-y-1.5">
                {plan.contingencies.slice(0, 8).map((c) => (
                  <li key={c.anchorId} className="text-[11.5px] text-white/50">
                    <span className="text-white/70">{c.anchorTitle}</span> → {c.indoorFallback}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function SkillPackRunner({ initialPackId, fetchImpl, className = "" }: SkillPackRunnerProps) {
  const doFetch = fetchImpl ?? fetch;
  const [packs, setPacks] = useState<SkillPackDescriptor[]>([]);
  const [selectedId, setSelectedId] = useState(initialPackId ?? "");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState<"markdown" | "json" | null>(null);
  const [result, setResult] = useState<PackRunResult<unknown> | null>(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  const selected = useMemo(() => packs.find((p) => p.id === selectedId) ?? null, [packs, selectedId]);

  useEffect(() => {
    let alive = true;
    doFetch("/api/skill-packs")
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load packs (${res.status})`);
        const body = (await res.json()) as { packs?: SkillPackDescriptor[] };
        if (!alive) return;
        const list = body.packs ?? [];
        setPacks(list);
        const preferred = list.find((p) => p.id === initialPackId) ?? list[0];
        if (preferred) {
          setSelectedId(preferred.id);
          setValues(defaultsFor(preferred.inputSchema));
        }
      })
      .catch((e: Error) => {
        if (alive) setLoadError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [doFetch, initialPackId]);

  const choosePack = (pack: SkillPackDescriptor) => {
    setSelectedId(pack.id);
    setValues(defaultsFor(pack.inputSchema));
    setResult(null);
    setError("");
  };

  const run = async () => {
    if (!selected) return;
    setRunning(true);
    setError("");
    setResult(null);
    try {
      const res = await doFetch(`/api/skill-packs/${encodeURIComponent(selected.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: formValuesToInput(selected.inputSchema, values) }),
      });
      const payload = (await res.json().catch((e) => { console.warn("[b3:run]", formatErrorForLog(e)); return null; })) as (PackRunResult<unknown> & { error?: string }) | null;
      if (payload && "pack" in payload) setResult(payload);
      if (!res.ok) setError(payload?.error ?? (payload?.status === "invalid-input" ? "Input was rejected - check the required fields." : "Verification failed - see the failed checks below."));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const exportAs = async (format: "markdown" | "json") => {
    if (!selected) return;
    setExporting(format);
    setError("");
    try {
      const res = await doFetch(`/api/skill-packs/${encodeURIComponent(selected.id)}/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: formValuesToInput(selected.inputSchema, values), format }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch((e) => { console.warn("[b3:exportAs]", formatErrorForLog(e)); return null; })) as (PackRunResult<unknown> & { error?: string }) | null;
        if (payload && "pack" in payload) setResult(payload);
        setError(payload?.error ?? `Export failed (${res.status})`);
        return;
      }
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${selected.id}.${format === "markdown" ? "md" : "json"}`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(null);
    }
  };

  const badges: Array<{ id: string; label: string }> = result?.verification.badges.length
    ? result.verification.badges
    : (selected?.invariants.map((i) => ({ id: i.id, label: i.badge ?? i.label })) ?? []);
  const badgeState = (id: string): BadgeState => {
    if (running) return "running";
    if (!result) return "pending";
    const found: VerificationBadge | undefined = result.verification.badges.find((b) => b.id === id);
    return found?.ok ? "ok" : "fail";
  };
  const plan = result?.ok ? asVacationPlan(result.artifact) : null;

  return (
    <section className={`glass flex min-h-0 flex-col overflow-hidden rounded-[18px] ${className}`} aria-label="Verified Skill Packs">
      <header className="flex flex-none items-center gap-2.5 border-b border-white/[0.06] px-4 py-3">
        <ShieldCheck size={15} className="text-teal-300/80" />
        <div className="min-w-0">
          <h2 className="truncate text-[12.5px] font-medium tracking-tight text-white/85">Verified Skill Packs</h2>
          <p className="truncate text-[10.5px] text-white/30">Deterministic stages · invariant gate · refine until verified</p>
        </div>
        <span className="ml-auto rounded-full border border-white/[0.08] bg-white/[0.02] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-wide text-white/30">SDK v1</span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {loadError && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-red-300/25 bg-red-300/[0.05] px-3 py-2 text-[11.5px] text-red-200/80">
            <CircleAlert size={13} /> {loadError}
          </div>
        )}

        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {packs.map((pack) => (
            <button
              key={pack.id}
              type="button"
              onClick={() => choosePack(pack)}
              className={`rounded-full border px-2.5 py-1 text-[10.5px] transition-colors ${
                pack.id === selectedId ? "border-teal-300/30 bg-teal-300/[0.08] text-teal-200/85" : "border-white/[0.08] bg-white/[0.02] text-white/40 hover:text-white/60"
              }`}
            >
              {pack.name}
            </button>
          ))}
          {packs.length > 1 && (
            <span className="ml-auto flex items-center gap-1 text-[10px] text-white/25">
              <CalendarDays size={10} /> {packs.length} verticals
            </span>
          )}
        </div>

        {selected && (
          <>
            <p className="mb-3 max-w-[70ch] text-[11.5px] leading-relaxed text-white/40">{selected.description}</p>
            <div className="mb-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {selected.inputSchema.fields
                .filter((f) => f.type !== "object")
                .map((field) => (
                  <Field key={field.key} field={field} value={values[field.key]} onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))} />
                ))}
            </div>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={run}
                disabled={running}
                className="neo-btn h-8 gap-1.5 px-3 text-[11.5px] font-medium data-[on=true]:text-teal-200"
                data-on={running ? undefined : "true"}
              >
                {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                {running ? "Verifying…" : "Run pack"}
              </button>
              <button type="button" onClick={() => setValues((current) => ({ ...current, ...EXAMPLE }))} className="neo-btn h-8 gap-1.5 px-2.5 text-[11px]">
                <MapPin size={11} /> Example trip
              </button>
              <button
                type="button"
                onClick={() => exportAs("markdown")}
                disabled={!result?.ok || exporting !== null}
                className="neo-btn h-8 gap-1.5 px-2.5 text-[11px] disabled:opacity-35"
              >
                {exporting === "markdown" ? <Loader2 size={11} className="animate-spin" /> : <FileText size={11} />} Markdown
              </button>
              <button type="button" onClick={() => exportAs("json")} disabled={!result?.ok || exporting !== null} className="neo-btn h-8 gap-1.5 px-2.5 text-[11px] disabled:opacity-35">
                {exporting === "json" ? <Loader2 size={11} className="animate-spin" /> : <FileJson size={11} />} JSON
              </button>
              {result && (
                <span className="ml-auto font-mono text-[10px] tabular-nums text-white/25">
                  {result.verification.passedCount}/{result.verification.checks.length} checks · {result.verification.iterations} repair round(s) · {result.durationMs}ms
                </span>
              )}
            </div>
            <div className="mb-3 flex flex-wrap gap-1.5" aria-live="polite">
              {badges.map((badge) => (
                <Badge key={badge.id} badge={badge} state={badgeState(badge.id)} />
              ))}
            </div>
          </>
        )}

        {error && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-red-300/25 bg-red-300/[0.05] px-3 py-2 text-[11.5px] text-red-200/80">
            <CircleAlert size={13} className="mt-0.5 flex-none" /> {error}
          </div>
        )}

        {result && !result.ok && (
          <div className="mb-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.04] p-3">
            <div className="flex items-center gap-2 text-[11.5px] font-medium text-amber-200/80">
              <CircleAlert size={13} /> Gate blocked ({result.verification.circuitBreaker.replace(/-/g, " ")}) - no artifact returned.
            </div>
            <ul className="mt-2 space-y-1">
              {result.verification.failed.slice(0, 8).map((failure) => (
                <li key={failure.id + (failure.path ?? "")} className="flex items-start gap-2 text-[11px] text-white/45">
                  <X size={10} className="mt-1 flex-none text-red-300/60" />
                  <span>
                    <span className="font-mono text-[10px] text-red-200/55">{failure.code ?? failure.id}</span>
                    {failure.path ? <span className="text-white/25"> · {failure.path}</span> : null}
                    {failure.detail ? <span> · {failure.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
            {result.verification.repairs.length > 0 && (
              <p className="mt-2 text-[10.5px] text-white/25">{result.verification.repairs.filter((r) => r.applied).length} targeted repair(s) applied before the breaker stopped the loop.</p>
            )}
          </div>
        )}

        {plan ? (
          <VacationArtifact plan={plan} />
        ) : result?.ok ? (
          <pre className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/30 p-3 font-mono text-[10.5px] leading-relaxed text-white/60">
            {JSON.stringify(result.artifact, null, 2)}
          </pre>
        ) : selected && !result ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.015] p-3">
              <h4 className="text-[10px] font-medium uppercase tracking-[0.14em] text-white/30">Pipeline</h4>
              <ol className="mt-2 space-y-1.5">
                {selected.stages.map((stage, i) => (
                  <li key={stage.id} className="flex items-center gap-2 text-[11.5px] text-white/50">
                    <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full border border-white/10 font-mono text-[8.5px] text-white/35">{i + 1}</span>
                    {stage.label}
                  </li>
                ))}
              </ol>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.015] p-3">
              <h4 className="text-[10px] font-medium uppercase tracking-[0.14em] text-white/30">Invariant gate</h4>
              <ul className="mt-2 space-y-1.5">
                {selected.invariants.map((invariant) => (
                  <li key={invariant.id} className="flex items-center gap-2 text-[11.5px] text-white/50">
                    <ShieldCheck size={11} className="flex-none text-teal-300/50" /> {invariant.badge ?? invariant.label}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[10.5px] leading-snug text-white/25">
                Max {selected.maxIterations} repair round(s). An empty or throwing check counts as a failure.
              </p>
            </div>
          </div>
        ) : null}
      </div>

      <footer className="flex flex-none items-center gap-2 border-t border-white/[0.06] px-4 py-2 text-[10px] text-white/25">
        <Download size={10} /> Exports are gated: only verified artifacts can be downloaded.
        {result?.ok && <span className="ml-auto inline-flex items-center gap-1 text-emerald-200/60"><Check size={10} /> verified</span>}
      </footer>
    </section>
  );
}

export default SkillPackRunner;
