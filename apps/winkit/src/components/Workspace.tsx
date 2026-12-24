"use client";

import { ChevronDown, ChevronRight, Compass, CornerDownLeft, Keyboard, Cpu, Database, FileText, Gauge, GitBranch, Globe, History, Layers, Monitor, PanelLeftOpen, Play, Plus, Settings2, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatTurnBadge, useAgent, useRuntimePlan, type Attachment, type CtxItem, type Entry, type TurnBadge } from "@/lib/agent";
import { useAutoCompute } from "@/lib/autoCompute";
import { pairDaemon, post, startVm, useDaemon, type DaemonState, type Link } from "@/lib/daemon";
import { getSettings, updateSettings, useSettings } from "@/lib/settings";
import { migrateLegacyConnectorSecrets, refreshConnectors } from "@/lib/connectorsClient";
import { emitMetric, nextTaskStartMetric, recordTaskCompleted } from "@/lib/metricsClient";
import { classifyError, linkErrorInfo } from "@/lib/errorInfo";
import {
  DEFAULT_LAYOUT,
  LAYOUT_KEY,
  LOG_COLLAPSED_KEY,
  clampLayout,
  gridFromDrag,
  parseLayout,
  serializeLayout,
  sidebarFromDrag,
  type PaneLayout,
} from "@/lib/panes";
import { ActivityLog, type Starter } from "./ActivityLog";
import { CheckpointTimeline } from "./CheckpointTimeline";
import { DashboardStateStrip } from "./DashboardStateStrip";
import { TimeTravelBar } from "./TimeTravelBar";
import { AuthModal } from "./AuthModal";
import { CommandPalette, type PaletteCommand } from "./CommandPalette";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { buildShortcuts, escAction, isCmdEnter, isEditableTarget, isShortcutsToggle } from "@/lib/shortcuts";
import { updateRouting, useSettingsV2 } from "@/lib/settingsV2";
import { ATTRIBUTE_CONTROLS, controlOptionValues } from "@/lib/attributePlane";
import { behaviorSummary } from "@/lib/firstPaint";
import { ATTRIBUTE_NAMES } from "@/lib/agentConfigCompiler";
import { availablePoolModels, materializePool, poolEntryLabel, poolRoutingPatch, ROTATION_STYLE_INFO, rotationFromRouting, type PoolRoutingPatch } from "@/lib/modelRouter";
import { routeKey, type ModelRef, type SettingsV2 } from "@/lib/providers/router";
import { ErrorBanner } from "./ErrorBanner";
import { InputBar } from "./InputBar";
import { LoadingScreen } from "./LoadingScreen";
import { TastePanel } from "./TastePanel";
import { SwarmPanel } from "./SwarmPanel";
import { RunnerPanel } from "./RunnerPanel";
import { ProactivePanel } from "./ProactivePanel";
import { PersistentModePanel } from "./PersistentModePanel";
import { measuredFromTotals, supplyFromEndpoint, type PersistentBudget } from "@/lib/persistentMode";
import {
  fetchPersistentStatus,
  pausePersistent,
  reportFromStatus,
  resumePersistent,
  runFromStatus,
  startPersistent,
  stopPersistent,
  type PersistentStatus,
} from "@/lib/persistentClient";
import type { Settings } from "@/lib/settings";
import { GoalsPanel } from "./GoalsPanel";
import { SettingsDrawer } from "./SettingsDrawer";
import { launchPlaybook } from "@/lib/playbookLaunch";
import type { PlaybookLaunch } from "./PlaybookLauncher";
import { RunNotifications } from "./RunNotifications";
import { RunsLibrary, SharedRunView } from "./RunsLibrary";
import { SessionHistory } from "./SessionHistory";
import { SplitHandle } from "./SplitHandle";
import { Telemetry } from "./Telemetry";
import { TopBar, type SettingsTab } from "./TopBar";
import { LeftRail } from "./LeftRail";
import { LensPane } from "./LensPane";
import { MindDrawer } from "./MindDrawer";
import { Onboarding } from "./Onboarding";
import { OnboardingChecklist } from "./OnboardingChecklist";
import { STARTER_OBJECTIVES } from "@/lib/ignition";
import { daemonHardware } from "@/lib/landing";
import { cancelSpeech, loadSpokenSummaryPref, speakText, spokenSummary } from "@/lib/voice";
import { MOBILE_SURFACES, liveCursor, selectEntry, switchSession, type MobileSurface, type WorkspaceCursor } from "@/lib/workspaceCursor";

/* ── inspector sheet: secondary panels live behind one calm segmented tab bar ── */

const INSPECTOR_KEY = "winkit.inspector.tab.v1";
type InspectorTab = "attributes" | "taste" | "swarm" | "runner" | "proactive" | "goals" | "persist";

const INSPECTOR_TABS: { id: InspectorTab; label: string; title: string; icon: ReactNode }[] = [
  { id: "attributes", label: "Attributes", title: "Model pools, rotation and autonomy attributes", icon: <Cpu size={12} /> },
  { id: "taste", label: "Taste", title: "Implicit taste ledger + focus watchdog", icon: <Compass size={12} /> },
  { id: "swarm", label: "Swarm", title: "Parallel worktree lanes, gate-passed merge", icon: <Layers size={12} /> },
  { id: "runner", label: "Runner", title: "Headless 24/7 job queue, caps and kill switch", icon: <Gauge size={12} /> },
  { id: "proactive", label: "Proactive", title: "Briefs, watchers, quiet hours, follow-through", icon: <Compass size={12} /> },
  { id: "goals", label: "Goals", title: "Durable goals, tracked commitments and reminders", icon: <Compass size={12} /> },
  { id: "persist", label: "Persistent", title: "Persistent Mode: time-budgeted autonomous runs, honest burn", icon: <Gauge size={12} /> },
];

const STARTER_ICONS = [<Globe key="g" size={13} />, <Monitor key="m" size={13} />, <GitBranch key="b" size={13} />, <FileText key="f" size={13} />];
const STARTERS: Starter[] = STARTER_OBJECTIVES.map((s, i) => ({
  label: s.label,
  hint: s.expectedOutcome,
  prompt: s.prompt,
  icon: STARTER_ICONS[i % STARTER_ICONS.length],
}));

/** Persistent Mode container (seam 3): polls GET /persistent, wires panel
 * handlers to POST /persistent/start|pause|resume|stop. Unreachable daemon
 * leaves onEnable unset so the panel says so instead of faking a start. */
function PersistentPanelWired({ supply, measured, settings }: {
  supply: ReturnType<typeof supplyFromEndpoint>;
  measured: ReturnType<typeof measuredFromTotals>;
  settings: Settings;
}) {
  const [status, setStatus] = useState<PersistentStatus | null>(null);
  const [reachable, setReachable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchPersistentStatus(settings));
      setReachable(true);
    } catch {
      setReachable(false);
    }
  }, [settings]);
  useEffect(() => {
    const kick = setTimeout(() => void refresh(), 0);
    const t = setInterval(() => void refresh(), 5_000);
    return () => { clearTimeout(kick); clearInterval(t); };
  }, [refresh]);
  const act = async (fn: () => Promise<PersistentStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await fn());
      setReachable(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <PersistentModePanel
      supply={supply}
      measured={measured}
      run={runFromStatus(status)}
      report={reportFromStatus(status)}
      busy={busy}
      error={error}
      onEnable={reachable ? (budget: PersistentBudget, objective: string, alwaysOn?: boolean) => void act(() => startPersistent(settings, objective, budget, alwaysOn)) : undefined}
      onPause={() => void act(() => pausePersistent(settings))}
      onResume={() => void act(() => resumePersistent(settings))}
      onKill={() => void act(() => stopPersistent(settings))}
    />
  );
}

function Inspector({
  tab,
  setTab,
  ctx,
  entries,
  running,
  sessionId,
  state,
  v2,
  open,
  lastTurn,
  persistSupply,
  persistMeasured,
  settings,
}: {
  tab: InspectorTab;
  setTab: (t: InspectorTab) => void;
  ctx: CtxItem[];
  entries: Entry[];
  running: boolean;
  sessionId: string | null;
  state: DaemonState | null;
  v2: SettingsV2;
  open: (t: SettingsTab) => void;
  lastTurn: TurnBadge | null;
  persistSupply: ReturnType<typeof supplyFromEndpoint>;
  persistMeasured: ReturnType<typeof measuredFromTotals>;
  settings: Settings;
}) {
  return (
    <section className="glass flex min-h-0 flex-col overflow-hidden rounded-[22px]" aria-label="Inspector">
      <header className="flex h-11 flex-none items-center px-2">
        <div role="tablist" aria-label="Inspector panels" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {INSPECTOR_TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              title={t.title}
              className="seg flex !h-7 min-w-0 items-center gap-1.5 !px-2.5 text-[11.5px]"
              data-on={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.icon}
              <span className="truncate">{t.label}</span>
            </button>
          ))}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col border-t border-white/[0.05]">
        {tab === "attributes" && <AttributeStudio v2={v2} open={open} lastTurn={lastTurn} />}
        {tab === "taste" && <TastePanel entries={entries} running={running} />}
        {tab === "swarm" && <SwarmPanel state={state} />}
        {tab === "runner" && <RunnerPanel state={state} />}
        {tab === "proactive" && <ProactivePanel />}
        {tab === "goals" && <GoalsPanel />}
        {tab === "persist" && <PersistentPanelWired supply={persistSupply} measured={persistMeasured} settings={settings} />}
      </div>
    </section>
  );
}

/**
 * Minimal Attributes pane: four named behavior controls plus the main/sub-agent
 * model pools and their rotation style. Every option feeds the same
 * agent-config-change bridge the attribute plane uses, so the runtime plan
 * updates live.
 */
function AttributeStudio({ v2, open, lastTurn }: { v2: SettingsV2; open: (t: SettingsTab) => void; lastTurn: TurnBadge | null }) {
  const { plan } = useRuntimePlan();
  const [values, setValues] = useState<number[]>(() => ATTRIBUTE_NAMES.map((name) => Math.round(plan.attributes[name])));
  const [picks, setPicks] = useState<Record<string, string>>({});
  // Declutter: behavior controls are one tap away, not first paint.
  const [expanded, setExpanded] = useState(false);
  const labelPicks: Record<string, string> = {};
  for (const control of ATTRIBUTE_CONTROLS) {
    const opt = control.options.find((o) => o.id === picks[control.id]);
    if (opt) labelPicks[control.id] = opt.label;
  }
  const rotation = rotationFromRouting(v2.routing);
  const available = availablePoolModels(v2);
  const mainPool = materializePool(v2, rotation.main);
  const subPool = materializePool(v2, rotation.sub);

  const emit = useCallback((next: number[], presetId: string) => {
    const attrs: Record<string, number> = {};
    ATTRIBUTE_NAMES.forEach((name, i) => (attrs[name] = Math.round(next[i])));
    const cfg = { region: "Custom", presetId, values: Float32Array.from(next), attrs };
    window.getAgentConfig = () => cfg;
    window.dispatchEvent(new CustomEvent("agent-config-change", { detail: cfg }));
  }, []);

  const applyControl = (controlId: string, optionId: string) => {
    const next = controlOptionValues(values, controlId, optionId);
    if (!next) return;
    setValues(next);
    setPicks((p) => ({ ...p, [controlId]: optionId }));
    emit(next, controlId === "mode" ? optionId : "custom");
  };

  const savePools = (patch: PoolRoutingPatch) => updateRouting(poolRoutingPatch(patch));
  const commitPools = (main: ModelRef[], sub: ModelRef[]) => savePools({ modelPools: { main, sub } });

  const toggleModel = (which: "main" | "sub", ref: ModelRef) => {
    const list = which === "main" ? mainPool : subPool;
    const key = routeKey(ref);
    const next = list.some((r) => routeKey(r) === key) ? list.filter((r) => routeKey(r) !== key) : [...list, ref];
    if (which === "main") commitPools(next, subPool);
    else commitPools(mainPool, next);
  };

  const moveModel = (which: "main" | "sub", index: number, delta: number) => {
    const list = [...(which === "main" ? mainPool : subPool)];
    const to = index + delta;
    if (to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    if (which === "main") commitPools(list, subPool);
    else commitPools(mainPool, list);
  };

  const poolSection = (which: "main" | "sub", label: string, hint: string, list: ModelRef[]) => (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <span className="text-[10px] uppercase tracking-[0.14em] text-white/30">{label}</span>
        <span className="text-[10px] text-white/25">{list.length ? `${list.length} model${list.length === 1 ? "" : "s"}` : hint}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {list.map((ref, i) => (
          <span key={routeKey(ref)} className="chip" data-s="active" title={poolEntryLabel(v2, ref)}>
            <button type="button" aria-label={`Move ${poolEntryLabel(v2, ref)} up`} className="text-white/40 hover:text-white/80 disabled:opacity-20" disabled={i === 0} onClick={() => moveModel(which, i, -1)}>
              ‹
            </button>
            <span className="max-w-[150px] truncate">{poolEntryLabel(v2, ref)}</span>
            <button type="button" aria-label={`Remove ${poolEntryLabel(v2, ref)}`} className="text-white/40 hover:text-white/80" onClick={() => toggleModel(which, ref)}>
              ×
            </button>
          </span>
        ))}
        {!list.length && <span className="text-[11px] text-white/35">Auto</span>}
      </div>
      <select
        aria-label={`Add a model to ${label}`}
        className="h-7 w-full rounded-lg border border-white/10 bg-white/[0.03] px-2 text-[11.5px] text-white/70 outline-none"
        value=""
        onChange={(e) => {
          const ref = available.find((r) => routeKey(r) === e.target.value);
          if (ref) toggleModel(which, ref);
        }}
      >
        <option value="">Add model…</option>
        {available
          .filter((r) => !list.some((x) => routeKey(x) === routeKey(r)))
          .map((r) => (
            <option key={routeKey(r)} value={routeKey(r)}>
              {poolEntryLabel(v2, r)}
            </option>
          ))}
      </select>
    </div>
  );

  return (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-1.5 rounded-lg px-1 py-1.5 text-left hover:bg-white/[0.04]"
      >
        {expanded ? <ChevronDown size={12} className="flex-none text-white/35" /> : <ChevronRight size={12} className="flex-none text-white/35" />}
        <span className="text-[12px] font-medium text-white/80">Behavior &amp; models</span>
        <span className="min-w-0 truncate text-[11px] text-white/35">{behaviorSummary(labelPicks)}</span>
      </button>
      {expanded && (
      <div className="space-y-3 pt-2">
        {ATTRIBUTE_CONTROLS.map((control) => (
          <div key={control.id} className="space-y-1">
            <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">{control.label}</div>
            <div className="flex flex-wrap gap-1">
              {control.options.map((option) => (
                <button key={option.id} type="button" className="seg !h-7 !px-2.5 text-[11px]" data-on={picks[control.id] === option.id} onClick={() => applyControl(control.id, option.id)}>
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        ))}

        <div className="space-y-1">
          <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">Model Rotation</div>
          <div className="flex flex-wrap gap-1">
            {ROTATION_STYLE_INFO.map((style) => (
              <button key={style.id} type="button" title={style.description} className="seg !h-7 !px-2.5 text-[11px]" data-on={rotation.style === style.id} onClick={() => savePools({ rotationStyle: style.id })}>
                {style.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2 border-t border-white/[0.05] pt-2">
          {poolSection("main", "Main Agent", "all providers", mainPool)}
          {poolSection("sub", "Sub-Agent", "inherits main", subPool)}
          {!available.length && (
            <button type="button" className="text-[11px] text-white/40 underline-offset-2 hover:text-white/70 hover:underline" onClick={() => open("model")}>
              Configure a provider to choose models
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.05] pt-2 font-mono text-[10px] uppercase tracking-wide text-white/30">
          <span>{plan.tier.model}</span>
          <span>{plan.limits.maxTurns} turns</span>
          <span>{plan.reasoning.enabled ? plan.reasoning.effort + " thinking" : "no thinking"}</span>
          <span>{plan.trajectory.verificationPasses}× verify</span>
          {lastTurn && <span className="text-white/45">{formatTurnBadge(lastTurn)}</span>}
        </div>
      </div>
      )}
    </div>
  );
}

export default function Workspace() {
  const s = useSettings();
  const { state, link, hist, rate, refresh } = useDaemon(s);
  const agent = useAgent(undefined, { onVmReset: refresh });
  const v2 = useSettingsV2();
  const [accountOpen, setAccountOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab | null>(null);
  const [busy, setBusy] = useState(false);
  const [buildLine, setBuildLine] = useState("");
  const [error, setError] = useState("");
  const [dismissedLink, setDismissedLink] = useState("");
  const [inspector, setInspector] = useState<InspectorTab>("attributes");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mindOpen, setMindOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const touchX = useRef<number | null>(null);
  // One workspace-owned cursor (sessionId, runId, seq, blockIndex, mode):
  // log, work surface and inspector all read the same selection identity.
  const [cursor, setCursor] = useState<WorkspaceCursor>(() => liveCursor(null));
  const [mobileSurface, setMobileSurface] = useState<MobileSurface>("task");
  // Runner job IDs open their trajectory: select the run's first entry in replay.
  useEffect(() => {
    const onOpen = (ev: Event) => {
      const runId = (ev as CustomEvent<{ runId?: string }>).detail?.runId;
      if (!runId) return;
      const entry = agent.entries.find((e) => (e as { runId?: string }).runId === runId);
      if (entry) setCursor((c) => ({ ...selectEntry(c, agent.sessionId, entry as never), mode: "replay" as const }));
      setMobileSurface("task");
    };
    window.addEventListener("winkit:open-trajectory", onOpen);
    return () => window.removeEventListener("winkit:open-trajectory", onOpen);
  }, [agent.entries, agent.sessionId]);

  /* ── resizable columns (src/lib/panes.ts) ── */
  const [layout, setLayout] = useState<PaneLayout>(DEFAULT_LAYOUT);
  const layoutRef = useRef(layout);
  const [logCollapsed, setLogCollapsed] = useState(false);
  const [wide, setWide] = useState(false); // lg: log | VM | inspector side by side
  const rowRef = useRef<HTMLDivElement>(null);
  const snap = useRef<{ layout: PaneLayout; width: number }>({ layout: DEFAULT_LAYOUT, width: 0 });

  const applyLayout = useCallback((next: PaneLayout) => {
    layoutRef.current = next;
    setLayout(next);
  }, []);
  const persistLayout = useCallback(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, serializeLayout(layoutRef.current));
    } catch {}
  }, []);
  const resetPane = useCallback(
    (field: keyof PaneLayout) => {
      applyLayout({ ...layoutRef.current, [field]: DEFAULT_LAYOUT[field] });
      persistLayout();
    },
    [applyLayout, persistLayout],
  );
  const snapshot = useCallback((el: HTMLElement | null) => {
    snap.current = { layout: layoutRef.current, width: el?.clientWidth ?? 0 };
  }, []);
  const toggleLog = useCallback(() => {
    setLogCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem(LOG_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);
  const pickInspector = useCallback((t: InspectorTab) => {
    setInspector(t);
    try {
      localStorage.setItem(INSPECTOR_KEY, t);
    } catch {}
  }, []);

  useEffect(() => {
    const lg = window.matchMedia("(min-width: 1024px)");
    const sync = () => setWide(lg.matches);
    // Deferred a tick (LoadingScreen covers first paint) to keep SSR markup stable.
    const first = setTimeout(() => {
      try {
        applyLayout(parseLayout(localStorage.getItem(LAYOUT_KEY)));
        setLogCollapsed(localStorage.getItem(LOG_COLLAPSED_KEY) === "1");
        const saved = localStorage.getItem(INSPECTOR_KEY);
        if (saved && INSPECTOR_TABS.some((t) => t.id === saved)) setInspector(saved as InspectorTab);
      } catch {}
      sync();
    }, 0);
    lg.addEventListener("change", sync);
    // Keep the outer columns fitted to the row so the VM / Live Preview / Artifact stage
    // never gets squeezed out and side content never bleeds under it.
    const fit = () => {
      const width = rowRef.current?.clientWidth ?? 0;
      if (!width || !lg.matches) return;
      const cur = layoutRef.current;
      const next = clampLayout(cur, width);
      if (next.sidebar !== cur.sidebar || next.grid !== cur.grid) applyLayout(next);
    };
    const fitTimer = setTimeout(fit, 0);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    if (ro && rowRef.current) ro.observe(rowRef.current);
    window.addEventListener("resize", fit);
    return () => {
      clearTimeout(first);
      clearTimeout(fitTimer);
      lg.removeEventListener("change", sync);
      ro?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [applyLayout]);

  if (cursor.sessionId !== agent.sessionId) setCursor((c) => switchSession(c, agent.sessionId));
  const auto = useAutoCompute({
    link,
    state,
    refresh,
    onStatus: ({ busy: b, line, error: e }) => {
      setBusy(b);
      if (line !== undefined) setBuildLine(line);
      if (e !== undefined) setError(e);
    },
  });

  // Funnel: connect once per mount when the daemon link first comes online.
  const connectEmitted = useRef(false);
  useEffect(() => {
    if (link !== "online" || connectEmitted.current) return;
    connectEmitted.current = true;
    emitMetric(getSettings(), link, "connect");
  }, [link]);

  // Move connector secrets saved by older versions from localStorage into the host vault.
  useEffect(() => {
    if (link !== "online") return;
    void refreshConnectors(getSettings()).then((state) => (state ? migrateLegacyConnectorSecrets(getSettings()) : 0));
  }, [link]);

  // Deep link from legacy /admin: /?settings=model opens provider settings.
  useEffect(() => {
    const id = setTimeout(() => {
      const t = new URLSearchParams(window.location.search).get("settings");
      if (t === "model" || t === "compute" || t === "tools" || t === "account") setTab(t);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  // pairing link from the daemon: /#pair=<token>
  useEffect(() => {
    const m = window.location.hash.match(/pair=([A-Za-z0-9_-]+)/);
    if (!m) return;
    history.replaceState(null, "", window.location.pathname + window.location.search);
    // One-time pairing codes are exchanged for a scoped session token.
    pairDaemon(getSettings().daemonUrl, m[1])
      .then((token) => updateSettings({ daemonToken: token }))
      .catch(() => setError("Pairing failed — the link may have expired, or the daemon is unreachable."));
  }, []);

  const bootVm = useCallback(async () => {
    auto.markUserStarted();
    setBusy(true);
    setError("");
    setBuildLine("");
    try {
      const err = await startVm(getSettings(), setBuildLine);
      if (err) {
        setError(err);
        return false;
      }
      refresh();
      return true;
    } catch {
      setError("Daemon unreachable");
      return false;
    } finally {
      setBusy(false);
    }
  }, [auto, refresh]);

  const stopVm = useCallback(async () => {
    auto.markUserStopped();
    agent.stop();
    const cur = getSettings();
    // post() carries the workspace header (and the VPS proxy routing) so the right VM is stopped.
    await post(cur, "/vm/stop");
    refresh();
  }, [agent, auto, refresh]);

  /** Resolves true only when the run was dispatched; false when gated (prompt kept pending). */
  const onSend = useCallback(
    async (prompt: string, atts: Attachment[], opts: { freshSession?: boolean } = {}): Promise<boolean> => {
      const cur = getSettings();
      const hasProfile = !!v2.activeProfileId && !!v2.profiles[v2.activeProfileId];
      if (!hasProfile && cur.provider !== "custom" && !cur.apiKey) {
        // First-run dead end, fixed: keep the typed prompt AND attachments and
        // let onboarding offer them back verbatim once a model is connected.
        setPendingPrompt(prompt);
        setPendingAttachments(atts);
        let dismissed = false;
        try {
          dismissed = JSON.parse(localStorage.getItem("winkit.ignition.v1") || "{}").status === "dismissed";
        } catch {}
        if (dismissed) setTab("model");
        return false;
      }
      if (link !== "online") {
        setPendingPrompt(prompt);
        setPendingAttachments(atts);
        setTab("compute");
        return false;
      }
      // Runner-first daemon executes headlessly: never boot Docker/VM for a
      // send when the runner is enabled. Legacy VM daemons keep boot-on-send.
      const runnerReady = !!state?.runner?.runnerEnabled;
      if (!runnerReady && state?.vm !== "running" && !(await bootVm())) {
        setPendingPrompt(prompt);
        setPendingAttachments(atts);
        return false;
      }
      // Fresh-session launches (playbooks) reset only once every gate has
      // passed, so a gated send never wipes the current conversation view;
      // the previous session stays in history either way.
      if (opts.freshSession && agent.entries.length > 0) {
        agent.reset();
        // send() reads the entry/context refs for its brain context; yield one
        // macrotask so the cleared log is committed before the new run is prepared.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      agent.send(prompt, atts);
      const startMetric = nextTaskStartMetric();
      if (startMetric) emitMetric(cur, link, startMetric);
      return true;
    },
    [agent, bootVm, link, state?.vm, state?.runner?.runnerEnabled, v2],
  );

  /**
   * Playbook host wiring: start a fresh session/run with the compiled brief
   * through the same gated send path as the composer. Clipboard is only the
   * fallback (daemon unreachable, run in flight, or send gated).
   */
  const onPlaybookLaunch = useCallback(
    async (launch: PlaybookLaunch) => {
      const outcome = await launchPlaybook(launch, {
        daemonOnline: link === "online",
        // The daemon registry is the truth: a workspace run is exclusive, so a
        // run from another tab, session or runner job blocks a new one even
        // when this agent's local `running` flag is idle.
        running: agent.running || !!state?.running,
        startRun: (prompt) => onSend(prompt, [], { freshSession: true }),
        copyBrief: async (prompt) => {
          try {
            await navigator.clipboard.writeText(prompt);
            return true;
          } catch {
            return false;
          }
        },
      });
      if (outcome.status === "started") setTab(null);
      return outcome;
    },
    [agent.running, link, onSend, state?.running],
  );

  /* ── spoken summary: read the result aloud when a run finishes (opt-in
     toggle in the composer, persisted in localStorage) ── */
  const entriesRef = useRef(agent.entries);
  useEffect(() => { entriesRef.current = agent.entries; });
  const wasRunning = useRef(false);
  useEffect(() => {
    if (agent.running) {
      wasRunning.current = true;
      cancelSpeech(window); // a new run silences the previous summary
      return;
    }
    if (!wasRunning.current) return;
    wasRunning.current = false;
    const lastKind = [...entriesRef.current].reverse().find((e) => e.kind === "assistant" || e.kind === "error")?.kind;
    const outcome = lastKind === "error" ? "error" : "success";
    emitMetric(getSettings(), link, "run_finished", { outcome });
    // Local-only counter behind FeedbackPanel's post-second-task interview
    // prompt; success uses the same proxy as run_finished above. Without
    // this call secondTaskDone() could never become true.
    if (outcome === "success") recordTaskCompleted();
    if (!loadSpokenSummaryPref(window.localStorage)) return;
    // Brief settle so the final assistant entry lands before we pick the text.
    const t = setTimeout(() => {
      const text = spokenSummary(entriesRef.current);
      if (text) speakText(window, text);
    }, 600);
    return () => clearTimeout(t);
  }, [agent.running, link]);
  useEffect(() => () => cancelSpeech(window), []);

  const open = useCallback((t: SettingsTab) => setTab(t), []);
  const simple = s.uiMode === "simple";

  const hasProvider = (!!v2.activeProfileId && !!v2.profiles[v2.activeProfileId]) || !!s.apiKey || s.provider === "custom";

  /* ── command palette (⌘K): every workspace action behind one search field ── */
  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const settings: { id: SettingsTab; label: string; hint: string; icon: ReactNode }[] = [
      { id: "model", label: "Model & providers", hint: "Profiles, keys, routing", icon: <Cpu size={12} /> },
      { id: "compute", label: "Compute & VM", hint: "Paired machine, limits, workspace", icon: <Monitor size={12} /> },
      { id: "tools", label: "Tools & connectors", hint: "MCP servers, connectors, catalog", icon: <Globe size={12} /> },
      { id: "account", label: "Account", hint: "Sign in, profile, workspace", icon: <Settings2 size={12} /> },
    ];
    return [
      { id: "new-session", group: "Session", label: "New session", hint: "Clear the log and start fresh", icon: <Plus size={12} />, shortcut: "Alt N", run: () => agent.reset() },
      { id: "session-history", group: "Session", label: "Session history", hint: "Switch, rename, pin, archive or branch", icon: <History size={12} />, run: () => setHistoryOpen(true) },
      { id: "saved-runs", group: "Session", label: "Saved runs & replay", hint: "Past runs, replay, saved work, share links", icon: <History size={12} />, run: () => setRunsOpen(true) },
      { id: "focus-prompt", group: "Session", label: "Focus prompt", hint: "Jump to the composer", icon: <CornerDownLeft size={12} />, run: () => inputRef.current?.focus() },
      { id: "keyboard-shortcuts", group: "Session", label: "Keyboard shortcuts", hint: "Every binding that actually works", icon: <Keyboard size={12} />, keywords: "keys hotkeys help", shortcut: "?", run: () => setShortcutsOpen(true) },
      ...settings.map((t) => ({
        id: `settings-${t.id}`,
        group: "Settings",
        label: t.label,
        hint: t.hint,
        icon: t.icon,
        keywords: "preferences configure",
        run: () => setTab(t.id),
      })),
      {
        id: "view-mode",
        group: "View",
        label: simple ? "Switch to full view" : "Switch to simple view",
        hint: simple ? "Telemetry, context and attributes" : "VM, composer and log only",
        icon: <Layers size={12} />,
        run: () => updateSettings({ uiMode: simple ? "full" : "simple" }),
      },
      ...(wide
        ? [
            {
              id: "toggle-log",
              group: "View",
              label: logCollapsed ? "Expand conversation log" : "Collapse conversation log",
              hint: "More room for the VM stage",
              icon: <PanelLeftOpen size={12} />,
              run: toggleLog,
            },
          ]
        : []),
      ...INSPECTOR_TABS.map((t, i) => ({
        id: `inspector-${t.id}`,
        group: "Inspector",
        label: `Show ${t.label}`,
        hint: t.title,
        icon: t.icon,
        shortcut: wide && !simple ? `Alt ${i + 1}` : undefined,
        run: () => pickInspector(t.id),
      })),
      state?.vm === "running"
        ? { id: "vm-stop", group: "Compute", label: "Stop VM", hint: "Shut down the running workspace VM", icon: <Square size={12} />, run: () => void stopVm() }
        : { id: "vm-start", group: "Compute", label: "Start VM", hint: "Boot the workspace VM", icon: <Play size={12} />, run: () => void bootVm() },
      { id: "vm-settings", group: "Compute", label: "Compute settings", hint: "Resource limits and paired machine", icon: <Gauge size={12} />, run: () => setTab("compute") },
      ...STARTERS.map((st) => ({
        id: `starter-${st.label}`,
        group: "Start a task",
        label: st.label,
        hint: st.hint,
        keywords: st.prompt,
        icon: st.icon,
        run: () => void onSend(st.prompt, []),
      })),
    ];
  }, [agent, simple, wide, logCollapsed, state?.vm, pickInspector, toggleLog, bootVm, stopVm, onSend]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setMindOpen((o) => !o);
        return;
      }
      if (isCmdEnter(e)) {
        e.preventDefault();
        inputRef.current?.focus();
        return;
      }
      if (e.key === "Escape") {
        const act = escAction({ overlayOpen: paletteOpen || shortcutsOpen || mindOpen || historyOpen || runsOpen || accountOpen, running: agent.running });
        if (act === "stop") { e.preventDefault(); agent.stop(); return; }
        if (act === "close") return; // overlay owns Esc
      }
      if (isShortcutsToggle(e, isEditableTarget(e.target as HTMLElement | null))) {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((o) => !o);
        return;
      }
      if (!e.altKey || mod || e.shiftKey) return;
      // Leave text editing alone: option/alt chords type characters in inputs.
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.code === "KeyN") {
        e.preventDefault();
        agent.reset();
        return;
      }
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit && wide && !simple) {
        const tabDef = INSPECTOR_TABS[Number(digit[1]) - 1];
        if (tabDef) {
          e.preventDefault();
          pickInspector(tabDef.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agent, wide, simple, pickInspector, paletteOpen, shortcutsOpen, mindOpen, historyOpen, runsOpen, accountOpen]);

  /* ── error banners ── */
  const autoStatus =
    auto.autoStarting || (auto.phase === "starting" && busy)
      ? auto.statusText
      : auto.phase === "signin" && link !== "online"
        ? auto.statusText
        : "";
  const linkInfo = autoStatus ? null : linkErrorInfo(link, state?.dockerError);
  const linkKey = `${link}:${state?.dockerError ?? ""}`;
  const errorInfo = error ? classifyError(error, "vm-boot") : null;
  // The link banner already explains daemon/auth failures; don't stack a duplicate.
  const showError = !!errorInfo && !(linkInfo && (errorInfo.kind === "daemon-unreachable" || errorInfo.kind === "auth"));
  const bannerAction = (info: NonNullable<typeof linkInfo>) => () => {
    if (info.action === "open-compute") setTab("compute");
    else if (info.action === "open-model") setTab("model");
    else if (info.action === "retry") void bootVm();
    else refresh();
  };

  return (
    <>
      <LoadingScreen />
      <div className="flex h-dvh w-full max-w-full min-w-0 flex-col gap-3 overflow-x-clip p-4 pt-3 max-lg:h-auto max-lg:min-h-dvh max-lg:p-3">
        <TopBar
          s={s}
          link={link}
          state={state}
          open={open}
          lastRttMs={hist.lat[hist.lat.length - 1] ?? null}
          onAccount={() => setAccountOpen(true)}
          onPalette={() => setPaletteOpen(true)}
          notifySlot={
            <RunNotifications
              entries={agent.entries}
              running={agent.running}
              sessionId={agent.sessionId}
              sessionTitle={agent.sessionTitle}
              daemonRuns={state?.runs}
              link={link}
            />
          }
        />
        {linkInfo && dismissedLink !== linkKey && (
          <ErrorBanner info={linkInfo} onAction={bannerAction(linkInfo)} onDismiss={() => setDismissedLink(linkKey)} />
        )}
        {showError && errorInfo && (
          <ErrorBanner info={errorInfo} onAction={bannerAction(errorInfo)} onDismiss={() => setError("")} />
        )}
        {/* One stage, many lenses: center trajectory+composer, VM
            only in the right lens, context/memory cards in Mind (Cmd+M). */}
        <div ref={rowRef} className="flex min-h-0 flex-1 max-lg:flex-col"
          onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
          onTouchEnd={(e) => {
            const x0 = touchX.current; touchX.current = null;
            const x1 = e.changedTouches[0]?.clientX;
            if (x0 === null || x1 === undefined || Math.abs(x1 - x0) < 64) return;
            const order: MobileSurface[] = ["task", "computer", "mind"];
            const i = order.indexOf(mobileSurface);
            const next = order[Math.min(2, Math.max(0, i + (x1 < x0 ? 1 : -1)))];
            if (next === "mind") setMindOpen(true); else { setMindOpen(false); setMobileSurface(next); }
          }}>
          {!simple && (
            <LeftRail
              currentSessionId={agent.sessionId}
              activeSessionIds={(state?.runs ?? []).map((r) => r.sessionId)}
              running={agent.running}
              onNewTask={agent.reset}
              onOpenSession={(id) => void agent.switchSession(id)}
              onMind={() => setMindOpen(true)}
              onRuns={() => setRunsOpen(true)}
              onHistory={() => setHistoryOpen(true)}
              onSettings={() => setTab("model")}
            />
          )}
          <main className={`flex min-h-0 min-w-0 flex-1 flex-col ${mobileSurface !== "task" ? "max-lg:hidden" : ""}`} aria-label="Task stage">
            {!simple && <Telemetry state={state} link={link} hist={hist} rate={rate} persistence={s.vmPersistence} />}
            <div className="mt-2"><DashboardStateStrip running={agent.running} /></div>
            <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
              <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <ActivityLog
                  entries={agent.entries}
                  running={agent.running}
                  stats={agent.stats}
                  showCost={s.provider === "anthropic"}
                  onReset={agent.reset}
                  onRestored={agent.noteRollback}
                  watchdogVerdict={agent.watchdogVerdict}
                  cursor={cursor}
                  onCursor={setCursor}
                  sessionId={agent.sessionId}
                  starters={STARTERS}
                  onStarter={(prompt) => void onSend(prompt, [])}
                  onRetry={() => { const last = [...agent.entries].reverse().find((e) => e.kind === "user"); if (last) void onSend(last.text, []); }}
                />
              </div>
              <CheckpointTimeline entries={agent.entries} sessionId={agent.sessionId} running={agent.running} onRestored={agent.noteRollback} />
              <TimeTravelBar sessionId={agent.sessionId} onOpenSession={(id) => void agent.switchSession(id)} />
            </div>
            <OnboardingChecklist
              link={link}
              hasProvider={hasProvider}
              entriesCount={agent.entries.length}
              vmRunning={state?.vm === "running"}
              runnerReady={!!state?.runner?.runnerEnabled}
              onPair={() => setTab("compute")}
              onProvider={() => setTab("model")}
              onFirstTask={() => inputRef.current?.focus()}
            />
            <div className="h-3 flex-none" />
            <InputBar running={agent.running} onSend={onSend} onStop={agent.stop} textareaRef={inputRef} />
          </main>
          {wide && !simple && (
            <SplitHandle
              orientation="vertical"
              label="Resize lens pane"
              onDragStart={() => snapshot(rowRef.current)}
              onDrag={(d) => applyLayout({ ...layoutRef.current, grid: gridFromDrag(snap.current.layout.grid, d, snap.current.width) })}
              onDragEnd={persistLayout}
              onReset={() => resetPane("grid")}
            />
          )}
          {!simple && (
            <div
              className={`relative min-h-0 min-w-0 overflow-hidden max-lg:mt-3 max-lg:flex-1 lg:flex-none ${mobileSurface !== "computer" ? "max-lg:hidden" : ""}`}
              style={wide ? { width: layout.grid } : undefined}
              aria-label="VM lens"
            >
              <div className="flex h-full min-h-0 flex-col gap-2">
                <div className="min-h-[240px] flex-1">
                  <LensPane entries={agent.entries} running={agent.running} state={state} settings={s} />
                </div>
                <div className="flex max-h-[42%] min-h-0 flex-col [&>section]:min-h-0 [&>section]:flex-1">
                  <Inspector
                    tab={inspector}
                    setTab={pickInspector}
                    ctx={agent.ctx}
                    entries={agent.entries}
                    running={agent.running}
                    sessionId={agent.sessionId}
                    state={state}
                    v2={v2}
                    open={open}
                    lastTurn={[...agent.entries].reverse().find((e) => e.turn)?.turn ?? null}
                    persistSupply={supplyFromEndpoint(s.baseUrl, !!s.apiKey)}
                    persistMeasured={measuredFromTotals(agent.stats)}
                    settings={s}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
        <nav className="sticky bottom-2 z-40 flex gap-1 rounded-[14px] border border-white/[0.08] bg-[#0a0a09]/90 p-1 pb-[env(safe-area-inset-bottom)] backdrop-blur max-lg:order-last lg:hidden" role="tablist" aria-label="Workspace surface">
          {MOBILE_SURFACES.map((m) => (
            <button key={m.id} role="tab" aria-selected={m.id === "mind" ? mindOpen : mobileSurface === m.id && !mindOpen} data-on={m.id === "mind" ? mindOpen : mobileSurface === m.id && !mindOpen}
              className="seg flex-1 !h-11 text-[12px]"
              onClick={() => { if (m.id === "mind") setMindOpen(true); else { setMindOpen(false); setMobileSurface(m.id); } }}>{m.label}</button>
          ))}
        </nav>
        {accountOpen && <AuthModal onClose={() => setAccountOpen(false)} />}
        {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} commands={paletteCommands} />}
        <RunsLibrary open={runsOpen} onClose={() => setRunsOpen(false)} />
        <SharedRunView />
        {shortcutsOpen && (
          <ShortcutsOverlay
            onClose={() => setShortcutsOpen(false)}
            shortcuts={buildShortcuts({
              mac: typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent),
              inspectorTabs: wide && !simple ? INSPECTOR_TABS.map((t) => t.label) : null,
            })}
          />
        )}
        <SessionHistory
          open={historyOpen}
          currentSessionId={agent.sessionId}
          onClose={() => setHistoryOpen(false)}
          onOpenSession={(id) => void agent.switchSession(id)}
        />
        <Onboarding
          signals={{ hasProvider, linkOnline: link === "online", vmRunning: state?.vm === "running", runnerReady: !!state?.runner?.runnerEnabled, hasRun: agent.entries.length > 0 }}
          link={link}
          vm={state?.vm ?? "off"}
          vmBusy={busy}
          daemonHardware={daemonHardware(state)}
          pendingPrompt={pendingPrompt}
          onStartVm={() => void bootVm()}
          onQueuePrompt={(prompt) => { setPendingPrompt(prompt); setPendingAttachments([]); }}
          onRunPrompt={(prompt) => void onSend(prompt, [])}
          onRunPending={() => {
            const prompt = pendingPrompt;
            const atts = pendingAttachments;
            setPendingPrompt("");
            setPendingAttachments([]);
            if (prompt) void onSend(prompt, atts);
          }}
          onOpenCompute={() => setTab("compute")}
          settings={s}
        />
        {mindOpen && <MindDrawer entries={agent.entries} running={agent.running} sessionId={agent.sessionId} ctx={agent.ctx} state={state} onClose={() => setMindOpen(false)} />}
        {tab && <SettingsDrawer s={s} tab={tab} setTab={setTab} onClose={() => setTab(null)} link={link} state={state} refresh={refresh} used={agent.used} onPlaybookLaunch={onPlaybookLaunch} />}
      </div>
    </>
  );
}
