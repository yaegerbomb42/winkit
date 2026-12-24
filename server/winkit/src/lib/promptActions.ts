/**
 * User-prompt actions in the trajectory (competitor parity: the
 * Claude/ChatGPT edit-message pattern, clean-room).
 *
 * A sent prompt is the user's own words, so the actions are exact:
 * long prompts collapse behind an honest size count, Copy writes the
 * prompt byte for byte, and Reuse hands the exact text back to the
 * composer (via REUSE_EVENT) for editing or resending. Nothing is
 * summarized, trimmed, or invented.
 */

/** Prompts longer than this many characters collapse by default. */
export const COLLAPSE_MAX_CHARS = 600;
/** Prompts with more lines than this collapse by default. */
export const COLLAPSE_MAX_LINES = 8;

/** Window event ActivityLog dispatches and InputBar listens for. */
export const REUSE_EVENT = "winkit:reuse-prompt";

export type PromptStats = { chars: number; lines: number };

export function promptStats(text: string): PromptStats {
  if (!text) return { chars: 0, lines: 0 };
  return { chars: text.length, lines: text.split("\n").length };
}

export function shouldCollapse(text: string): boolean {
  const { chars, lines } = promptStats(text);
  return chars > COLLAPSE_MAX_CHARS || lines > COLLAPSE_MAX_LINES;
}

/** Toggle label: collapsed names the real size; expanded just offers less. */
export function collapseLabel(text: string, expanded: boolean): string {
  if (expanded) return "Show less";
  const { chars, lines } = promptStats(text);
  const charPart = `${chars.toLocaleString("en-US")} chars`;
  const linePart = lines === 1 ? "1 line" : `${lines} lines`;
  return `Show more · ${charPart} · ${linePart}`;
}

export type ReuseDetail = { text: string };

/** Detail for the reuse event, or null when there is nothing to reuse. */
export function reuseDetail(text: string): ReuseDetail | null {
  if (!text.trim()) return null;
  return { text };
}

/** Validate an untrusted event detail back to the exact prompt text. */
export function parseReuseDetail(detail: unknown): string | null {
  if (!detail || typeof detail !== "object") return null;
  const text = (detail as { text?: unknown }).text;
  if (typeof text !== "string" || !text.trim()) return null;
  return text;
}

export type CopyState = "idle" | "copied" | "failed";

export function copyLabel(state: CopyState): string {
  if (state === "copied") return "Copied";
  if (state === "failed") return "Copy failed";
  return "Copy";
}
