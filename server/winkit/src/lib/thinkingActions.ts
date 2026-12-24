// Copy-thinking + run thinking total (Claude/ChatGPT copy-reply pattern,
// clean-room). A Thinking row can be copied verbatim — the exact entry
// text, never a summary or a trimmed preview. When a run has more than
// one thinking block, the phase rail shows the exact summed size of the
// real entries (chars/blocks), never a token estimate; a single block
// is already labelled on its own row, so no total is shown for it.

/** Exact thinking text to copy, or null when there is nothing real. */
export function copyableThinking(text: string | null | undefined): string | null {
  if (typeof text !== "string" || !text.trim()) return null;
  return text;
}

export type ThinkingTotal = {
  blocks: number;
  chars: number;
  lines: number;
  /** e.g. "thinking 1,250 chars · 2 blocks" */
  label: string;
};

/**
 * Summed size of every real thinking entry in the run, or null when
 * there are fewer than two (zero = nothing to total, one = its row
 * already carries the exact count).
 */
export function thinkingTotal(
  entries: ReadonlyArray<{ kind: string; text: string }> | null | undefined,
): ThinkingTotal | null {
  if (!entries) return null;
  let blocks = 0;
  let chars = 0;
  let lines = 0;
  for (const e of entries) {
    if (e.kind !== "thinking" || typeof e.text !== "string" || !e.text.trim()) continue;
    blocks += 1;
    chars += e.text.length;
    lines += e.text.split("\n").length;
  }
  if (blocks < 2) return null;
  return {
    blocks,
    chars,
    lines,
    label: `thinking ${chars.toLocaleString("en-US")} chars · ${blocks} blocks`,
  };
}
