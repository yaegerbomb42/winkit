"use client";

/**
 * Landing → first task (P0): one input bar, three example tasks, and two
 * equally two-click power lanes — "Power it with your machine" (local
 * Ollama, no key) or bring-your-own-key (paste → validated → host vault →
 * working). Hardware-aware VM size picker (helper detect when present,
 * daemon host facts next, manual fallback), measured tool-calling
 * reliability shown honestly (unmeasured is stated, never invented), and
 * professional progress states — no raw logs. Skip is permanent;
 * returning users never see this.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Cpu, Gauge, KeyRound, Loader2, Monitor, Play, Rocket, X } from "lucide-react";
import {
  FUNNEL_KEY,
  completeStep,
  dismissFunnel,
  explainProviderError,
  finishFunnel,
  parseFunnel,
  parsePastedKeys,
  parsedKeyLabel,
  serializeFunnel,
  shouldShowOnboarding,
  syncFunnel,
  verifiedInfo,
  type FunnelSignals,
  type FunnelState,
  type ProviderErrorInfo,
} from "@/lib/ignition";
import {
  EXAMPLE_TASKS,
  MANUAL_RAM_CHOICES,
  RELIABILITY_KEY,
  catalogEntry,
  fallbackLadder,
  jointSizeAndModel,
  landingProgress,
  manualHardware,
  parseHardwareDetect,
  parseReliabilityStore,
  recommendedOllamaModel,
  recommendedVmSize,
  reliabilityLabel,
  runReliabilityBenchmark,
  vmSizeOptions,
  vmSizeSettingsPatch,
  type HardwareDetect,
  type PowerLane,
  type ReliabilityResult,
  type VmSizeId,
} from "@/lib/firstTask";
import { catalogSavePayload, providerDefaults } from "@/lib/providers/detect";
import { probeProviderInput, refreshProfiles, saveProfile } from "@/lib/settingsV2";
import type { Link } from "@/lib/daemon";

export type OnboardingProps = {
  signals: FunnelSignals;
  link: Link;
  vm: string;
  vmBusy: boolean;
  /** A prompt the user already typed — prefilled, never discarded. */
  pendingPrompt: string;
  /** Daemon-reported host facts ({cores, memTotal}) when paired. */
  host?: { cores?: number; memTotal?: number } | null;
  onStartVm: () => void;
  /** Submit through the normal gated send path; false = gated, keep open. */
  onRunTask: (prompt: string) => Promise<boolean>;
  onApplyVmSize: (patch: { computeAuto: false; cpus: number; memGb: number; diskGb: number }) => void;
  onOpenCompute: () => void;
  /**
   * Persistent Mode seam: the engine coordinator mounts their toggle +
   * time-budget control here (between size picker and Start). The landing
   * lane deliberately does not implement engine/governor/UI for it.
   */
  persistentControls?: ReactNode;
  /** Reflects their toggle in progress copy only. */
  persistentBudgetMinutes?: number | null;
};

type OllamaModelView = { id: string; capabilities?: { tools?: boolean; embedding?: boolean } };
type OllamaPhase = "idle" | "checking" | "offline" | "no-models" | "registering" | "ready" | "error";

/** Helper installer detect output, when it has run (its lane owns writing this). */
const HELPER_DETECT_KEY = "winkit.helper.detect.v1";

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
  } catch {}
};

export function Onboarding(props: OnboardingProps) {
  const { signals, link, vm, vmBusy, pendingPrompt } = props;
  const [funnel, setFunnel] = useState<FunnelState | null>(null);
  const [taskOverride, setTask] = useState<string | null>(null);
  const task = taskOverride ?? pendingPrompt;
  const [lane, setLane] = useState<PowerLane | null>(null);
  const [hw, setHw] = useState<HardwareDetect>(() => {
    try {
      const helper = parseHardwareDetect(JSON.parse(localStorage.getItem(HELPER_DETECT_KEY) ?? "null"), "helper");
      if (helper.source === "helper") return helper;
    } catch {}
    return parseHardwareDetect(props.host ?? null, "daemon");
  });
  const [vmSizePick, setVmSizePick] = useState<VmSizeId | null>(null);
  const [ollamaPhase, setOllamaPhase] = useState<OllamaPhase>("idle");
  const [ollamaModel, setOllamaModel] = useState("");
  const [installed, setInstalled] = useState<{ id: string; tools: boolean }[]>([]);
  const [reliability, setReliability] = useState<Record<string, ReliabilityResult>>(() => {
    try {
      return parseReliabilityStore(localStorage.getItem(RELIABILITY_KEY));
    } catch {
      return {};
    }
  });
  const [measuring, setMeasuring] = useState(false);
  const [measureNote, setMeasureNote] = useState("");
  const [paste, setPaste] = useState("");
  const [byoBusy, setByoBusy] = useState(false);
  const [info, setInfo] = useState<ProviderErrorInfo | null>(null);
  const [byoReady, setByoReady] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startNote, setStartNote] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setFunnel((cur) => syncFunnel(cur ?? loadFunnel(), signals)), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals.hasProvider, signals.linkOnline, signals.vmRunning, signals.hasRun]);

  useEffect(() => {
    if (funnel) persist(funnel);
  }, [funnel]);

  // Daemon host facts can arrive after mount (pairing); helper/manual win.
  const hostCores = props.host?.cores;
  const hostMem = props.host?.memTotal;
  const [seenHost, setSeenHost] = useState("");
  const hostKey = `${hostCores ?? ""}:${hostMem ?? ""}`;
  if (hostKey !== seenHost && (hostCores || hostMem)) {
    setSeenHost(hostKey);
    if (hw.source === "unknown" || hw.source === "daemon") setHw(parseHardwareDetect(props.host, "daemon"));
  }

  useEffect(() => {
    if (!funnel || !shouldShowOnboarding(funnel, signals)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFunnel(dismissFunnel(funnel));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [funnel, signals]);

  const parsed = useMemo(() => parsePastedKeys(paste), [paste]);
  const modelFootprint = lane === "machine" && ollamaModel ? catalogEntry(ollamaModel)?.footprintGb ?? 6 : 0;
  const sizeOptions = useMemo(() => vmSizeOptions(hw, modelFootprint), [hw, modelFootprint]);

  // Default preselected size tracks detected hardware until the user picks.
  const vmSize = vmSizePick ?? recommendedVmSize(hw, modelFootprint);

  if (!funnel || !shouldShowOnboarding(funnel, signals)) return null;

  const modelReady = signals.hasProvider || ollamaPhase === "ready" || byoReady;
  const progress = landingProgress({
    lane,
    hasTask: !!task.trim(),
    modelReady,
    vmReady: signals.vmRunning || !!signals.runnerReady,
    submitted,
    persistentBudgetMinutes: props.persistentBudgetMinutes ?? null,
    detail:
      ollamaPhase === "checking"
        ? "Looking for Ollama on this machine…"
        : ollamaPhase === "registering"
          ? "Connecting your local model…"
          : byoBusy
            ? "Validating your key…"
            : undefined,
  });
  const ladder = fallbackLadder(hw, sizeOptions.find((o) => o.size.id === vmSize)?.size.memGb ?? 8, installed);
  const pullRung = ladder.find((r) => r.kind === "ollama-pull");

  const pickSize = (id: VmSizeId) => {
    setVmSizePick(id);
    props.onApplyVmSize(vmSizeSettingsPatch(id));
  };

  /** Click 1 (machine lane): detect Ollama → pick best installed model → register. */
  const powerWithMachine = async () => {
    setLane("machine");
    setInfo(null);
    if (ollamaPhase === "checking" || ollamaPhase === "registering" || ollamaPhase === "ready") return;
    setOllamaPhase("checking");
    try {
      const r = await fetch("/api/connectors/ollama", { credentials: "same-origin", cache: "no-store" });
      const j = (await r.json().catch(() => ({}))) as { online?: boolean; models?: OllamaModelView[] };
      const chat = (j.models ?? []).filter((m) => !m.capabilities?.embedding);
      setInstalled(chat.map((m) => ({ id: m.id, tools: !!m.capabilities?.tools })));
      if (!j.online) return setOllamaPhase("offline");
      if (!chat.length) return setOllamaPhase("no-models");
      // Joint size+model: shrink the VM rather than starve the model.
      const joint = vmSizePick ? null : jointSizeAndModel(hw, chat.map((m) => m.id));
      if (joint) setVmSizePick(joint.vmSize);
      const vmMem = sizeOptions.find((o) => o.size.id === (joint?.vmSize ?? vmSize))?.size.memGb ?? 8;
      const recommended = recommendedOllamaModel(hw, vmMem, chat.map((m) => m.id));
      const toolModels = chat.filter((m) => m.capabilities?.tools);
      const chosen =
        (recommended && chat.some((m) => m.id === recommended.entry.id) ? recommended.entry.id : null) ??
        toolModels[0]?.id ??
        chat[0].id;
      setOllamaPhase("registering");
      const ordered = [chosen, ...chat.map((m) => m.id).filter((id) => id !== chosen)];
      const reg = await fetch("/api/connectors/ollama", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ models: ordered, activate: true }),
      });
      if (!reg.ok) return setOllamaPhase("error");
      await refreshProfiles();
      setOllamaModel(chosen);
      setOllamaPhase("ready");
      setFunnel(completeStep(funnel, "provider"));
      if (vm !== "running" && link === "online") props.onStartVm();
    } catch {
      setOllamaPhase("offline");
    }
  };

  /** Measure tool-calling on the real model; results are shown as measured. */
  const measureReliability = async () => {
    if (!ollamaModel || measuring) return;
    setMeasuring(true);
    setMeasureNote("");
    try {
      const result = await runReliabilityBenchmark({ model: ollamaModel });
      if (result.failures.every((f) => f.reason === "Ollama unreachable")) {
        setMeasureNote("Couldn't reach Ollama from the browser to measure it — the model still works through Winkit; measurement needs the helper or OLLAMA_ORIGINS set.");
        return;
      }
      const next = { ...reliability, [ollamaModel]: result };
      setReliability(next);
      try {
        localStorage.setItem(RELIABILITY_KEY, JSON.stringify(next));
      } catch {}
    } finally {
      setMeasuring(false);
    }
  };

  /** Click 1 (BYO lane): paste → validated → vault. An invalid key is never saved. */
  const connectByo = async () => {
    if (!parsed.length || byoBusy) return;
    setByoBusy(true);
    setInfo(null);
    try {
      let savedAny = false;
      for (const [i, key] of parsed.entries()) {
        const d = providerDefaults(key.providerId);
        const probed = await probeProviderInput("", {
          baseUrl: d.baseUrl,
          protocol: d.protocol,
          authScheme: d.authScheme,
          model: d.model,
          apiKey: key.apiKey,
        }).catch(() => null);
        const ok = !!probed?.probe?.ok;
        const verdict = ok ? verifiedInfo(d.label, probed.probe!.models.length) : explainProviderError(probed?.probe?.error || probed?.error, d.label);
        if (i === 0) setInfo(verdict);
        if (verdict.verdict === "Invalid") continue; // never vault a rejected key
        const models = ok ? probed!.probe!.models : [];
        const saved = await saveProfile({ ...catalogSavePayload(key.providerId, { apiKey: key.apiKey }, models), activate: !savedAny });
        if (saved.error && i === 0) {
          setInfo({ kind: "unknown", title: saved.error, action: "Nothing was saved. Check the paste and try again.", verdict: "Unchecked" });
          return;
        }
        if (!saved.error) savedAny = true;
      }
      if (savedAny) {
        setPaste("");
        setByoReady(true);
        setFunnel(completeStep(funnel, "provider"));
        if (vm !== "running" && link === "online") props.onStartVm();
      }
    } finally {
      setByoBusy(false);
    }
  };

  /** Click 2 (either lane): start the first task. */
  const startTask = async () => {
    if (!task.trim() || starting) return;
    setStarting(true);
    setStartNote("");
    props.onApplyVmSize(vmSizeSettingsPatch(vmSize));
    try {
      const sent = await props.onRunTask(task.trim());
      if (sent) {
        setSubmitted(true);
        setFunnel(finishFunnel(funnel));
      } else {
        setStartNote(
          link !== "online"
            ? "Almost there — pair this machine so the agent has somewhere to work, then press Start again. Your task is kept."
            : "Your workspace is still booting — press Start again in a moment. Your task is kept.",
        );
        if (link !== "online") props.onOpenCompute();
      }
    } finally {
      setStarting(false);
    }
  };

  const hwLine =
    hw.source === "unknown"
      ? "Machine not detected yet"
      : `${hw.ramGb ? `${Math.round(hw.ramGb)} GB RAM` : "RAM unknown"}${hw.cpuCores ? ` · ${hw.cpuCores} cores` : ""}${hw.gpuName ? ` · ${hw.gpuName}` : ""}${hw.vramGb ? ` ${hw.vramGb} GB VRAM` : ""} (${hw.source === "helper" ? "detected by helper" : hw.source === "daemon" ? "reported by daemon" : "entered manually"})`;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Get started with Winkit">
      <div className="glass max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-[24px] p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-medium text-white/90">
              <Rocket size={15} className="text-teal-200/80" /> What should your agent do?
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-white/40">
              Two clicks to a working agent: power it with your own machine (free, no key) or bring your own key.
            </p>
          </div>
          <button
            className="neo-btn flex h-7 w-7 flex-none items-center justify-center rounded-full"
            aria-label="Skip onboarding"
            title="Skip — never show this again"
            onClick={() => setFunnel(dismissFunnel(funnel))}
          >
            <X size={13} />
          </button>
        </div>

        {/* One input bar */}
        <label className="sr-only" htmlFor="landing-task">Your first task</label>
        <textarea
          id="landing-task"
          rows={2}
          autoFocus
          className="field scroll mt-4 !h-auto w-full resize-none py-2.5 text-[13px]"
          placeholder="Describe a task — an agent in a private VM will do it…"
          value={task}
          onChange={(e) => setTask(e.target.value)}
        />
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Example tasks">
          {EXAMPLE_TASKS.map((ex) => (
            <button key={ex.id} className="chip transition hover:bg-white/[0.08]" onClick={() => setTask(ex.prompt)}>
              {ex.label}
            </button>
          ))}
        </div>

        {/* Professional progress — four calm steps, no raw logs */}
        <ol className="mt-5 grid grid-cols-4 gap-1.5" aria-label="Setup progress">
          {progress.map((s) => (
            <li key={s.id} className={`rounded-2xl border px-2.5 py-2 ${s.status === "current" ? "border-teal-200/25 bg-teal-300/[0.05]" : "border-white/[0.06] bg-white/[0.02]"}`}>
              <span className="flex items-center gap-1 text-[11px] font-medium text-white/85">
                {s.status === "done" ? <Check size={11} className="text-emerald-200" /> : s.status === "current" ? <Loader2 size={11} className="animate-spin text-teal-100/70" /> : null}
                {s.label}
              </span>
              <span className="mt-0.5 block text-[10px] leading-snug text-white/35">{s.detail}</span>
            </li>
          ))}
        </ol>

        {/* Two power lanes, equally two-click */}
        {!modelReady && (
          <div className="mt-5 grid gap-2 sm:grid-cols-2">
            <div className={`rounded-2xl border p-3.5 ${lane === "machine" ? "border-teal-200/25 bg-teal-300/[0.04]" : "border-white/[0.07] bg-white/[0.02]"}`}>
              <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/90">
                <Cpu size={13} className="text-teal-200/80" /> Power it with your machine
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-white/40">
                Local Ollama model, your compute. Free forever, private, no account.
              </p>
              <button
                disabled={ollamaPhase === "checking" || ollamaPhase === "registering"}
                onClick={() => void powerWithMachine()}
                className="go-btn mt-3 flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40"
              >
                {ollamaPhase === "checking" || ollamaPhase === "registering" ? <Loader2 size={13} className="animate-spin" /> : <Cpu size={13} />}
                {ollamaPhase === "checking" ? "Looking for Ollama…" : ollamaPhase === "registering" ? "Connecting model…" : "Detect & connect"}
              </button>
              {lane === "machine" && (ollamaPhase === "offline" || ollamaPhase === "no-models" || ollamaPhase === "error") && (
                <div className="mt-2.5 text-[11px] leading-relaxed text-amber-100/80" role="status">
                  {ollamaPhase === "offline"
                    ? "Ollama isn't running on this machine yet. Install it, then detect again — or use your own key instead."
                    : ollamaPhase === "no-models"
                      ? "Ollama is running but has no chat model installed yet."
                      : "Found Ollama but couldn't register the model. Try detect again."}
                  {pullRung?.kind === "ollama-pull" && (
                    <span className="mt-1 block text-white/50">
                      Recommended for this machine: <span className="font-mono text-teal-100/80">ollama pull {pullRung.model}</span> (~{pullRung.downloadGb} GB). {pullRung.why}
                    </span>
                  )}
                  <a className="mt-1 block text-teal-100/70 underline-offset-2 hover:underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
                    Get Ollama
                  </a>
                </div>
              )}
            </div>

            <div className={`rounded-2xl border p-3.5 ${lane === "byo-key" ? "border-teal-200/25 bg-teal-300/[0.04]" : "border-white/[0.07] bg-white/[0.02]"}`}>
              <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/90">
                <KeyRound size={13} className="text-teal-200/80" /> Bring your own key
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-white/40">
                Paste any provider key — validated, then saved to the host vault, never the VM.
              </p>
              <label className="sr-only" htmlFor="landing-key">API key</label>
              <textarea
                id="landing-key"
                rows={2}
                spellCheck={false}
                className="field scroll mt-2 !h-auto w-full resize-none py-2 font-mono text-[11.5px]"
                placeholder={"Paste a key — or a whole .env\nProvider is detected automatically."}
                value={paste}
                onFocus={() => setLane("byo-key")}
                onChange={(e) => {
                  setPaste(e.target.value);
                  setLane("byo-key");
                  setInfo(null);
                }}
              />
              {parsed.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {parsed.map((k) => (
                    <span key={k.providerId + k.source} className="chip" data-s="active">
                      {parsedKeyLabel(k)} detected{k.source === "env" ? " from .env" : ""}
                    </span>
                  ))}
                </div>
              )}
              {paste.trim() && parsed.length === 0 && (
                <p className="mt-1.5 text-[11px] leading-relaxed text-amber-200/70">No key recognized in that paste — paste the key itself, or a .env line like <span className="font-mono">GROQ_API_KEY=…</span></p>
              )}
              <button
                disabled={byoBusy || !parsed.length}
                onClick={() => void connectByo()}
                className="go-btn mt-2.5 flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40"
              >
                {byoBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                {byoBusy ? "Validating…" : "Validate & connect"}
              </button>
            </div>
          </div>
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
            <span className="font-medium">{info.verdict}.</span> {info.title} <span className="text-white/50">{info.action}</span>
          </div>
        )}

        {ollamaPhase === "ready" && (
          <div className="mt-4 rounded-2xl border border-emerald-300/20 bg-emerald-300/[0.05] px-3.5 py-2.5 text-[12px] leading-relaxed text-emerald-100/85" role="status">
            <span className="font-medium">Your machine is powering this.</span>{" "}
            <span className="font-mono text-[11.5px]">{ollamaModel}</span> via Ollama — no key, no account.
            <span className="mt-1 flex flex-wrap items-center gap-2 text-white/50">
              <span>{reliabilityLabel(reliability[ollamaModel])}</span>
              <button disabled={measuring} onClick={() => void measureReliability()} className="neo-btn flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] disabled:opacity-40">
                {measuring ? <Loader2 size={11} className="animate-spin" /> : <Gauge size={11} />}
                {measuring ? "Measuring…" : reliability[ollamaModel] ? "Re-measure" : "Measure tool-calling"}
              </button>
            </span>
            {measureNote && <span className="mt-1 block text-amber-100/75">{measureNote}</span>}
          </div>
        )}

        {/* Hardware-aware VM size picker */}
        <div className="mt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/90">
              <Monitor size={13} className="text-teal-200/80" /> Workspace size
            </div>
            <div className="text-[10.5px] text-white/35">{hwLine}</div>
          </div>
          {hw.source === "unknown" && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-white/45">
              <span>How much RAM does this machine have?</span>
              {MANUAL_RAM_CHOICES.map((gb) => (
                <button key={gb} className="chip transition hover:bg-white/[0.08]" onClick={() => setHw(manualHardware(gb))}>
                  {gb} GB
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 grid gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="VM size">
            {sizeOptions.map(({ size, fits, tight, reason }) => (
              <button
                key={size.id}
                role="radio"
                aria-checked={vmSize === size.id}
                disabled={!fits}
                onClick={() => pickSize(size.id)}
                className={`rounded-2xl border px-3 py-2.5 text-left transition disabled:opacity-45 ${
                  vmSize === size.id ? "border-teal-200/30 bg-teal-300/[0.06]" : "border-white/[0.07] bg-white/[0.02] enabled:hover:bg-white/[0.045]"
                }`}
              >
                <span className="flex items-center justify-between text-[12.5px] font-medium text-white/90">
                  {size.label}
                  {vmSize === size.id && <Check size={12} className="text-teal-100" />}
                </span>
                <span className="mt-0.5 block font-mono text-[10.5px] text-white/40">
                  {size.cpus} vCPU · {size.memGb} GB · {size.diskGb} GB disk
                </span>
                <span className="mt-1 block text-[10.5px] leading-snug text-white/40">{size.whatFits}</span>
                <span className={`mt-1 block text-[10.5px] leading-snug ${fits ? (tight ? "text-amber-100/70" : "text-emerald-100/60") : "text-red-200/70"}`}>{reason}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Persistent Mode controls mount here (second coordinator's lane) */}
        {props.persistentControls}

        {/* Click 2 */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            disabled={!modelReady || !task.trim() || starting || submitted}
            onClick={() => void startTask()}
            className="go-btn flex h-10 items-center gap-1.5 rounded-full px-5 text-[13px] disabled:opacity-40"
          >
            {starting || vmBusy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            {submitted ? "Agent working" : starting ? "Starting…" : "Start task"}
          </button>
          <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-white/35">
            {startNote ||
              (!modelReady
                ? "Pick a power lane above — either is two clicks total."
                : !task.trim()
                  ? "Type a task or pick an example, then start."
                  : vm === "running" || signals.runnerReady
                    ? "Workspace ready. The agent works while you watch — closing the tab doesn't kill it."
                    : "Your VM boots in the background; the task starts as soon as it's ready.")}
          </span>
          <button className="text-[11px] text-white/30 underline-offset-2 hover:text-white/60 hover:underline" onClick={() => setFunnel(dismissFunnel(funnel))}>
            Skip for now
          </button>
        </div>
      </div>
    </div>
  );
}
