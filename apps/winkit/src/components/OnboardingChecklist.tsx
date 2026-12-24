"use client";

/**
 * First-run checklist: the quiet card that remains after the onboarding
 * modal is skipped or setup is only partly done. Every item derives from
 * live app state — pairing link, provider profiles, run evidence — never
 * from clicks. Dismissal persists; a returning user who is already set up
 * never sees it; finishing the last step collapses it to one calm line.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, KeyRound, Loader2, Monitor, Play, X } from "lucide-react";
import { nextSetupStep } from "@/lib/firstPaint";
import {
  CHECKLIST_DISMISSED_KEY,
  checklistDoneCount,
  checklistVisibility,
  deriveChecklist,
  parseChecklistDismissed,
  serializeChecklistDismissed,
  type ChecklistStepId,
} from "@/lib/onboardingChecklist";
import { FUNNEL_KEY, parseFunnel, shouldShowOnboarding, type FunnelState } from "@/lib/ignition";
import { getUsageTurns } from "@/lib/modelRouter";
import { refreshProfiles } from "@/lib/settingsV2";
import type { Link } from "@/lib/daemon";

export type OnboardingChecklistProps = {
  link: Link;
  /** Active provider profile or legacy key present (Workspace-derived). */
  hasProvider: boolean;
  /** Entries in the current session — one source of first-task evidence. */
  entriesCount: number;
  vmRunning: boolean;
  runnerReady: boolean;
  /** Open Compute settings (pairing surface). */
  onPair: () => void;
  /** Open Model settings (provider surface). */
  onProvider: () => void;
  /** Focus the composer. */
  onFirstTask: () => void;
};

const STEP_ICONS: Record<ChecklistStepId, typeof Monitor> = {
  pair: Monitor,
  provider: KeyRound,
  "first-task": Play,
};

const loadDismissed = (): boolean => {
  try {
    return parseChecklistDismissed(localStorage.getItem(CHECKLIST_DISMISSED_KEY));
  } catch {
    return false;
  }
};

const loadFunnel = (): FunnelState => {
  try {
    return parseFunnel(localStorage.getItem(FUNNEL_KEY));
  } catch {
    return parseFunnel(null);
  }
};

export function OnboardingChecklist(props: OnboardingChecklistProps) {
  // Prerender-safe initial state: localStorage and Date.now() are client-only
  // unstable values — reading them during render fails the production build
  // (cacheComponents prerender of "/") and breaks the clean install. Start
  // hidden/deterministic, then load the persisted state in an effect.
  const [dismissed, setDismissed] = useState(true);
  // Declutter: one next-step row by default; the 3 cards are one tap away.
  const [expanded, setExpanded] = useState(false);
  const [funnel, setFunnel] = useState<FunnelState>(() => parseFunnel(null, 0));

  useEffect(() => {
    // Deferred like Onboarding.tsx: no synchronous setState in an effect.
    const t = setTimeout(() => {
      setDismissed(loadDismissed());
      setFunnel(loadFunnel());
    }, 0);
    return () => clearTimeout(t);
  }, []);
  // Provider profiles load from the host async; until that first refresh
  // settles, "no provider" is unknown, not a fact to nag about.
  const [providerSettled, setProviderSettled] = useState(false);
  const [seenIncomplete, setSeenIncomplete] = useState(false);
  const completeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let live = true;
    refreshProfiles()
      .catch(() => null)
      .finally(() => {
        if (live) setProviderSettled(true);
      });
    return () => {
      live = false;
    };
  }, []);

  // The onboarding modal owns the funnel and writes it to localStorage;
  // re-read so this card appears the moment the modal is skipped, and
  // stays hidden while the modal is up. Same-tab writes fire no storage
  // event, so poll cheaply and on focus.
  useEffect(() => {
    const sync = () =>
      setFunnel((cur) => {
        const next = loadFunnel();
        return JSON.stringify(next) === JSON.stringify(cur) ? cur : next;
      });
    const t = setInterval(sync, 1500);
    window.addEventListener("focus", sync);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", sync);
    };
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(CHECKLIST_DISMISSED_KEY, serializeChecklistDismissed());
    } catch {}
  };

  const signals = useMemo(
    () => ({
      // link is "unpaired" only when no daemon token/route exists locally;
      // offline/auth still mean a machine was paired.
      paired: props.link !== "unpaired",
      provider: props.hasProvider ? true : providerSettled ? false : null,
      // Run evidence: current session entries, the persisted usage ledger
      // (past sessions on this browser), or the funnel's starter step.
      firstTask:
        props.entriesCount > 0 || getUsageTurns().length > 0 || funnel.done.includes("starter") || funnel.status === "completed",
    }),
    [props.link, props.hasProvider, props.entriesCount, providerSettled, funnel],
  );

  const items = deriveChecklist(signals);
  const modalOwnsFirstRun = shouldShowOnboarding(funnel, {
    hasProvider: props.hasProvider,
    linkOnline: props.link === "online",
    vmRunning: props.vmRunning,
    runnerReady: props.runnerReady,
    hasRun: signals.firstTask,
  });
  const visibility = modalOwnsFirstRun
    ? "hidden"
    : checklistVisibility({ dismissed, items, seenIncomplete });

  // Remember (for this session) that the user saw it incomplete, so the
  // finish collapses to the completion line instead of vanishing silently.
  if (visibility === "checklist" && !seenIncomplete) setSeenIncomplete(true);

  // The completion line is a courtesy, not a fixture: retire it (and the
  // checklist) shortly after it appears.
  useEffect(() => {
    if (visibility !== "complete") return;
    completeTimer.current = setTimeout(dismiss, 12000);
    return () => {
      if (completeTimer.current) clearTimeout(completeTimer.current);
    };
    // dismiss is stable enough for a one-shot retirement timer.
  }, [visibility]);

  if (visibility === "hidden") return null;

  if (visibility === "complete") {
    return (
      <div className="glass mt-2 flex items-center gap-2 rounded-full px-4 py-2 text-[12px] text-white/60" role="status">
        <Check size={13} className="flex-none text-emerald-200" />
        <span className="min-w-0 flex-1">You&rsquo;re set up — machine paired, model connected, first task ran.</span>
        <button className="neo-btn flex h-6 w-6 flex-none items-center justify-center rounded-full" aria-label="Dismiss setup checklist" onClick={dismiss}>
          <X size={11} />
        </button>
      </div>
    );
  }

  const actions: Record<ChecklistStepId, () => void> = {
    pair: props.onPair,
    provider: props.onProvider,
    "first-task": props.onFirstTask,
  };

  const next = nextSetupStep(items);
  return (
    <section className="glass mt-2 rounded-[20px] px-4 py-2.5" aria-label="Setup checklist">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
          className="flex min-w-0 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left hover:bg-white/[0.04]"
        >
          {expanded ? <ChevronDown size={12} className="flex-none text-white/35" /> : <ChevronRight size={12} className="flex-none text-white/35" />}
          <span className="text-[12.5px] font-medium text-white/85">Get set up</span>
          <span className="whitespace-nowrap text-[11px] text-white/35">
            {checklistDoneCount(items)} of {items.length} done
          </span>
          {!expanded && next && <span className="min-w-0 truncate text-[11.5px] text-white/55">· {next.label}</span>}
        </button>
        <span className="flex-1" />
        {!expanded && next && (next.status === "active" || next.status === "todo") && (
          <button onClick={actions[next.id]} className="go-btn flex h-7 flex-none items-center rounded-full px-3 text-[11.5px]">
            {next.actionLabel}
          </button>
        )}
        <button
          className="neo-btn flex h-6 w-6 flex-none items-center justify-center rounded-full"
          aria-label="Dismiss setup checklist"
          title="Dismiss — never show this again"
          onClick={dismiss}
        >
          <X size={11} />
        </button>
      </div>
      {expanded && (
      <ol className="mt-2.5 grid gap-1.5 sm:grid-cols-3">
        {items.map((item) => {
          const Icon = STEP_ICONS[item.id];
          return (
            <li
              key={item.id}
              className={`rounded-2xl border px-3 py-2.5 ${
                item.status === "active"
                  ? "border-amber-200/25 bg-amber-300/[0.05]"
                  : "border-white/[0.06] bg-white/[0.02]"
              }`}
              aria-current={item.status === "active" ? "step" : undefined}
            >
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/85">
                {item.status === "done" ? (
                  <Check size={12} className="flex-none text-emerald-200" />
                ) : item.status === "unknown" ? (
                  <Loader2 size={12} className="flex-none animate-spin text-white/35" />
                ) : (
                  <Icon size={12} className={`flex-none ${item.status === "active" ? "text-amber-200/80" : "text-white/35"}`} />
                )}
                <span className={item.status === "done" ? "text-white/45" : undefined}>{item.label}</span>
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-snug text-white/35">{item.hint}</span>
              {(item.status === "active" || item.status === "todo") && (
                <button
                  onClick={actions[item.id]}
                  className={
                    item.status === "active"
                      ? "go-btn mt-2 flex h-7 items-center rounded-full px-3 text-[11.5px]"
                      : "neo-btn mt-2 flex h-7 items-center rounded-full px-3 text-[11.5px] text-white/70"
                  }
                >
                  {item.actionLabel}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      )}
    </section>
  );
}
