"use client";

import {
  Activity,
  Brain,
  Check,
  CircleDot,
  EyeOff,
  FileText,
  FolderGit2,
  FolderOpen,
  Gauge,
  GitBranch,
  GitCompare,
  Globe,
  Hash,
  Link2,
  ListChecks,
  Lock,
  Monitor,
  Network,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  ScrollText,
  Search,
  Terminal,
  Trash2,
  Triangle,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  compactContexts,
  fetchContexts,
  fetchContextState,
  setContextState,
  useComputeRoute,
  type ContextState,
  type ContextStateEntry,
  type ContextStateResponse,
  type ContextStats,
  type DaemonState,
  type Link,
} from "@/lib/daemon";
import { getSettings, useSettings } from "@/lib/settings";
import { cachedGoalContext } from "@/lib/goals";
import { BRAIN_CONTEXT_BUDGET_CAP, compileBrainContext, getSendSnapshots, SEND_SNAPSHOT_EVENT, useRuntimePlan, type CtxItem, type TurnBadge } from "@/lib/agent";
import { diffContextReceipts, receiptBadge } from "../../shared/context-receipt.mjs";
import { useAccount } from "@/lib/authClient";
import { autonomyReadout, computeReadout, modelReadout, servicesReadout } from "@/lib/readout";
import { providerOf } from "@/lib/settings";
import { effectiveVmPersistence, vmPersistenceLabel } from "@/lib/vmPersistence";
import { TopographicField } from "./TopographicField";
import {
  CONTEXT_PROFILES,
  contextBuckets,
  contextProfile,
  IDENTITY_DOC_NAMES,
  loadIdentityDocs,
  saveIdentityDoc,
  effectiveContextControls,
  loadContextControls,
  mergeContextControls,
  saveContextControls,
  verifyContextIdentity,
  type AgentEntryLike,
  type CompiledContext,
  type ContextBucket,
  type ContextBucketId,
  type ContextControls,
} from "@/lib/contextEngine";
import { plugMeters } from "@/lib/formlessStatus";
import { tasteClient, type TasteRule } from "@/lib/tasteLedger";
import type { GraveyardEntry } from "@/lib/focusWatchdog";
import { MEMORY_BUCKETS, MEMORY_BUCKET_META, type MemoryBucket, type MemoryRecord } from "@/lib/memory";
import {
  CONNECTOR_GROUPS,
  connectorReady,
  customMcp,
  MCP_CATALOG,
  TOOL_GROUPS,
} from "@/lib/catalog";
import { updateSettings, type Settings } from "@/lib/settings";
import type { SettingsTab } from "./TopBar";
import { BUILTIN_CONNECTORS, STATUS_LABEL, connectorAdded, connectorStatus, monogramOf, type ConnectorStatus } from "@/lib/connectors";
import { migrateLegacyConnectorSecrets, refreshConnectors, useConnectorHost } from "@/lib/connectorsClient";
import { CatalogBrowser } from "./CatalogBrowser";
import { ContextBudgetControl } from "./ContextBudgetControl";
import { MEMORY_CHANGED_EVENT, memoryClient, useMemories } from "./MemoryPanel";
import { Chip, Group, Panel, TINT, type ChipState } from "./ui";

const I = 12;
const ICONS: Record<string, ReactNode> = {
  "tool:computer": <Monitor size={I} />,
  "tool:browser": <Globe size={I} />,
  "tool:bash": <Terminal size={I} />,
  "tool:files": <FileText size={I} />,
  "tool:search": <Search size={I} />,
  "tool:web": <Link2 size={I} />,
  "tool:agent": <Network size={I} />,
  "tool:plan": <ListChecks size={I} />,
  "conn:workspace": <FolderOpen size={I} />,
  "conn:github": <GitBranch size={I} />,
  "conn:browser-use": <Globe size={I} />,
  "conn:slack": <Hash size={I} />,
  "conn:linear": <CircleDot size={I} />,
  "conn:notion": <FileText size={I} />,
  "conn:vercel": <Triangle size={I} />,
  "mcp:computer": <Monitor size={I} />,
  "mcp:browser-use": <Globe size={I} />,
  "mcp:browser-local": <Globe size={I} />,
};

type Shared = {
  s: Settings;
  used: Set<string>;
  live: Set<string>;
  open: (t: SettingsTab) => void;
};

const body = "scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1";


const PLANE_COLORS: Record<string, string> = { system: "rgb(148 163 184)", ltm: "rgb(167 139 250)", stm: "rgb(94 234 212)", history: "rgb(147 197 253)", visual: "rgb(253 224 71)" };

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));

const BUCKET_ICONS: Record<ContextBucketId, ReactNode> = {
  pinnedFiles: <FolderGit2 size={I} />,
  rules: <ListChecks size={I} />,
  goals: <ListChecks size={I} />,
  memories: <Brain size={I} />,
  workspaceDiff: <GitCompare size={I} />,
  sessionSummary: <ScrollText size={I} />,
  activeWindow: <Activity size={I} />,
};

/** One quiet bubble: icon, concise label, compact count/token badge. */
function ContextBubble({
  icon,
  label,
  detail,
  badge,
  color,
  live,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  detail: string;
  badge: string;
  color: string;
  live?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className="group flex min-w-0 items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-2 py-[7px] text-left transition hover:border-white/[0.13] hover:bg-white/[0.045]"
    >
      <span className="relative flex h-6 w-6 flex-none items-center justify-center rounded-lg" style={{ color: `rgb(${color})`, background: `rgb(${color} / 0.08)` }}>
        {icon}
        {live && <i className="dot dot-live absolute -right-0.5 -top-0.5" style={{ color: `rgb(${color})` }} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] text-white/70 transition group-hover:text-white/90">{label}</span>
        <span className="block truncate font-mono text-[9px] tabular-nums text-white/30">{detail}</span>
      </span>
      <span className="flex-none rounded-full border border-white/[0.06] bg-white/[0.03] px-1.5 py-px font-mono text-[9px] tabular-nums text-white/40">{badge}</span>
    </button>
  );
}

function IconAction({ title, onClick, disabled, active, children }: { title: string; onClick: () => void; disabled?: boolean; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={"flex h-5 w-5 items-center justify-center rounded-md transition hover:bg-white/[0.06] disabled:opacity-30 " + (active ? "text-amber-200" : "text-white/35 hover:text-white/70")}
    >
      {children}
    </button>
  );
}

/** Sleek sheet shared by every bubble; closes on Escape or a backdrop click. */
function ContextSheet({
  title,
  hint,
  color,
  icon,
  onClose,
  children,
}: {
  title: string;
  hint: string;
  color: string;
  icon: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/55 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="glass rise flex max-h-[min(82vh,680px)] w-full max-w-[540px] flex-col overflow-hidden rounded-t-[22px] !bg-[#0a0d13]/95 sm:rounded-[22px]">
        <header className="flex flex-none items-start gap-2.5 px-4 pb-2 pt-3.5">
          <span className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-lg" style={{ color: `rgb(${color})`, background: `rgb(${color} / 0.09)` }}>
            {icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-white/85">{title}</span>
            <span className="block text-[10.5px] leading-snug text-white/35">{hint}</span>
          </span>
          <button type="button" onClick={onClose} className="icon-btn h-6 w-6 flex-none" aria-label="Close">
            <X size={12} />
          </button>
        </header>
        <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3">{children}</div>
      </div>
    </div>
  );
}

/** Live 5-plane daemon budget with manual compaction (docs/notes/04). */
function useDaemonContexts() {
  const [stats, setStats] = useState<ContextStats | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchContexts(getSettings())
        .then((c) => {
          if (!alive) return;
          setStats(c);
          setOffline(false);
        })
        .catch(() => alive && setOffline(true));
    void load();
    const t = setInterval(() => void load(), 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const compact = async () => {
    setBusy(true);
    try {
      setStats(await compactContexts(getSettings()));
    } catch {
      setOffline(true);
    } finally {
      setBusy(false);
    }
  };

  return { stats, offline, busy, compact };
}

function DaemonSheet({ stats, offline, busy, compact, onClose }: { stats: ContextStats | null; offline: boolean; busy: boolean; compact: () => Promise<void>; onClose: () => void }) {
  return (
    <ContextSheet title="Daemon Planes" hint="Five-plane context budget held by the running daemon" color="148 163 184" icon={<Gauge size={I} />} onClose={onClose}>
      {!stats ? (
        <div className="px-1 py-3 text-[11px] text-white/30">{offline ? "Daemon offline." : "Reading context planes…"}</div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1 font-mono text-[10px] tabular-nums text-white/45">
            <span>
              {stats.total.toLocaleString()} / {stats.budget.toLocaleString()}
            </span>
            <span>{stats.usedPct}%</span>
          </div>
          <div className="flex h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
            {stats.planes.map((p) => (
              <div key={p.id} style={{ width: `${Math.min(100, (p.tokens / Math.max(1, stats.budget)) * 100)}%`, background: PLANE_COLORS[p.id] }} title={`${p.label}: ${p.tokens}`} />
            ))}
          </div>
          {stats.planes.map((p) => (
            <div key={p.id} className="flex items-center justify-between rounded-lg px-1 py-1 text-[10.5px] text-white/50">
              <span className="flex items-center gap-1.5 truncate">
                <i className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: PLANE_COLORS[p.id] }} />
                {p.label}
              </span>
              <span className="font-mono tabular-nums text-white/35">
                {p.tokens.toLocaleString()} / {p.budget.toLocaleString()}
              </span>
            </div>
          ))}
          <div className="flex items-center justify-between pt-1 text-[9.5px] text-white/30">
            <span>
              {stats.masked} masked · {stats.images.archived} frames archived
              {stats.lastCompaction ? ` · ${new Date(stats.lastCompaction.at).toLocaleTimeString()}` : ""}
            </span>
            <button type="button" className="text-amber-100/70 transition hover:text-white disabled:opacity-40" disabled={busy} onClick={() => void compact()}>
              Compact
            </button>
          </div>
        </div>
      )}
    </ContextSheet>
  );
}

/* ── context state: pin / prune / auto per workspace context (shared/contexts.mjs) ── */

const CONTEXT_KIND_META: Record<string, { label: string; color: string; icon: ReactNode }> = {
  memory: { label: "Memory", color: "167 139 250", icon: <Brain size={I} /> },
  context: { label: "Context files", color: "94 234 212", icon: <FileText size={I} /> },
  file: { label: "Files", color: "125 180 255", icon: <FolderOpen size={I} /> },
  repo: { label: "Repository", color: "251 191 36", icon: <GitBranch size={I} /> },
};
const CONTEXT_KIND_ORDER = ["memory", "context", "file", "repo"];

const CONTEXT_STATE_OPTIONS: { state: ContextState; label: string; title: string; icon: ReactNode; on: string }[] = [
  { state: "auto", label: "auto", title: "Auto: included as a one-liner in the prompt", icon: <CircleDot size={9} />, on: "bg-white/[0.08] text-white/75" },
  { state: "pinned", label: "pin", title: "Pinned: always inlined in the prompt (capped)", icon: <Pin size={9} />, on: "bg-amber-300/[0.14] text-amber-200" },
  { state: "pruned", label: "prune", title: "Pruned: omitted from the prompt, still readable on request", icon: <EyeOff size={9} />, on: "bg-red-300/[0.1] text-red-200/75" },
];

/** Workspace context state; fetched only while its sheet is open, so the panel stays quiet. */
function useContextState(s: Settings, active: boolean) {
  const [data, setData] = useState<ContextStateResponse | null>(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    fetchContextState(s)
      .then((next) => {
        if (!alive) return;
        setData(next);
        setError("");
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [s, active, reloadKey]);

  return { data, setData, error, setError, reload: () => setReloadKey((k) => k + 1) };
}

/** Pin / prune sheet: one tap per context, optimistic, no second browser. */
function ContextStateSheet({
  s,
  data,
  error,
  setData,
  setError,
  reload,
  onClose,
}: {
  s: Settings;
  data: ContextStateResponse | null;
  error: string;
  setData: (next: ContextStateResponse) => void;
  setError: (next: string) => void;
  reload: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const pinned = data?.contexts.filter((c) => c.state === "pinned").length ?? 0;
  const pruned = data?.contexts.filter((c) => c.state === "pruned").length ?? 0;
  const groups = useMemo(() => {
    const map = new Map<string, ContextStateEntry[]>();
    for (const entry of data?.contexts ?? []) {
      const kind = CONTEXT_KIND_ORDER.includes(entry.kind) ? entry.kind : "file";
      map.set(kind, [...(map.get(kind) ?? []), entry]);
    }
    return CONTEXT_KIND_ORDER.filter((kind) => map.has(kind)).map((kind) => ({ kind, entries: map.get(kind) as ContextStateEntry[] }));
  }, [data]);

  const change = async (entry: ContextStateEntry, next: ContextState) => {
    if (!data || busy || entry.state === next) return;
    const prev = data;
    setBusy(entry.id);
    setError("");
    setData({ ...data, contexts: data.contexts.map((c) => (c.id === entry.id ? { ...c, state: next } : c)) });
    try {
      setData(await setContextState(s, entry.id, next));
    } catch (e) {
      setData(prev);
      setError(e instanceof Error ? e.message : "context state update failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <ContextSheet title="Context State" hint="Pin, prune or reset each workspace context" color="251 191 36" icon={<Pin size={I} />} onClose={onClose}>
      <div className="mb-2 flex items-center justify-between px-1 font-mono text-[9.5px] tabular-nums text-white/30">
        <span>
          {data
            ? `${data.contexts.length} contexts · ${pinned} pinned · ${pruned} pruned · budget ${fmtTokens(data.maxContextTokens)}`
            : error
              ? "unavailable"
              : "reading…"}
        </span>
        <button type="button" onClick={reload} className="rounded px-1 py-0.5 transition hover:bg-white/[0.06] hover:text-white/60">
          Refresh
        </button>
      </div>
      {error && (
        <div className="mb-1 flex items-center gap-2 rounded-lg border border-red-300/20 bg-red-400/[0.05] px-2 py-1 font-mono text-[10px] text-red-200/80">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button type="button" onClick={reload} className="flex-none rounded px-1 text-white/60 hover:bg-white/[0.06] hover:text-white">
            Retry
          </button>
        </div>
      )}
      {!data && !error && <div className="px-1 py-3 text-[11px] text-white/30">Reading workspace contexts…</div>}
      {data && !data.contexts.length && <div className="px-1 py-3 text-[11px] text-white/30">No workspace contexts yet. Files, repos and memories appear here as the workspace grows.</div>}
      {groups.map(({ kind, entries }) => {
        const meta = CONTEXT_KIND_META[kind] ?? CONTEXT_KIND_META.file;
        return (
          <div key={kind} className="mb-1">
            <div className="mb-1 mt-1.5 flex items-center gap-1.5 px-1 font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">
              <span style={{ color: `rgb(${meta.color})` }}>{meta.icon}</span>
              {meta.label} · {entries.length}
            </div>
            <div className="space-y-1">
              {entries.map((entry) => (
                <div key={entry.id} className="flex items-center gap-2 rounded-xl border border-white/[0.05] bg-white/[0.015] px-2 py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] text-white/70" title={entry.name}>
                      {entry.name}
                    </span>
                    <span className="block truncate font-mono text-[9px] text-white/25" title={entry.id}>
                      {entry.id}
                    </span>
                  </span>
                  <div role="group" aria-label={`${entry.name} state`} className="flex flex-none items-center gap-0.5 rounded-full border border-white/[0.07] bg-black/20 p-0.5">
                    {CONTEXT_STATE_OPTIONS.map((option) => {
                      const on = entry.state === option.state;
                      return (
                        <button
                          key={option.state}
                          type="button"
                          title={option.title}
                          aria-label={`${option.label} ${entry.name}`}
                          aria-pressed={on}
                          disabled={!!busy}
                          onClick={() => void change(entry, option.state)}
                          className={`flex h-5 items-center gap-0.5 rounded-full px-1.5 font-mono text-[9px] transition disabled:opacity-30 ${on ? option.on : "text-white/30 hover:bg-white/[0.05] hover:text-white/60"}`}
                        >
                          {option.icon}
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      <div className="mt-2 px-1 text-[9.5px] leading-relaxed text-white/25">
        Pinned contexts are always inlined (max 2k tokens each, 8k total). Pruned ones are left out of the prompt but can still be read on request. One tap applies immediately.
      </div>
    </ContextSheet>
  );
}


/**
 * Wall-clock recency is read after hydration: the prerender uses 0 so the
 * static page stays deterministic, then the real clock re-scores memories.
 */
function useCompiledPromptContext(input: { ctx: CtxItem[]; entries: AgentEntryLike[]; memories: MemoryRecord[]; budget: number; tasteRules?: TasteRule[]; graveyard?: GraveyardEntry[]; controls?: ContextControls; topK?: number }): CompiledContext {
  const [now, setNow] = useState(0);
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) setNow(Date.now());
    });
    return () => {
      alive = false;
    };
  }, []);
  const { ctx, entries, memories, budget, tasteRules, graveyard, controls, topK } = input;
  // One shared compiler: preview and send run the identical compileBrainContext.
  return useMemo(() => compileBrainContext({
    prompt: [...entries].reverse().find((e) => e.kind === "user")?.text ?? "",
    entries: entries as never, ctx, memories, tasteRules, graveyard, budget, now, controls, topK,
  }).compiled, [ctx, entries, memories, budget, now, tasteRules, graveyard, controls, topK]);
}

/**
 * The exact items inside one bubble. Memory-backed items (rules and retrieved
 * memories) can be pinned, edited or forgotten here; the memory store is the
 * same one the next run loads, so every change is live immediately.
 */
function BucketSheet({
  bucket,
  memories,
  dedupedFiles,
  sessionContext,
  control,
  onControl,
  onClose,
}: {
  bucket: ContextBucket;
  memories: MemoryRecord[];
  dedupedFiles: string[];
  sessionContext?: DaemonState["context"];
  control?: { enabled?: boolean; weight?: number; pinned?: boolean };
  onControl?: (patch: { enabled?: boolean; weight?: number; pinned?: boolean }) => void;
  onClose: () => void;
}) {
  const memoryById = useMemo(() => new Map(memories.map((m) => [m.id, m])), [memories]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftBucket, setDraftBucket] = useState<MemoryBucket>("project_facts");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      if (typeof window !== "undefined") window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
    } catch (e) {
      setError(e instanceof Error ? e.message : "memory action failed");
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (m: MemoryRecord) => {
    setEditing(m.id);
    setDraft(m.text);
    setDraftBucket(m.bucket);
  };
  const saveEdit = () => {
    if (!editing) return;
    void act(async () => {
      await memoryClient().update(editing, { text: draft, bucket: draftBucket });
      setEditing(null);
    });
  };
  const memoryBacked = bucket.items.some((i) => i.ref && memoryById.has(i.ref));

  return (
    <ContextSheet title={bucket.label} hint={bucket.hint} color={bucket.color} icon={BUCKET_ICONS[bucket.id]} onClose={onClose}>
      {onControl && (
        <div className="mb-2 flex items-center gap-1.5 px-1 font-mono text-[9.5px] text-white/40">
          <button type="button" aria-pressed={control?.enabled !== false} onClick={() => onControl({ enabled: control?.enabled === false ? true : false })}
            className="rounded-full border border-white/[0.08] px-2 py-0.5 hover:text-white/80">{control?.enabled === false ? "Excluded — include" : "Included — exclude"}</button>
          <button type="button" aria-pressed={!!control?.pinned} onClick={() => onControl({ pinned: !control?.pinned })}
            className={`rounded-full border px-2 py-0.5 hover:text-white/80 ${control?.pinned ? "border-amber-300/30 text-amber-100" : "border-white/[0.08]"}`}>Pin first</button>
          <label className="ml-auto flex items-center gap-1">weight
            <input type="range" min={0.1} max={4} step={0.1} value={control?.weight ?? 1} aria-label={`${bucket.label} weight`}
              onChange={(e) => onControl({ weight: Number(e.target.value) })} className="w-20 accent-amber-300" />
            <span className="tabular-nums">{(control?.weight ?? 1).toFixed(1)}×</span>
          </label>
        </div>
      )}
      <div className="mb-2 flex items-center justify-between px-1 font-mono text-[9.5px] tabular-nums text-white/30">
        <span>
          {bucket.count} item{bucket.count === 1 ? "" : "s"}
        </span>
        <span>{fmtTokens(bucket.tokens)} tok</span>
      </div>
      {bucket.count === 0 && <div className="px-1 py-3 text-[11px] text-white/30">Nothing in this bucket yet.</div>}
      <div className="space-y-1">
        {bucket.items.map((item) => {
          const memory = item.ref ? memoryById.get(item.ref) : undefined;
          return (
            <div key={item.id} className="rounded-xl border border-white/[0.05] bg-white/[0.015] px-2 py-1.5">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[11px] text-white/70" title={item.label}>
                  {item.label}
                </span>
                {item.pinned && <Lock size={9} className="shrink-0 text-white/25" aria-label="protected" />}
                <span className="shrink-0 font-mono text-[9px] tabular-nums text-white/30">{fmtTokens(item.tokens)} tok</span>
                {memory && (
                  <span className="flex shrink-0 items-center gap-0.5">
                    <IconAction title={memory.pinned ? "Unpin" : "Pin"} disabled={busy} active={memory.pinned} onClick={() => void act(() => memoryClient().pin(memory.id, !memory.pinned))}>
                      {memory.pinned ? <PinOff size={10} /> : <Pin size={10} />}
                    </IconAction>
                    <IconAction title="Edit" disabled={busy} onClick={() => startEdit(memory)}>
                      <Pencil size={10} />
                    </IconAction>
                    {confirm === memory.id ? (
                      <>
                        <IconAction
                          title="Confirm remove"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await memoryClient().forget(memory.id);
                              setConfirm(null);
                            })
                          }
                        >
                          <Check size={10} />
                        </IconAction>
                        <IconAction title="Keep" onClick={() => setConfirm(null)}>
                          <X size={10} />
                        </IconAction>
                      </>
                    ) : (
                      <IconAction title="Remove" disabled={busy} onClick={() => setConfirm(memory.id)}>
                        <Trash2 size={10} />
                      </IconAction>
                    )}
                  </span>
                )}
              </div>
              {memory && editing === memory.id ? (
                <div className="mt-1 space-y-1">
                  <textarea className="field min-h-14 w-full text-[11px]" aria-label="Edit memory" value={draft} onChange={(e) => setDraft(e.target.value)} />
                  <div className="flex items-center gap-1">
                    <select className="field !h-6 min-w-0 flex-1 text-[10.5px]" aria-label="Memory bucket" value={draftBucket} onChange={(e) => setDraftBucket(e.target.value as MemoryBucket)}>
                      {MEMORY_BUCKETS.map((b) => (
                        <option key={b} value={b}>
                          {MEMORY_BUCKET_META[b].label}
                        </option>
                      ))}
                    </select>
                    <IconAction title="Save" disabled={busy || !draft.trim()} onClick={saveEdit}>
                      <Check size={10} />
                    </IconAction>
                    <IconAction title="Cancel" onClick={() => setEditing(null)}>
                      <X size={10} />
                    </IconAction>
                  </div>
                </div>
              ) : (
                <div className="scroll mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-white/40">{item.text}</div>
              )}
            </div>
          );
        })}
      </div>
      {bucket.id === "workspaceDiff" && dedupedFiles.length > 0 && (
        <div className="mt-2 rounded-xl border border-white/[0.04] px-2 py-1.5">
          <div className="text-[9px] uppercase tracking-[0.14em] text-white/25">Pruned superseded reads</div>
          <div className="mt-0.5 space-y-0.5 font-mono text-[9.5px] text-white/35">
            {dedupedFiles.map((p) => (
              <div key={p} className="truncate" title={p}>
                {p}
              </div>
            ))}
          </div>
        </div>
      )}
      {bucket.id === "activeWindow" && sessionContext && (
        <div className="mt-2 rounded-xl border border-white/[0.04] px-2 py-1.5 font-mono text-[9.5px] tabular-nums text-white/35">
          {sessionContext.estimatedTokens.toLocaleString()} / {sessionContext.budget.toLocaleString()} · {Math.round(sessionContext.usedPct)}% · {sessionContext.turns} turns · {sessionContext.compactions} compaction{sessionContext.compactions === 1 ? "" : "s"}
        </div>
      )}
      {memoryBacked && <div className="mt-2 px-1 text-[9.5px] text-white/25">Pins, edits and removals save to memory and are picked up by the next run.</div>}
      {error && <div className="mt-1 px-1 text-[9.5px] text-red-300/70">{error}</div>}
    </ContextSheet>
  );
}

export function ContextPanel({
  ctx,
  entries = [],
  running = false,
  state,
  embedded = false,
}: {
  ctx: CtxItem[];
  entries?: AgentEntryLike[];
  running?: boolean;
  /** Kept for call-site compatibility; memory now lives in its own inspector tab. */
  sessionId?: string | null;
  state?: DaemonState | null;
  /** Render inside the inspector sheet without its own panel chrome. */
  embedded?: boolean;
}) {
  const s = useSettings();
  const { memories } = useMemories();
  const { plan } = useRuntimePlan();
  // Same budget the send path uses: the user's cap (or the compiled plan), hard-capped for the brain block.
  const budget = Math.max(1000, Math.min(Math.round(s.maxContextTokens ?? plan.memory.maxContextPerTurn), BRAIN_CONTEXT_BUDGET_CAP));
  const [saved, setSaved] = useState(loadContextControls);
  const profile = contextProfile(saved.profileId);
  const controls = useMemo(() => mergeContextControls(profile.controls, saved.controls), [profile, saved.controls]);
  const [compass, setCompass] = useState<{ tasteRules: TasteRule[]; graveyard: GraveyardEntry[] }>({ tasteRules: [], graveyard: [] });
  useEffect(() => {
    let alive = true;
    tasteClient().snapshot().then((snap) => { if (alive) setCompass({ tasteRules: snap.rules, graveyard: snap.graveyard }); }).catch(() => {});
    return () => { alive = false; };
  }, [entries.length]);
  const compiled = useCompiledPromptContext({ ctx, entries, memories, budget, tasteRules: compass.tasteRules, graveyard: compass.graveyard, controls, topK: profile.topK });
  const identity = useMemo(() => verifyContextIdentity(compiled), [compiled]);
  const [snapshots, setSnapshots] = useState(getSendSnapshots);
  useEffect(() => {
    const on = () => setSnapshots(getSendSnapshots());
    window.addEventListener(SEND_SNAPSHOT_EVENT, on);
    return () => window.removeEventListener(SEND_SNAPSHOT_EVENT, on);
  }, []);
  const badge = receiptBadge({
    compiled: snapshots.last?.compiled ?? null,
    assembled: snapshots.last?.assembled ?? null,
    dispatched: snapshots.last?.dispatched ?? null,
    sent: !!snapshots.last,
  });
  // Diff consecutive SENT snapshots (receipts), never render cycles.
  const diff = useMemo(
    () => diffContextReceipts(snapshots.prev?.compiled ?? null, snapshots.last?.compiled ?? null),
    [snapshots],
  );
  const setProfile = (id: string) => { const next = { profileId: id, controls: saved.controls }; setSaved(next); saveContextControls(id, saved.controls); };
  const setBucket = (id: ContextBucketId, patch: { enabled?: boolean; weight?: number; pinned?: boolean }) => {
    const nextControls: ContextControls = { ...saved.controls, buckets: { ...saved.controls.buckets, [id]: { ...saved.controls.buckets?.[id], ...patch } } };
    setSaved({ profileId: saved.profileId, controls: nextControls });
    saveContextControls(saved.profileId, nextControls);
  };
  const buckets = useMemo(() => contextBuckets(compiled), [compiled]);
  const daemon = useDaemonContexts();
  const [open, setOpen] = useState<ContextBucketId | "daemon" | "state" | null>(null);
  const contextState = useContextState(s, open === "state");
  const statePinned = contextState.data?.contexts.filter((c) => c.state === "pinned").length ?? 0;
  const statePruned = contextState.data?.contexts.filter((c) => c.state === "pruned").length ?? 0;
  const activeBucket = open && open !== "daemon" && open !== "state" ? buckets.find((b) => b.id === open) ?? null : null;
  const content = (
    <div className="space-y-2.5">
      <ContextBudgetControl s={s} compiled={compiled} />
      <div className="flex items-center gap-1" role="group" aria-label="Context profile">
        {CONTEXT_PROFILES.map((p) => (
          <button key={p.id} type="button" title={p.hint} aria-pressed={profile.id === p.id} onClick={() => setProfile(p.id)}
            className={`rounded-full border px-2 py-0.5 font-mono text-[9px] transition ${profile.id === p.id ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/[0.07] text-white/35 hover:text-white/70"}`}>
            {p.label}
          </button>
        ))}
        <span className="ml-auto font-mono text-[9px] tabular-nums" title={identity.length ? identity.join("; ") : "Receipt badge: Sent verified only when the gateway-dispatched digest equals the compiled digest"}>
          {identity.length ? <span className="text-red-300/80">1:1 ✗ {identity.length}</span> : <span className={badge === "Sent verified" ? "text-amber-200/80" : badge === "Changed" ? "text-red-300/80" : "text-white/35"}>{badge}</span>}
        </span>
      </div>

      <div aria-label="Context plugs">
        <div className="flex items-baseline justify-between px-0.5">
          <span className="text-[11px] font-medium text-white/70">Context plugs</span>
          <span className="font-mono text-[9px] tabular-nums text-white/30">real tokens / {fmtTokens(budget)} budget</span>
        </div>
        <div className="mt-1.5 space-y-1">
          {plugMeters(buckets, budget).map((m) => (
            <button key={m.id} type="button" onClick={() => setOpen(m.id as ContextBucketId)}
              className="flex w-full items-center gap-2 rounded-[8px] px-1.5 py-1 text-left hover:bg-white/[0.03]"
              aria-label={`${m.label} plug, ${m.plugged ? `${fmtTokens(m.tokens)} tokens` : "unplugged"}`}>
              <i className={`h-1.5 w-1.5 flex-none rounded-full ${m.plugged ? "bg-[#ffc43d]" : "bg-white/15"}`} />
              <span className="w-24 flex-none truncate text-[11px] text-white/65">{m.label}</span>
              <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                <span className="block h-full rounded-full bg-[#ffc43d]/80" style={{ width: `${Math.max(m.plugged ? 2 : 0, m.pct)}%` }} />
              </span>
              <span className="w-16 flex-none text-right font-mono text-[9.5px] tabular-nums text-white/40">{m.plugged ? `${fmtTokens(m.tokens)} tok` : "unplugged"}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {buckets.map((b) => (
          <ContextBubble
            key={b.id}
            icon={BUCKET_ICONS[b.id]}
            label={b.label}
            color={b.color}
            badge={String(b.count)}
            detail={`${fmtTokens(b.tokens)} tok`}
            live={running && b.id === "activeWindow"}
            onClick={() => setOpen(b.id)}
          />
        ))}
        <ContextBubble
          icon={<Gauge size={I} />}
          label="Daemon Planes"
          color="148 163 184"
          badge={daemon.stats ? `${daemon.stats.usedPct}%` : daemon.offline ? "off" : "…"}
          detail={daemon.stats ? `${fmtTokens(daemon.stats.total)} tok` : "5-plane budget"}
          onClick={() => setOpen("daemon")}
        />
        <ContextBubble
          icon={<Pin size={I} />}
          label="Context State"
          color="251 191 36"
          badge={contextState.data ? String(statePinned) : contextState.error ? "off" : "…"}
          detail={contextState.data ? `${statePinned} pinned · ${statePruned} pruned` : "pin / prune"}
          onClick={() => setOpen("state")}
        />
      </div>
      <div className="flex items-center justify-between px-0.5 font-mono text-[9px] tabular-nums text-white/25">
        <span className="truncate">
          {compiled.blocks.length} blocks · {compiled.droppedTurns} turns dropped
          {compiled.dedupedFiles.length ? ` · ${compiled.dedupedFiles.length} pruned` : ""}
        </span>
        <span className="flex-none">{running ? "live run" : "idle"}</span>
      </div>
      <div className="px-0.5 font-mono text-[9px] tabular-nums text-white/25" title={[...diff.added.map((d) => `+ ${d.source}`), ...diff.removed.map((d) => `− ${d.source}`), ...diff.changed.map((d) => `~ ${d.source}`)].join("\n")}>
        Δ {snapshots.last ? diff.summary : "nothing sent yet"}
      </div>
      <RuntimeReceiptSection snapshots={snapshots} />
      <IdentityDocsEditor />
    </div>
  );
  return (
    <>
      {embedded ? (
        <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3">{content}</div>
      ) : (
        <Panel title="Contexts" tint={TINT.context} count={ctx.length || ""} className="flex-[0.9_1_0]">
          <div className={body}>{content}</div>
        </Panel>
      )}
      {activeBucket && <BucketSheet bucket={activeBucket} memories={memories} dedupedFiles={compiled.dedupedFiles} sessionContext={state?.context} control={controls.buckets?.[activeBucket.id]} onControl={(patch) => setBucket(activeBucket.id, patch)} onClose={() => setOpen(null)} />}
      {open === "daemon" && <DaemonSheet stats={daemon.stats} offline={daemon.offline} busy={daemon.busy} compact={daemon.compact} onClose={() => setOpen(null)} />}
      {open === "state" && (
        <ContextStateSheet
          s={s}
          data={contextState.data}
          error={contextState.error}
          setData={contextState.setData}
          setError={contextState.setError}
          reload={contextState.reload}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

function RuntimeReceiptSection({ snapshots }: { snapshots: ReturnType<typeof getSendSnapshots> }) {
  const receipt = snapshots.last?.dispatched ?? snapshots.last?.assembled ?? null;
  if (!receipt) return null;
  return (
    <details className="px-0.5 font-mono text-[9px] tabular-nums text-white/30">
      <summary className="cursor-pointer">Runtime overhead · {fmtTokens(receipt.runtimeEstimatedTokens)} tok</summary>
      <div className="mt-1 space-y-0.5">
        {receipt.runtimeBlocks.map((b) => (
          <div key={b.id} className="flex justify-between gap-2"><span className="truncate">{b.source}</span><span>{fmtTokens(b.estimatedTokens)} tok</span></div>
        ))}
        {!receipt.runtimeBlocks.length && <div>none reported</div>}
      </div>
    </details>
  );
}

function IdentityDocsEditor() {
  const [docs, setDocs] = useState(() => Object.fromEntries(loadIdentityDocs().map((d) => [d.name, d.text])));
  return (
    <details className="px-0.5">
      <summary className="cursor-pointer font-mono text-[9px] text-white/30">USER.md / WINKIT.md</summary>
      {IDENTITY_DOC_NAMES.map((name) => (
        <label key={name} className="mt-1 block">
          <span className="font-mono text-[9px] text-white/35">{name}</span>
          <textarea
            className="field mt-0.5 min-h-14 w-full text-[10.5px]"
            aria-label={name}
            value={docs[name] ?? ""}
            placeholder={name === "USER.md" ? "Declared preferences, in your words" : "Workspace conventions and operating rules"}
            onChange={(e) => { setDocs({ ...docs, [name]: e.target.value }); saveIdentityDoc(name, e.target.value); }}
          />
        </label>
      ))}
      <div className="mt-1 text-[9px] text-white/25">Visible context sources — same pin/exclude/budget rules as every bubble. Empty = absent.</div>
    </details>
  );
}
