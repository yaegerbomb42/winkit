// Copy exact tool output (terminal/result copy pattern, clean-room). Every
// tool-ish trajectory row gets a quiet Copy that writes the entry text
// verbatim — no trimming, no tag prefix, no compressed head/tail. Prose
// rows (user/assistant/thinking) keep their own copy paths, and compressed
// long output keeps its single "copy full output" control.

const COPYABLE_KINDS = new Set(["tool", "bash", "file", "browser", "computer"]);

/** Exact output text to copy, or null when the row is not tool output. */
export function copyableOutput(
  kind: string | null | undefined,
  text: string | null | undefined,
): string | null {
  if (!kind || !COPYABLE_KINDS.has(kind)) return null;
  if (typeof text !== "string" || !text.trim()) return null;
  return text;
}

export type OutputCopyMeta = {
  chars: number;
  lines: number;
  /** e.g. "3 lines · 8 chars" */
  label: string;
};

/** Exact size facts for a copyable output row, or null when not copyable. */
export function outputCopyMeta(
  kind: string | null | undefined,
  text: string | null | undefined,
): OutputCopyMeta | null {
  const exact = copyableOutput(kind, text);
  if (exact === null) return null;
  const chars = exact.length;
  const lines = exact.split("\n").length;
  return {
    chars,
    lines,
    label: `${lines} ${lines === 1 ? "line" : "lines"} · ${chars.toLocaleString("en-US")} chars`,
  };
}
