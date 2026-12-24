// Disclosure honesty for collapsed/hidden UI (Claude/ChatGPT thinking and
// slash-menu patterns, clean-room). A collapsed Thinking row says exactly
// how much text it hides — real chars/lines of the actual entry, never an
// estimate or a token guess. A slash query that matched nothing says so,
// instead of silently showing no menu (which reads as broken); the text
// can still be sent as a prompt, and the hint says that.

export type ThinkingMeta = {
  chars: number;
  lines: number;
  /** e.g. "1,246 chars · 4 lines" */
  label: string;
  /** First non-blank line, for the collapsed preview. */
  preview: string;
};

/** Meta for a thinking entry, or null when there is nothing real to count. */
export function thinkingMeta(text: string | null | undefined): ThinkingMeta | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const chars = text.length;
  const lines = text.split("\n").length;
  const preview = text.split("\n").find((l) => l.trim()) ?? "";
  return {
    chars,
    lines,
    label: `${chars.toLocaleString("en-US")} chars · ${lines} ${lines === 1 ? "line" : "lines"}`,
    preview,
  };
}

/**
 * Label for the slash no-match panel, or null when the menu should not
 * show it: no query (not slash mode), empty query (bare "/" lists all),
 * or at least one command matched.
 */
export function slashNoMatchLabel(query: string | null | undefined, matchCount: number): string | null {
  if (!query || matchCount > 0) return null;
  return `No commands match "/${query}"`;
}
