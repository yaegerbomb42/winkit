/**
 * Formless status (CEO1 urgent #3): one verb line instead of a form/dashboard.
 * Pure derivation from real trajectory entries + real context buckets.
 * Never invents activity: empty trajectory says Ready, tokens are the
 * caller's measured buckets, grouping counts only entries that exist.
 */

export type VerbEntryLike = {
  kind?: string;
  tag?: string;
  text?: string;
  err?: boolean;
  approval?: { status?: string } | null;
};

const VERB: Record<string, string> = {
  read: "Reading", write: "Writing", edit: "Editing", multiedit: "Editing",
  notebookedit: "Editing", grep: "Searching", glob: "Searching",
  search: "Searching", fetch: "Fetching", bash: "Running",
};

function verbFor(e: VerbEntryLike): string {
  if (e.approval?.status === "pending") return "Waiting for your approval";
  if (e.err || e.kind === "error") return "Hit an error";
  if (e.kind === "thinking" || e.kind === "thought") return "Thinking";
  if (e.kind === "browser") return "Browsing";
  if (e.kind === "computer") return "Using the computer";
  if (e.kind === "checkpoint") return "Checkpointing";
  return VERB[e.tag ?? ""] ?? (e.kind === "assistant" ? "Answering" : "Working");
}

const GROUP: [string, string[]][] = [
  ["inspected", ["read"]],
  ["edited", ["write", "edit", "multiedit", "notebookedit"]],
  ["searched", ["grep", "glob", "search"]],
  ["ran", ["bash"]],
];

/** Current verb + grouped counts. Grouping is the token saver made visible:
 *  N raw calls read as a handful of outcomes, detail stays one tap away. */
export function verbStatus(entries: VerbEntryLike[], running: boolean): {
  verb: string; detail: string; groups: { label: string; count: number }[]; rawCalls: number;
} {
  const calls = entries.filter((e) => e.kind === "tool" || e.kind === "bash" || e.kind === "file");
  const groups = GROUP
    .map(([label, tags]) => ({ label, count: calls.filter((e) => tags.includes(e.tag ?? "")).length }))
    .filter((g) => g.count > 0);
  if (!entries.length)
    return { verb: "Ready", detail: "Describe the outcome — no form to fill in.", groups, rawCalls: 0 };
  const last = [...entries].reverse().find((e) => e.kind !== "user") ?? entries[entries.length - 1];
  const verb = running ? verbFor(last) : last.err || last.kind === "error" ? "Stopped on an error" : "Done";
  const detail = (last.text ?? "").trim().slice(0, 90);
  return { verb, detail, groups, rawCalls: calls.length };
}

export type PlugBucketLike = { id: string; label: string; tokens: number; count: number };

/** Context plugs: each bucket as a plug with a real token meter vs budget. */
export function plugMeters(buckets: PlugBucketLike[], budget: number): {
  id: string; label: string; tokens: number; count: number; pct: number; plugged: boolean;
}[] {
  const cap = Math.max(1, budget);
  return buckets.map((b) => ({
    id: b.id, label: b.label, tokens: b.tokens, count: b.count,
    pct: Math.min(100, Math.round((b.tokens / cap) * 100)),
    plugged: b.tokens > 0,
  }));
}
