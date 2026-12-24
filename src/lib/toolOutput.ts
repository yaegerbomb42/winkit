/**
 * Tool-output compressor model for the trajectory stream.
 *
 * Long tool/bash/file output renders as head + tail with the suppressed
 * middle counted honestly (lines + chars) and one click to expand to the
 * full retained text. This is view-only compression: it hides lines from
 * the reader, it does not change what was sent to the model, and the label
 * never claims token savings. Clean-room pattern (agent UIs collapse tool
 * output behind an expand affordance); no copied code.
 */

export const TOOL_OUTPUT_HEAD_LINES = 3;
export const TOOL_OUTPUT_TAIL_LINES = 2;
/** Suppress only when at least this many lines hide — never hide a line or two. */
export const TOOL_OUTPUT_MIN_SUPPRESSED_LINES = 3;
export const TOOL_OUTPUT_HEAD_CHARS = 240;
export const TOOL_OUTPUT_TAIL_CHARS = 120;
export const TOOL_OUTPUT_MIN_SUPPRESSED_CHARS = 400;

const COMPRESSIBLE_KINDS = new Set(["bash", "file", "tool", "browser", "computer"]);

/** Prose, thinking, status and errors always render whole; only tool-ish output compresses. */
export function isCompressibleKind(kind: string): boolean {
  return COMPRESSIBLE_KINDS.has(kind);
}

export type CollapsedLine = { text: string; count: number };

/** Collapse consecutive duplicate lines into one row with a repeat count. */
export function collapseRepeatedLines(lines: string[]): CollapsedLine[] {
  const out: CollapsedLine[] = [];
  for (const line of lines) {
    const last = out[out.length - 1];
    if (last && last.text === line) last.count += 1;
    else out.push({ text: line, count: 1 });
  }
  return out;
}

export type CompressedToolOutput = {
  compressed: boolean;
  totalLines: number;
  totalChars: number;
  head: string[];
  tail: string[];
  suppressedLines: number;
  suppressedChars: number;
  /** Lines folded away by consecutive-repeat collapse across the whole output. */
  repeatedCollapsed: number;
  /** Honest suppressed-count label, or null when nothing is hidden. */
  label: string | null;
};

const fmt = (n: number) => n.toLocaleString("en-US");

export function compressToolOutput(text: string): CompressedToolOutput {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const lines = normalized ? normalized.split("\n") : [];
  const totalLines = lines.length;
  const totalChars = normalized.length;
  const repeatedCollapsed = totalLines - collapseRepeatedLines(lines).length;
  const whole: CompressedToolOutput = {
    compressed: false,
    totalLines,
    totalChars,
    head: lines,
    tail: [],
    suppressedLines: 0,
    suppressedChars: 0,
    repeatedCollapsed,
    label: null,
  };

  if (totalLines > TOOL_OUTPUT_HEAD_LINES + TOOL_OUTPUT_TAIL_LINES) {
    const suppressed = lines.slice(TOOL_OUTPUT_HEAD_LINES, totalLines - TOOL_OUTPUT_TAIL_LINES);
    if (suppressed.length >= TOOL_OUTPUT_MIN_SUPPRESSED_LINES) {
      const suppressedChars = suppressed.reduce((sum, line) => sum + line.length + 1, 0);
      return {
        compressed: true,
        totalLines,
        totalChars,
        head: lines.slice(0, TOOL_OUTPUT_HEAD_LINES),
        tail: lines.slice(totalLines - TOOL_OUTPUT_TAIL_LINES),
        suppressedLines: suppressed.length,
        suppressedChars,
        repeatedCollapsed,
        label: `⋯ ${fmt(suppressed.length)} lines · ${fmt(suppressedChars)} chars hidden in view — expand`,
      };
    }
    return whole;
  }

  // One (or a few) very long lines: compress by chars, keep both ends.
  const suppressedChars = totalChars - TOOL_OUTPUT_HEAD_CHARS - TOOL_OUTPUT_TAIL_CHARS;
  if (suppressedChars >= TOOL_OUTPUT_MIN_SUPPRESSED_CHARS) {
    return {
      compressed: true,
      totalLines,
      totalChars,
      head: [normalized.slice(0, TOOL_OUTPUT_HEAD_CHARS)],
      tail: [normalized.slice(totalChars - TOOL_OUTPUT_TAIL_CHARS)],
      suppressedLines: 0,
      suppressedChars,
      repeatedCollapsed,
      label: `⋯ ${fmt(suppressedChars)} chars hidden in view — expand`,
    };
  }
  return whole;
}

export type ToolOutputTotals = {
  outputs: number;
  compressed: number;
  suppressedLines: number;
  suppressedChars: number;
};

/** Aggregate suppressed counts over a step group for its header badge. */
export function outputTotals(entries: { kind: string; text: string }[]): ToolOutputTotals {
  const totals: ToolOutputTotals = { outputs: 0, compressed: 0, suppressedLines: 0, suppressedChars: 0 };
  for (const entry of entries) {
    if (!isCompressibleKind(entry.kind)) continue;
    totals.outputs += 1;
    const out = compressToolOutput(entry.text);
    if (!out.compressed) continue;
    totals.compressed += 1;
    totals.suppressedLines += out.suppressedLines;
    totals.suppressedChars += out.suppressedChars;
  }
  return totals;
}
