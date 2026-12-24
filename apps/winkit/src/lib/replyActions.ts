// Direct copy on assistant replies (Claude/ChatGPT copy-reply pattern,
// clean-room). The reply row copies the exact entry text verbatim —
// markdown and whitespace included, never a trimmed preview or a
// rendered-text variant — with honest Copied/Copy failed feedback from
// promptActions' copyLabel. The button title names the exact size of
// what will be copied (real chars/lines), never a token estimate.

/** Exact reply text to copy, or null when there is nothing real. */
export function copyableReply(text: string | null | undefined): string | null {
  if (typeof text !== "string" || !text.trim()) return null;
  return text;
}

export type ReplyMeta = {
  chars: number;
  lines: number;
  /** e.g. "1,240 chars · 3 lines" */
  label: string;
};

/** Exact size of a reply, or null when there is nothing real to count. */
export function replyMeta(text: string | null | undefined): ReplyMeta | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const chars = text.length;
  const lines = text.split("\n").length;
  return {
    chars,
    lines,
    label: `${chars.toLocaleString("en-US")} chars · ${lines} ${lines === 1 ? "line" : "lines"}`,
  };
}
