/**
 * Plan checklist model for the trajectory stream.
 *
 * Competitor pattern (clean-room): agent UIs surface the agent's own
 * checklist — Claude Code's TodoWrite, Codex's update_plan — as a pinned
 * card with pending / in-progress / done states, instead of burying each
 * update as a raw tool row. Winkit already classified TodoWrite as
 * tag "plan" but dropped the items ("N items"); this model keeps them.
 *
 * Honesty: states are exactly what the agent reported in its plan tool
 * call. Nothing is inferred from later tool activity — a step the agent
 * never marked done stays pending, and no plan reported means no card.
 */

export type PlanStatus = "pending" | "in_progress" | "completed";

export type PlanItem = {
  content: string;
  status: PlanStatus;
  /** Present-tense label the agent reported for the active step, if any. */
  activeForm?: string;
};

const MAX_ITEMS = 50;
const MAX_TEXT = 300;

const clip = (s: string): string => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + "…" : s);

function statusOf(v: unknown): PlanStatus {
  return v === "completed" || v === "in_progress" ? v : "pending";
}

function itemOf(raw: unknown, textKeys: readonly string[]): PlanItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  let content = "";
  for (const k of textKeys) {
    if (typeof o[k] === "string" && o[k].trim()) { content = o[k].trim(); break; }
  }
  if (!content) return null;
  const activeForm = typeof o.activeForm === "string" && o.activeForm.trim() ? clip(o.activeForm.trim()) : undefined;
  return { content: clip(content), status: statusOf(o.status), ...(activeForm ? { activeForm } : {}) };
}

/**
 * Parse a plan tool call's input into checklist items. TodoWrite carries
 * `todos: [{content, status, activeForm}]`; update_plan carries
 * `plan: [{step, status}]`. Any other tool, or malformed input, yields []
 * — a wrong checklist is worse than no checklist.
 */
export function parsePlanItems(toolName: string, input: unknown): PlanItem[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const o = input as Record<string, unknown>;
  const list = toolName === "TodoWrite" ? o.todos : toolName === "update_plan" ? o.plan : null;
  if (!Array.isArray(list)) return [];
  const keys = toolName === "TodoWrite" ? ["content"] : ["step", "content"];
  const items: PlanItem[] = [];
  for (const raw of list) {
    const item = itemOf(raw, keys);
    if (item) items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

export type PlanSummary = {
  done: number;
  active: number;
  pending: number;
  total: number;
  allDone: boolean;
  /** Active step label (activeForm preferred); null when none reported active. */
  activeLabel: string | null;
  headline: string;
};

export function planSummary(items: readonly PlanItem[]): PlanSummary {
  const done = items.filter((i) => i.status === "completed").length;
  const activeItems = items.filter((i) => i.status === "in_progress");
  const pending = items.length - done - activeItems.length;
  const first = activeItems[0];
  return {
    done,
    active: activeItems.length,
    pending,
    total: items.length,
    allDone: items.length > 0 && done === items.length,
    activeLabel: first ? first.activeForm ?? first.content : null,
    headline: `${done} of ${items.length} done`,
  };
}

/**
 * The checklist to pin: the most recent non-empty plan the agent reported.
 * Entries are presentation rows carrying an optional parsed `plan`; older
 * plans stay in the stream history but only the latest pins.
 */
export function latestPlan(entries: readonly { plan?: readonly PlanItem[] }[]): PlanItem[] | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const plan = entries[i].plan;
    if (plan && plan.length) return [...plan];
  }
  return null;
}
