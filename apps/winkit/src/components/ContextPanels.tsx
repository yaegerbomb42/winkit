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
import { useEffect, useMemo, useState, type ReactNode } from "react";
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
import {
  BRAIN_CONTEXT_BUDGET_CAP,
  CONTEXT_PLANE_IDS,
  CONTEXT_PLANE_SHARES,
  applyContextStorePref,
  buildContextStores,
  contextStorePlaneLoad,
  readContextStorePrefs,
  routeContextStoreInputs,
  useRuntimePlan,
  writeContextStorePrefs,
  type ContextPlaneId,
  type ContextStore,
  type ContextStoreId,
  type ContextStorePrefs,
  type ContextStoreState,
  type CtxItem,
  type TurnBadge,
} from "@/lib/agent";
import { useAccount } from "@/lib/authClient";
import { autonomyReadout, computeReadout, modelReadout, servicesReadout } from "@/lib/readout";
import { providerOf } from "@/lib/settings";
import { effectiveVmPersistence, vmPersistenceLabel } from "@/lib/vmPersistence";
import { TopographicField } from "./TopographicField";
import {
  contextBuckets,
  compilePromptContext,
  summarizeTurns,
  turnsFromEntries,
  type AgentEntryLike,
  type CompiledContext,
  type ContextBucket,
  type ContextBucketId,
} from "@/lib/contextEngine";
import { MEMORY_BUCKETS, MEMORY_BUCKET_META, retrieveMemories, type MemoryBucket, type MemoryRecord } from "@/lib/memory";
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
const PLANE_LABELS: Record<ContextPlaneId, string> = { system: "System", ltm: "LTM", stm: "STM", history: "History", visual: "Visual" };

const STORE_ICONS: Record<ContextStoreId, ReactNode> = {
  shortMemory: <Activity size={I} />,
  longMemory: <Brain size={I} />,
  conversationHistory: <ScrollText size={I} />,
  toolHistory: <Terminal size={I} />,
  repos: <GitBranch size={I} />,
  files: <FolderOpen size={I} />,
  images: <Globe size={I} />,
};

const STORE_STATE_OPTIONS: { state: ContextStoreState; label: string; title: string; icon: ReactNode; on: string }[] = [
  { state: "auto", label: "auto", title: "Auto: included when the plane budget allows", icon: <CircleDot size={9} />, on: "bg-white/[0.08] text-white/75" },
  { state: "pinned", label: "pin", title: "Pinned: forced into the protected tier", icon: <Pin size={9} />, on: "bg-amber-300/[0.14] text-amber-200" },
  { state: "pruned", label: "prune", title: "Pruned: kept readable but never sent", icon: <EyeOff size={9} />, on: "bg-red-300/[0.1] text-red-200/75" },
];

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));

const BUCKET_ICONS: Record<ContextBucketId, ReactNode> = {
  pinnedFiles: <FolderGit2 size={I} />,
  rules: <ListChecks size={I} />,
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
            <button type="button" className="text-teal-100/70 transition hover:text-white disabled:opacity-40" disabled={busy} onClick={() => void compact()}>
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
 * One context store: inspect every item that would be sent, pin/prune the store,
 * or route it to a different one of the daemon's five planes. The compact action
 * posts /contexts/compact so the plane readout matches the next run.
 */
function StoreSheet({
  store,
  daemon,
  onChange,
  onClose,
}: {
  store: ContextStore;
  daemon: { stats: ContextStats | null; offline: boolean; busy: boolean; compact: () => Promise<void> };
  onChange: (id: ContextStoreId, patch: { state?: ContextStoreState; plane?: ContextPlaneId }) => void;
  onClose: () => void;
}) {
  const busy = daemon.busy;
  const plane = daemon.stats?.planes.find((p) => p.id === store.plane) ?? null;
  return (
    <ContextSheet title={store.label} hint={store.hint} color={store.color} icon={STORE_ICONS[store.id]} onClose={onClose}>
      <div className="mb-2 flex items-center justify-between px-1 font-mono text-[9.5px] tabular-nums text-white/30">
        <span>
          {store.count} item{store.count === 1 ? "" : "s"} · {fmtTokens(store.tokens)} / {fmtTokens(store.budget)} tok
        </span>
        <span className="flex items-center gap-1.5">
          <i className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: PLANE_COLORS[store.plane] }} />
          {PLANE_LABELS[store.plane]}
        </span>
      </div>

      <div className="mb-2 rounded-xl border border-white/[0.05] bg-white/[0.015] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[9px] uppercase tracking-[0.14em] text-white/25">Routing</span>
          <span className="font-mono text-[9px] text-white/25">
            default {PLANE_LABELS[store.defaultPlane]} · {Math.round(CONTEXT_PLANE_SHARES[store.plane] * 100)}% of budget
          </span>
        </div>
        <div role="group" aria-label={`${store.label} plane`} className="mt-1 flex flex-wrap items-center gap-1">
          {CONTEXT_PLANE_IDS.map((id) => {
            const on = store.plane === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                disabled={busy}
                onClick={() => onChange(store.id, { plane: id })}
                className={`flex h-5 items-center gap-1 rounded-full border px-1.5 font-mono text-[9px] transition disabled:opacity-30 ${on ? "border-white/20 bg-white/[0.08] text-white/80" : "border-white/[0.06] text-white/30 hover:bg-white/[0.05] hover:text-white/60"}`}
              >
                <i className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: PLANE_COLORS[id] }} />
                {PLANE_LABELS[id]}
              </button>
            );
          })}
        </div>
        {plane && (
          <div className="mt-1 flex items-center justify-between font-mono text-[9px] tabular-nums text-white/30">
            <span>
              daemon {PLANE_LABELS[store.plane]} · {plane.tokens.toLocaleString()} / {plane.budget.toLocaleString()} tok
            </span>
            <span>{plane.pct}%</span>
          </div>
        )}
      </div>

      <div role="group" aria-label={`${store.label} state`} className="mb-2 flex items-center gap-1 rounded-full border border-white/[0.07] bg-black/20 p-0.5">
        {STORE_STATE_OPTIONS.map((option) => {
          const on = store.state === option.state;
          return (
            <button
              key={option.state}
              type="button"
              title={option.title}
              aria-pressed={on}
              disabled={busy}
              onClick={() => onChange(store.id, { state: option.state })}
              className={`flex h-5 flex-1 items-center justify-center gap-0.5 rounded-full font-mono text-[9px] transition disabled:opacity-30 ${on ? option.on : "text-white/30 hover:bg-white/[0.05] hover:text-white/60"}`}
            >
              {option.icon}
              {option.label}
            </button>
          );
        })}
      </div>

      {store.id === "longMemory" && <div className="mb-1 px-1 text-[9px] text-white/25">Pin an individual memory from its item row in the memory panel; store pin forces the newest memories into the protected tier.</div>}
      {store.count === 0 && <div className="px-1 py-3 text-[11px] text-white/30">This store is empty for the current session.</div>}
      <div className="space-y-1">
        {store.items.slice(-80).map((item) => (
          <div key={item.id} className="rounded-xl border border-white/[0.05] bg-white/[0.015] px-2 py-1.5">
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[11px] text-white/70" title={item.label}>
                {item.label}
              </span>
              {item.pinned && <Lock size={9} className="shrink-0 text-white/25" aria-label="pinned" />}
              <span className="shrink-0 font-mono text-[9px] tabular-nums text-white/30">{fmtTokens(item.tokens)} tok</span>
            </div>
            <div className="scroll mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-white/40">{item.text}</div>
          </div>
        ))}
      </div>
      {store.count > 80 && <div className="mt-1 px-1 text-[9px] text-white/25">Showing the newest 80 of {store.count} items.</div>}

      <div className="mt-2 flex items-center justify-between border-t border-white/[0.05] px-1 pt-2 text-[9.5px] text-white/30">
        <span>
          {daemon.stats
            ? `${daemon.stats.total.toLocaleString()} / ${daemon.stats.budget.toLocaleString()} tok · ${daemon.stats.usedPct}%`
            : daemon.offline
              ? "Daemon offline"
              : "Reading planes…"}
          {daemon.stats?.lastCompaction ? ` · ${new Date(daemon.stats.lastCompaction.at).toLocaleTimeString()}` : ""}
        </span>
        <button type="button" className="text-teal-100/70 transition hover:text-white disabled:opacity-40" disabled={busy} onClick={() => void daemon.compact()}>
          Compact
        </button>
      </div>
    </ContextSheet>
  );
}

/**
 * Compiles the visible agent log, pinned files and memories exactly like the
 * send path (src/lib/agent.ts): same budget cap, same retrieval, same tiers.
 */
function compileAgentContext(input: {
  ctx: CtxItem[];
  entries: AgentEntryLike[];
  memories: MemoryRecord[];
  budget: number;
  now: number;
  /** Extra protected rules/files promoted by pinned context stores. */
  pinnedRules?: string[];
  pinnedFiles?: string[];
}): CompiledContext {
  const turns = turnsFromEntries(input.entries.slice(-160));
  const task = [...input.entries].reverse().find((e) => e.kind === "user")?.text;
  const paths = [...new Set([...input.ctx.map((c) => c.label), ...(input.pinnedFiles ?? [])])].slice(0, 24);
  const pinned = input.memories.filter((m) => m.pinned);
  const retrieved = retrieveMemories(input.memories.filter((m) => !m.pinned), { text: task ?? "", paths, now: input.now }, { topK: 8, minScore: 1 });
  const older = turns.length > 28 ? turns.slice(0, turns.length - 24) : [];
  return compilePromptContext({
    budget: input.budget,
    task,
    pinnedRules: [...pinned.map((m) => ({ text: m.text, id: m.id })), ...(input.pinnedRules ?? []).map((text) => ({ text }))],
    pinnedFiles: paths,
    memories: retrieved,
    turns: older.length ? turns.slice(older.length) : turns,
    summaries: older.length ? [summarizeTurns(older)] : [],
    topK: 8,
    now: input.now,
  });
}

/**
 * Wall-clock recency is read after hydration: the prerender uses 0 so the
 * static page stays deterministic, then the real clock re-scores memories.
 */
function useCompiledPromptContext(input: {
  ctx: CtxItem[];
  entries: AgentEntryLike[];
  memories: MemoryRecord[];
  budget: number;
  pinnedRules?: string[];
  pinnedFiles?: string[];
}): CompiledContext {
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
  const { ctx, entries, memories, budget, pinnedRules, pinnedFiles } = input;
  return useMemo(
    () => compileAgentContext({ ctx, entries, memories, budget, pinnedRules, pinnedFiles, now }),
    [ctx, entries, memories, budget, pinnedRules, pinnedFiles, now],
  );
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
  onClose,
}: {
  bucket: ContextBucket;
  memories: MemoryRecord[];
  dedupedFiles: string[];
  sessionContext?: DaemonState["context"];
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
  const daemon = useDaemonContexts();
  // Store pin/prune/route prefs hydrate after mount so the static page stays deterministic.
  const [prefs, setPrefs] = useState<ContextStorePrefs>({ states: {}, planes: {} });
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) setPrefs(readContextStorePrefs());
    });
    return () => {
      alive = false;
    };
  }, []);
  // The daemon's per-turn budget is authoritative when online; otherwise the setting.
  const storeBoard = useMemo(
    () => buildContextStores({ entries, ctx, memories, budget: daemon.stats?.budget ?? budget, prefs }),
    [entries, ctx, memories, budget, daemon.stats?.budget, prefs],
  );
  const routed = useMemo(() => routeContextStoreInputs({ entries, ctx, memories }, storeBoard), [entries, ctx, memories, storeBoard]);
  const compiled = useCompiledPromptContext({
    ctx: routed.ctx,
    entries: routed.entries,
    memories: routed.memories,
    budget,
    pinnedRules: routed.pinnedRules,
    pinnedFiles: routed.pinnedFiles,
  });
  const buckets = useMemo(() => contextBuckets(compiled), [compiled]);
  const planeLoad = useMemo(() => contextStorePlaneLoad(storeBoard), [storeBoard]);
  const [open, setOpen] = useState<ContextBucketId | "daemon" | "state" | null>(null);
  const [storeOpen, setStoreOpen] = useState<ContextStoreId | null>(null);
  const contextState = useContextState(s, open === "state");
  const statePinned = contextState.data?.contexts.filter((c) => c.state === "pinned").length ?? 0;
  const statePruned = contextState.data?.contexts.filter((c) => c.state === "pruned").length ?? 0;
  const activeBucket = open && open !== "daemon" && open !== "state" ? buckets.find((b) => b.id === open) ?? null : null;
  const activeStore = storeOpen ? storeBoard.stores.find((st) => st.id === storeOpen) ?? null : null;
  const changeStore = (id: ContextStoreId, patch: { state?: ContextStoreState; plane?: ContextPlaneId }) => {
    const next = applyContextStorePref(prefs, id, patch);
    setPrefs(next);
    writeContextStorePrefs(next);
  };
  const content = (
    <div className="space-y-2.5">
      <ContextBudgetControl s={s} compiled={compiled} />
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
      <div className="border-t border-white/[0.05] pt-2">
        <div className="mb-1 flex items-center justify-between px-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">
          <span>Agent Store</span>
          <span>
            {storeBoard.pinned} pinned · {storeBoard.pruned} pruned
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {storeBoard.stores.map((store) => (
            <ContextBubble
              key={store.id}
              icon={STORE_ICONS[store.id]}
              label={store.label}
              color={store.color}
              badge={String(store.count)}
              detail={`${fmtTokens(store.tokens)} tok · ${PLANE_LABELS[store.plane]}`}
              onClick={() => setStoreOpen(store.id)}
            />
          ))}
        </div>
        <div className="mt-1 truncate px-0.5 font-mono text-[9px] tabular-nums text-white/25" title="5-plane token load from the routed stores">
          5-plane · {CONTEXT_PLANE_IDS.map((p) => `${PLANE_LABELS[p]} ${fmtTokens(planeLoad[p].tokens)}`).join(" · ")}
        </div>
      </div>
      <div className="flex items-center justify-between px-0.5 font-mono text-[9px] tabular-nums text-white/25">
        <span className="truncate">
          {compiled.blocks.length} blocks · {compiled.droppedTurns} turns dropped
          {compiled.dedupedFiles.length ? ` · ${compiled.dedupedFiles.length} pruned` : ""}
        </span>
        <span className="flex-none">{running ? "live run" : "idle"}</span>
      </div>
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
      {activeBucket && <BucketSheet bucket={activeBucket} memories={memories} dedupedFiles={compiled.dedupedFiles} sessionContext={state?.context} onClose={() => setOpen(null)} />}
      {activeStore && <StoreSheet store={activeStore} daemon={daemon} onChange={changeStore} onClose={() => setStoreOpen(null)} />}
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

export function McpPanel({ s, used, live, open, failed }: Shared & { failed: Set<string> }) {
  const custom = Object.keys(customMcp(s));
  const builtin = ["computer", "browser-local", "winkit-plugins", "winkit-contexts", ...(s.browserUseKey ? ["browser-use"] : [])];
  const enabled = MCP_CATALOG.filter((m) => s.mcpEnabled.includes(m.id) && !(m.needs && !s.connectors.GH_TOKEN)).map((m) => m.id);
  const added = [...new Set([...enabled, ...custom])].filter((n) => !builtin.includes(n));
  const discover = MCP_CATALOG.filter((m) => !added.includes(m.id) && !builtin.includes(m.id));

  const st = (n: string, loaded: boolean): ChipState => (used.has(`mcp:${n}`) ? "active" : loaded ? "idle" : "off");
  const icon = (n: string) => ICONS[`mcp:${n}`] ?? <Plug size={I} />;
  const active = [...builtin, ...added].filter((n) => used.has(`mcp:${n}`)).length;

  const toggle = (id: string, on: boolean) => {
    const m = MCP_CATALOG.find((x) => x.id === id);
    if (!m) return;
    if (on && m.needs && !s.connectors.GH_TOKEN) return open("tools");
    updateSettings({ mcpEnabled: on ? [...new Set([...s.mcpEnabled, id])] : s.mcpEnabled.filter((x) => x !== id) });
  };

  return (
    <Panel title="MCP" tint={TINT.mcp} count={active || ""} className="flex-1">
      <div className={body}>
        <Group label="Built-in">
          {builtin.map((n) => (
            <Chip key={n} icon={icon(n)} label={n} state={st(n, true)} live={live.has(`mcp:${n}`)} warn={failed.has(n)} />
          ))}
        </Group>
        {added.length > 0 && (
          <Group label="Added">
            {added.map((n) => {
              const cat = MCP_CATALOG.some((m) => m.id === n);
              return (
                <Chip
                  key={n}
                  icon={icon(n)}
                  label={n}
                  state={st(n, true)}
                  live={live.has(`mcp:${n}`)}
                  warn={failed.has(n)}
                  onClick={cat ? () => toggle(n, false) : () => open("tools")}
                  title={cat ? "Remove" : "Edit"}
                />
              );
            })}
          </Group>
        )}
        <Group label="Catalog">
          <CatalogBrowser s={s} compact />
        </Group>
        {discover.length > 0 && (
          <Group label="Discover">
            {discover.map((m) => (
              <Chip key={m.id} icon={icon(m.id)} label={m.id} state="off" onClick={() => toggle(m.id, true)} title="Add" />
            ))}
          </Group>
        )}
      </div>
    </Panel>
  );
}

export function ConnectorsPanel({ s, used, open }: Shared) {
  const host = useConnectorHost();
  useEffect(() => {
    void refreshConnectors(s).then((state) => (state ? migrateLegacyConnectorSecrets(s) : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.workspaceId, s.daemonToken]);
  const rows = BUILTIN_CONNECTORS.filter((d) => connectorAdded(d, host, s)).map((def) => ({ def, status: connectorStatus(def, host, s) }));
  const custom = host?.custom ?? [];
  const connected = rows.filter((r) => r.status === "connected").length + custom.filter((c) => c.enabled).length;
  const badge = (status: ConnectorStatus) => (
    <span
      className={
        "shrink-0 rounded-full border px-1.5 py-px text-[9.5px] font-medium " +
        (status === "connected" ? "border-emerald-300/30 bg-emerald-400/10 text-emerald-200" : status === "needs-auth" ? "border-amber-300/30 bg-amber-400/10 text-amber-200" : "border-white/10 bg-white/[0.04] text-white/45")
      }
    >
      {STATUS_LABEL[status]}
    </span>
  );
  const tile = (text: string, color: string) => (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-[9px] font-semibold" style={{ color }}>
      {text}
    </span>
  );
  return (
    <Panel title="Connectors" tint={TINT.connectors} count={connected || ""} className="flex-[1.1_1_0]">
      <div className={body}>
        <div className="space-y-1">
          {rows.map(({ def, status }) => (
            <button
              key={def.id}
              onClick={() => open("tools")}
              className={"flex w-full items-center gap-2 rounded-xl px-1.5 py-1 text-left transition hover:bg-white/[0.04] " + (status === "disabled" ? "opacity-60" : "")}
              title={used.has(def.id) ? "Used in this session" : def.description}
            >
              {tile(def.monogram, def.color)}
              <span className={"min-w-0 flex-1 truncate text-[12px] " + (used.has(def.id) ? "text-teal-100" : "text-white/75")}>{def.name}</span>
              {badge(status)}
            </button>
          ))}
          {custom.map((c) => (
            <button key={c.id} onClick={() => open("tools")} className={"flex w-full items-center gap-2 rounded-xl px-1.5 py-1 text-left transition hover:bg-white/[0.04] " + (c.enabled ? "" : "opacity-60")}>
              {tile(monogramOf(c.name), "#a5b4fc")}
              <span className="min-w-0 flex-1 truncate text-[12px] text-white/75">{c.name}</span>
              {badge(c.enabled ? "connected" : "disabled")}
            </button>
          ))}
        </div>
        <button onClick={() => open("tools")} className="neo-btn mt-2 h-8 w-full gap-1.5 rounded-xl text-[12px]">
          <Plus size={12} /> Add connector
        </button>
      </div>
    </Panel>
  );
}

export function ToolsPanel({ s, used, live, open }: Shared) {
  const active = TOOL_GROUPS.flatMap((g) => g.items).filter((t) => used.has(t.id)).length;
  return (
    <Panel title="Tools" tint={TINT.tools} count={active || ""} className="flex-[1.1_1_0]">
      <div className={body}>
        {TOOL_GROUPS.map((g) => (
          <Group key={g.label} label={g.label}>
            {g.items.map((t) => {
              const missing = t.needs === "browserUse" && !s.browserUseKey;
              const state: ChipState = used.has(t.id) ? "active" : missing ? "off" : "idle";
              return (
                <Chip
                  key={t.id}
                  icon={ICONS[t.id]}
                  label={t.label}
                  state={state}
                  live={live.has(t.id)}
                  onClick={missing ? () => open("tools") : undefined}
                  title={missing ? "Connect" : undefined}
                />
              );
            })}
          </Group>
        ))}
      </div>
    </Panel>
  );
}

function ReadoutRow({
  label,
  value,
  detail,
  onClick,
}: {
  label: string;
  value: string;
  detail: string;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <span className="w-[104px] shrink-0 text-[10px] uppercase tracking-[0.14em] text-white/30">{label}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-white/85">{value}</span>
        <span className="block truncate font-mono text-[10px] tabular-nums text-white/35">{detail}</span>
      </span>
      {onClick && <span className="shrink-0 text-white/25 transition group-hover:text-white/60">›</span>}
    </>
  );
  const cls = "group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left";
  return onClick ? (
    <button onClick={onClick} className={`${cls} transition hover:bg-white/[0.04]`} title={`Edit ${label} in Settings`}>
      {inner}
    </button>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

/**
 * Main-page Agent Attributes: live readouts of the active setup (model,
 * compute, persistence, autonomy, connected services) with one-click jumps
 * into Settings, above the attribute plane itself.
 */
export function AgentAttributesPanel({
  s,
  state,
  link,
  open,
  lastTurn,
  embedded = false,
}: {
  s: Settings;
  state: DaemonState | null;
  link: Link;
  open: (t: SettingsTab) => void;
  lastTurn?: TurnBadge | null;
  /** Render inside the inspector sheet without its own panel chrome. */
  embedded?: boolean;
}) {
  const route = useComputeRoute();
  const account = useAccount();
  const { plan, presetId } = useRuntimePlan();
  const host = useConnectorHost();

  const model = modelReadout({
    servedProvider: lastTurn?.provider,
    servedModel: lastTurn?.model,
    configuredProviderLabel: providerOf(s.provider).label,
    configuredModel: s.model,
  });
  const compute = computeReadout({
    route,
    vm: link === "online" ? (state?.vm ?? null) : null,
    applied: state?.compute?.applied ?? null,
    diskGb: state?.diskQuota?.diskGb ?? null,
    adminWorkspace: !!state?.hosted?.adminWorkspace,
  });
  const persistence = effectiveVmPersistence(s.vmPersistence, { mode: route, vpsAllowed: account.vpsAllowed });
  const autonomy = autonomyReadout(plan.hitl.mode, plan.hitl.approvalRequiredFor);
  const connected = host
    ? BUILTIN_CONNECTORS.filter((d) => connectorAdded(d, host, s) && connectorStatus(d, host, s) === "connected").length +
      host.custom.filter((c) => c.enabled).length
    : null;
  const services = servicesReadout(connected, s.mcpEnabled.length);

  const content = (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
      <div className="divide-y divide-white/[0.04]">
        <ReadoutRow label="Model" value={model.value} detail={model.detail} onClick={() => open("tools")} />
        <ReadoutRow label="Compute" value={compute.value} detail={compute.detail} onClick={() => open("compute")} />
        <ReadoutRow
          label="Persistence"
          value={vmPersistenceLabel(persistence)}
          detail={persistence === "persistent" ? "/workspace kept between tasks" : "VM discarded after each task"}
          onClick={() => open("compute")}
        />
        <ReadoutRow label="Autonomy" value={`${autonomy.value} · ${presetId}`} detail={autonomy.detail} />
        <ReadoutRow label="Services" value={services.value} detail={services.detail} onClick={() => open("tools")} />
      </div>
      <div className="mt-2 border-t border-white/[0.05] pt-1">
        <TopographicField />
      </div>
    </div>
  );
  if (embedded) return <div className="flex min-h-0 flex-1 flex-col">{content}</div>;
  return (
    <Panel title="Agent Attributes" className="min-h-0">
      {content}
    </Panel>
  );
}
