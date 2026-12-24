/**
 * Computer lens honest-state derivation (S3, contracts §1 + BYOC §).
 * Pure: session/setup/hitl shapes in, render model out. Never invents a
 * live screen — the noVNC path is accepted only in its exact daemon form.
 */

export type ComputerLensState =
  | "off" | "denied" | "starting" | "on" | "paused" | "paused-by-human"
  | "crashed" | "uncertain" | "no-session";

export type ComputerSessionLike = {
  id?: string;
  state?: string;
  screen?: unknown;
  evidence?: { degraded?: boolean; detail?: string };
} | null | undefined;

export type ComputerSetupLike = {
  kind?: string;
  state?: string;
  headline?: string;
  label?: string;
  install?: { command?: string | null; label?: string; permissions?: string[]; limits?: string[] } | null;
  bothAvailable?: boolean;
  selected?: string;
  active?: string | null;
  choiceNote?: string | null;
  choices?: unknown[];
} | null | undefined;

/** Exact daemon noVNC path; anything else (absolute URL, other route) → null. */
export function screenPath(session: ComputerSessionLike): string | null {
  const screen = session?.screen as { novncPath?: unknown } | null | undefined;
  const p = screen?.novncPath;
  if (typeof p !== "string") return null;
  return /^\/computer\/sessions\/[^/?#]+\/screen\/view\?ticket=[^&#]+$/.test(p) ? p : null;
}

export function deriveComputerLens(input: {
  status: number;
  enabled?: boolean;
  access?: string;
  session?: ComputerSessionLike;
  humanControl?: boolean;
}): { state: ComputerLensState; label: string; detail: string } {
  if (input.status !== 200 || input.enabled === false)
    return { state: "off", label: "Computer off", detail: "No computer service on this daemon yet." };
  if (input.access === "denied")
    return { state: "denied", label: "Your computer runs locally", detail: "The shared persistent computer is admin-only; set up your own below." };
  const s = input.session;
  if (!s) return { state: "no-session", label: "Computer not started", detail: "Start it and the live screen appears here." };
  if (input.humanControl)
    return { state: "paused-by-human", label: "Paused by you", detail: "You have control — the agent is paused and will re-observe before acting." };
  switch (s.state) {
    case "running":
      return s.evidence?.degraded
        ? { state: "uncertain", label: "Running — unverified", detail: s.evidence.detail || "Claimed state is not container-verified." }
        : { state: "on", label: "Computer on", detail: "Live screen below. Opening it shares control with you." };
    case "queued": case "starting": case "snapshotting":
      return { state: "starting", label: "Computer starting", detail: `Session is ${s.state}; the screen appears when it is running.` };
    case "paused": case "yielded":
      return { state: "paused", label: "Computer paused", detail: "Resume to view and let the agent continue." };
    case "failed": case "stopped":
      return { state: "crashed", label: "Computer stopped", detail: "The session ended. Start again — the workspace persists." };
    default:
      return { state: "uncertain", label: "Computer state uncertain", detail: `Daemon reports "${s.state ?? "unknown"}"; not guessing beyond that.` };
  }
}

/** Takeover banner model for computer/browser lenses (P0 competitor pattern). */
export function takeoverBanner(humanControl: boolean, surface: string): { title: string; body: string } | null {
  if (!humanControl) return null;
  return {
    title: "You have control",
    body: `Agent paused on the ${surface}; capture paused for gated actions. Hand back and it re-observes before acting.`,
  };
}

/** BYOC "Your computer" card model from GET /computer/setup, verbatim fields. */
export function setupCard(setup: ComputerSetupLike): {
  headline: string; state: string; command: string | null; notes: string[];
} | null {
  if (!setup || setup.kind !== "local-byoc") return null;
  const notes = [...(setup.install?.permissions ?? []), ...(setup.install?.limits ?? [])].slice(0, 4);
  return {
    headline: setup.headline || "Your agent's computer runs on your machine. One click.",
    state: setup.state || "not-installed",
    command: setup.install?.command || null,
    notes,
  };
}

export type ComputerChoice = {
  id: "server" | "local";
  title: string;
  blurb: string;
  state: string;
  available: boolean;
  command: string | null;
};

/**
 * BYOC choice model: server persistent computer vs your own machine.
 * Honest availability only — server is admin-only when access is denied,
 * local needs the daemon's setup contract; no invented one-click install.
 * Both can exist (admin server + local); the UI picks where work runs.
 */
export function computerChoices(input: {
  access?: string;
  enabled?: boolean;
  sessionState?: string;
  setup?: ComputerSetupLike;
}): ComputerChoice[] {
  const card = setupCard(input.setup);
  const denied = input.access === "denied";
  return [
    {
      id: "server",
      title: "On this server",
      blurb: "Persistent computer that stays on — workspace and browser sign-ins survive between tasks.",
      state: input.enabled === false ? "not enabled on this daemon"
        : denied ? "admin-only on this server"
        : input.sessionState ? `session ${input.sessionState}` : "ready to start",
      available: input.enabled !== false && !denied,
      command: null,
    },
    {
      id: "local",
      title: "On your computer",
      blurb: "The agent works on your machine, with your files and apps. Nothing runs until you start it.",
      state: card ? card.state : "setup not offered by this daemon yet",
      available: !!card?.command,
      command: card?.command ?? null,
    },
  ];
}

/** Three friendly steps for the local path; command verbatim from daemon. */
export function setupSteps(setup: ComputerSetupLike): string[] {
  const card = setupCard(setup);
  if (!card) return [];
  if (card.state === "online") return ["Your computer is online — pick it above and give the agent a task."];
  return [
    "Copy one command below.",
    "Paste it in a terminal on your computer and press Enter.",
    "Come back here — this card flips to online when it connects.",
  ];
}

/* ── Two computers for admin (#919 contract, docs/workspace-contracts.md) ──
 * Admin gets both computers, selectable; selected = preference, active =
 * where work runs right now (local picked but not online -> VPS fallback).
 * Non-admin gets one local choice and no selector. Rendered verbatim from
 * the daemon card — nothing here invents a computer, state, or command. */

export type ComputerChoiceId = "vps-persistent" | "local-byoc";

export const COMPUTER_CHOICE_KEY = "winkit.computerChoice.v1";

export function parseComputerChoice(raw: unknown): ComputerChoiceId | null {
  return raw === "vps-persistent" || raw === "local-byoc" ? raw : null;
}

type ChoiceStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function loadComputerChoice(storage: ChoiceStorage): ComputerChoiceId | null {
  try {
    return parseComputerChoice(storage.getItem(COMPUTER_CHOICE_KEY));
  } catch {
    return null;
  }
}

/** Persist the preference; an invalid id is never stored. */
export function saveComputerChoice(storage: ChoiceStorage, id: unknown): ComputerChoiceId | null {
  const parsed = parseComputerChoice(id);
  if (!parsed) return null;
  try {
    storage.setItem(COMPUTER_CHOICE_KEY, parsed);
  } catch (e) {
    void e; // storage unavailable: the in-memory pick still applies this session
  }
  return parsed;
}

/** Setup poll path: resend the persisted preference + loopback probe report. */
export function computerSetupPath(
  selected: unknown,
  probe?: { installing?: boolean; paired?: boolean; online?: boolean },
): string {
  const q = new URLSearchParams();
  const sel = parseComputerChoice(selected);
  if (sel) q.set("selected", sel);
  if (probe?.installing) q.set("installing", "true");
  if (probe?.paired) q.set("paired", "true");
  if (probe?.online) q.set("online", "true");
  const s = q.toString();
  return s ? `/computer/setup?${s}` : "/computer/setup";
}

export type TwoComputerCard = {
  id: ComputerChoiceId;
  title: string;
  headline: string;
  state: string;
  available: boolean;
  selected: boolean;
  active: boolean;
  recommendedFor: string;
  honestLabel: string;
  steps: string[];
  permissions: string[];
  limits: string[];
  command: string | null;
};

export type TwoComputersModel = {
  selected: ComputerChoiceId;
  active: ComputerChoiceId;
  /** Selected computer is not where work runs yet — say so, never blur it. */
  fallback: boolean;
  choiceNote: string;
  cards: TwoComputerCard[];
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 6) : [];

/**
 * Selector model, or null when there is nothing to select: non-admin
 * (bothAvailable false / one choice), missing card, or a malformed
 * choices[] that does not carry both known computers.
 */
export function twoComputers(setup: ComputerSetupLike): TwoComputersModel | null {
  if (!setup || setup.bothAvailable !== true || !Array.isArray(setup.choices)) return null;
  const cards: TwoComputerCard[] = [];
  for (const raw of setup.choices) {
    if (!raw || typeof raw !== "object") continue;
    const ch = raw as Record<string, unknown>;
    const id = parseComputerChoice(ch.id ?? ch.kind);
    if (!id || cards.some((c) => c.id === id)) continue;
    const install = ch.install && typeof ch.install === "object" ? (ch.install as Record<string, unknown>) : null;
    cards.push({
      id,
      title: str(ch.title) || (id === "vps-persistent" ? "On your VPS" : "On this computer"),
      headline: str(ch.headline),
      state: str(ch.state) || "unknown",
      available: ch.available !== false,
      selected: ch.selected === true,
      active: ch.active === true,
      recommendedFor: str(ch.recommendedFor),
      honestLabel: str(ch.honestLabel),
      steps: strList(ch.steps),
      permissions: strList(ch.permissions),
      limits: strList(ch.limits),
      command: typeof install?.command === "string" && install.command ? install.command : null,
    });
  }
  if (cards.length !== 2) return null;
  const selected =
    parseComputerChoice(setup.selected) ?? cards.find((c) => c.selected)?.id ?? "vps-persistent";
  const active =
    parseComputerChoice(setup.active) ?? cards.find((c) => c.active)?.id ?? "vps-persistent";
  for (const c of cards) {
    c.selected = c.id === selected;
    c.active = c.id === active;
  }
  return {
    selected,
    active,
    fallback: selected !== active,
    choiceNote: str(setup.choiceNote),
    cards,
  };
}
