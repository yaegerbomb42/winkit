"use client";

/**
 * Ignition onboarding: zero to first successful run in under two minutes.
 * One calm card, three honest steps (connect a model → VM → first win),
 * paste-anything key entry with free tiers first, one-click starters.
 * Skip is always available and permanent; returning users never see it.
 */

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronRight, KeyRound, Loader2, Monitor, Rocket, X } from "lucide-react";
import {
  FREE_PATHS,
  FUNNEL_KEY,
  FUNNEL_STEPS,
  STARTER_OBJECTIVES,
  completeStep,
  currentStep,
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
  type StarterObjective,
} from "@/lib/ignition";
import { catalogSavePayload, providerDefaults } from "@/lib/providers/detect";
import { probeProviderInput, saveProfile } from "@/lib/settingsV2";
import type { Link } from "@/lib/daemon";

export type OnboardingProps = {
  signals: FunnelSignals;
  link: Link;
  vm: string;
  buildLine: string;
  vmBusy: boolean;
  /** A prompt the user already typed — never discarded, offered back. */
  pendingPrompt: string;
  onStartVm: () => void;
  onStarter: (starter: StarterObjective) => void;
  onRunPending: () => void;
  onOpenCompute: () => void;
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
  } catch {}
};

export function Onboarding(props: OnboardingProps) {
  const { signals, link, vm, buildLine, vmBusy, pendingPrompt } = props;
  const [funnel, setFunnel] = useState<FunnelState | null>(null);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<ProviderErrorInfo | null>(null);

  // Load once, then keep reality (provider/VM/run) synced into the funnel.
  useEffect(() => {
    // Deferred a tick so SSR markup stays stable (LoadingScreen covers first paint).
    const t = setTimeout(() => setFunnel((cur) => syncFunnel(cur ?? loadFunnel(), signals)), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals.hasProvider, signals.linkOnline, signals.vmRunning, signals.hasRun]);

  useEffect(() => {
    if (funnel) persist(funnel);
  }, [funnel]);

  // Esc = skip (same permanent dismiss as the X), so the modal never traps.
  useEffect(() => {
    if (!funnel || !shouldShowOnboarding(funnel, signals)) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFunnel(dismissFunnel(funnel)); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [funnel, signals]);

  const parsed = useMemo(() => parsePastedKeys(paste), [paste]);
  if (!funnel || !shouldShowOnboarding(funnel, signals)) return null;
  const step = currentStep(funnel, signals);
  const done = new Set(funnel.done);

  const update = (next: FunnelState) => setFunnel(next);

  /** One click: detect → test → save every parsed key (first becomes active). */
  const connect = async () => {
    if (!parsed.length || busy) return;
    setBusy(true);
    setInfo(null);
    try {
      let firstInfo: ProviderErrorInfo | null = null;
      for (const [i, key] of parsed.entries()) {
        const d = providerDefaults(key.providerId);
        const probed = await probeProviderInput("", {
          baseUrl: d.baseUrl,
          protocol: d.protocol,
          authScheme: d.authScheme,
          model: d.model,
          apiKey: key.apiKey,
        }).catch(() => null);
        const models = probed?.probe?.ok ? probed.probe.models : [];
        if (i === 0) {
          firstInfo = probed?.probe?.ok
            ? verifiedInfo(d.label, models.length)
            : explainProviderError(probed?.probe?.error || probed?.error, d.label);
        }
        const payload = { ...catalogSavePayload(key.providerId, { apiKey: key.apiKey }, models), activate: i === 0 };
        const saved = await saveProfile(payload);
        if (saved.error && i === 0) {
          setInfo({
            kind: "unknown",
            title: saved.error,
            action: "Nothing was saved. Check the paste and try again.",
            verdict: "Unchecked",
          });
          return;
        }
      }
      setInfo(firstInfo);
      setPaste("");
      update(completeStep(funnel, "provider"));
      if (vm !== "running" && link === "online") props.onStartVm();
    } finally {
      setBusy(false);
    }
  };

  const pickStarter = (starter: StarterObjective) => {
    update(finishFunnel(funnel));
    props.onStarter(starter);
  };

  const vmLine =
    vm === "running"
      ? "VM running — ready when you are."
      : link !== "online"
        ? "No machine paired yet. Pair this computer or bring your own compute — hosted VMs are admin-only, never a dead end."
        : vmBusy || vm === "building" || vm === "starting"
          ? `${buildLine || "Booting your VM…"} (usually under a minute; first build can take a few)`
          : "VM is off. It boots in the background while you connect a model.";

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Get started with Winkit">
      <div className="glass max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-[24px] p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-medium text-white/90">
              <Rocket size={15} className="text-teal-200/80" /> Your first win, in about two minutes
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-white/40">
              Winkit runs an agent in a private VM. Connect any model — free tiers work — then one click builds something real.
            </p>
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

        {/* Steps */}
        <ol className="mt-5 space-y-2">
          {FUNNEL_STEPS.map((s) => {
            const isDone = done.has(s.id) || (s.id === "provider" && signals.hasProvider) || (s.id === "compute" && signals.vmRunning);
            const isCurrent = step === s.id;
            return (
              <li
                key={s.id}
                className={`flex items-center gap-3 rounded-2xl border px-3.5 py-2.5 ${
                  isCurrent ? "border-teal-200/20 bg-teal-300/[0.04]" : "border-white/[0.06] bg-white/[0.02]"
                }`}
              >
                <span
                  className={`flex h-6 w-6 flex-none items-center justify-center rounded-full border text-[11px] ${
                    isDone ? "border-emerald-300/30 bg-emerald-300/10 text-emerald-200" : "border-white/10 text-white/40"
                  }`}
                >
                  {isDone ? <Check size={12} /> : FUNNEL_STEPS.indexOf(s) + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-white/85">{s.label}</span>
                  <span className="block truncate text-[11px] text-white/35">{s.id === "compute" ? vmLine : s.hint}</span>
                </span>
                <span className="flex-none font-mono text-[10px] uppercase tracking-wide text-white/25">{s.eta}</span>
              </li>
            );
          })}
        </ol>

        {/* Step 1: paste anything */}
        {!signals.hasProvider && (
          <div className="mt-5">
            <label className="label mb-1.5 flex items-center gap-1.5" htmlFor="ignition-paste">
              <KeyRound size={12} /> Paste an API key — or a whole .env
            </label>
            <textarea
              id="ignition-paste"
              rows={3}
              spellCheck={false}
              autoFocus
              className="field scroll !h-auto resize-none py-2 font-mono text-[11.5px]"
              placeholder={"gsk_…  ·  AIza…  ·  GROQ_API_KEY=…\nProvider is detected automatically; the key goes to the host vault, never the VM."}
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
                    {parsedKeyLabel(k)} detected{k.source === "env" ? " from .env" : ""}
                  </span>
                ))}
              </div>
            )}
            {paste.trim() && parsed.length === 0 && (
              <p className="mt-2 text-[11.5px] leading-relaxed text-amber-200/70">
                No key recognized in that paste. Paste the key itself (not the docs page), or a line like{" "}
                <span className="font-mono">GROQ_API_KEY=…</span> from a .env file.
              </p>
            )}
            <button
              disabled={busy || !parsed.length}
              onClick={() => void connect()}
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

        {/* Compute action when paired but off, or unpaired */}
        {signals.hasProvider && !signals.vmRunning && (
          <div className="mt-4 flex items-center gap-2">
            {link === "online" ? (
              <button disabled={vmBusy} onClick={props.onStartVm} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40">
                {vmBusy ? <Loader2 size={13} className="animate-spin" /> : <Monitor size={13} />}
                {vmBusy ? "Booting…" : "Start VM"}
              </button>
            ) : (
              <button onClick={props.onOpenCompute} className="go-btn flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px]">
                <Monitor size={13} /> Pair a machine
              </button>
            )}
            <span className="text-[11px] text-white/35">{vmLine}</span>
          </div>
        )}

        {/* Pending prompt: what they typed is never thrown away */}
        {pendingPrompt && signals.hasProvider && (
          <button
            onClick={() => {
              update(finishFunnel(funnel));
              props.onRunPending();
            }}
            className="mt-4 flex w-full items-center gap-3 rounded-2xl border border-teal-200/20 bg-teal-300/[0.05] px-3.5 py-3 text-left transition hover:bg-teal-300/[0.09]"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] text-white/90">Run what you typed</span>
              <span className="block truncate text-[11px] text-white/40">“{pendingPrompt}”</span>
            </span>
            <ChevronRight size={14} className="flex-none text-white/40" />
          </button>
        )}

        {/* Step 3: first-win starters */}
        <div className="mt-5">
          <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">
            {signals.hasProvider ? "Pick a first win" : "Then pick a first win"}
          </div>
          <div className="mt-2 grid gap-1.5">
            {STARTER_OBJECTIVES.map((s) => (
              <button
                key={s.id}
                disabled={!signals.hasProvider}
                onClick={() => pickStarter(s)}
                className="group flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 text-left transition enabled:hover:border-white/[0.14] enabled:hover:bg-white/[0.045] disabled:opacity-45"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-white/85">
                    {s.label} <span className="ml-1 font-mono text-[10px] uppercase tracking-wide text-white/25">{s.eta}</span>
                  </span>
                  <span className="block truncate text-[11px] text-white/35">{s.expectedOutcome}</span>
                </span>
                <ChevronRight size={14} className="flex-none text-white/20 transition group-enabled:group-hover:text-white/50" />
              </button>
            ))}
          </div>
          <p className="mt-3 text-center text-[11px] text-white/30">
            Every starter carries a measurable scoreboard — wins are proven, not vibes.{" "}
            <button className="underline-offset-2 hover:text-white/60 hover:underline" onClick={() => update(dismissFunnel(funnel))}>
              Skip for now
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
