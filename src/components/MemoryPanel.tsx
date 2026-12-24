"use client";

import { Check, ChevronRight, Pin, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  MEMORY_BUCKETS,
  MEMORY_BUCKET_META,
  MemoryClient,
  extractMemoryCandidates,
  filterMemories,
  isActiveMemory,
  memoryCategoryCounts,
  sortMemories,
  type MemoryBucket,
  type MemoryCategoryFilter,
  type MemoryRecord,
} from "@/lib/memory";
import { freshSlateHandoff, turnsFromEntries, type AgentEntryLike } from "@/lib/contextEngine";
import { loadGraveyard } from "@/lib/focusWatchdog";
import { isSteeringTasteRule, rankTasteRules } from "@/lib/tasteLedger";
import { useCompassSnapshot } from "./TastePanel";

/** Broadcast after any memory mutation so every panel reloads from one source of truth. */
export const MEMORY_CHANGED_EVENT = "winkit-memory-changed";

let sharedClient: MemoryClient | null = null;
export const memoryClient = () => (sharedClient ??= new MemoryClient());

const announce = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
};

/** Shared memory list (Postgres when available, IndexedDB mirror otherwise). */
export function useMemories(opts: { includeSuperseded?: boolean } = {}) {
  const includeSuperseded = !!opts.includeSuperseded;
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [mode, setMode] = useState<MemoryClient["mode"]>("unknown");
  const reload = useCallback(async () => {
    const client = memoryClient();
    setMemories(sortMemories(await client.list({ includeSuperseded })));
    setMode(client.mode);
  }, [includeSuperseded]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      memoryClient()
        .list({ includeSuperseded })
        .then((list) => {
          if (!alive) return;
          setMemories(sortMemories(list));
          setMode(memoryClient().mode);
        })
        .catch(() => {});
    void load();
    const onChange = () => void load();
    window.addEventListener(MEMORY_CHANGED_EVENT, onChange);
    return () => {
      alive = false;
      window.removeEventListener(MEMORY_CHANGED_EVENT, onChange);
    };
  }, [includeSuperseded]);
  return { memories, mode, reload };
}

function relative(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const sec = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function IconBtn({ title, onClick, disabled, active, children }: { title: string; onClick: () => void; disabled?: boolean; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={"icon-btn h-6 w-6 shrink-0 disabled:opacity-30 " + (active ? "text-amber-200" : "")}
    >
      {children}
    </button>
  );
}

const PILLS: { id: MemoryCategoryFilter; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "Every active memory" },
  ...MEMORY_BUCKETS.map((b) => ({ id: b as MemoryCategoryFilter, label: MEMORY_BUCKET_META[b].label, hint: MEMORY_BUCKET_META[b].hint })),
];

/**
 * Calm, organized memory pane: category pills (All / Profile / Rules /
 * Project / Fixes), instant search, a quick add row, and one crisp line per
 * memory. Pinned memories are Always On; the rest are Auto-Retrieved when
 * relevant. Clicking a row opens a minimal editor. Superseded facts stay
 * visible as a quiet retired trace instead of vanishing.
 */
export function MemoryPanel({
  entries = [],
  running = false,
  sessionId = null,
  standalone = false,
}: {
  entries?: AgentEntryLike[];
  running?: boolean;
  sessionId?: string | null;
  /** Fill the inspector sheet instead of rendering as an inline card. */
  standalone?: boolean;
}) {
  const { memories, mode, reload } = useMemories({ includeSuperseded: true });
  const [query, setQuery] = useState("");
  const [bucket, setBucket] = useState<MemoryCategoryFilter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftBucket, setDraftBucket] = useState<MemoryBucket>("project_facts");
  const [newText, setNewText] = useState("");
  const [newBucket, setNewBucket] = useState<MemoryBucket>("project_facts");
  const [newPinned, setNewPinned] = useState(false);
  const [confirmForget, setConfirmForget] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [handoff, setHandoff] = useState("");
  const [lastScan, setLastScan] = useState<{ added: number; skipped: number; superseded: number } | null>(null);

  const active = useMemo(() => memories.filter(isActiveMemory), [memories]);
  const retired = useMemo(() => memories.filter((m) => !isActiveMemory(m)), [memories]);
  const counts = useMemo(() => memoryCategoryCounts(memories), [memories]);
  const visible = useMemo(() => filterMemories(memories, { bucket, query }), [bucket, memories, query]);
  const visibleRetired = useMemo(
    () => (showRetired ? filterMemories(retired, { bucket, query, includeSuperseded: true }) : []),
    [bucket, query, retired, showRetired],
  );
  const alwaysOn = active.filter((m) => m.pinned).length;
  const latestPrompt = [...entries].reverse().find((e) => e.kind === "user")?.text ?? "";
  const makeHandoff = async () => {
    const deadEnds = sessionId ? await loadGraveyard(sessionId) : [];
    const payload = {
      goal: latestPrompt,
      paths: turnsFromEntries(entries).flatMap((turn) => turn.filePath ? [turn.filePath] : []),
      tasteRules: [...new Set([...(compass?.rules ?? []).filter(isSteeringTasteRule).map((r) => r.text), ...rankTasteRules(active).map((m) => m.text)])],
      graveyard: deadEnds.map((e) => `${e.approach}: ${e.reason ?? e.whyKilled ?? "drift"}; ${e.alternative ?? "try a different approach"}`),
    };
    try {
      const response = await fetch("/api/taste/handoff", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, ...(sessionId && mode === "postgres" ? { sessionId } : {}) }) });
      if (!response.ok) throw new Error("Handoff could not include the saved graveyard.");
      const result = await response.json() as { handoff: string };
      setHandoff(result.handoff);
    } catch {
      setHandoff(freshSlateHandoff(payload));
      setNotice("Offline handoff: saved graveyard unavailable.");
    }
  };


  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError("");
      try {
        await fn();
        announce();
        await reload();
      } catch (e) {
        setError(e instanceof Error ? e.message : "memory action failed");
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  const scan = useCallback(async () => {
    if (!entries.length) return;
    const candidates = extractMemoryCandidates(turnsFromEntries(entries.slice(-160)), { sessionId });
    if (!candidates.length) {
      setLastScan({ added: 0, skipped: 0, superseded: 0 });
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await memoryClient().saveMany(candidates, active);
      setLastScan({ added: result.saved.length, skipped: result.skipped, superseded: result.superseded });
      if (result.saved.length) announce();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "memory scan failed");
    } finally {
      setBusy(false);
    }
  }, [active, entries, reload, sessionId]);

  // Auto-extract when a run finishes (deduped/superseded inside saveMany).
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) void scan();
    wasRunning.current = !!running;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const pickBucket = (next: MemoryCategoryFilter) => {
    setBucket(next);
    if (next !== "all") setNewBucket(next);
  };

  const toggleExpand = (m: MemoryRecord) => {
    if (expanded === m.id) {
      setExpanded(null);
      return;
    }
    setExpanded(m.id);
    setDraft(m.text);
    setDraftBucket(m.bucket);
    setConfirmForget(null);
  };

  const saveEdit = (m: MemoryRecord) => {
    void run(async () => {
      await memoryClient().update(m.id, { text: draft, bucket: draftBucket });
      setExpanded(null);
      setNotice("");
    });
  };

  const addMemory = () => {
    const text = newText.trim();
    if (!text) return;
    void run(async () => {
      const result = await memoryClient().saveDetailed({ bucket: newBucket, text, source: "manual", pinned: newPinned });
      if (result.action === "blocked") {
        setNotice("Kept your existing memory — this conflicts with a pinned or hand-written fact. Edit that row to change it.");
        return;
      }
      setNewText("");
      setNewPinned(false);
      setNotice(
        result.action === "duplicate"
          ? "Already remembered — reinforced the existing memory."
          : result.action === "supersede"
            ? "Updated — the older version was retired below."
            : "",
      );
    });
  };

  const { snapshot: compass } = useCompassSnapshot();
  const steeringTaste = (compass?.rules ?? []).filter(isSteeringTasteRule).length;
  const latestAlert = (compass?.alerts ?? []).slice().sort((a, b) => b.at.localeCompare(a.at))[0];
  const modeLabel = mode === "postgres" ? "Postgres" : mode === "indexeddb" ? "on-device" : "local";
  const emptyLabel = query.trim()
    ? `No memories match “${query.trim()}”.`
    : bucket === "all"
      ? "Nothing remembered yet. Facts and rules are extracted when a run ends, or add one above."
      : `No ${MEMORY_BUCKET_META[bucket].label} memories yet.`;

  const row = (m: MemoryRecord, isRetired: boolean) => {
    const open = expanded === m.id;
    return (
      <div key={m.id} className={isRetired ? "opacity-55" : ""}>
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={`${m.pinned ? "Always On" : "Auto-Retrieved"} memory: ${m.text}`}
          className="group flex cursor-pointer items-center gap-2 px-1.5 py-1.5 transition-colors hover:bg-white/[0.025]"
          onClick={() => toggleExpand(m)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleExpand(m);
            }
          }}
        >
          <button
            type="button"
            title={m.pinned ? "Always On — click to make Auto-Retrieved" : "Auto-Retrieved — click to pin Always On"}
            aria-label={m.pinned ? "Unpin memory" : "Pin memory Always On"}
            disabled={busy || isRetired}
            onClick={(e) => {
              e.stopPropagation();
              void run(async () => {
                await memoryClient().pin(m.id, !m.pinned);
              });
            }}
            className={
              "flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition disabled:opacity-30 " +
              (m.pinned ? "text-amber-200" : "text-white/20 hover:text-white/55")
            }
          >
            <Pin size={11} fill={m.pinned ? "currentColor" : "none"} />
          </button>
          <span className={"min-w-0 flex-1 truncate text-[12px] leading-snug " + (isRetired ? "text-white/40 line-through decoration-white/20" : "text-white/75")} title={m.text}>
            {m.text}
          </span>
          {bucket === "all" && (
            <span className="hidden shrink-0 text-[9.5px] font-medium uppercase tracking-[0.08em] sm:inline" style={{ color: `rgb(${MEMORY_BUCKET_META[m.bucket].color} / 0.75)` }}>
              {MEMORY_BUCKET_META[m.bucket].label}
            </span>
          )}
          <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-white/25">{relative(m.updatedAt)}</span>
          <ChevronRight size={12} className={"shrink-0 text-white/25 transition-transform " + (open ? "rotate-90" : "")} />
        </div>

        {open && (
          <div className="rise space-y-2 px-1.5 pb-2.5 pl-9 pr-2">
            {isRetired ? (
              <p className="text-[11px] leading-relaxed text-white/45">
                Superseded {m.supersededAt ? relative(m.supersededAt) : ""} by a newer fact on the same topic. It no longer reaches the agent.
              </p>
            ) : (
              <>
                <textarea
                  className="field min-h-14 w-full text-[12px] leading-relaxed"
                  aria-label="Edit memory"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    className="field !h-7 min-w-0 flex-1 text-[11px]"
                    aria-label="Memory category"
                    value={draftBucket}
                    onChange={(e) => setDraftBucket(e.target.value as MemoryBucket)}
                  >
                    {MEMORY_BUCKETS.map((b) => (
                      <option key={b} value={b}>
                        {MEMORY_BUCKET_META[b].label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="neo-btn h-7 gap-1.5 rounded-lg px-2.5 text-[11px]"
                    data-on={m.pinned}
                    title={m.pinned ? "Injected into every run" : "Injected only when relevant"}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await memoryClient().pin(m.id, !m.pinned);
                      })
                    }
                  >
                    <Pin size={11} fill={m.pinned ? "currentColor" : "none"} />
                    {m.pinned ? "Always On" : "Auto-Retrieved"}
                  </button>
                  <button type="button" className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" disabled={busy || !draft.trim()} onClick={() => saveEdit(m)}>
                    Save
                  </button>
                  <IconBtn title="Close editor" onClick={() => setExpanded(null)}>
                    <X size={12} />
                  </IconBtn>
                </div>
              </>
            )}
            <div className="flex items-center gap-2 font-mono text-[9.5px] text-white/30">
              <span>{m.source.startsWith("auto") ? "auto-extracted" : m.source}</span>
              {m.hits > 0 && <span>· {m.hits} hits</span>}
              {m.paths[0] && (
                <span className="min-w-0 truncate" title={m.paths.join(", ")}>
                  · {m.paths[0]}
                </span>
              )}
              <span className="flex-1" />
              {confirmForget === m.id ? (
                <>
                  <span className="text-white/45">Forget this?</span>
                  <IconBtn
                    title="Confirm forget"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await memoryClient().forget(m.id);
                        setConfirmForget(null);
                        setExpanded(null);
                      })
                    }
                  >
                    <Check size={12} />
                  </IconBtn>
                  <IconBtn title="Keep memory" onClick={() => setConfirmForget(null)}>
                    <X size={12} />
                  </IconBtn>
                </>
              ) : (
                <IconBtn title="Forget memory" disabled={busy} onClick={() => setConfirmForget(m.id)}>
                  <Trash2 size={12} />
                </IconBtn>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={standalone ? "flex min-h-0 flex-1 flex-col px-3 pb-3 pt-2" : "mb-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5"}>
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-white/70">
          <i className="dot" style={{ color: "rgb(167 139 250 / 0.8)" }} />
          Memory
        </span>
        <span className="flex items-center gap-2">
          <span className="font-mono text-[10px] tabular-nums text-white/35">
            {active.length} saved{alwaysOn ? ` · ${alwaysOn} always on` : ""} · {modeLabel}
          </span>
          {(steeringTaste > 0 || (latestAlert && latestAlert.verdict !== "CONTINUE")) && (
            <span
              className="rounded-full border border-violet-300/20 bg-violet-300/[0.06] px-1.5 py-px text-[9.5px] text-violet-200/80"
              title="Implicit taste rules steering sessions; see the Taste tab for rules, watchdog alerts and graveyard"
            >
              taste {steeringTaste}
              {latestAlert && latestAlert.verdict !== "CONTINUE" ? ` · watchdog ${latestAlert.verdict.replace(/_/g, " ")}` : ""}
            </span>
          )}
          <IconBtn
            title={running ? "Scanning after this run" : "Scan this session for facts and rules"}
            disabled={busy || !entries.length}
            onClick={() => void scan()}
          >
            <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
          </IconBtn>
        </span>
      </div>

      <div className="mb-2 text-[11px] text-white/50">
        <button type="button" onClick={() => void makeHandoff()} disabled={!latestPrompt} className="rounded border border-white/10 px-2 py-1 disabled:opacity-30">Create fresh-slate handoff</button>
        {handoff && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-white/5 p-2 text-white/70">{handoff}</pre>}
      </div>
      <div className="relative">
        <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/30" />
        <input
          className="field !h-8 w-full pl-7 text-[12px]"
          placeholder="Search memories…"
          aria-label="Search memories"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Memory category filter">
        {PILLS.map((pill) => (
          <button
            key={pill.id}
            type="button"
            className="seg !h-6 gap-1 !px-2 text-[10.5px]"
            data-on={bucket === pill.id}
            title={pill.hint}
            aria-pressed={bucket === pill.id}
            onClick={() => pickBucket(pill.id)}
          >
            {pill.id !== "all" && (
              <i className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: `rgb(${MEMORY_BUCKET_META[pill.id].color})` }} />
            )}
            {pill.label}
            <span className="font-mono text-[9.5px] tabular-nums opacity-60">{counts[pill.id]}</span>
          </button>
        ))}
      </div>

      <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-white/[0.05] bg-white/[0.015] px-1.5 py-1">
        <Plus size={12} className="shrink-0 text-white/35" />
        <input
          className="min-w-0 flex-1 bg-transparent text-[12px] text-white/85 outline-none placeholder:text-white/30"
          placeholder="Add memory…"
          aria-label="New memory"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addMemory()}
        />
        <select
          className="field !h-6 w-[5.5rem] shrink-0 text-[10.5px]"
          aria-label="New memory category"
          value={newBucket}
          onChange={(e) => setNewBucket(e.target.value as MemoryBucket)}
        >
          {MEMORY_BUCKETS.map((b) => (
            <option key={b} value={b}>
              {MEMORY_BUCKET_META[b].label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={"flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition " + (newPinned ? "text-amber-200" : "text-white/25 hover:text-white/60")}
          title={newPinned ? "Always On — injected into every run" : "Auto-Retrieved — pin to make Always On"}
          aria-label={newPinned ? "New memory is Always On" : "Pin new memory Always On"}
          aria-pressed={newPinned}
          onClick={() => setNewPinned((v) => !v)}
        >
          <Pin size={11} fill={newPinned ? "currentColor" : "none"} />
        </button>
        <button type="button" className="neo-btn h-6 shrink-0 rounded-md px-2 text-[11px]" disabled={busy || !newText.trim()} onClick={addMemory}>
          Add
        </button>
      </div>

      <div className={`scroll mt-1 min-h-0 divide-y divide-white/[0.04] overflow-y-auto ${standalone ? "flex-1" : "max-h-64"}`}>
        {visible.length === 0 && visibleRetired.length === 0 && (
          <div className="px-1.5 py-3 text-[11px] leading-relaxed text-white/35">{emptyLabel}</div>
        )}
        {visible.map((m) => row(m, false))}
        {visibleRetired.length > 0 && (
          <>
            <div className="px-1.5 pb-0.5 pt-2 text-[9.5px] font-medium uppercase tracking-[0.12em] text-white/25">Superseded</div>
            {visibleRetired.map((m) => row(m, true))}
          </>
        )}
      </div>

      {(retired.length > 0 || lastScan || notice || error) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[9.5px]">
          {error ? (
            <span className="text-red-300/70">{error}</span>
          ) : notice ? (
            <span className="text-white/45">{notice}</span>
          ) : (
            lastScan && (
              <span className="text-white/30">
                {lastScan.added ? `${lastScan.added} new` : "no new"} memories
                {lastScan.superseded ? ` · ${lastScan.superseded} superseded` : ""}
                {lastScan.skipped ? ` · ${lastScan.skipped} duplicate${lastScan.skipped === 1 ? "" : "s"} skipped` : ""}
              </span>
            )
          )}
          <span className="flex-1" />
          {retired.length > 0 && (
            <button type="button" className="text-white/30 transition-colors hover:text-white/60" aria-expanded={showRetired} onClick={() => setShowRetired((v) => !v)}>
              {retired.length} superseded {showRetired ? "· hide" : "· show"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
