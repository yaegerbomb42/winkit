/**
 * @file mention in the composer (competitor clean-room pattern: Claude
 * Code / Codex / Cursor @-file). Typing @ lists real workspace files
 * from the daemon (/workspace/files); picking one inserts its path
 * into the prompt so the agent reads exactly that file. Pure helpers —
 * the file list is never invented here; offline means no suggestions.
 */

export type MentionFile = {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  kind: string;
};

export type MentionQuery = { start: number; query: string };

const QUERY_CHAR = /[\w./-]/;

/**
 * The @-query ending at the caret, or null. The @ must sit at a word
 * boundary (start or after whitespace) so emails never trigger it,
 * and the query may contain path characters but no spaces.
 */
export function mentionAt(text: string, caret: number): MentionQuery | null {
  if (caret < 1 || caret > text.length) return null;
  let i = caret - 1;
  while (i >= 0 && QUERY_CHAR.test(text[i])) i--;
  if (i < 0 || text[i] !== "@") return null;
  if (i > 0 && !/\s/.test(text[i - 1])) return null;
  return { start: i, query: text.slice(i + 1, caret) };
}

function validFile(f: unknown): f is MentionFile {
  if (!f || typeof f !== "object") return false;
  const r = f as Record<string, unknown>;
  return typeof r.path === "string" && r.path.length > 0 && typeof r.name === "string";
}

/**
 * Rank workspace files for a query: basename prefix first, then
 * basename substring, then path substring; most recently modified
 * first inside each tier. Empty query = most recent files.
 */
export function rankFiles(files: unknown, query: string, cap = 8): MentionFile[] {
  if (!Array.isArray(files)) return [];
  const q = query.trim().toLowerCase();
  const tier = (f: MentionFile): number => {
    if (!q) return 0;
    const name = f.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    if (f.path.toLowerCase().includes(q)) return 2;
    return -1;
  };
  return files
    .filter(validFile)
    .map((f) => ({ f, t: tier(f) }))
    .filter((x) => x.t >= 0)
    .sort((a, b) => a.t - b.t || String(b.f.modifiedAt).localeCompare(String(a.f.modifiedAt)) || a.f.path.localeCompare(b.f.path))
    .slice(0, Math.max(0, cap))
    .map((x) => x.f);
}

/** Replace the @query with @path + trailing space; returns new caret. */
export function applyMention(
  text: string,
  mention: MentionQuery,
  path: string,
): { text: string; caret: number } {
  const inserted = `@${path} `;
  const next = text.slice(0, mention.start) + inserted + text.slice(mention.start + 1 + mention.query.length);
  return { text: next, caret: mention.start + inserted.length };
}

/** Paths mentioned in a prompt (@path at a word boundary), deduped. */
export function extractMentions(text: string): string[] {
  const out: string[] = [];
  const re = /(?:^|\s)@([\w][\w./-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const p = m[1].replace(/[./-]+$/, "");
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}
