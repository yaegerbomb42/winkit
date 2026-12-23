"use client";

/**
 * Landing → first task (focus-plan implementation; mirror firstTask.ts +
 * its tool-calling measure UI preserved in lib/tests — coordinator to union): one input bar, three example tasks, two model lanes
 * (local Ollama recommended, or bring your own key), a hardware-aware VM
 * size picker, and honest detect → model → VM → ready progress. Reuses the
 * ignition funnel (skip is permanent, returning users never see it), the
 * existing paste-a-key connect path, the Ollama connector route/discovery,
 * and the existing pairing flow (Compute settings) — nothing duplicated.
 * Unwired or unreachable steps say so; no fake success states.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ChevronRight, Cpu, KeyRound, Loader2, Monitor, Rocket, TriangleAlert, X } from "lucide-react";
import {
  FREE_PATHS,
  FUNNEL_KEY,
  completeStep,
  dismissFunnel,
  finishFunnel,
  parseFunnel,
  serializeFunnel,
  shouldShowOnboarding,
  syncFunnel,
  verifiedInfo,
  type FunnelSignals,
  type FunnelState,
  type ProviderErrorInfo,
} from "@/lib/ignition";
import { detectByoKeys } from "@/lib/providers/byokey";
import {
  EXAMPLE_TASKS,
  HELPER_PROFILE_KEY,
  MANUAL_RAM_TIERS,
  UNKNOWN_HARDWARE,
  deriveSetupProgress,
  hardwareSummary,
  manualHardware,
  modelGuidance,
  parseHelperProfile,
  recommendVmSize,
  setupReady,
  vmSizeChoices,
  type HardwareProfile,
  type ModelLane,
  type OllamaStatus,
  type VmSizeId,
} from "@/lib/landing";
import { discoverOllama, ollamaChatModels, ollamaOpenAiBase, ollamaProfilePayload, type OllamaModel } from "@/lib/connectors/ollama";
import { connectByoKey, refreshProfiles, saveProfile } from "@/lib/settingsV2";
import { updateSettings } from "@/lib/settings";
import type { Link } from "@/lib/daemon";
import type { Settings } from "@/lib/settings";
import { LANDING_EXPERIMENT_ID, LANDING_VARIANTS, assignLandingVariant, landingVote, recordLandingVote, type LandingVariantId } from "@/lib/experiments";
import { emitPublicMetric } from "@/lib/metricsClient";

export type OnboardingProps = {
  signals: FunnelSignals;
  link: Link;
  vm: string;
  vmBusy: boolean;
  /** Hardware reported by the paired daemon, when paired. */
  daemonHardware: HardwareProfile | null;
  /** A prompt the user already typed — never discarded, offered back. */
  pendingPrompt: string;
  onStartVm: () => void;
  onRunPending: () => void;
  onQueuePrompt: (prompt: string) => void;
  onRunPrompt: (prompt: string) => void;
  onOpenCompute: () => void;
  /**
   * Persistent Mode seam (mirror first-task lane): the engine coordinator
   * mounts their toggle + time-budget control here (between size picker and
   * Start). The landing lane does not implement engine/governor/UI for it.
   */
  persistentControls?: ReactNode;
  /** Reflects their toggle in progress copy only. */
  persistentBudgetMinutes?: number | null;
  /** Settings for flag-gated funnel emission (landing variant/vote); optional. */
  settings?: Settings;
};

const loadFunnel = (): FunnelState => {
  try {
    return parseFunnel(localStorage.getItem(FUNNEL_KEY));
  } catch {
    return parseFunnel(null);
  }
};

const persist = (s: FunnelState) => {
  try {
    localStorage.setItem(FUNNEL_KEY, serializeFunnel(s));
  } catch (e) {
    console.warn("winkit: onboarding funnel not persisted (storage unavailable)", e);
  }
};

const loadHelperHardware = (): HardwareProfile | null => {
  try {
    return parseHelperProfile(localStorage.getItem(HELPER_PROFILE_KEY));
  } catch {
    return null;
  }
};

export function Onboarding(props: OnboardingProps) {
  const { signals, link, vm, vmBusy, pendingPrompt } = props;
  const [funnel, setFunnel] = useState<FunnelState | null>(null);
  const [lane, setLane] = useState<ModelLane>("ollama");
  const [task, setTask] = useState("");
  const [queued, setQueued] = useState(false);
  const [variant] = useState<LandingVariantId>(() => assignLandingVariant());
  const [voted, setVoted] = useState<LandingVariantId | null>(() => landingVote());
  useEffect(() => {
    if (props.settings) emitPublicMetric(props.settings, "visit", { experiment: LANDING_EXPERIMENT_ID, variant });
    // once per mount: variant is sticky, link/settings identity churn must not re-count visits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [paste, setPaste] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<ProviderErrorInfo | null>(null);
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>("unchecked");
  const [ollamaModels, setOllamaModels] = useState<OllamaModel[]>([]);
  const [ollamaModel, setOllamaModel] = useState<string | null>(null);
  const [helperHardware, setHelperHardware] = useState<HardwareProfile | null>(null);
  const [manualRam, setManualRam] = useState<number | null>(null);
  const [size, setSize] = useState<VmSizeId | null>(null);
  const detectStarted = useRef(false);
  const explicitSetup = pendingPrompt.trim().length > 0 || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("setup") === "1");

  const hardware: HardwareProfile =
    helperHardware ?? props.daemonHardware ?? (manualRam ? manualHardware(manualRam) : UNKNOWN_HARDWARE);
  const recommendedSize = recommendVmSize(hardware);
  const selectedSize = size ?? recommendedSize;
  const sizeChoices = useMemo(() => vmSizeChoices(hardware, lane), [hardware, lane]);
  const selectedChoice = sizeChoices.find((c) => c.id === selectedSize) ?? sizeChoices[1];

  const setupSignals = {
    lane,
    ollama: ollamaStatus,
    ollamaModel: signals.hasProvider ? ollamaModel : null,
    hasProvider: signals.hasProvider,
    linkOnline: link === "online",
    vm,
    vmBusy,
    runnerReady: !!signals.runnerReady,
  };
  const progress = deriveSetupProgress(setupSignals);
  const ready = setupReady(setupSignals);

  // Load once, then keep reality (provider/VM/run) synced into the funnel.
  useEffect(() => {
    const t = setTimeout(() => {
      setFunnel((cur) => syncFunnel(cur ?? loadFunnel(), signals));
      setHelperHardware(loadHelperHardware());
      // Bridge (seam 1): cache the daemon-reported helper profile so a
      // hosted page (no daemon state yet) sizes from real hardware too.
      if (props.daemonHardware?.source === "helper") {
        try {
          localStorage.setItem(HELPER_PROFILE_KEY, JSON.stringify(props.daemonHardware));
        } catch (e) {
          console.warn("winkit: helper profile not cached (storage unavailable)", e);
        }
      }
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals.hasProvider, signals.linkOnline, signals.vmRunning, signals.hasRun]);

  useEffect(() => {
    if (funnel) persist(funnel);
  }, [funnel]);

  // Esc = skip (same permanent dismiss as the X), so the modal never traps.
  useEffect(() => {
    if (!funnel || !shouldShowOnboarding(funnel, signals, explicitSetup)) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFunnel(dismissFunnel(funnel)); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [funnel, signals, explicitSetup]);

  const detected = useMemo(() => detectByoKeys(paste, { endpoint }), [paste, endpoint]);
  const parsed = detected.candidates;

  /** Detect Ollama: server connector route first, direct browser probe as fallback. */
  const detectOllama = async () => {
    setOllamaStatus("checking");
    let models: OllamaModel[] | null = null;
    try {
      const r = await fetch("/api/connectors/ollama", { credentials: "same-origin", cache: "no-store" });
      let j: { online?: boolean; models?: OllamaModel[] } | null = null;
      try { j = (await r.json()) as { online?: boolean; models?: OllamaModel[] } | null; }
      catch { j = null; } // non-JSON: treated as no server answer, direct probe below
      if (r.ok && j) models = j.online ? (j.models ?? []).filter((m) => !m.capabilities?.embedding) : [];
      // Server reachable but Ollama offline there: still try the browser's own
      // localhost — on a hosted page the server is not the user's machine.
      if (models !== null && models.length === 0) models = null;
    } catch (e) {
      console.warn("winkit: server Ollama detect failed, trying direct browser probe", e);
    }
    if (models === null) {
      let direct: Awaited<ReturnType<typeof discoverOllama>> | null = null;
      try { direct = await discoverOllama({ timeoutMs: 2500 }); }
      catch (e) { console.warn("winkit: direct Ollama probe failed", e); }
      models = direct?.online ? ollamaChatModels(direct) : null;
      if (direct?.online && models !== null && models.length === 0) {
        setOllamaModels([]);
        setOllamaStatus("online-no-models");
        return;
      }
    }
    if (models === null) {
      setOllamaModels([]);
      setOllamaStatus("offline");
      return;
    }
    if (!models.length) {
      setOllamaModels([]);
      setOllamaStatus("online-no-models");
      return;
    }
    setOllamaModels(models);
    // Prefer a tool-calling model — the agent loop needs tools to do real work.
    setOllamaModel((cur) => cur ?? models.find((m) => m.capabilities?.tools)?.id ?? models[0].id);
    setOllamaStatus("online");
  };

  // Auto-detect once on first show (Ollama is the recommended lane).
  useEffect(() => {
    if (!funnel || detectStarted.current || signals.hasProvider) return;
    if (!shouldShowOnboarding(funnel, signals, explicitSetup)) return;
    detectStarted.current = true;
    const t = setTimeout(() => void detectOllama(), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [funnel, signals.hasProvider]);

  if (!funnel || !shouldShowOnboarding(funnel, signals, explicitSetup)) return null;
  const update = (next: FunnelState) => setFunnel(next);

  const applySize = () => {
    const p = selectedChoice.preset;
    updateSettings({ vmPreset: p.id, cpus: p.cpus, memGb: p.memGb, diskGb: p.diskGb, computeAuto: false });
  };

  const startVm = () => {
    applySize();
    props.onStartVm();
  };

  /** Input bar: live immediately when ready; otherwise the task is kept, not lost. */
  const submitTask = (prompt: string) => {
    const text = prompt.trim();
    if (!text) return;
    if (ready) {
      update(finishFunnel(funnel));
      props.onRunPrompt(text);
    } else {
      props.onQueuePrompt(text);
      setTask(text);
      setQueued(true);
    }
  };

  /** Connect the picked Ollama model through the existing profile paths. */
  const connectOllama = async () => {
    if (!ollamaModel || busy) return;
    setBusy(true);
    setInfo(null);
    try {
      const ordered = [ollamaModel, ...ollamaModels.map((m) => m.id).filter((id) => id !== ollamaModel)];
      let registered = false;
      try {
        const r = await fetch("/api/connectors/ollama", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ models: ordered, activate: true }),
        });
        let j: { profile?: unknown } | null = null;
        try { j = (await r.json()) as { profile?: unknown } | null; }
        catch { j = null; } // non-JSON: registration unconfirmed, fallback below
        registered = r.ok && !!j?.profile;
        if (registered) {
          try { await refreshProfiles(); }
          catch (e) { console.warn("winkit: profile refresh after Ollama register failed", e); }
        }
      } catch (e) {
        console.warn("winkit: server Ollama register failed, trying profile save", e);
      }
      if (!registered) {
        const saved = await saveProfile({ ...ollamaProfilePayload({ models: ordered, model: ollamaModel }) }).catch(() => ({ error: "unreachable" }));
        registered = !saved.error;
      }
      if (!registered) {
        // Static/hosted page with no machine setup service: keep the choice
        // in this browser's settings (custom local endpoint) and say exactly that.
        updateSettings({ provider: "custom", baseUrl: ollamaOpenAiBase(), model: ollamaModel });
        setInfo({
          kind: "unreachable",
          title: `${ollamaModel} saved in this browser.`,
          action: "The machine setup step wasn't reachable from this page, so the local endpoint is stored in this browser instead. Pair your machine to run tasks.",
          verdict: "Unchecked",
        });
      } else {
        setInfo(verifiedInfo("Ollama (Local)", ollamaModels.length));
      }
      update(completeStep(funnel, "provider"));
      if (vm !== "running" && link === "online" && !signals.runnerReady) startVm();
    } finally {
      setBusy(false);
    }
  };

  /** BYO key: detect → validate → vault-save server-side in one request
   *  (POST /api/providers/byokey). Rejected (401) / no-credit (402) keys are
   *  not saved; the paste stays put so a truncated copy can be fixed. */
  const connectKey = async () => {
    if (!parsed.length || detected.error || busy) return;
    setBusy(true);
    setInfo(null);
    try {
      const res = await connectByoKey(paste, { endpoint: endpoint.trim() || undefined });
      const first = res.results[0];
      // The daemon can answer with a plain error string (e.g. "invalid
      // body"); render that plainly instead of "undefined. undefined
      // undefined".
      const info = first?.info ?? (typeof res.error === "string"
        ? { kind: "unknown", title: res.error, action: "Try again, or add the provider from Settings.", verdict: "Unchecked" }
        : res.error);
      if (info) {
        setInfo({
          kind: (info.kind === "verified" ? "unknown" : info.kind) as ProviderErrorInfo["kind"],
          title: info.title,
          action: info.action,
          verdict: info.verdict,
        });
      }
      if (res.results.some((r) => r.saved)) {
        setPaste("");
        setEndpoint("");
        update(completeStep(funnel, "provider"));
        if (vm !== "running" && link === "online" && !signals.runnerReady) startVm();
      }
    } catch (e) {
      console.warn("winkit: BYO key connect failed", e);
      setInfo({
        kind: "unreachable",
        title: "Couldn't reach the daemon to test that key.",
        action: "Check that the daemon is running (pair your machine), then try again.",
        verdict: "Unchecked",
      });
    } finally {
      setBusy(false);
    }
  };

  const laneCard = (id: ModelLane, title: string, badge: string | null, blurb: string) => (
    <button
      key={id}
      role="radio"
      aria-checked={lane === id}
      onClick={() => setLane(id)}
      className={`rounded-2xl border px-3.5 py-3 text-left transition ${
        lane === id ? "border-teal-200/30 bg-teal-300/[0.05]" : "border-white/[0.07] bg-white/[0.02] hover:border-white/[0.14]"
      }`}
    >
      <span className="flex items-center gap-2 text-[12.5px] font-medium text-white/90">
        {id === "ollama" ? <Cpu size={13} className="text-teal-200/80" /> : <KeyRound size={13} className="text-white/50" />}
        {title}
        {badge && <span className="chip" data-s="active">{badge}</span>}
      </span>
      <span className="mt-1 block text-[11px] leading-relaxed text-white/40">{blurb}</span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Get started with Winkit">
      <div className="glass max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-[24px] p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-medium text-white/90">
              <Rocket size={15} className="text-teal-200/80" /> {LANDING_VARIANTS[variant].headline}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-white/40">{LANDING_VARIANTS[variant].sub}</p>
            {voted === null ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-white/35">
                <span>Which sounds most useful?</span>
                {(Object.keys(LANDING_VARIANTS) as LandingVariantId[]).map((id) => (
                  <button
                    key={id}
                    className="chip transition hover:border-white/[0.2]"
                    onClick={() => {
                      recordLandingVote(id);
                      setVoted(id);
                      if (props.settings) emitPublicMetric(props.settings, "landing_vote", { experiment: LANDING_EXPERIMENT_ID, variant: id });
                    }}
                  >
                    {LANDING_VARIANTS[id].label}
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-white/35">Thanks for voting — {LANDING_VARIANTS[voted].label} noted.</p>
            )}
          </div>
          <button
            className="neo-btn flex h-7 w-7 flex-none items-center justify-center rounded-full"
            aria-label="Skip onboarding"
            title="Skip — never show this again"
            onClick={() => update(dismissFunnel(funnel))}
          >
            <X size={13} />
          </button>
        </div>

        {/* One input bar, live now and immediately after setup */}
        <form
          className="mt-5 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submitTask(task);
          }}
        >
          <label className="sr-only" htmlFor="landing-task">Your first task</label>
          <textarea
            id="landing-task"
            rows={2}
            autoFocus
            className="field scroll !h-auto flex-1 resize-none py-2 text-[13px]"
            placeholder={ready ? "Describe a task — the agent starts immediately…" : "Describe a task — we'll keep it ready while you set up…"}
            value={task}
            onChange={(e) => {
              setTask(e.target.value);
              setQueued(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submitTask(task);
              }
            }}
          />
          <button type="submit" disabled={!task.trim()} className="go-btn flex h-10 flex-none items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40">
            <ArrowUp size={13} /> {ready ? "Run" : "Queue task"}
          </button>
        </form>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {EXAMPLE_TASKS.map((t) => (
            <button key={t.id} onClick={() => submitTask(t.prompt)} className="chip transition hover:border-white/[0.2]">
              {t.label}
            </button>
          ))}
        </div>
        {(queued || (pendingPrompt && !ready)) && (
          <p className="mt-2 text-[11.5px] text-teal-100/70" role="status">
            Task saved — it runs the moment setup is ready. Nothing you typed is thrown away.
          </p>
        )}
        {pendingPrompt && ready && (
          <button
            onClick={() => {
              update(finishFunnel(funnel));
              props.onRunPending();
            }}
            className="mt-3 flex w-full items-center gap-3 rounded-2xl border border-teal-200/20 bg-teal-300/[0.05] px-3.5 py-3 text-left transition hover:bg-teal-300/[0.09]"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] text-white/90">Run what you typed</span>
              <span className="block truncate text-[11px] text-white/40">“{pendingPrompt}”</span>
            </span>
            <ChevronRight size={14} className="flex-none text-white/40" />
          </button>
        )}

        {/* Progress: detect → model → VM → ready, from real signals only */}
        <ol className="mt-5 grid grid-cols-2 gap-1.5 sm:grid-cols-4" aria-label="Setup progress">
          {progress.map((p, i) => (
            <li
              key={p.id}
              className={`rounded-2xl border px-3 py-2.5 ${
                p.status === "done"
                  ? "border-emerald-300/20 bg-emerald-300/[0.04]"
                  : p.status === "blocked"
                    ? "border-amber-200/20 bg-amber-200/[0.04]"
                    : p.status === "active"
                      ? "border-teal-200/20 bg-teal-300/[0.04]"
                      : "border-white/[0.06] bg-white/[0.02]"
              }`}
            >
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-white/85">
                {p.status === "done" ? (
                  <Check size={12} className="text-emerald-200" />
                ) : p.status === "active" ? (
                  <Loader2 size={12} className="animate-spin text-teal-200/80" />
                ) : p.status === "blocked" ? (
                  <TriangleAlert size={12} className="text-amber-200/80" />
                ) : (
                  <span className="font-mono text-[10px] text-white/35">{i + 1}</span>
                )}
                {p.label}
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-snug text-white/40">{p.detail}</span>
            </li>
          ))}
        </ol>

        {/* Model lane choice */}
        {!signals.hasProvider && (
          <>
            <div className="mt-5 grid gap-1.5 sm:grid-cols-2" role="radiogroup" aria-label="How to power the model">
              {laneCard("ollama", "Power it with your machine", "Recommended", "Local Ollama — free, private, no account and no key. Your hardware does the work.")}
              {laneCard("byo-key", "Bring your own key", null, "Use an API key from a provider you already have. Stored in the host vault, never in the VM.")}
            </div>

            {lane === "ollama" && (
              <div className="mt-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
                {ollamaStatus === "checking" && (
                  <p className="flex items-center gap-2 text-[12px] text-white/60" role="status">
                    <Loader2 size={13} className="animate-spin" /> Looking for Ollama on this machine…
                  </p>
                )}
                {ollamaStatus === "offline" && (
                  <div className="text-[12px] leading-relaxed text-white/60">
                    <p>
                      Ollama is not reachable from this browser yet. Install it from{" "}
                      <a className="text-teal-100/80 underline-offset-2 hover:underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
                        ollama.com/download
                      </a>
                      , start it, then check again. Browsers can block localhost probes — pairing your machine (below) is the reliable path; once the install lane is running it does this automatically.
                    </p>
                    <p className="mt-1.5 text-white/40">{modelGuidance(hardware)}</p>
                    <button onClick={() => void detectOllama()} className="go-btn mt-3 flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px]">
                      Check again
                    </button>
                  </div>
                )}
                {ollamaStatus === "online-no-models" && (
                  <div className="text-[12px] leading-relaxed text-white/60">
                    <p>Ollama is running, but no chat model is installed yet. {modelGuidance(hardware)}</p>
                    <p className="mt-1.5 text-white/40">
                      Pull a tool-calling model in that class with <span className="font-mono text-white/60">ollama pull &lt;model&gt;</span>, then check again.
                    </p>
                    <button onClick={() => void detectOllama()} className="go-btn mt-3 flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px]">
                      Check again
                    </button>
                  </div>
                )}
                {ollamaStatus === "online" && (
                  <div>
                    <label className="label mb-1.5 block" htmlFor="landing-ollama-model">Local model</label>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        id="landing-ollama-model"
                        className="field !w-auto min-w-52 text-[12.5px]"
                        value={ollamaModel ?? ""}
                        onChange={(e) => setOllamaModel(e.target.value)}
                      >
                        {ollamaModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}{m.capabilities?.tools ? " · tools" : " · no tool calling reported"}
                          </option>
                        ))}
                      </select>
                      <button disabled={busy || !ollamaModel} onClick={() => void connectOllama()} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40">
                        {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                        {busy ? "Connecting…" : "Use this model"}
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-white/40">
                      {modelGuidance(hardware)} Models without tool calling can chat but struggle to run tasks — they are labeled honestly above.
                    </p>
                  </div>
                )}
                {ollamaStatus === "unchecked" && (
                  <button onClick={() => void detectOllama()} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px]">
                    <Cpu size={13} /> Detect Ollama
                  </button>
                )}
              </div>
            )}

            {lane === "byo-key" && (
              <div className="mt-3">
                <label className="label mb-1.5 flex items-center gap-1.5" htmlFor="ignition-paste">
                  <KeyRound size={12} /> Paste your API key — or a whole .env
                </label>
                <textarea
                  id="ignition-paste"
                  rows={3}
                  spellCheck={false}
                  className="field scroll !h-auto resize-none py-2 font-mono text-[11.5px]"
                  placeholder={"Paste the key itself — the provider is detected automatically.\nIt goes to the host vault, never the VM."}
                  value={paste}
                  onChange={(e) => {
                    setPaste(e.target.value);
                    setInfo(null);
                  }}
                />
                {parsed.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parsed.map((k) => (
                      <span key={k.providerId + k.source} className="chip" data-s="active">
                        {k.label} detected{k.source === "env" ? " from .env" : k.source === "url" ? " from endpoint" : ""}
                      </span>
                    ))}
                  </div>
                )}
                {paste.trim() && detected.error && (
                  <p className="mt-2 text-[11.5px] leading-relaxed text-amber-200/70">
                    {detected.error.title} {detected.error.action}
                  </p>
                )}
                {paste.trim() && detected.error?.kind === "unknown-provider" && (
                  <input
                    className="field mt-2 font-mono text-[11.5px]"
                    placeholder="https://api.mistral.ai/v1"
                    aria-label="Provider endpoint URL"
                    spellCheck={false}
                    value={endpoint}
                    onChange={(e) => setEndpoint(e.target.value)}
                  />
                )}
                <button
                  disabled={busy || !parsed.length || !!detected.error}
                  onClick={() => void connectKey()}
                  className="go-btn mt-3 flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40"
                >
                  {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  {busy ? "Testing the key…" : parsed.length > 1 ? `Connect ${parsed.length} providers` : "Connect & test"}
                </button>
                <div className="mt-4">
                  <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">No key yet? Free paths first</div>
                  <div className="mt-1.5 grid gap-1.5">
                    {FREE_PATHS.map((f) => (
                      <div key={f.providerId} className="flex items-baseline justify-between gap-3 text-[11.5px]">
                        <span className="text-white/70">
                          {f.label} <span className="text-white/35">— {f.note}</span>
                        </span>
                        <span className="flex-none font-mono text-[10.5px] text-teal-100/60">{f.getKey}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {info && (
          <div
            className={`mt-4 rounded-2xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${
              info.verdict === "Verified"
                ? "border-emerald-300/20 bg-emerald-300/[0.05] text-emerald-100/85"
                : info.verdict === "Invalid"
                  ? "border-red-300/20 bg-red-300/[0.05] text-red-100/85"
                  : "border-amber-200/20 bg-amber-200/[0.05] text-amber-100/85"
            }`}
            role="status"
          >
            <span className="font-medium">{info.verdict}.</span> {info.title}{" "}
            <span className="text-white/50">{info.action}</span>
          </div>
        )}

        {/* Hardware-aware VM size picker */}
        <div className="mt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[10px] uppercase tracking-[0.14em] text-white/30">VM size</span>
            <span className="text-[11px] text-white/35">{hardwareSummary(hardware)}</span>
          </div>
          {(hardware.source === "unknown" || hardware.source === "manual") && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-white/40">My machine has</span>
              {MANUAL_RAM_TIERS.map((gb) => (
                <button
                  key={gb}
                  aria-pressed={manualRam === gb}
                  onClick={() => {
                    setManualRam(gb);
                    setSize(null);
                  }}
                  className="chip transition hover:border-white/[0.2]"
                  data-s={manualRam === gb ? "active" : undefined}
                >
                  {gb} GB RAM
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 grid gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="VM size">
            {sizeChoices.map((c) => (
              <button
                key={c.id}
                role="radio"
                aria-checked={selectedSize === c.id}
                onClick={() => setSize(c.id)}
                className={`rounded-2xl border px-3.5 py-3 text-left transition ${
                  selectedSize === c.id
                    ? "border-teal-200/30 bg-teal-300/[0.05]"
                    : "border-white/[0.07] bg-white/[0.02] hover:border-white/[0.14]"
                }`}
              >
                <span className="flex items-center gap-2 text-[12.5px] font-medium text-white/90">
                  {c.label}
                  {c.id === recommendedSize && hardware.source !== "unknown" && <span className="chip" data-s="active">Fits you</span>}
                </span>
                <span className="mt-1 block font-mono text-[11px] text-white/55">
                  {c.preset.cpus} vCPU · {c.preset.memGb} GB RAM · {c.preset.diskGb} GB disk
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-white/40">{c.blurb}</span>
                <span className={`mt-1.5 block text-[10.5px] leading-snug ${c.fit === "fits" ? "text-emerald-200/70" : c.fit === "unknown" ? "text-white/30" : "text-amber-200/70"}`}>
                  {c.fitCopy}
                </span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-white/30">
            {selectedChoice.fitted ? "Numbers are fitted to your hardware, leaving headroom for your OS" : "Nominal numbers until hardware is known"}
            {lane === "ollama" ? " and the local model" : ""}. The size applies when the VM starts; change it anytime in Compute settings.
          </p>
        </div>

        {props.persistentControls}
        {props.persistentBudgetMinutes ? (
          <p className="mt-3 text-[11px] text-teal-100/70" role="status">
            Persistent run · up to {props.persistentBudgetMinutes} min · checkpoints land in the journal
          </p>
        ) : null}

        {/* Machine / VM action */}
        {!ready && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {link === "online" ? (
              vm !== "running" && !signals.runnerReady ? (
                <button disabled={vmBusy} onClick={startVm} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40">
                  {vmBusy ? <Loader2 size={13} className="animate-spin" /> : <Monitor size={13} />}
                  {vmBusy ? "Booting…" : `Start ${selectedChoice.label} VM`}
                </button>
              ) : null
            ) : (
              <button onClick={props.onOpenCompute} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px]">
                <Monitor size={13} /> Pair this machine
              </button>
            )}
            <span className="text-[11px] leading-relaxed text-white/35">
              {link !== "online"
                ? "Pairing connects this computer so the agent has somewhere to work. Your queued task waits."
                : vmBusy || vm === "building" || vm === "starting"
                  ? "Booting — usually under a minute; a first build can take a few."
                  : signals.hasProvider
                    ? "Model connected. Start the VM and the input bar goes live."
                    : "You can start the VM while you connect a model — it boots in the background."}
            </span>
          </div>
        )}

        <p className="mt-4 text-center text-[11px] text-white/30">
          No account wall — your machine or your key, nothing metered by us.{" "}
          <button className="underline-offset-2 hover:text-white/60 hover:underline" onClick={() => update(dismissFunnel(funnel))}>
            Skip for now
          </button>
        </p>
      </div>
    </div>
  );
}
