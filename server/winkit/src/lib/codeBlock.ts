// Copy button on fenced code blocks (Claude/ChatGPT code-block pattern,
// clean-room). The header names the fence language — honest "code" fallback
// when the fence carries none, never an invented language — plus the exact
// lines/chars of the block. Copy writes the exact block text verbatim:
// no fences, no trimming, no re-indenting.

/** Exact code-block text to copy, or null when there is nothing real. */
export function copyableCode(code: string | null | undefined): string | null {
  if (typeof code !== "string" || !code.trim()) return null;
  return code;
}

export type CodeBlockMeta = {
  /** Fence language (first info-string token), or "code" when unnamed. */
  lang: string;
  chars: number;
  lines: number;
  /** e.g. "2 lines \u00b7 25 chars" */
  label: string;
};

/** Header facts for a fenced block, or null when the block is blank. */
export function codeBlockMeta(
  lang: string | null | undefined,
  code: string | null | undefined,
): CodeBlockMeta | null {
  if (typeof code !== "string" || !code.trim()) return null;
  const token = typeof lang === "string" ? lang.trim().split(/\s+/)[0] ?? "" : "";
  const clean = token.replace(/[^A-Za-z0-9+#._-]/g, "").slice(0, 24);
  const chars = code.length;
  const lines = code.split("\n").length;
  return {
    lang: clean || "code",
    chars,
    lines,
    label: `${lines} ${lines === 1 ? "line" : "lines"} \u00b7 ${chars.toLocaleString("en-US")} chars`,
  };
}
