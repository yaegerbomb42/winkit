/**
 * Changed-files model for the trajectory stream.
 *
 * Competitor pattern (clean-room): agent UIs pin a changed-files summary
 * (Claude Code / Cursor / Devin) so the user sees what the run touched
 * without scrolling every tool row. Winkit's trajectory already carries
 * the agent's real file-edit tool events; this model aggregates them.
 *
 * Honesty: counts come only from the actual tool payloads. Edit and
 * MultiEdit carry old_string -> new_string, so added/removed are real
 * line diffs of those payloads. Write and NotebookEdit carry only the
 * new content — lines written is real, but what was there before is
 * unknown, so `removed` stays null and is never shown as a number.
 * Shell edits (sed, redirects) are not parsed and never claimed.
 * No file edits reported means no card (zero first-paint cost).
 */

export type FileEdit = {
  path: string;
  /** Tool name exactly as the agent reported it (Write/Edit/...). */
  tool: string;
  /** Lines added per the payload; null when the payload has no content. */
  added: number | null;
  /** Lines removed per the payload; null when prior content is unknown. */
  removed: number | null;
};

const MAX_PATH = 400;

function linesOf(s: string): string[] {
  if (!s) return [];
  const parts = s.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Multiset line diff: lines in `next` beyond `prev` are added, and vice versa. */
function lineDiff(prev: string, next: string): { added: number; removed: number } {
  const counts = new Map<string, number>();
  for (const l of linesOf(prev)) counts.set(l, (counts.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of linesOf(next)) {
    const n = counts.get(l) ?? 0;
    if (n > 0) counts.set(l, n - 1);
    else added++;
  }
  let removed = 0;
  for (const n of counts.values()) removed += n;
  return { added, removed };
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Parse one file-edit tool call. Only the edit tools the trajectory
 * actually classifies (Write/Edit/MultiEdit/NotebookEdit) qualify;
 * anything else, or a payload missing its path/content, yields null —
 * a wrong changed-files card is worse than none.
 */
export function parseFileEdit(toolName: string, input: unknown): FileEdit | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const path = (str(o.file_path) ?? str(o.notebook_path) ?? "").trim();
  if (!path) return null;
  const clipped = path.length > MAX_PATH ? path.slice(0, MAX_PATH) + "…" : path;
  switch (toolName) {
    case "Write": {
      const content = str(o.content);
      if (content === null) return null;
      return { path: clipped, tool: toolName, added: linesOf(content).length, removed: null };
    }
    case "NotebookEdit": {
      const source = str(o.new_source);
      if (source === null) return null;
      return { path: clipped, tool: toolName, added: linesOf(source).length, removed: null };
    }
    case "Edit": {
      const prev = str(o.old_string);
      const next = str(o.new_string);
      if (prev === null || next === null) return null;
      return { path: clipped, tool: toolName, ...lineDiff(prev, next) };
    }
    case "MultiEdit": {
      if (!Array.isArray(o.edits) || !o.edits.length) return null;
      let added = 0;
      let removed = 0;
      let seen = 0;
      for (const raw of o.edits) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const e = raw as Record<string, unknown>;
        const prev = str(e.old_string);
        const next = str(e.new_string);
        if (prev === null || next === null) continue;
        const d = lineDiff(prev, next);
        added += d.added;
        removed += d.removed;
        seen++;
      }
      if (!seen) return null;
      return { path: clipped, tool: toolName, added, removed };
    }
    default:
      return null;
  }
}

export type ChangedFile = {
  path: string;
  edits: number;
  /** Distinct tool kinds that touched the file, in first-seen order. */
  tools: string[];
  /** Sum of known added lines; null when no payload reported content. */
  added: number | null;
  /** Sum of removed lines; null when any edit's prior content is unknown. */
  removed: number | null;
};

export type ChangedFilesSummary = {
  files: ChangedFile[];
  totalFiles: number;
  totalEdits: number;
  headline: string;
};

/**
 * Aggregate the trajectory's file-edit events per file, most recently
 * edited first. Entries are presentation rows carrying an optional
 * parsed `fileEdit`; returns null when none reported an edit.
 */
export function changedFilesSummary(
  entries: readonly { fileEdit?: FileEdit }[],
): ChangedFilesSummary | null {
  const byPath = new Map<string, ChangedFile & { lastIndex: number }>();
  let totalEdits = 0;
  entries.forEach((entry, i) => {
    const fe = entry.fileEdit;
    if (!fe) return;
    totalEdits++;
    let f = byPath.get(fe.path);
    if (!f) {
      f = { path: fe.path, edits: 0, tools: [], added: null, removed: 0, lastIndex: i };
      byPath.set(fe.path, f);
    }
    f.edits++;
    f.lastIndex = i;
    if (!f.tools.includes(fe.tool)) f.tools.push(fe.tool);
    if (fe.added !== null) f.added = (f.added ?? 0) + fe.added;
    f.removed = f.removed === null || fe.removed === null ? null : f.removed + fe.removed;
  });
  if (!totalEdits) return null;
  const files = [...byPath.values()]
    .sort((a, b) => b.lastIndex - a.lastIndex)
    .map(({ lastIndex: _lastIndex, ...f }) => f);
  return {
    files,
    totalFiles: files.length,
    totalEdits,
    headline: `${files.length} file${files.length === 1 ? "" : "s"} · ${totalEdits} edit${totalEdits === 1 ? "" : "s"}`,
  };
}
