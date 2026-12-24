/**
 * First-run checklist: the quiet, persistent counterpart to the onboarding
 * modal. The modal owns the very first run; once it is skipped (or setup is
 * only partly done), this checklist keeps the remaining steps visible in the
 * workspace until reality says they are done.
 *
 * Pure derivation only — every item's state comes from a live signal the
 * caller supplies (pairing link, provider profiles, run evidence). A signal
 * the caller cannot vouch for yet is `null` and renders as "unknown", never
 * as done and never as a nag. Dismissal is permanent and persisted.
 */

export type ChecklistStepId = "pair" | "provider" | "first-task";

/** Tri-state reality signal: true = done, false = not done, null = unknown. */
export type ChecklistSignal = boolean | null;

export type ChecklistSignals = {
  /** A daemon is paired (token/route present), regardless of reachability. */
  paired: ChecklistSignal;
  /** An active provider profile (or legacy key) is configured. */
  provider: ChecklistSignal;
  /** At least one task has actually run (entries, usage ledger, funnel). */
  firstTask: ChecklistSignal;
};

export type ChecklistItemStatus = "done" | "active" | "todo" | "unknown";

export type ChecklistItem = {
  id: ChecklistStepId;
  label: string;
  /** One calm line: what done looks like, or what to do next. */
  hint: string;
  /** Label for the affordance that opens the real surface for this step. */
  actionLabel: string;
  status: ChecklistItemStatus;
};

export const CHECKLIST_STEPS: { id: ChecklistStepId; label: string; hint: string; doneHint: string; actionLabel: string }[] = [
  {
    id: "pair",
    label: "Pair your machine",
    hint: "Connect the daemon so the agent has somewhere to work",
    doneHint: "Machine paired",
    actionLabel: "Pair",
  },
  {
    id: "provider",
    label: "Connect a model",
    hint: "Your own key or a local model — free tiers work",
    doneHint: "Model connected",
    actionLabel: "Connect",
  },
  {
    id: "first-task",
    label: "Run your first task",
    hint: "Describe something real in the composer below",
    doneHint: "First task ran",
    actionLabel: "Write a task",
  },
];

const signalFor = (signals: ChecklistSignals, id: ChecklistStepId): ChecklistSignal =>
  id === "pair" ? signals.paired : id === "provider" ? signals.provider : signals.firstTask;

/**
 * Derive item states from live signals. The first known-incomplete step is
 * "active" (the one next action); later incomplete steps wait as "todo".
 * Unknown signals stay "unknown" and never become the active nag — we do
 * not tell the user to fix something we cannot see.
 */
export function deriveChecklist(signals: ChecklistSignals): ChecklistItem[] {
  let activeClaimed = false;
  return CHECKLIST_STEPS.map((step) => {
    const signal = signalFor(signals, step.id);
    let status: ChecklistItemStatus;
    if (signal === true) status = "done";
    else if (signal === null) status = "unknown";
    else if (!activeClaimed) {
      status = "active";
      activeClaimed = true;
    } else status = "todo";
    return {
      id: step.id,
      label: step.label,
      hint: status === "done" ? step.doneHint : status === "unknown" ? "Checking…" : step.hint,
      actionLabel: step.actionLabel,
      status,
    };
  });
}

export const checklistAllDone = (items: ChecklistItem[]): boolean =>
  items.length > 0 && items.every((i) => i.status === "done");

export const checklistDoneCount = (items: ChecklistItem[]): number =>
  items.filter((i) => i.status === "done").length;

export type ChecklistVisibility = "hidden" | "checklist" | "complete";

/**
 * Visibility rules — never nag:
 * - dismissed → hidden forever;
 * - all done on first sight (returning user) → hidden, no victory lap;
 * - all done after the user saw it incomplete this session → a subtle
 *   one-line "complete" state they can dismiss;
 * - otherwise → the checklist.
 * While any signal is still unknown and nothing is known-incomplete, stay
 * hidden rather than flash a checklist that may already be finished.
 */
export function checklistVisibility(input: {
  dismissed: boolean;
  items: ChecklistItem[];
  seenIncomplete: boolean;
}): ChecklistVisibility {
  if (input.dismissed) return "hidden";
  if (checklistAllDone(input.items)) return input.seenIncomplete ? "complete" : "hidden";
  const anyKnownIncomplete = input.items.some((i) => i.status === "active" || i.status === "todo");
  if (!anyKnownIncomplete) return "hidden";
  return "checklist";
}

/* ───────────────────────── dismissal persistence ───────────────────────── */

export const CHECKLIST_DISMISSED_KEY = "winkit.onboarding.checklist.dismissed.v1";

/** Tolerant parse: only an explicit stored "1" counts as dismissed. */
export const parseChecklistDismissed = (raw: string | null | undefined): boolean => raw === "1";

export const serializeChecklistDismissed = (): string => "1";
