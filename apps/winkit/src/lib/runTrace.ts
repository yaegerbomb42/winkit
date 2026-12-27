import type { Entry, EntryKind } from "./agent";

/**
 * The run trace: one line per context, drawn only from recorded entries.
 * A branch is a context the harness reported opening; it closes when the harness
 * reports that context finished.
 */
export type TraceMark = { at: number; kind: "step" | "edit" | "saved" | "error" };
export type TraceLane = { id: string; label: string; from: number; to: number | null; marks: TraceMark[] };
export type Trace = { startedAt: number; lanes: TraceLane[]; steps: number };

const WORK: ReadonlySet<EntryKind> = new Set(["bash", "file", "computer", "browser", "tool"] as const);
export const isWork = (e: Entry) => WORK.has(e.kind);

export function buildTrace(entries: readonly Entry[], running: boolean): Trace | null {
  let from = -1;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].kind === "user" && !entries[i].aside) { from = i; break; }
  if (from < 0) return null;
  const run = entries.slice(from).filter((e) => typeof e.at === "number");
  if (!run.length) return null;
  const startedAt = run[0].at as number;
  const lanes: TraceLane[] = [];
  const marks: TraceMark[] = [];
  let steps = 0;
  const lastAt = run[run.length - 1].at as number;
  for (const e of run.slice(1)) {
    const at = e.at as number;
    if (isWork(e) && !e.context) steps++;
    if (e.context) {
      lanes.push({ id: "c" + e.id, label: e.text, from: at, to: e.context.endedAt ?? (running ? null : lastAt), marks: [] });
      continue;
    }
    if (e.err || e.kind === "error") marks.push({ at, kind: "error" });
    else if (e.kind === "checkpoint") { if ((e.checkpoint?.filesChanged ?? 0) > 0) marks.push({ at, kind: "saved" }); }
    else if (e.kind === "file") marks.push({ at, kind: "edit" });
    else if (isWork(e)) marks.push({ at, kind: "step" });
  }
  return { startedAt, steps, lanes: [{ id: "main", label: "Main", from: startedAt, to: running ? null : lastAt, marks }, ...lanes.slice(-5)] };
}

/**
 * Head position from 0 to 1. A true time axis would squeeze the first minutes of
 * a long run into a few pixels, so the past always gets at least a third of the
 * line and the head still meets the pad exactly at the deadline.
 */
export const headAt = (elapsed: number, deadline: number) => (deadline > 0 ? 0.34 + 0.66 * Math.min(1, elapsed / deadline) : 1);

export const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
};
export const compact = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k" : String(Math.round(n)));

export type StreamBlock = { type: "entry"; entry: Entry } | { type: "work"; id: number; entries: Entry[] };

/** Conversation first: everything mechanical between two messages folds into one line. */
export function groupStream(entries: readonly Entry[]): StreamBlock[] {
  const out: StreamBlock[] = [];
  for (const e of entries) {
    if (e.kind === "user" || e.kind === "assistant" || e.settlement || (e.kind === "error" && e.tag !== "mcp")) { out.push({ type: "entry", entry: e }); continue; }
    const last = out[out.length - 1];
    if (last?.type === "work") last.entries.push(e);
    else out.push({ type: "work", id: e.id, entries: [e] });
  }
  return out;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export function describeWork(entries: readonly Entry[]): string {
  const n = (k: EntryKind) => entries.filter((e) => e.kind === k).length;
  const files = new Set(entries.filter((e) => e.kind === "file").map((e) => e.text)).size;
  const web = entries.filter((e) => e.tag === "web").length;
  const contexts = entries.filter((e) => e.context).length, tools = n("tool") - contexts;
  const parts = [
    files && `edited or read ${plural(files, "file")}`, n("bash") && `ran ${plural(n("bash"), "command")}`,
    web && `looked up ${plural(web, "page or search", "pages and searches")}`, n("browser") - web > 0 && `${plural(n("browser") - web, "browser step")}`, n("computer") && `${plural(n("computer"), "computer step")}`, tools && `used ${plural(tools, "tool")}`, contexts && `opened ${plural(contexts, "context")}`,
  ].filter(Boolean) as string[];
  const saved = entries.find((e) => e.kind === "checkpoint" && (e.checkpoint?.filesChanged ?? 0) > 0)?.checkpoint;
  if (!parts.length && saved) return `Saved a version, ${plural(saved.filesChanged, "file")} changed`;
  const s = parts.join(", ") || (n("thinking") + n("thought") ? "thought it through" : "notes");
  return s[0].toUpperCase() + s.slice(1);
}
