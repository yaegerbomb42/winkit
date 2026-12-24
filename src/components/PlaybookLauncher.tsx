"use client";

import {
  BookOpen,
  Bug,
  Check,
  CircleAlert,
  Clock,
  Database,
  Film,
  Hammer,
  Play,
  Radar,
  RotateCcw,
  Search,
  ShieldCheck,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  normalizeLaunchOutcome,
  preparePlaybookLaunch,
  type PlaybookLaunchOutcome,
} from "@/lib/playbookLaunch";
import {
  PLAYBOOK_AUTHORITY_META,
  PLAYBOOK_CATEGORIES,
  PLAYBOOK_COUNT,
  compilePlaybookPrompt,
  defaultPlaybookValues,
  findPlaybook,
  listPlaybooks,
  validatePlaybookValues,
  type Playbook,
  type PlaybookAuthority,
  type PlaybookCategory,
  type PlaybookField,
  type PlaybookFieldErrors,
  type PlaybookValue,
  type PlaybookValues,
} from "@/lib/playbooks";
import { registerStoredProcedures } from "@/lib/procedureCapture";

/**
 * Playbook launcher: browse the catalog, bind parameters with inline
 * validation, and hand a compiled mission brief to the host.
 *
 * The host's `onLaunch` starts a fresh session/run with the brief through
 * the normal send path and resolves a PlaybookLaunchOutcome (see
 * @/lib/playbookLaunch): started, or copied to the clipboard as a fallback
 * when the daemon is unreachable or the send is gated. With no host handler
 * the brief is copied directly. All catalog and validation logic lives in
 * @/lib/playbooks.
 */

export type PlaybookLaunch = {
  playbookId: string;
  /** Normalized values: defaults applied, numbers and booleans coerced. */
  values: PlaybookValues;
  /** The compiled, tool-grounded mission brief for the VM agent. */
  prompt: string;
  authority: PlaybookAuthority;
};

export type PlaybookLauncherProps = {
  /** Starts the run host-side; resolves the outcome shown to the user. */
  onLaunch?: (launch: PlaybookLaunch) => Promise<PlaybookLaunchOutcome> | PlaybookLaunchOutcome;
  initialPlaybookId?: string;
  className?: string;
};

const AUTHORITY_TONE: Record<PlaybookAuthority, string> = {
  "safe-read": "border-sky-300/25 bg-sky-300/[0.06] text-sky-200/85",
  "workspace-auto": "border-teal-300/25 bg-teal-300/[0.06] text-teal-200/85",
  "vm-full": "border-amber-300/25 bg-amber-300/[0.06] text-amber-200/85",
};

const CATEGORY_ICON: Record<PlaybookCategory, LucideIcon> = {
  build: Hammer,
  data: Database,
  engineering: Bug,
  research: Search,
  monitoring: Radar,
  media: Film,
};

const categoryLabel = (category: PlaybookCategory): string =>
  PLAYBOOK_CATEGORIES.find((entry) => entry.id === category)?.label ?? category;

function AuthorityBadge({ authority, dense = false }: { authority: PlaybookAuthority; dense?: boolean }) {
  const meta = PLAYBOOK_AUTHORITY_META[authority];
  return (
    <span
      title={meta.description}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-medium tracking-tight ${AUTHORITY_TONE[authority]}`}
    >
      <ShieldCheck size={10} />
      {dense ? meta.short : meta.label}
    </span>
  );
}

function FilterChip({ active, label, count, onClick }: { active: boolean; label: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
        active
          ? "border-teal-300/30 bg-teal-300/[0.08] text-teal-200/85"
          : "border-white/[0.08] bg-white/[0.02] text-white/40 hover:text-white/60"
      }`}
    >
      {label} <span className="opacity-60">{count}</span>
    </button>
  );
}

type FieldEditorProps = {
  field: PlaybookField;
  value: PlaybookValue | undefined;
  error: string[] | undefined;
  onChange: (value: PlaybookValue) => void;
  onBlur: () => void;
};

function FieldEditor({ field, value, error, onChange, onBlur }: FieldEditorProps) {
  const inputId = `playbook-field-${field.key}`;
  const invalid = Boolean(error?.length);
  const describedBy = invalid ? `${inputId}-error` : field.help ? `${inputId}-help` : undefined;
  const controlTone = invalid
    ? "border-red-300/40 bg-red-300/[0.03] focus:border-red-300/60"
    : "border-white/10 bg-white/[0.03] focus:border-teal-300/40";
  const controlClass = `w-full rounded-xl border text-[12.5px] text-white/85 placeholder:text-white/20 outline-none transition-colors ${controlTone}`;

  const feedback = (
    <>
      {field.help && (
        <span id={`${inputId}-help`} className="text-[10.5px] leading-snug text-white/25">
          {field.help}
        </span>
      )}
      {invalid && (
        <span id={`${inputId}-error`} role="alert" className="text-[10.5px] leading-snug text-red-200/80">
          {error?.join(" ")}
        </span>
      )}
    </>
  );

  if (field.type === "boolean") {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-[12px] transition-colors ${invalid ? "border-red-300/40 bg-red-300/[0.03] text-red-100/80" : "border-white/10 bg-white/[0.03] text-white/70"}`}>
          <input
            id={inputId}
            type="checkbox"
            checked={value === true}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.checked)}
            onBlur={onBlur}
            className="accent-teal-300"
          />
          <span className="min-w-0 flex-1">{field.label}</span>
        </label>
        {feedback}
      </div>
    );
  }

  const display = value === undefined || value === null ? "" : String(value);
  const textSpan = field.type === "textarea" ? "sm:col-span-2" : "";

  return (
    <label className={`flex min-w-0 flex-col gap-1.5 ${textSpan}`}>
      <span className="flex items-baseline gap-1 text-[10px] font-medium uppercase tracking-[0.14em] text-white/35">
        {field.label}
        {field.required && <span className="text-teal-300/70">*</span>}
      </span>
      {field.type === "select" ? (
        <select
          id={inputId}
          value={display}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className={`${controlClass} h-9 px-2.5`}
        >
          {field.default === undefined && <option value="">Choose…</option>}
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value} className="bg-[#0b0c0f]">
              {option.label}
            </option>
          ))}
        </select>
      ) : field.type === "textarea" ? (
        <textarea
          id={inputId}
          rows={3}
          value={display}
          placeholder={field.placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className={`${controlClass} px-2.5 py-2`}
        />
      ) : (
        <input
          id={inputId}
          type={field.type === "number" ? "number" : field.type === "url" ? "url" : "text"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          min={field.type === "number" ? field.min : undefined}
          max={field.type === "number" ? field.max : undefined}
          step={field.type === "number" ? (field.integer ? 1 : "any") : undefined}
          value={display}
          placeholder={field.placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className={`${controlClass} h-9 px-2.5`}
        />
      )}
      {feedback}
    </label>
  );
}

export function PlaybookLauncher({ onLaunch, initialPlaybookId, className = "" }: PlaybookLauncherProps) {
  const [selectedId, setSelectedId] = useState<string>(() => {
    registerStoredProcedures();
    const all = listPlaybooks();
    return all.find((playbook) => playbook.id === initialPlaybookId)?.id ?? all[0]?.id ?? "";
  });
  const [values, setValues] = useState<PlaybookValues>(() => (selectedId ? defaultPlaybookValues(selectedId) : {}));
  const [category, setCategory] = useState<PlaybookCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [launchError, setLaunchError] = useState("");
  const [launching, setLaunching] = useState(false);
  const [launchNotice, setLaunchNotice] = useState<PlaybookLaunchOutcome | null>(null);
  // Synchronous in-flight guard: `launching` state lags a double click by one render.
  const launchInFlight = useRef(false);

  const selected = useMemo<Playbook | null>(() => (selectedId ? findPlaybook(selectedId) : null), [selectedId]);
  const visible = useMemo(() => listPlaybooks({ category, query }), [category, query]);
  const errors = useMemo<PlaybookFieldErrors>(
    () => (selected ? validatePlaybookValues(selected.id, values) : {}),
    [selected, values],
  );
  const preview = useMemo<string | null>(() => {
    if (!selected) return null;
    if (Object.keys(validatePlaybookValues(selected.id, values)).length) return null;
    try {
      return compilePlaybookPrompt(selected.id, values);
    } catch {
      return null;
    }
  }, [selected, values]);

  const choose = (playbook: Playbook) => {
    setSelectedId(playbook.id);
    setValues(defaultPlaybookValues(playbook.id));
    setTouched({});
    setAttempted(false);
    setShowPrompt(false);
    setLaunchError("");
    setLaunchNotice(null);
  };

  const reset = () => {
    if (!selected) return;
    setValues(defaultPlaybookValues(selected.id));
    setTouched({});
    setAttempted(false);
    setShowPrompt(false);
    setLaunchError("");
    setLaunchNotice(null);
  };

  const setValue = (key: string, value: PlaybookValue) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const touch = (key: string) => {
    setTouched((current) => (current[key] ? current : { ...current, [key]: true }));
  };

  const launch = async () => {
    if (!selected || launchInFlight.current) return;
    setAttempted(true);
    if (Object.keys(validatePlaybookValues(selected.id, values)).length) return;
    let request: PlaybookLaunch;
    try {
      request = preparePlaybookLaunch(selected.id, values);
    } catch (cause) {
      setLaunchError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    setLaunchError("");
    setLaunchNotice(null);
    launchInFlight.current = true;
    setLaunching(true);
    try {
      if (onLaunch) {
        setLaunchNotice(normalizeLaunchOutcome(await onLaunch(request)));
      } else {
        // No host session wiring: the brief still lands somewhere usable.
        try {
          await navigator.clipboard.writeText(request.prompt);
          setLaunchNotice({ status: "copied", reason: "Mission brief copied — paste it into a session to run it." });
        } catch {
          setLaunchNotice({ status: "failed", reason: "Clipboard is unavailable — use Preview brief to copy it manually." });
        }
      }
    } catch (cause) {
      setLaunchNotice({ status: "failed", reason: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      launchInFlight.current = false;
      setLaunching(false);
    }
  };

  const errorCount = Object.keys(errors).length;

  return (
    <section className={`glass flex min-h-0 flex-col overflow-hidden rounded-[18px] ${className}`} aria-label="Playbooks">
      <header className="flex flex-none items-center gap-2.5 border-b border-white/[0.06] px-4 py-3">
        <BookOpen size={15} className="text-teal-300/80" />
        <div className="min-w-0">
          <h2 className="truncate text-[12.5px] font-medium tracking-tight text-white/85">Playbooks</h2>
          <p className="truncate text-[10.5px] text-white/30">Parameterized missions · validated · compiled for the VM agent</p>
        </div>
        <span className="ml-auto rounded-full border border-white/[0.08] bg-white/[0.02] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-wide text-white/30">
          {PLAYBOOK_COUNT} missions
        </span>
      </header>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col border-b border-white/[0.06] lg:border-b-0 lg:border-r">
          <div className="flex flex-none flex-col gap-2 px-3 pt-3">
            <label className="relative block">
              <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/25" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search playbooks…"
                aria-label="Search playbooks"
                className="h-8 w-full rounded-xl border border-white/10 bg-white/[0.03] pl-7 pr-2.5 text-[12px] text-white/85 placeholder:text-white/20 outline-none transition-colors focus:border-teal-300/40"
              />
            </label>
            <div className="flex flex-wrap gap-1">
              <FilterChip active={category === "all"} label="All" count={PLAYBOOK_COUNT} onClick={() => setCategory("all")} />
              {PLAYBOOK_CATEGORIES.map((entry) => (
                <FilterChip
                  key={entry.id}
                  active={category === entry.id}
                  label={entry.label}
                  count={listPlaybooks({ category: entry.id }).length}
                  onClick={() => setCategory(entry.id)}
                />
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {visible.length === 0 ? (
              <p className="px-2 py-3 text-[11.5px] leading-relaxed text-white/35">
                No playbook matches. Clear the search or pick another category.
              </p>
            ) : (
              visible.map((playbook) => {
                const Icon = CATEGORY_ICON[playbook.category];
                const active = playbook.id === selectedId;
                return (
                  <button
                    key={playbook.id}
                    type="button"
                    onClick={() => choose(playbook)}
                    aria-pressed={active}
                    className={`mb-1 flex w-full flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "border-teal-300/25 bg-teal-300/[0.05]"
                        : "border-transparent hover:border-white/[0.08] hover:bg-white/[0.02]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon size={12} className={`flex-none ${active ? "text-teal-300/80" : "text-white/30"}`} />
                      <span className={`min-w-0 flex-1 truncate text-[12px] ${active ? "text-white/90" : "text-white/70"}`}>{playbook.title}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5 pl-[20px] text-[9.5px] text-white/30">
                      <span className="inline-flex items-center gap-0.5">
                        <Clock size={9} /> {playbook.estimatedMinutes}m
                      </span>
                      <span aria-hidden>·</span>
                      <span>{categoryLabel(playbook.category)}</span>
                      <span className="ml-auto">
                        <AuthorityBadge authority={playbook.recommendedAuthority} dense />
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <div className="min-h-0 overflow-y-auto px-4 py-3.5">
          {selected ? (
            <>
              <header className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="text-[15px] font-medium tracking-tight text-white/90">{selected.title}</h3>
                  <p className="mt-0.5 max-w-[70ch] text-[11.5px] leading-relaxed text-white/40">{selected.description}</p>
                </div>
                <div className="flex flex-none flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.02] px-2 py-0.5 text-[9.5px] text-white/40">
                    <Clock size={9} /> {selected.estimatedMinutes} min
                  </span>
                  <AuthorityBadge authority={selected.recommendedAuthority} />
                </div>
              </header>
              <p className="mt-1 text-[10.5px] leading-snug text-white/30">
                {PLAYBOOK_AUTHORITY_META[selected.recommendedAuthority].description}
              </p>

              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {selected.fields.map((field) => (
                  <FieldEditor
                    key={field.key}
                    field={field}
                    value={values[field.key]}
                    error={attempted || touched[field.key] ? errors[field.key] : undefined}
                    onChange={(value) => setValue(field.key, value)}
                    onBlur={() => touch(field.key)}
                  />
                ))}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void launch()}
                  disabled={launching}
                  className="neo-btn h-8 gap-1.5 px-3 text-[11.5px] font-medium disabled:opacity-50"
                  data-on={preview ? "true" : undefined}
                >
                  <Play size={12} /> {launching ? "Starting session…" : "Launch playbook"}
                </button>
                <button type="button" onClick={reset} className="neo-btn h-8 gap-1.5 px-2.5 text-[11px]">
                  <RotateCcw size={11} /> Reset
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrompt((current) => !current)}
                  disabled={!preview}
                  className="neo-btn h-8 gap-1.5 px-2.5 text-[11px] disabled:opacity-35"
                >
                  <Terminal size={11} /> {showPrompt ? "Hide brief" : "Preview brief"}
                </button>
                {preview && (
                  <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-emerald-200/60">
                    <Check size={10} /> ready to compile
                  </span>
                )}
              </div>

              {attempted && errorCount > 0 && (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-red-300/25 bg-red-300/[0.05] px-3 py-2 text-[11.5px] text-red-200/80">
                  <CircleAlert size={13} className="mt-0.5 flex-none" />
                  Fix {errorCount} field{errorCount === 1 ? "" : "s"} above before launching.
                </div>
              )}
              {launchError && (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-amber-300/25 bg-amber-300/[0.05] px-3 py-2 text-[11.5px] text-amber-200/80">
                  <CircleAlert size={13} className="mt-0.5 flex-none" /> {launchError}
                </div>
              )}
              {launchNotice && (
                <div
                  role="status"
                  className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px] ${
                    launchNotice.status === "started"
                      ? "border-emerald-300/25 bg-emerald-300/[0.05] text-emerald-200/85"
                      : "border-amber-300/25 bg-amber-300/[0.05] text-amber-200/80"
                  }`}
                >
                  {launchNotice.status === "started" ? (
                    <><Check size={13} className="mt-0.5 flex-none" /> Session started — the playbook is running in the workspace.</>
                  ) : (
                    <><CircleAlert size={13} className="mt-0.5 flex-none" /> {launchNotice.reason}</>
                  )}
                </div>
              )}

              {showPrompt && preview && (
                <pre className="mt-3 max-h-[320px] overflow-auto whitespace-pre-wrap rounded-xl border border-white/[0.08] bg-black/30 p-3 font-mono text-[10.5px] leading-relaxed text-white/60">
                  {preview}
                </pre>
              )}
            </>
          ) : (
            <p className="text-[11.5px] text-white/35">No playbooks available.</p>
          )}
        </div>
      </div>

      <footer className="flex flex-none items-center gap-2 border-t border-white/[0.06] px-4 py-2 text-[10px] text-white/25">
        <ShieldCheck size={10} /> Authority is a recommendation: the VM enforces the real limits.
      </footer>
    </section>
  );
}

export default PlaybookLauncher;
