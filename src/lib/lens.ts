/**
 * Right-pane lenses: pure phase -> lens derivation, pin state, and journal
 * note formatting for the Computer|Browser|Files|Builds|Output tab strip.
 *
 * The agent trajectory is the only phase signal: each Entry kind maps to the
 * surface the agent is currently working on (computer step -> Computer,
 * browser step -> Browser, file step -> Files, shell/build step -> Builds,
 * checkpoint -> Output). User/assistant/thinking entries never switch the
 * lens on their own. Pure + unit-tested (apps/winkit/tests/lens.test.mjs);
 * the LensPane component owns polling, storage I/O, and rendering.
 */

export type LensId = "computer" | "browser" | "files" | "builds" | "output";

export const LENS_IDS: readonly LensId[] = ["computer", "browser", "files", "builds", "output"];

export const LENS_LABELS: Record<LensId, string> = {
  computer: "Computer",
  browser: "Browser",
  files: "Files",
  builds: "Builds",
  output: "Output",
};

export const isLensId = (v: unknown): v is LensId =>
  typeof v === "string" && (LENS_IDS as readonly string[]).includes(v);

/** Minimal entry shape the derivation reads (structural subset of lib/agent Entry). */
export type LensEntryLike = {
  kind?: string;
  tag?: string;
  text?: string;
  detail?: string;
  err?: boolean;
};

export type LensDerivation = { lens: LensId; reason: string; entryIndex: number };

const BUILD_RE =
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(build|test|dev|start|lint|typecheck)\b|next\s+build|vite|cargo\s+(build|test)|go\s+(build|test)|pytest|tsc\b|eslint|webpack|turbo|playwright|\bmake\b/i;
const FILE_WRITE_RE =
  /\b(wrote|write|created|create|edited|edit|saved|deleted|removed|renamed)\b[^\n]{0,80}\.(tsx?|jsx?|html?|css|json|md|markdown|txt|py|rs|go|svg|png|jpe?g|pdf|docx|xlsx|pptx|csv)\b/i;
const OUTPUT_RE = /\b(artifact|deliverable|receipt|download)\b/i;
const BROWSER_RE = /\b(browser|navigate|navigated|clicked|click|page|url|screenshot|dom)\b/i;

const entryText = (e: LensEntryLike): string => `${e.tag ?? ""} ${e.text ?? ""} ${e.detail ?? ""}`.trim();

/**
 * Map one trajectory entry to the lens its surface belongs to, or null when
 * the entry carries no surface signal. Kind wins first; generic tool entries
 * fall back to verb patterns in tag/text. Reasons are fixed strings (never
 * raw entry text) so journal notes stay short and secret-free.
 */
export function lensForEntry(entry: LensEntryLike): { lens: LensId; reason: string } | null {
  const kind = entry.kind ?? "";
  if (kind === "computer") return { lens: "computer", reason: "computer step" };
  if (kind === "browser") return { lens: "browser", reason: "browser step" };
  if (kind === "file") return { lens: "files", reason: "file step" };
  if (kind === "bash") return { lens: "builds", reason: BUILD_RE.test(entryText(entry)) ? "build or test run" : "terminal output" };
  if (kind === "checkpoint") return { lens: "output", reason: "checkpoint reached" };
  if (kind === "tool") {
    const text = entryText(entry);
    if (BUILD_RE.test(text)) return { lens: "builds", reason: "build or test run" };
    if (FILE_WRITE_RE.test(text)) return { lens: "files", reason: "file written" };
    if (OUTPUT_RE.test(text)) return { lens: "output", reason: "deliverable produced" };
    if (BROWSER_RE.test(text)) return { lens: "browser", reason: "browser step" };
    return null;
  }
  return null;
}

/** Latest entry (scanning backwards) that carries a surface signal wins. */
export function deriveLens(entries: readonly LensEntryLike[]): LensDerivation | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const hit = lensForEntry(entries[i]);
    if (hit) return { lens: hit.lens, reason: hit.reason, entryIndex: i };
  }
  return null;
}

/** Recent build/terminal entries for the Builds lens (newest first, capped). */
export function recentBuildEntries(entries: readonly LensEntryLike[], cap = 6): LensEntryLike[] {
  const out: LensEntryLike[] = [];
  for (let i = entries.length - 1; i >= 0 && out.length < cap; i--) {
    const e = entries[i];
    if (e.kind === "bash" || (e.kind === "tool" && BUILD_RE.test(entryText(e)))) out.push(e);
  }
  return out;
}

/** Per-lens activity counts over the trajectory (tab badge dots/counts). */
export function lensActivity(entries: readonly LensEntryLike[]): Record<LensId, number> {
  const counts: Record<LensId, number> = { computer: 0, browser: 0, files: 0, builds: 0, output: 0 };
  for (const e of entries) {
    const hit = lensForEntry(e);
    if (hit) counts[hit.lens] += 1;
  }
  return counts;
}

/* ── pin state: a pinned lens holds still while the agent works ── */

export const LENS_PIN_KEY = "winkit.lens.v1";

export type LensPin = { lens: LensId; pinned: boolean };

export const DEFAULT_LENS_PIN: LensPin = { lens: "computer", pinned: false };

/** Parse a persisted pin; corrupt/foreign data yields the default (verdict, never throws). */
export function parseLensPin(raw: string | null | undefined): LensPin {
  if (!raw) return { ...DEFAULT_LENS_PIN };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_LENS_PIN };
  }
  if (!v || typeof v !== "object") return { ...DEFAULT_LENS_PIN };
  const rec = v as { lens?: unknown; pinned?: unknown };
  return { lens: isLensId(rec.lens) ? rec.lens : DEFAULT_LENS_PIN.lens, pinned: rec.pinned === true };
}

export const serializeLensPin = (pin: LensPin): string =>
  JSON.stringify({ lens: pin.lens, pinned: pin.pinned === true });

/**
 * Auto-switch decision: switch only when unpinned and the derived lens
 * differs from the current one. A pinned lens never moves (the user is
 * looking at it on purpose); manual tab clicks do not pin.
 */
export function shouldAutoSwitch(current: LensId, pinned: boolean, derived: LensDerivation | null): boolean {
  return !pinned && derived !== null && derived.lens !== current;
}

/* ── journal notes ── */

export type LensNote = { at: number; lens: LensId; text: string };

/** One-line journal note for a lens switch ("Lens → Browser · browser step"). */
export function formatLensNote(note: LensNote): string {
  return `Lens → ${LENS_LABELS[note.lens]} · ${note.text}`;
}

/** Time label for a note, e.g. "19:44". Pure: the caller supplies the clock. */
export function lensNoteTime(at: number): string {
  const d = new Date(at);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Tab badges from live counts; undefined badges render nothing (no fake 0). */
export function lensBadges(input: {
  files?: number;
  ports?: number;
  deliverables?: number;
}): Partial<Record<LensId, number>> {
  const badges: Partial<Record<LensId, number>> = {};
  if (typeof input.ports === "number" && input.ports > 0) badges.builds = input.ports;
  if (typeof input.files === "number" && input.files > 0) badges.files = input.files;
  if (typeof input.deliverables === "number" && input.deliverables > 0) badges.output = input.deliverables;
  return badges;
}
