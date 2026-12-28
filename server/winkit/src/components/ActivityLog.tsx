"use client";

import { ArrowDown, BookmarkPlus, Check, ChevronDown, ChevronRight, Copy, Download, FileText, FolderOpen, History, ListChecks, PanelLeftClose, Plus, RotateCcw, Search, ShieldAlert, ShieldCheck, Square, Terminal, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatTurnBadge, isSilentEntry, type CheckpointMeta, type Entry, type EntryKind, type RollbackMeta, type Stats, type TurnBadge } from "@/lib/agent";
import { useAutonomousStatus } from "@/lib/autonomous";
import { fetchAdapterAudit, fetchWorkspaceDiff, resolveApproval, rollbackWorkspace, type AdapterAuditEvent, type DiffFile, type WorkspaceDiff } from "@/lib/daemon";
import { auditItemsInWindow, filterAuditItems, mergeAuditIntoBlocks, normalizeAuditEvents, type AuditTimelineItem } from "@/lib/auditTimeline";
import { getSettings } from "@/lib/settings";
import { depthBadge, normalizeDepthLevel, scoreLabel, targetScoreFor } from "@/lib/sculptor";
import { fmtPct, type GradientStatus } from "@/lib/gradient";
import type { WatchdogVerdict } from "@/lib/focusWatchdog";
import { timelineFilename, timelineJson, timelineMarkdown } from "@/lib/timeline";
import { auditActionLog, entryIndexAtTime, filterActionLog } from "@/lib/trajectory";
import { fmtDuration, timeBreakdown } from "@/lib/readout";
import { cursorIndex, enterReplay, replayPrefix, returnToLive, selectEntry as cursorSelect, stepReplay, type WorkspaceCursor } from "@/lib/workspaceCursor";
import { FilesDrawer } from "./FilesDrawer";
import { Panel } from "./ui";
import { legacyTasteSignalToCore, recordTasteSignal, signalForEditedOutput, tasteClient } from "@/lib/tasteLedger";
import { distillProcedure, saveCapturedProcedure } from "@/lib/procedureCapture";
import { cancelSpeech, sanitizeForSpeech, speakText, speechSupported } from "@/lib/voice";
import { buildReceiptScrub, buildRunReceipt, formatRunDuration, formatTokens, receiptText } from "@/lib/runReceipt";
import { formatUsd } from "@/lib/modelRouter";
import { PHASES, derivePhase, receiptVerdict } from "@/lib/trajectoryPhase";
import { verbStatus } from "@/lib/formlessStatus";
import { humanizeRunError, humanRoutingLine, isInternalEntry } from "@/lib/runError";
import { collapseRepeatedLines, compressToolOutput, isCompressibleKind, outputTotals } from "@/lib/toolOutput";
import { loopBreakerCard, shouldHideInlineLoopBreaker, type LoopBreakerMeta } from "@/lib/loopBreaker";
import { latestPlan, planSummary, type PlanItem } from "@/lib/planCard";
import { changedFilesSummary, type ChangedFilesSummary } from "@/lib/changedFiles";
import { REUSE_EVENT, collapseLabel, copyLabel, reuseDetail, shouldCollapse, type CopyState } from "@/lib/promptActions";
import { isNearBottom, pillState } from "@/lib/scrollPill";
import { stepToolTime, toolDurationChip } from "@/lib/toolDuration";
import { thinkingMeta } from "@/lib/disclosureMeta";
import { copyableThinking, thinkingTotal } from "@/lib/thinkingActions";
import { copyableReply, replyMeta } from "@/lib/replyActions";
import { codeBlockMeta, copyableCode } from "@/lib/codeBlock";
import { copyableOutput, outputCopyMeta } from "@/lib/outputCopy";
import { searchBarState, trajectoryErrorCount } from "@/lib/searchBar";
import { nextFoldSignal, stepBlockCount, stepFoldState, type StepFoldSignal } from "@/lib/stepFold";

/** Download the session timeline (prompts, tool calls, approvals, errors) as JSON or Markdown. */
function exportTimeline(entries: Entry[], stats: Stats, ext: "json" | "md") {
  const exportedAt = Date.now();
  const body = ext === "json" ? timelineJson(entries, { exportedAt, stats }) : timelineMarkdown(entries, { exportedAt, stats });
  const url = URL.createObjectURL(new Blob([body], { type: ext === "json" ? "application/json" : "text/markdown" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = timelineFilename(exportedAt, ext);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const COLOR: Record<EntryKind, string> = {
  user: "255 255 255",
  assistant: "255 255 255",
  thought: "255 255 255",
  thinking: "255 255 255",
  bash: "125 180 255",
  file: "94 234 212",
  computer: "167 139 250",
  browser: "34 211 238",
  tool: "251 191 36",
  status: "255 255 255",
  error: "248 113 113",
  checkpoint: "94 234 212",
  rollback: "251 191 36",
};

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : "");

/** A clickable first-run prompt shown in the empty conversation state. */
export type Starter = { label: string; hint: string; prompt: string; icon?: ReactNode };

/* ── step grouping: consecutive low-level tool calls collapse into one readable line ── */

const LOW_LEVEL_TAGS = new Set(["read", "write", "edit", "multiedit", "notebookedit", "glob", "grep", "bash", "fetch", "search"]);

/** True for raw inspection/edit/shell calls that are noise on their own. Errors and checkpoints always stay visible. */
function isLowLevel(e: Entry): boolean {
  if (e.err || e.checkpoint || e.rollback) return false;
  if (e.kind === "bash" || e.kind === "file") return true;
  return e.kind === "tool" && LOW_LEVEL_TAGS.has(e.tag);
}

type Block = { kind: "entry"; entry: Entry } | { kind: "step"; key: string; entries: Entry[] };

/** Collapse runs of two or more consecutive low-level calls; everything else keeps its own row. */
function toBlocks(entries: Entry[]): Block[] {
  const blocks: Block[] = [];
  let run: Entry[] = [];
  const flush = () => {
    if (run.length >= 2) blocks.push({ kind: "step", key: `step-${run[0].id}`, entries: run });
    else for (const entry of run) blocks.push({ kind: "entry", entry });
    run = [];
  };
  for (const entry of entries) {
    // Zero-value system rows (clean exits, no-op checkpoints) never reach the stream.
    if (isSilentEntry(entry)) continue;
    if (isLowLevel(entry)) run.push(entry);
    else {
      flush();
      blocks.push({ kind: "entry", entry });
    }
  }
  flush();
  return blocks;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const uniqueTexts = (list: Entry[]) => [...new Set(list.map((e) => e.text).filter(Boolean))];

const TEST_CMD = /\b(test|tests|vitest|jest|pytest|playwright|spec)\b/i;
const CHECK_CMD = /\b(tsc|typecheck|lint|build|check)\b/i;

/** One-line summary of a step group, e.g. "Inspected 4 files" or "Ran tests · 2 commands". */
function stepSummary(group: Entry[]): { title: string; detail: string; icon: ReactNode } {
  const reads = group.filter((e) => e.tag === "read");
  const writes = group.filter((e) => ["write", "edit", "multiedit", "notebookedit"].includes(e.tag));
  const searches = group.filter((e) => e.tag === "grep" || e.tag === "glob");
  const bash = group.filter((e) => e.tag === "bash");
  const parts: string[] = [];

  if (reads.length) parts.push(`Inspected ${plural(uniqueTexts(reads).length || reads.length, "file")}`);
  if (writes.length) parts.push(`Edited ${plural(uniqueTexts(writes).length || writes.length, "file")}`);
  if (searches.length) parts.push(`Searched ${plural(uniqueTexts(searches).length || searches.length, "pattern")}`);
  if (bash.length) {
    const cmds = uniqueTexts(bash);
    const tests = cmds.some((c) => TEST_CMD.test(c));
    const checks = cmds.some((c) => CHECK_CMD.test(c));
    if (tests) parts.push("Ran tests");
    else if (checks) parts.push("Ran checks");
    else parts.push(`Ran ${plural(cmds.length || bash.length, "command")}`);
  }

  const title = parts.join(" · ") || `Ran ${plural(group.length, "step")}`;
  const targets = uniqueTexts(group);
  const detail = targets.slice(0, 3).join(" · ") + (targets.length > 3 ? ` · +${targets.length - 3} more` : "");
  const icon = bash.length ? <Terminal size={12} /> : searches.length ? <Search size={12} /> : <FileText size={12} />;
  return { title, detail, icon };
}

function DiffView({ diff }: { diff: WorkspaceDiff }) {
  const [openFile, setOpenFile] = useState<string | null>(diff.files.length === 1 ? diff.files[0].path : null);
  if (!diff.files.length) return <div className="px-2 py-1.5 font-mono text-[11px] text-white/35">No file changes</div>;
  return (
    <div className="mt-1.5 overflow-hidden rounded-lg border border-white/[0.07] bg-black/30">
      {diff.files.map((f: DiffFile) => {
        const open = openFile === f.path;
        return (
          <div key={f.path} className="border-b border-white/[0.05] last:border-b-0">
            <button onClick={() => setOpenFile(open ? null : f.path)} className="flex w-full items-center gap-2 px-2 py-1 text-left font-mono text-[11px] text-white/70 hover:bg-white/[0.04]">
              {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              <span
                className="w-3 text-center"
                style={{ color: f.status === "A" ? "rgb(94 234 212)" : f.status === "D" ? "rgb(248 113 113)" : "rgb(251 191 36)" }}
              >
                {f.status}
              </span>
              <span className="min-w-0 flex-1 truncate">{f.path}</span>
              {f.isBinary ? (
                <span className="text-white/30">binary</span>
              ) : (
                <span className="tabular-nums">
                  <span className="text-emerald-300/80">+{f.insertions}</span> <span className="text-red-300/80">-{f.deletions}</span>
                </span>
              )}
            </button>
            {open && (
              <div className="scroll max-h-72 overflow-auto border-t border-white/[0.05] bg-black/40 py-1 font-mono text-[10.5px] leading-[1.5]">
                {f.isBinary && <div className="px-2 text-white/35">Binary file not shown</div>}
                {f.hunks.map((h, i) => (
                  <div key={i}>
                    <div className="px-2 text-sky-300/60">{h.header}</div>
                    {h.lines.map((l, j) => (
                      <div
                        key={j}
                        className="whitespace-pre px-2"
                        style={
                          l.type === "+"
                            ? { background: "rgb(52 211 153 / 0.10)", color: "rgb(167 243 208)" }
                            : l.type === "-"
                              ? { background: "rgb(248 113 113 / 0.10)", color: "rgb(254 202 202)" }
                              : { color: "rgb(255 255 255 / 0.55)" }
                        }
                      >
                        {l.type}
                        {l.text}
                      </div>
                    ))}
                  </div>
                ))}
                {f.truncated && <div className="px-2 pt-1 text-white/35">Diff truncated</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Two-step restore control: first click arms confirmation, second click restores.
 * After a restore, the same control offers "Undo restore" back to the safety backup.
 */
function RestoreControl({
  targetSha,
  disabled,
  label,
  onRestored,
}: {
  targetSha: string;
  disabled: boolean;
  label: string;
  onRestored: (rb: RollbackMeta) => void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<RollbackMeta | null>(null);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);

  const restore = async (sha: string) => {
    setBusy(true);
    setError("");
    try {
      const rb = await rollbackWorkspace(getSettings(), sha);
      setDone(rb);
      onRestored(rb);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  if (done) {
    return (
      <span className="flex items-center gap-2">
        <span className="font-mono text-[10.5px] text-amber-200/70">restored to {short(done.targetSha)}</span>
        {done.backupSha && done.backupSha !== done.targetSha && (
          <button
            disabled={disabled || busy}
            onClick={() => restore(done.backupSha as string)}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/60 hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
          >
            <RotateCcw size={10} /> Undo restore
          </button>
        )}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1.5">
      {armed ? (
        <>
          <button
            disabled={disabled || busy}
            onClick={() => restore(targetSha)}
            className="rounded-md bg-amber-300/15 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-100 hover:bg-amber-300/25 disabled:opacity-30"
          >
            {busy ? "Restoring…" : `Confirm restore to ${short(targetSha)}`}
          </button>
          <button onClick={() => setArmed(false)} className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/40 hover:text-white">
            Cancel
          </button>
        </>
      ) : (
        <button
          disabled={disabled || busy}
          onClick={() => setArmed(true)}
          title={disabled ? "Unavailable while the agent is running" : undefined}
          className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/60 hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
        >
          {label}
        </button>
      )}
      {error && <span className="font-mono text-[10.5px] text-red-300/80">{error}</span>}
    </span>
  );
}

function CheckpointRow({ cp, isRunActive, onRestored }: { cp: CheckpointMeta; isRunActive: boolean; onRestored: (rb: RollbackMeta) => void }) {
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const changed = cp.filesChanged > 0;

  const toggleDiff = async () => {
    if (diff) return setDiff(null);
    if (!cp.preSha || !cp.postSha) return;
    setLoading(true);
    setError("");
    try {
      setDiff(await fetchWorkspaceDiff(getSettings(), cp.preSha, cp.postSha));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  // No-op checkpoints never render a pill; only real file changes get diff/restore.
  if (!changed) return null;

  return (
    <div className="mt-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-white/60">
          <span className="text-emerald-300/90">+{cp.insertions}</span>
          <span className="text-red-300/90">-{cp.deletions}</span>
          <span className="text-white/35">·</span>
          <span>
            {cp.filesChanged} {cp.filesChanged === 1 ? "file" : "files"}
          </span>
          {cp.postSha && <span className="text-white/25">{short(cp.postSha)}</span>}
        </span>
        <button onClick={toggleDiff} className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/60 hover:bg-white/[0.06] hover:text-white">
          {loading ? "Loading…" : diff ? "Hide diff" : "View diff"}
        </button>
        {cp.preSha && <RestoreControl targetSha={cp.preSha} disabled={isRunActive} label="Restore" onRestored={onRestored} />}
        {error && <span className="font-mono text-[10.5px] text-red-300/80">{error}</span>}
      </div>
      {diff && <><DiffView diff={diff} />
        <button type="button" disabled={isRunActive || accepted || !diff.files.length} onClick={() => {
          const subject = diff.files.slice(0, 3).map((f) => f.path).join(", ");
          if (subject) void tasteClient().recordSignal({ kind: "diff-accepted", topic: subject }).then(() => setAccepted(true)).catch(() => setError("Could not save feedback"));
        }} className="mt-1 rounded px-1.5 py-0.5 text-[10px] text-white/50 hover:text-white disabled:opacity-40">{accepted ? "Marked useful" : "Mark these changes useful"}</button>
      </>}
    </div>
  );
}

/* ── assistant replies: safe markdown prose, no badge clutter ── */

const MD_BLOCK_START = /^(```|#{1,6}\s|>\s?|\s*[-*]\s+|\s*\d+[.)]\s+)/;

/** Inline markdown (code spans, bold, italics, http(s) links) as React nodes; raw HTML is never injected. */
function inlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (tok.startsWith("`")) {
      parts.push(
        <code key={key} className="rounded bg-white/[0.07] px-1 py-px font-mono text-[11.5px] text-amber-100/90">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      parts.push(<strong key={key} className="font-semibold text-white">{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("[")) {
      const label = tok.slice(1, tok.indexOf("]"));
      const href = tok.slice(tok.indexOf("(") + 1, -1);
      parts.push(
        <a key={key} href={href} target="_blank" rel="noreferrer noopener" className="text-sky-300 underline decoration-sky-300/40 underline-offset-2">
          {label}
        </a>,
      );
    } else {
      parts.push(<em key={key} className="text-white/75">{tok.slice(1, -1)}</em>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Fenced code block: language + exact size header, exact-text copy. */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copy, setCopy] = useState<CopyState>("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const meta = codeBlockMeta(lang, code);
  const doCopy = async () => {
    const text = copyableCode(code);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopy("idle"), 1600);
  };
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-white/[0.07] bg-black/35">
      <div className="flex items-center gap-2 border-b border-white/[0.05] px-2.5 py-1">
        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">{meta?.lang ?? "code"}</span>
        {meta && <span className="font-mono text-[9px] tabular-nums text-white/25" title="Exact size of this code block">{meta.label}</span>}
        {meta && (
          <button type="button" onClick={() => void doCopy()} aria-label="Copy this code block"
            title={`Copy the exact code (${meta.label})`}
            className={`ml-auto flex items-center gap-1 font-mono text-[9.5px] hover:text-white/70 ${copy === "failed" ? "text-red-300/80" : "text-white/30"}`}>
            {copy === "copied" ? <Check size={10} /> : <Copy size={10} />}
            {copyLabel(copy)}
          </button>
        )}
      </div>
      <pre className="scroll overflow-x-auto px-2.5 py-2 font-mono text-[11px] leading-[1.6] text-white/80">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Minimal, safe markdown for replies: fenced code, headings, quotes, lists and paragraphs. */
function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) buf.push(lines[i++]);
      i++;
      blocks.push(<CodeBlock key={blocks.length} lang={lang} code={buf.join("\n")} />);
    } else if (/^#{1,6}\s/.test(line)) {
      const level = line.match(/^#+/)![0].length;
      blocks.push(
        <div key={blocks.length} className={`mb-0.5 mt-2.5 font-semibold text-white/95 ${level <= 2 ? "text-[13.5px]" : "text-[12.5px]"}`}>
          {inlineMarkdown(line.replace(/^#+\s*/, ""), `h${blocks.length}`)}
        </div>,
      );
      i++;
    } else if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(
        <blockquote key={blocks.length} className="my-1.5 border-l-2 border-white/[0.12] pl-2.5 text-white/55">
          {inlineMarkdown(buf.join("\n"), `q${blocks.length}`)}
        </blockquote>,
      );
    } else if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      blocks.push(
        <ul key={blocks.length} className="my-1.5 list-disc space-y-1 pl-5 marker:text-white/25">
          {items.map((it, j) => (
            <li key={j}>{inlineMarkdown(it, `ul${blocks.length}-${j}`)}</li>
          ))}
        </ul>,
      );
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      blocks.push(
        <ol key={blocks.length} className="my-1.5 list-decimal space-y-1 pl-5 marker:text-white/25">
          {items.map((it, j) => (
            <li key={j}>{inlineMarkdown(it, `ol${blocks.length}-${j}`)}</li>
          ))}
        </ol>,
      );
    } else if (!line.trim()) {
      i++;
    } else {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !MD_BLOCK_START.test(lines[i])) buf.push(lines[i++]);
      blocks.push(
        <p key={blocks.length} className="whitespace-pre-wrap">
          {inlineMarkdown(buf.join("\n"), `p${blocks.length}`)}
        </p>,
      );
    }
  }
  return <div className="space-y-1">{blocks}</div>;
}

/** Served-model caption: its own muted line, never glued to the reply's last word. */
function TurnCaption({ turn, align = "left" }: { turn: TurnBadge; align?: "left" | "right" }) {
  return (
    <div
      className={`mt-1 font-mono text-[9.5px] leading-none tracking-[0.02em] text-white/25 ${align === "right" ? "text-right" : ""}`}
      title={`Served by ${formatTurnBadge(turn)}`}
    >
      {formatTurnBadge(turn)}
    </div>
  );
}

/** A real assistant reply: full-contrast prose with markdown, model caption kept separate. */
function AssistantRow({ e }: { e: Entry }) {
  const [editing, setEditing] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const setSpeakingBoth = (v: boolean) => { speakingRef.current = v; setSpeaking(v); };
  useEffect(() => {
    const t = setTimeout(() => setCanSpeak(speechSupported(window)), 0);
    return () => { clearTimeout(t); if (speakingRef.current) cancelSpeech(window); };
  }, []);
  const toggleListen = () => {
    if (speaking) { cancelSpeech(window); setSpeakingBoth(false); return; }
    if (speakText(window, sanitizeForSpeech(e.text, 4000), () => setSpeakingBoth(false))) setSpeakingBoth(true);
  };
  const [draft, setDraft] = useState(e.text);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState<CopyState>("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const meta = replyMeta(e.text);
  const doCopy = async () => {
    const text = copyableReply(e.text);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopy("idle"), 1600);
  };
  const copyEdit = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      const signal = signalForEditedOutput(e.text, draft);
      const core = signal ? legacyTasteSignalToCore(signal) : null;
      if (core) recordTasteSignal(core);
      setEditing(false); setError("");
    } catch { setError("Could not copy"); }
  };
  return (
    <li className="rise px-4 py-2">
      <div className="text-[13px] leading-[1.7] text-white/90">
        <Markdown text={e.text} />
      </div>
      {editing ? <div className="mt-2 text-[11px] text-white/50">
        <textarea aria-label="Edit a copy of this reply" className="field min-h-28 w-full" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="button" onClick={() => void copyEdit()} className="mr-3">Copy edited reply</button>
        <button type="button" onClick={() => setEditing(false)}>Cancel</button> {error && <span role="alert">{error}</span>}
      </div> : (
        <span className="mt-1 flex items-center gap-3">
          {meta && (
            <button type="button" onClick={() => void doCopy()} aria-label="Copy this reply"
              title={`Copy the exact reply text (${meta.label})`}
              className={`flex items-center gap-1 text-[10px] hover:text-white/70 ${copy === "failed" ? "text-red-300/80" : "text-white/30"}`}>
              {copy === "copied" ? <Check size={10} /> : <Copy size={10} />}
              {copyLabel(copy)}
            </button>
          )}
          <button type="button" onClick={() => { setDraft(e.text); setEditing(true); }} className="text-[10px] text-white/30 hover:text-white/70">Edit copy</button>
          {canSpeak && (
            <button type="button" onClick={toggleListen} aria-pressed={speaking} aria-label={speaking ? "Stop listening" : "Listen to this reply"}
              className="flex items-center gap-1 text-[10px] text-white/30 hover:text-white/70">
              {speaking ? <Square size={9} fill="currentColor" /> : <Volume2 size={11} />}
              {speaking ? "Stop" : "Listen"}
            </button>
          )}
        </span>
      )}
      {e.turn && <TurnCaption turn={e.turn} align="right" />}
    </li>
  );
}

/** Extended thinking: a quiet, collapsible aside that never reads as a reply. */
function ThinkingRow({ e }: { e: Entry }) {
  const [open, setOpen] = useState(false);
  const [copy, setCopy] = useState<CopyState>("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const meta = thinkingMeta(e.text);
  const preview = meta?.preview ?? "";
  const doCopy = async () => {
    const text = copyableThinking(e.text);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopy("idle"), 1600);
  };
  return (
    <li className="rise px-4 py-0.5">
      <div className="flex items-start rounded-lg transition hover:bg-white/[0.025]">
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-start gap-1.5 px-1 py-1 text-left"
        >
          <ChevronRight size={10} className={`mt-[5px] shrink-0 text-white/20 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="text-[9.5px] uppercase tracking-[0.14em] text-white/25">Thinking</span>
              {meta && <span className="font-mono text-[9.5px] tabular-nums text-white/30" title="Exact size of the hidden thinking text">{meta.label}</span>}
              <span className="ml-auto font-mono text-[9.5px] text-white/30">{open ? "Hide" : "Show"}</span>
            </span>
            {open ? (
              <span className="mt-1 block whitespace-pre-wrap text-[11.5px] italic leading-[1.6] text-white/45">{e.text}</span>
            ) : (
              <span className="mt-0.5 block truncate text-[11.5px] italic leading-relaxed text-white/30">{preview}</span>
            )}
          </span>
        </button>
        {meta && (
          <button type="button" onClick={() => void doCopy()} aria-label="Copy this thinking"
            title="Copy the exact thinking text"
            className={`mt-1 flex shrink-0 items-center gap-1 px-1.5 py-0.5 font-mono text-[9.5px] hover:text-white/70 ${copy === "failed" ? "text-red-300/80" : "text-white/30"}`}>
            {copy === "copied" ? <Check size={10} /> : <Copy size={10} />}
            {copyLabel(copy)}
          </button>
        )}
      </div>
    </li>
  );
}

/** Slim Plan → Work → Checkpoint → Proof rail, derived from entry kinds. */
function PhaseRail({ entries, running }: { entries: Entry[]; running: boolean }) {
  const cur = PHASES.indexOf(derivePhase(entries, running));
  const thinkTotal = thinkingTotal(entries);
  return (
    <div className="flex flex-none items-center gap-1 border-b border-white/[0.05] px-4 py-1.5" aria-label={`Phase ${PHASES[cur]}`}>
      {PHASES.map((ph, i) => (
        <span key={ph} className="flex items-center gap-1">
          <span className={`font-mono text-[9.5px] uppercase tracking-[0.12em] ${i === cur ? "text-[#ffc43d]" : i < cur ? "text-white/55" : "text-white/25"}`}>{ph}</span>
          {i < PHASES.length - 1 && <span className={`h-px w-4 ${i < cur ? "bg-white/35" : "bg-white/[0.08]"}`} aria-hidden />}
        </span>
      ))}
      <span className="ml-3 font-mono text-[9.5px] text-white/35" title="Formless role, derived from phase">{["Architect","Engineer","Critic","Validator"][cur]}</span>
      {thinkTotal && (
        <span className="ml-3 hidden font-mono text-[9.5px] tabular-nums text-white/30 sm:inline" title={`Exact summed size of ${thinkTotal.blocks} thinking blocks in this run (${thinkTotal.lines} lines) — chars, not a token estimate`}>
          {thinkTotal.label}
        </span>
      )}
      <span className="ml-auto font-mono text-[9.5px] text-white/30">{entries.length === 0 ? "no run yet — start a task" : running ? "working" : "idle"}</span>
    </div>
  );
}


/** Formless verb line: what the agent is doing, in one verb + grouped counts.
 *  Raw calls collapse into outcomes — fewer tokens to read, detail below. */
function FormlessStatus({ entries, running }: { entries: Entry[]; running: boolean }) {
  const v = verbStatus(entries, running);
  return (
    <div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/[0.05] px-4 py-2" role="status" aria-label={`${v.verb}. ${v.detail}`}>
      <i className={`h-1.5 w-1.5 flex-none rounded-full ${running ? "dot-live bg-[#ffc43d] text-[#ffc43d]" : "bg-white/25"}`} />
      <span className="text-[12.5px] font-medium text-white/90">{v.verb}</span>
      {v.detail && v.verb !== "Ready" && <span className="min-w-0 truncate font-mono text-[10.5px] text-white/40">{v.detail}</span>}
      {v.verb === "Ready" && <span className="text-[11px] text-white/40">{v.detail}</span>}
      <span className="ml-auto flex flex-wrap gap-1">
        {v.groups.map((g) => (
          <span key={g.label} className="rounded-full border border-white/[0.08] px-1.5 py-px font-mono text-[9px] tabular-nums text-white/45">{g.label} {g.count}</span>
        ))}
        {v.rawCalls > 0 && <span className="rounded-full border border-[#ffc43d]/25 px-1.5 py-px font-mono text-[9px] tabular-nums text-[#ffc43d]/80" title="Raw tool calls grouped into the outcomes above">{v.rawCalls} calls grouped</span>}
      </span>
    </div>
  );
}

/** Inline approval: exact tool + payload summary, Approve/Deny in place. */
function ApprovalCard({ e }: { e: Entry }) {
  const [state, setState] = useState(e.approval?.status ?? "pending");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = e.approval?.approvalId;
  const decide = async (decision: "approve" | "deny") => {
    if (!id) return;
    setBusy(true); setError("");
    try { const r = await resolveApproval(getSettings(), id, decision); setState(r.status); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const pending = state === "pending";
  return (
    <li className="rise px-3 py-1.5">
      <div className={`rounded-[10px] border px-3 py-2 ${pending ? "border-[#ffc43d]/30 bg-[#ffc43d]/[0.05]" : "border-white/[0.07] bg-white/[0.02]"}`} role="group" aria-label={`Approval ${state}`}>
        <div className="flex items-center gap-2">
          <ShieldAlert size={13} className={pending ? "text-[#ffc43d]" : "text-white/35"} />
          <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-white/50">Approval · {state}</span>
          {e.approval?.tool && <span className="truncate font-mono text-[11px] text-white/80">{e.approval.tool}</span>}
        </div>
        <div className="mt-1 break-words font-mono text-[11px] leading-[1.5] text-white/65">{e.text}</div>
        {pending && id && (
          <div className="mt-2 flex gap-1.5">
            <button disabled={busy} onClick={() => decide("approve")} className="min-h-[36px] rounded-lg bg-[#ffc43d] px-3 text-[11.5px] font-medium text-black disabled:opacity-40">Approve</button>
            <button disabled={busy} onClick={() => decide("deny")} className="min-h-[36px] rounded-lg border border-white/[0.12] px-3 text-[11.5px] text-white/75 disabled:opacity-40">Deny</button>
          </div>
        )}
        {pending && !id && <div className="mt-1 font-mono text-[10px] text-white/35">Resolve in approvals — no id on this frame.</div>}
        {error && <div className="mt-1 font-mono text-[10.5px] text-red-300/85">{error}</div>}
      </div>
    </li>
  );
}

/** Loop-breaker card: daemon evidence only — tool, verbatim identical-failure
 *  count, short fingerprint; change-or-approve guidance only when the daemon
 *  actually requires approval. No clearing state is invented. */
function LoopBreakerCard({ meta }: { meta: LoopBreakerMeta }) {
  const card = loopBreakerCard(meta);
  const blocked = meta.state === "blocked";
  return (
    <div
      className={`rounded-[10px] border px-3 py-2 ${blocked ? "border-[#ffc43d]/40 bg-[#ffc43d]/[0.07]" : "border-[#ffc43d]/25 bg-[#ffc43d]/[0.04]"}`}
      role="group"
      aria-label={`Loop breaker ${meta.state}: ${card.headline}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ShieldAlert size={13} className="shrink-0 text-[#ffc43d]" />
        <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[#ffc43d]/85">
          Loop breaker · {blocked ? "identical call blocked" : "tripped"}
        </span>
        <span className="min-w-0 truncate font-mono text-[11px] text-white/85">{meta.toolId}</span>
        <span className="shrink-0 rounded-full border border-[#ffc43d]/30 px-1.5 py-px font-mono text-[9.5px] tabular-nums text-[#ffc43d]">
          {meta.count}× identical failures
        </span>
        {card.fingerprintShort && (
          <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-white/35" title={`Error fingerprint ${meta.fingerprint}`}>
            fp {card.fingerprintShort}
          </span>
        )}
      </div>
      <div className="mt-1 break-words text-[12px] leading-relaxed text-white/75">{card.headline}</div>
      <div className="mt-0.5 text-[11.5px] leading-relaxed text-white/50">{card.guidance}</div>
    </div>
  );
}

/** Pinned plan checklist: the latest checklist the agent itself reported
 *  (TodoWrite / update_plan), states verbatim — never inferred progress.
 *  Renders only when a plan was reported, so first paint pays nothing.
 *  All-done plans collapse to one line; expandable either way. */
function PlanCard({ items, running }: { items: PlanItem[]; running: boolean }) {
  const sum = planSummary(items);
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? !(sum.allDone && !running);
  const pct = sum.total ? Math.round((sum.done / sum.total) * 100) : 0;
  return (
    <section className="flex-none border-b border-white/[0.05] px-3 py-2" aria-label={`Plan checklist, ${sum.headline}`}>
      <div className="rounded-[10px] border border-white/[0.08] bg-white/[0.02] px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(!expanded)}
          aria-expanded={expanded}
          className="flex min-h-[28px] w-full items-center gap-2 text-left"
        >
          <ListChecks size={13} className="shrink-0 text-[#ffc43d]" />
          <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-white/50">Plan</span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-white/70">{sum.headline}</span>
          {!expanded && sum.activeLabel && (
            <span className="min-w-0 truncate text-[11.5px] text-white/55">{sum.activeLabel}…</span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <span className="h-1 w-16 overflow-hidden rounded-full bg-white/[0.08]" aria-hidden>
              <span className="block h-full rounded-full bg-[#ffc43d]" style={{ width: `${pct}%` }} />
            </span>
            {expanded ? <ChevronDown size={12} className="text-white/35" /> : <ChevronRight size={12} className="text-white/35" />}
          </span>
        </button>
        {expanded && (
          <ul className="mt-1 space-y-0.5">
            {items.map((item, i) => (
              <li key={i} className="flex items-start gap-2 py-0.5">
                {item.status === "completed" ? (
                  <span className="mt-px flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-[#ffc43d] text-black"><Check size={9} strokeWidth={3} /></span>
                ) : item.status === "in_progress" ? (
                  <span className={`mt-px h-3.5 w-3.5 shrink-0 rounded-full border-2 border-[#ffc43d] ${running ? "dot-live text-[#ffc43d]" : ""}`} aria-hidden />
                ) : (
                  <span className="mt-px h-3.5 w-3.5 shrink-0 rounded-full border border-white/25" aria-hidden />
                )}
                <span className={`min-w-0 break-words text-[12px] leading-snug ${item.status === "completed" ? "text-white/40 line-through decoration-white/25" : item.status === "in_progress" ? "text-white/90" : "text-white/55"}`}>
                  {item.status === "in_progress" && item.activeForm ? item.activeForm : item.content}
                </span>
                <span className="sr-only">{item.status.replace("_", " ")}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Pinned changed-files summary: aggregated ONLY from the agent's real
 *  file-edit tool events in this trajectory. +/- are payload line diffs;
 *  full-file writes show lines written (prior content unknown, never a
 *  removal count). Renders only when an edit was reported. */
function ChangedFilesCard({ summary, defaultOpen = true }: { summary: ChangedFilesSummary; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = summary.files.slice(0, 8);
  const more = summary.files.length - shown.length;
  return (
    <section className="flex-none max-h-[42%] overflow-y-auto border-b border-white/[0.05] px-3 py-2" aria-label={`Changed files, ${summary.headline}`}>
      <div className="rounded-[10px] border border-white/[0.08] bg-white/[0.02] px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-h-[28px] w-full items-center gap-2 text-left"
        >
          <FileText size={13} className="shrink-0 text-[#ffc43d]" />
          <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-white/50">Changed files</span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-white/70">{summary.headline}</span>
          <span className="ml-auto shrink-0">
            {open ? <ChevronDown size={12} className="text-white/35" /> : <ChevronRight size={12} className="text-white/35" />}
          </span>
        </button>
        {open && (
          <>
            <ul className="mt-1 space-y-0.5">
              {shown.map((f) => {
                const rel = f.path.replace(/^\/workspace\//, "");
                const slash = rel.lastIndexOf("/");
                return (
                  <li key={f.path} className="flex items-baseline gap-2 py-0.5" title={f.path}>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                      {slash >= 0 && <span className="text-white/35">{rel.slice(0, slash + 1)}</span>}
                      <span className="text-white/85">{slash >= 0 ? rel.slice(slash + 1) : rel}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-wide text-white/35">
                      {f.tools.join(" · ")}{f.edits > 1 ? ` ×${f.edits}` : ""}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums">
                      {f.added !== null && f.removed !== null ? (
                        <>
                          <span className="text-emerald-300/85">+{f.added}</span>{" "}
                          <span className="text-red-300/75">−{f.removed}</span>
                        </>
                      ) : f.added !== null ? (
                        <span className="text-white/45">{f.added} lines written</span>
                      ) : (
                        <span className="text-white/35">edited</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            {more > 0 && <div className="mt-0.5 font-mono text-[10px] text-white/35">+{more} more file{more === 1 ? "" : "s"}</div>}
            <div className="mt-1 text-[10.5px] leading-snug text-white/35">
              From the agent&apos;s edit calls in this trajectory; shell edits aren&apos;t counted.
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * A sent prompt: long ones collapse behind an honest size count, and
 * every bubble can be copied or loaded back into the composer (Reuse)
 * for editing/resending — the exact text, never a summary.
 */
function UserRow({ e }: { e: Entry }) {
  const collapsible = shouldCollapse(e.text);
  const [expanded, setExpanded] = useState(false);
  const [copy, setCopy] = useState<CopyState>("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(e.text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopy("idle"), 1600);
  };
  const doReuse = () => {
    const detail = reuseDetail(e.text);
    if (detail) window.dispatchEvent(new CustomEvent(REUSE_EVENT, { detail }));
  };
  const clamped = collapsible && !expanded;
  return (
    <li className="rise px-4 py-2">
      <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md border border-white/[0.08] bg-white/[0.05] px-3.5 py-2">
        <div className={`whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-white/90 ${clamped ? "line-clamp-6" : ""}`}>
          {e.text}
        </div>
        <span className="mt-1 flex flex-wrap items-center justify-end gap-3">
          {collapsible && (
            <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}
              className="text-[10px] text-[#ffc43d]/70 hover:text-[#ffc43d]">
              {collapseLabel(e.text, expanded)}
            </button>
          )}
          <button type="button" onClick={() => void doCopy()} aria-label="Copy this prompt"
            className={`flex items-center gap-1 text-[10px] hover:text-white/70 ${copy === "failed" ? "text-red-300/80" : "text-white/30"}`}>
            {copy === "copied" ? <Check size={10} /> : <Copy size={10} />}
            {copyLabel(copy)}
          </button>
          <button type="button" onClick={doReuse} aria-label="Reuse this prompt in the composer"
            className="flex items-center gap-1 text-[10px] text-white/30 hover:text-white/70">
            <RotateCcw size={10} />
            Reuse
          </button>
        </span>
      </div>
    </li>
  );
}

function Row({ e, isRunActive, onRestored, onRetry, nested = false, loopJournal = [] }: { e: Entry; isRunActive: boolean; onRestored: (rb: RollbackMeta) => void; onRetry?: () => void; nested?: boolean; loopJournal?: LoopBreakerMeta[] }) {
  const [open, setOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const c = COLOR[e.kind];
  const dim = e.kind === "thinking" || e.kind === "status";
  const long = e.text.length > 220 || e.text.split("\n").length > 4;
  const pad = nested ? "px-2 py-1" : "px-4 py-[7px]";
  // Long tool output compresses to head+tail with the suppressed middle
  // counted; the full text stays one expand (or copy) away.
  const comp = isCompressibleKind(e.kind) ? compressToolOutput(e.text) : null;
  const dur = toolDurationChip(e);
  const compressed = !!comp?.compressed;
  const outMeta = outputCopyMeta(e.kind, e.text);
  const doCopyOutput = () => {
    const exact = copyableOutput(e.kind, e.text);
    if (exact === null) return;
    void navigator.clipboard?.writeText(exact).then(() => {
      setCopyState("copied");
      setTimeout(() => setCopyState("idle"), 1600);
    }).catch(() => setCopyState("failed"));
  };

  // Text replies (and legacy "thought" entries from older sessions) render as prose,
  // never as a thought badge; extended thinking gets its own quiet disclosure.
  if (e.kind === "assistant" || e.kind === "thought") return <AssistantRow e={e} />;
  if (e.kind === "thinking") return <ThinkingRow e={e} />;
  if (e.tag === "approval") return <ApprovalCard e={e} />;
  // Plan updates pin as one checklist card above the stream; the raw
  // per-update rows would just repeat it.
  if (e.tag === "plan" && e.plan?.length) return null;
  if (e.tag === "loop-breaker" && e.loopBreaker) {
    return (
      <li className="rise px-3 py-1.5">
        <LoopBreakerCard meta={e.loopBreaker} />
      </li>
    );
  }
  // A checkpoint that changed nothing is noise: keep the pill for real file changes only.
  if (e.kind === "checkpoint" && !(e.checkpoint?.filesChanged)) return null;

  if (e.kind === "user") return <UserRow e={e} />;

  if (e.kind === "error") {
    const h = humanizeRunError(e.detail ? `${e.text} ${e.detail}` : e.text, e.tag);
    return (
      <li className="rise px-4 py-1.5">
        <div className="flex gap-2.5 rounded-xl border border-red-300/20 bg-red-400/[0.07] px-3 py-2.5">
          <i className="dot mt-[6px]" style={{ color: "rgb(248 113 113 / 0.9)" }} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-red-100">{h.title}</div>
            <div className="mt-0.5 text-[12px] leading-relaxed text-white/60">{h.next}</div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {onRetry && !isRunActive && <button type="button" onClick={onRetry} className="neo-btn h-8 rounded-full px-3.5 text-[12px]">Retry</button>}
              {h.raw && h.raw !== h.title && (
                <details className="min-w-0">
                  <summary className="cursor-pointer text-[11px] text-white/40 hover:text-white/70">Technical details</summary>
                  <div className="mt-1 max-w-full break-words font-mono text-[10.5px] leading-relaxed text-red-300/60">{h.raw}</div>
                </details>
              )}
            </div>
          </div>
        </div>
      </li>
    );
  }
  if (e.kind === "status" && e.tag === "router") {
    return (
      <li className="rise flex gap-2.5 px-4 py-[7px]">
        <i className="dot mt-[7px]" style={{ color: `rgb(${c} / 0.5)` }} />
        <div className="min-w-0 flex-1 text-[11.5px] text-white/50">{humanRoutingLine(e.text)}
          <details className="inline-block ml-2"><summary className="cursor-pointer text-[10.5px] text-white/30 hover:text-white/60">Technical details</summary>
          <span className="block break-words font-mono text-[10.5px] text-white/35">{e.text}</span></details>
        </div>
      </li>
    );
  }

  return (
    <li className={`rise flex gap-2.5 ${pad}`}>
      <i className="dot mt-[7px]" style={{ color: `rgb(${c} / ${dim ? 0.3 : 0.95})` }} />
      <div className="min-w-0 flex-1">
        <div
          onClick={() => long && !compressed && setOpen((o) => !o)}
          className={`break-words font-mono text-[11.5px] leading-[1.55] ${long && !compressed ? "cursor-pointer" : ""}`}
          style={{ color: "rgb(255 255 255 / 0.78)" }}
        >
          <span className="mr-2 text-[9.5px] uppercase tracking-[0.12em]" style={{ color: `rgb(${c} / ${dim ? 0.45 : 0.8})` }}>
            {e.tag}
          </span>
          {compressed && comp && !open ? (
            <span className="whitespace-pre-wrap">
              {collapseRepeatedLines(comp.head).map((line, i) => (
                <span key={i} className="block">
                  {line.text}
                  {line.count > 1 && <span className="ml-2 rounded-full border border-[#ffc43d]/25 px-1.5 py-px text-[9px] tabular-nums text-[#ffc43d]/80">×{line.count}</span>}
                </span>
              ))}
              <button
                type="button"
                aria-expanded={false}
                onClick={() => setOpen(true)}
                className="my-1 flex w-full items-center gap-2 rounded-md border border-[#ffc43d]/20 bg-[#ffc43d]/[0.04] px-2 py-1 text-left text-[10.5px] tabular-nums text-[#ffc43d]/85 transition hover:bg-[#ffc43d]/[0.09]"
                title="Full output is kept — this only hides the middle in view"
              >
                <ChevronRight size={11} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{comp.label}</span>
                {comp.repeatedCollapsed > 0 && <span className="shrink-0 text-white/35">{comp.repeatedCollapsed} repeats folded</span>}
              </button>
              {collapseRepeatedLines(comp.tail).map((line, i) => (
                <span key={i} className="block">
                  {line.text}
                  {line.count > 1 && <span className="ml-2 rounded-full border border-[#ffc43d]/25 px-1.5 py-px text-[9px] tabular-nums text-[#ffc43d]/80">×{line.count}</span>}
                </span>
              ))}
            </span>
          ) : (
            <span className={long && !open ? "line-clamp-4 whitespace-pre-wrap" : "whitespace-pre-wrap"}>{e.text}</span>
          )}
        </div>
        {compressed && comp && (
          <div className="mt-1 flex items-center gap-2 font-mono text-[10px] tabular-nums text-white/35">
            <span>
              {comp.totalLines.toLocaleString("en-US")} lines · {comp.totalChars.toLocaleString("en-US")} chars
            </span>
            {open && (
              <button type="button" aria-expanded={true} onClick={() => setOpen(false)} className="rounded-full border border-white/10 px-2 py-px text-white/55 transition hover:bg-white/[0.05] hover:text-white/85">
                collapse output
              </button>
            )}
            <button
              type="button"
              onClick={doCopyOutput}
              className="rounded-full border border-white/10 px-2 py-px text-white/55 transition hover:bg-white/[0.05] hover:text-white/85"
            >
              {copyState === "copied" ? "copied full output" : copyState === "failed" ? "copy failed" : "copy full output"}
            </button>
          </div>
        )}
        {e.detail && (
          <button
            type="button"
            aria-expanded={detailOpen}
            onClick={() => e.detail!.length > 140 && setDetailOpen((o) => !o)}
            title={e.detail}
            className={`mt-0.5 block max-w-full text-left font-mono text-[10.5px] ${detailOpen ? "whitespace-pre-wrap break-words" : "truncate"} ${e.detail.length > 140 ? "cursor-pointer" : "cursor-default"}`}
            style={{ color: e.err ? "rgb(248 113 113 / 0.8)" : "rgb(255 255 255 / 0.3)" }}
          >
            ↳ {e.detail}
            {e.detail.length > 140 && !detailOpen && <span className="text-[#ffc43d]/70"> · expand</span>}
          </button>
        )}
        {(dur || (!compressed && outMeta)) && (
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
            {dur && (
              <span
                className={`inline-block rounded-full border px-1.5 py-px font-mono text-[9px] tabular-nums ${dur.slow ? "border-[#ffc43d]/35 text-[#ffc43d]/90" : "border-white/[0.08] text-white/35"}`}
                title="Measured tool wall time, call to result"
              >
                {dur.label}
              </span>
            )}
            {!compressed && outMeta && (
              <>
                <span className="font-mono text-[9px] tabular-nums text-white/30">{outMeta.label}</span>
                <button
                  type="button"
                  onClick={doCopyOutput}
                  aria-label="Copy this output"
                  className={`flex items-center gap-1 rounded-full border px-1.5 py-px font-mono text-[9px] transition hover:bg-white/[0.05] ${copyState === "failed" ? "border-red-300/30 text-red-300/80" : "border-white/[0.08] text-white/45 hover:text-white/85"}`}
                >
                  {copyState === "copied" ? <Check size={9} /> : <Copy size={9} />}
                  {copyLabel(copyState)}
                </button>
              </>
            )}
          </span>
        )}
        {e.loopBreaker && e.tag !== "loop-breaker" && !shouldHideInlineLoopBreaker(e.loopBreaker, loopJournal) && (
          <div className="mt-1.5">
            <LoopBreakerCard meta={e.loopBreaker} />
          </div>
        )}
        {e.turn && <TurnCaption turn={e.turn} />}
        {e.kind === "checkpoint" && e.checkpoint && <CheckpointRow cp={e.checkpoint} isRunActive={isRunActive} onRestored={onRestored} />}
        {e.kind === "rollback" && e.rollback?.backupSha && (
          <div className="mt-1">
            <RestoreControl targetSha={e.rollback.backupSha} disabled={isRunActive} label="Undo restore" onRestored={onRestored} />
          </div>
        )}
      </div>
    </li>
  );
}

/** Collapsible summary row for a run of low-level tool calls; full detail stays one click away. */
function Step({ entries, isRunActive, onRestored, loopJournal = [], foldSignal = null }: { entries: Entry[]; isRunActive: boolean; onRestored: (rb: RollbackMeta) => void; loopJournal?: LoopBreakerMeta[]; foldSignal?: StepFoldSignal | null }) {
  const [open, setOpen] = useState(false);
  // Bulk expand/collapse: applies on each nonce bump (and on mount, so a
  // step group that appears mid-run matches the last bulk fold). Toggling
  // this step individually afterwards still wins until the next bulk fold.
  const foldNonce = foldSignal?.nonce ?? 0;
  const [appliedFoldNonce, setAppliedFoldNonce] = useState(0);
  if (foldSignal && appliedFoldNonce !== foldNonce) {
    setAppliedFoldNonce(foldNonce);
    setOpen(foldSignal.open);
  }
  const { title, detail, icon } = stepSummary(entries);
  const suppressed = outputTotals(entries);
  const stepTime = stepToolTime(entries);
  return (
    <li className="rise px-3 py-1">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/[0.035]"
      >
        <ChevronRight size={11} className={`shrink-0 text-white/25 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <span className="shrink-0 text-white/35">{icon}</span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-white/60">{title}</span>
        {stepTime && (
          <span className="shrink-0 rounded-full border border-white/[0.08] px-1.5 py-px font-mono text-[9px] tabular-nums text-white/40" title={`Sum of measured tool wall time across ${stepTime.measured} of ${entries.length} calls in this step`}>
            {stepTime.label}
          </span>
        )}
        {suppressed.suppressedLines > 0 && (
          <span className="shrink-0 rounded-full border border-[#ffc43d]/25 px-1.5 py-px font-mono text-[9px] tabular-nums text-[#ffc43d]/80" title={`${suppressed.compressed} long outputs compressed in view — expand the step, then the output, for the full text`}>
            −{suppressed.suppressedLines.toLocaleString("en-US")} lines hidden
          </span>
        )}
        <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-white/20">{entries.length}</span>
      </button>
      {!open && detail && <div className="ml-[31px] truncate font-mono text-[10px] text-white/20">{detail}</div>}
      {open && (
        <ul className="ml-2 mt-0.5 border-l border-white/[0.06]">
          {entries.map((e) => (
            <Row key={e.id} e={e} isRunActive={isRunActive} onRestored={onRestored} nested loopJournal={loopJournal} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** First-run / empty-session state: a calm prompt with clickable starter tasks. */
function EmptyState({ starters, onStarter }: { starters: Starter[]; onStarter?: (prompt: string) => void }) {
  if (!starters.length) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-1.5 w-1.5 rounded-full bg-white/15" />
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 items-center justify-center overflow-y-auto px-4 py-6">
      <div className="w-full max-w-sm">
        <div className="text-center text-[13px] font-medium text-white/70">Start something</div>
        <p className="mb-4 mt-1 text-center text-[11px] leading-relaxed text-white/30">Describe a task below (type + Enter), or pick a starter — 1 click to first run. ⌘K commands · ? shortcuts.</p>
        <div className="grid gap-1.5">
          {starters.map((s) => (
            <button
              key={s.label}
              onClick={() => onStarter?.(s.prompt)}
              className="group flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-left transition hover:border-white/[0.14] hover:bg-white/[0.045]"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-white/[0.03] text-white/40 transition group-hover:text-amber-100/80">
                {s.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] text-white/70 transition group-hover:text-white/90">{s.label}</span>
                <span className="block truncate text-[10.5px] text-white/25">{s.hint}</span>
              </span>
              <ChevronRight size={12} className="shrink-0 text-white/15 transition group-hover:text-white/45" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Gradient scoreboard strip: metrics with deltas, golden-rule verdict, RFC, focus, graveyard. */
function GradientStrip({ gradient }: { gradient: GradientStatus }) {
  if (!gradient.enabled) return null;
  if (!gradient.hasScoreboard) {
    return <div className="mt-1 text-white/35">Scoreboard not authored yet — the loop will write one before optimizing.</div>;
  }
  const verdict = gradient.lastVerdict;
  const focus = gradient.focus;
  return (
    <div className="mt-1 space-y-0.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="uppercase tracking-[0.12em] text-white/25">Scoreboard</span>
        {(gradient.metrics ?? []).map((m) => (
          <span key={m.name} className="font-mono tabular-nums text-white/60" title={`${m.name}: baseline ${m.baseline ?? "–"} (${m.direction} is better)`}>
            {m.name} {m.value ?? "–"}
            <span className={m.deltaPct !== null && m.deltaPct !== undefined && m.deltaPct >= 0 ? "text-emerald-300/80" : "text-amber-300/80"}>
              {" "}{m.deltaPct !== null && m.deltaPct !== undefined && m.deltaPct >= 0 ? "▲" : "▼"}{fmtPct(m.deltaPct)}
            </span>
          </span>
        ))}
        <span className="font-mono tabular-nums text-amber-100/80" title="Weighted composite vs baseline">
          composite {fmtPct(gradient.compositePct)}
        </span>
        {gradient.plateau && <span className="text-amber-300/80">plateau</span>}
      </div>
      {verdict && (
        <div className={verdict.keep ? "text-emerald-300/70" : "text-amber-300/70"} title={verdict.reason}>
          cycle {verdict.cycle} {verdict.keep ? "kept" : "rolled back"} · golden rule {fmtPct(verdict.compositePct)}
        </div>
      )}
      {gradient.currentRfc && (
        <div className="truncate text-white/40" title={gradient.currentRfc.hypothesis}>
          RFC → {gradient.currentRfc.targetMetric}: {gradient.currentRfc.hypothesis}
        </div>
      )}
      {gradient.auction?.winner && (
        <div className="truncate text-white/35" title={gradient.auction.winner.hypothesis}>
          Auction winner ({gradient.auction.winner.lens}, priority {gradient.auction.winner.priority}) · {gradient.auction.ignored.length} deliberately ignored
          {gradient.auction.disqualified ? " · pre-mortem disqualified the first pick" : ""}
        </div>
      )}
      {focus?.needsInput && focus.question && (
        <div className="text-amber-200/90">Focus Supervisor needs input: {focus.question} — answer in the objective/state, then resume 24/7.</div>
      )}
      {focus && !focus.needsInput && focus.lastVerdict && (
        <div className="text-white/35" title={focus.reason}>Focus: {focus.lastVerdict}{focus.reason ? ` — ${focus.reason}` : ""}</div>
      )}
      {gradient.latent && (
        <div className="truncate text-white/35" title={gradient.latent.successFeel}>Latent goal: {gradient.latent.latent}</div>
      )}
      {!!gradient.graveyardCount && (
        <div className="truncate text-white/35" title={gradient.latestGraveyard ?? undefined}>
          Graveyard: {gradient.graveyardCount} failed bet{gradient.graveyardCount === 1 ? "" : "s"}
          {gradient.latestGraveyard ? ` · latest: ${gradient.latestGraveyard}` : ""}
        </div>
      )}
      {gradient.lastBets && (
        <div className="text-white/35">
          Bets cycle {gradient.lastBets.cycle}: {gradient.lastBets.bets.map((b) => `${b.label} ${fmtPct(b.compositePct)}`).join(" · ")}
          {gradient.lastBets.winner ? ` → kept ${gradient.lastBets.winner}` : " → all rolled back"}
        </div>
      )}
    </div>
  );
}

/** Subtle Focus Watchdog badge: only non-CONTINUE verdicts surface. */
function WatchdogBadge({ verdict }: { verdict: WatchdogVerdict | null }) {
  if (!verdict || verdict.kind === "CONTINUE") return null;
  const escalate = verdict.kind === "ESCALATE_TO_USER";
  return (
    <div className="flex-none border-b border-white/[0.05] px-4 py-1.5 text-[11px]" role="status">
      <span
        className={
          "rounded-full border px-2 py-0.5 text-[10.5px] font-medium " +
          (escalate ? "border-red-300/25 bg-red-300/[0.07] text-red-200/90" : "border-amber-300/25 bg-amber-300/[0.07] text-amber-200/90")
        }
        title={verdict.digest}
      >
        Focus watchdog · {verdict.kind.replace(/_/g, " ")}
      </span>
      <span className="ml-2 text-white/50">{verdict.reason}</span>
    </div>
  );
}

/** Compact sculpting progress strip: depth badge, live score, keeps/reverts, #1 flaw, rubric + dead ends. */
function SculptingProgress() {
  const { status } = useAutonomousStatus();
  const [open, setOpen] = useState(false);
  const sculpt = status?.sculpt;
  const gradient = status?.gradient;
  if (!sculpt) {
    if (!gradient?.enabled) return null;
    return (
      <div className="flex-none border-b border-white/[0.05] px-4 py-2 text-[11px]">
        <GradientStrip gradient={gradient} />
      </div>
    );
  }
  const target = normalizeDepthLevel(sculpt.targetDepth);
  const targetScore = Number(sculpt.targetScore) || targetScoreFor(target);
  const rubric = sculpt.rubric;
  return (
    <div className="flex-none border-b border-white/[0.05] px-4 py-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="rounded-full border border-amber-300/20 bg-amber-300/[0.06] px-2 py-0.5 text-[10.5px] text-amber-100/90">{depthBadge(sculpt)}</span>
        <span className="font-mono tabular-nums text-white/70" title="Critic score / target">
          {scoreLabel(sculpt.score, targetScore)}
        </span>
        <span className="text-emerald-300/70" title="Cycles kept by the checkpoint gate">
          {sculpt.kept ?? 0} kept
        </span>
        <span className="text-amber-300/70" title="Cycles auto-rolled back">
          {sculpt.reverted ?? 0} reverted
        </span>
        {sculpt.phase && <span className="uppercase tracking-[0.12em] text-white/25">{sculpt.phase}</span>}
        {sculpt.flaw && (
          <span className="min-w-0 flex-1 truncate text-white/40" title={sculpt.flaw}>
            #1 {sculpt.flaw}
          </span>
        )}
        <button onClick={() => setOpen((o) => !o)} className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/50 hover:bg-white/[0.06] hover:text-white">
          {open ? "Hide" : "Details"}
        </button>
      </div>
      {gradient && <GradientStrip gradient={gradient} />}
      {open && (
        <div className="scroll mt-2 max-h-48 overflow-y-auto rounded-lg border border-white/[0.06] bg-black/25 p-2 font-mono text-[10.5px] leading-[1.5] text-white/60">
          {rubric ? (
            <>
              <div className="mb-1 uppercase tracking-[0.12em] text-white/30">Rubric · {rubric.criteria?.length ?? 0} criteria</div>
              <ul className="space-y-1">
                {(rubric.criteria ?? []).map((c) => (
                  <li key={c.id}>
                    <span className="text-white/80">{c.label}</span> <span className="text-white/30">{Math.round(c.weight * 100)}%</span>
                    <div className="text-white/35">✓ {c.pass} · verify: {c.verify}</div>
                  </li>
                ))}
              </ul>
              <div className="mb-1 mt-2 uppercase tracking-[0.12em] text-white/30">Level gates</div>
              {(["1", "2", "3", "4"] as const).map((l) => (
                <div key={l} className={Number(l) === target ? "text-amber-200/80" : ""}>
                  L{l}: {rubric.levels?.[l]?.pass ?? "–"} · {rubric.levels?.[l]?.verify ?? "–"}
                </div>
              ))}
            </>
          ) : (
            <div className="text-white/30">Rubric initializing…</div>
          )}
          <div className="mb-1 mt-2 uppercase tracking-[0.12em] text-white/30">Dead ends</div>
          {sculpt.deadEnds?.length ? (
            <ul className="space-y-0.5 text-amber-200/60">
              {sculpt.deadEnds.map((d, i) => (
                <li key={i}>· {d}</li>
              ))}
            </ul>
          ) : (
            <div className="text-white/30">None yet.</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Session time detail: a hairline tabular-nums pill (pulse only while a run
 * is active) expanding to session elapsed / current turn / last run start.
 * All values come from agent stats + entry timestamps — nothing invented.
 */
function TimeDetail({ entries, running, stats, now }: { entries: Entry[]; running: boolean; stats: Stats; now: number }) {
  const [open, setOpen] = useState(false);
  const b = timeBreakdown({
    elapsedMs: stats.elapsedMs,
    runStartedAt: stats.runStartedAt,
    running,
    entries,
    now,
  });
  const clock = (at: number | null) => (at === null ? "—" : new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  const rows: [string, string][] = [
    ["Session", fmtDuration(b.sessionMs)],
    ["Turn", b.turnMs === null ? "—" : fmtDuration(b.turnMs)],
    [running ? "Run started" : "Last run", clock(b.lastRunAt)],
    ["Turns", String(stats.turns)],
  ];
  return (
    <span className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={running ? "Agent running — time detail" : "Session time detail"}
        title="Time detail"
        className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-[3px] font-mono text-[11px] tabular-nums text-white/60 transition hover:border-white/[0.14] hover:text-white/85"
      >
        <i className={`dot ${running ? "dot-live" : ""}`} style={{ color: running ? "rgb(94 234 212)" : "rgb(255 255 255 / 0.25)" }} />
        <span className="text-white/85">{fmtDuration(b.sessionMs)}</span>
        {running && b.turnMs !== null && <span className="text-white/35">· turn {fmtDuration(b.turnMs)}</span>}
        <ChevronDown size={10} className={`text-white/30 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <span className="absolute bottom-full left-0 z-20 mb-2 block w-44 rounded-xl border border-white/[0.08] bg-[#0a0d13]/95 p-2.5 shadow-xl backdrop-blur">
          {rows.map(([label, value]) => (
            <span key={label} className="flex items-baseline justify-between gap-3 py-[3px] font-mono text-[10.5px] tabular-nums">
              <span className="uppercase tracking-[0.12em] text-white/30">{label}</span>
              <span className="text-white/80">{value}</span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * Run receipt: calm cost/time card closing the trajectory — tokens, spend,
 * duration, and model mix for the latest run, from recorded turn badges
 * only. Unpriced turns are excluded from $ and said so; free/local is $0.
 * Renders nothing until a run has measured turns.
 */
function RunReceiptCard({ entries, running, showCost, now }: { entries: Entry[]; running: boolean; showCost: boolean; now: number | null }) {
  const receipt = useMemo(
    () => buildRunReceipt(entries, { running, now: now ?? undefined }),
    [entries, running, now],
  );
  const [copied, setCopied] = useState(false);
  const scrubPoints = useMemo(() => buildReceiptScrub(entries), [entries]);
  // null = at the end (follows a live run); a number pins that turn.
  const [scrub, setScrub] = useState<number | null>(null);
  if (!receipt) return null;
  const scrubIdx = scrub === null ? scrubPoints.length - 1 : Math.min(scrub, scrubPoints.length - 1);
  const scrubPoint = scrubIdx >= 0 ? scrubPoints[scrubIdx] : null;
  const scrubbedBack = scrub !== null && scrubIdx < scrubPoints.length - 1;
  const copy = () => {
    try {
      void navigator.clipboard?.writeText(receiptText(receipt, { showCost, running })).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      });
    } catch { /* clipboard unavailable — card stays readable */ }
  };
  const clock = receipt.startedAt === null ? null
    : new Date(receipt.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const shownModels = receipt.models.slice(0, 5);
  return (
    <div className="mx-3 mb-3 mt-3 rounded-xl border border-white/[0.06] bg-black/20 p-3" aria-label={running ? "Run receipt so far" : "Last run receipt"}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-white/30">
          {running ? "Run so far" : "Last run receipt"}{clock ? ` · ${clock}` : ""} · <span className={receiptVerdict(entries, running) === "Verified" ? "text-emerald-300/90" : receiptVerdict(entries, running) === "Failed" ? "text-red-300/90" : "text-amber-200/85"}>{receiptVerdict(entries, running)}</span>
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy run receipt as text"
          title="Copy receipt"
          className="flex items-center gap-1 rounded-md px-1 py-0.5 font-mono text-[9.5px] text-white/30 transition hover:text-white/75"
        >
          {copied ? <Check size={10} className="text-amber-200/80" /> : <Copy size={10} />}
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        {showCost ? (
          <span className={`font-mono text-[20px] leading-none tabular-nums ${(scrubbedBack ? scrubPoint?.cumCostUsd : receipt.costUsd) == null ? "text-white/45" : "text-white/90"}`}>
            {(scrubbedBack ? scrubPoint?.cumCostUsd : receipt.costUsd) == null
              ? "cost unknown"
              : formatUsd((scrubbedBack ? scrubPoint?.cumCostUsd : receipt.costUsd) as number)}
          </span>
        ) : (
          <span className="font-mono text-[20px] leading-none tabular-nums text-white/90">{formatTokens(scrubbedBack && scrubPoint ? scrubPoint.cumTokens : receipt.totalTokens)} tok</span>
        )}
        <span className="font-mono text-[11px] tabular-nums text-white/40">
          {scrubbedBack && scrubPoint ? (
            <>
              {showCost && `${formatTokens(scrubPoint.cumTokens)} tok · `}
              turn {scrubPoint.turn} of {scrubPoints.length} · so far
            </>
          ) : (
            <>
              {showCost && `${formatTokens(receipt.totalTokens)} tok · `}
              {receipt.durationMs !== null && `${formatRunDuration(receipt.durationMs)} · `}
              {receipt.turns} turn{receipt.turns === 1 ? "" : "s"}
            </>
          )}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-white/35">
        {receipt.splitKnown && (
          <span>in {receipt.inputTokens.toLocaleString("en-US")} · out {receipt.outputTokens.toLocaleString("en-US")}</span>
        )}
        {receipt.toolCalls > 0 && (
          <span>{receipt.toolCalls} tool call{receipt.toolCalls === 1 ? "" : "s"}</span>
        )}
        {receipt.errors > 0 && <span className="text-amber-200/70">{receipt.errors} error{receipt.errors === 1 ? "" : "s"}</span>}
        {receipt.freeLocalTurns > 0 && (
          <span className="text-emerald-300/70">free-local {receipt.freeLocalTurns} turn{receipt.freeLocalTurns === 1 ? "" : "s"} · $0</span>
        )}
      </div>
      {scrubPoints.length >= 2 && scrubPoint && (
        <div className="mt-2.5" aria-label="Scrub through measured turns">
          <input
            type="range"
            min={0}
            max={scrubPoints.length - 1}
            step={1}
            value={scrubIdx}
            onChange={(e) => {
              const v = Number(e.target.value);
              setScrub(v >= scrubPoints.length - 1 ? null : v);
            }}
            aria-label={`Receipt turn ${scrubPoint.turn} of ${scrubPoints.length}`}
            className="h-1 w-full cursor-pointer appearance-none rounded-full outline-none [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-amber-200/70 [&::-webkit-slider-thumb]:bg-[#ffc43d] [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-amber-200/70 [&::-moz-range-thumb]:bg-[#ffc43d]"
            style={{
              background: `linear-gradient(to right, rgba(255,196,61,0.55) ${scrubPoints.length > 1 ? (scrubIdx / (scrubPoints.length - 1)) * 100 : 100}%, rgba(255,255,255,0.08) ${scrubPoints.length > 1 ? (scrubIdx / (scrubPoints.length - 1)) * 100 : 100}%)`,
            }}
          />
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-[10px] tabular-nums text-white/35">
            <span className="min-w-0 truncate text-white/55">
              turn {scrubPoint.turn}/{scrubPoints.length} · {scrubPoint.label}
            </span>
            <span>+{formatTokens(scrubPoint.turnTokens)} tok</span>
            {scrubPoint.elapsedMs !== null && <span>{formatRunDuration(scrubPoint.elapsedMs)} in</span>}
            {scrubPoint.toolCalls > 0 && <span>{scrubPoint.toolCalls} tool{scrubPoint.toolCalls === 1 ? "" : "s"} so far</span>}
            {scrubPoint.errors > 0 && <span className="text-amber-200/70">{scrubPoint.errors} error{scrubPoint.errors === 1 ? "" : "s"} so far</span>}
            {showCost && scrubPoint.unknownCostTurns > 0 && (
              <span>{scrubPoint.unknownCostTurns} unpriced so far</span>
            )}
            {scrubbedBack && (
              <button
                type="button"
                onClick={() => setScrub(null)}
                className="ml-auto flex-none rounded-md px-1 py-0.5 text-amber-200/80 transition hover:text-amber-100"
              >
                back to end
              </button>
            )}
          </div>
        </div>
      )}
      <div className="mt-2.5 space-y-1.5">
        {shownModels.map((row) => (
          <div key={row.label} className="font-mono text-[10px] tabular-nums text-white/35">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-white/55">{row.label}</span>
              <span className="flex-none">
                {row.sharePct}% · {formatTokens(row.totalTokens)} tok
                {showCost && (row.costUsd === null ? " · cost unknown" : ` · ${formatUsd(row.costUsd)}`)}
              </span>
            </div>
            <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
              <div className="h-full rounded-full bg-amber-300/45" style={{ width: `${Math.max(2, row.sharePct)}%` }} />
            </div>
          </div>
        ))}
        {receipt.models.length > shownModels.length && (
          <div className="font-mono text-[10px] text-white/25">+{receipt.models.length - shownModels.length} more model{receipt.models.length - shownModels.length === 1 ? "" : "s"}</div>
        )}
      </div>
      {showCost && receipt.unknownCostTurns > 0 && (
        <p className="mt-2 font-mono text-[10px] leading-relaxed text-white/30">
          {receipt.unknownCostTurns} turn{receipt.unknownCostTurns === 1 ? "" : "s"} unpriced — excluded from $ totals, never counted as $0.
        </p>
      )}
      {!receipt.splitKnown && (
        <p className="mt-2 font-mono text-[10px] leading-relaxed text-white/30">
          Some turns recorded only a token total (no in/out split).
        </p>
      )}
    </div>
  );
}

/**
 * One adapter audit event interleaved in the trajectory: the daemon's own
 * record (.winkit/adapter-audit.jsonl) of an approval, denial, or adapter
 * invocation, placed at the time it happened. Quiet by default; a recorded
 * denial or error outcome is the only thing that raises its voice.
 */
function AuditRow({ item }: { item: AuditTimelineItem }) {
  const bad = item.severity === "denied" || item.severity === "error";
  const chip = item.decision ?? item.outcome ?? "event";
  return (
    <li className="rise px-4 py-[5px]" data-audit-id={item.id}>
      <div className={`flex gap-2.5 rounded-lg border px-2.5 py-1.5 ${bad ? "border-red-300/20 bg-red-400/[0.05]" : "border-white/[0.05] bg-white/[0.015]"}`}>
        <span className={`mt-[1px] shrink-0 ${bad ? "text-red-300/80" : "text-amber-200/50"}`} aria-hidden>
          {bad ? <ShieldAlert size={12} /> : <ShieldCheck size={12} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 font-mono text-[11px] leading-[1.55]">
            <span className="text-[9.5px] uppercase tracking-[0.12em] text-white/35">audit</span>
            <span className="text-white/75">{item.adapterId}{item.action ? <span className="text-white/45">:{item.action}</span> : null}</span>
            <span className={`rounded-full border px-1.5 py-px text-[9px] ${bad ? "border-red-300/30 text-red-200/90" : "border-emerald-300/20 text-emerald-300/70"}`}>{chip}</span>
            {item.surface && <span className="text-white/35">{item.surface}</span>}
            {item.outcome && item.decision && <span className="text-white/35">· {item.outcome}</span>}
            {item.durationMs !== null && <span className="tabular-nums text-white/25">· {item.durationMs >= 1000 ? `${(item.durationMs / 1000).toFixed(1)}s` : `${item.durationMs}ms`}</span>}
            <span className="ml-auto tabular-nums text-[9.5px] text-white/25">{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
          </div>
          {item.detail && <div className={`mt-0.5 truncate font-mono text-[10.5px] ${bad ? "text-red-300/60" : "text-white/30"}`} title={item.detail}>↳ {item.detail}</div>}
        </div>
      </div>
    </li>
  );
}

export function ActivityLog({
  entries,
  running,
  stats,
  showCost,
  onReset,
  onRestored,
  onCollapse,
  onSessions,
  starters = [],
  onStarter,
  onRetry,
  watchdogVerdict = null,
  cursor,
  onCursor,
  sessionId = null,
}: {
  entries: Entry[];
  running: boolean;
  stats: Stats;
  showCost: boolean;
  onReset: () => void;
  onRestored?: (rb: RollbackMeta) => void;
  /** Hides the whole left column; omitted on small screens where it cannot collapse. */
  onCollapse?: () => void;
  /** Opens the session history drawer. */
  onSessions?: () => void;
  /** First-run starter prompts shown while the conversation is empty. */
  starters?: Starter[];
  onStarter?: (prompt: string) => void;
  /** Resend the last user prompt after a failed run. */
  onRetry?: () => void;
  /** Latest Focus Watchdog verdict for the live run (badge when not CONTINUE). */
  watchdogVerdict?: WatchdogVerdict | null;
  /** Workspace-owned selection identity; filtering never moves it. */
  cursor?: WorkspaceCursor;
  onCursor?: (c: WorkspaceCursor) => void;
  sessionId?: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Jump-to-latest pill: while scrolled up reading history, count the
  // entries that arrive so returning is one click, not a manual scroll.
  const [nearBottom, setNearBottom] = useState(true);
  const [seenCount, setSeenCount] = useState(0);
  const [now, setNow] = useState<number | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  // Adapter audit events interleaved in the trajectory (daemon record, this
  // session's window only). Toggle persisted; replay hides them because the
  // replay prefix is entry-identity based and audit rows have no seq.
  const [showAudit, setShowAudit] = useState(() => {
    try { return localStorage.getItem("winkit:audit-in-log") === "1"; } catch { return true; }
  });
  const [auditEvents, setAuditEvents] = useState<AdapterAuditEvent[]>([]);
  const [auditFetchedAt, setAuditFetchedAt] = useState(0);
  useEffect(() => {
    if (!entries.length) return;
    let alive = true;
    const load = () => fetchAdapterAudit(getSettings(), 100).then((e) => { if (alive) { setAuditEvents(e); setAuditFetchedAt(Date.now()); } });
    load();
    const id = setInterval(load, 10_000);
    return () => { alive = false; clearInterval(id); };
  }, [entries.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [localCursor, setLocalCursor] = useState<WorkspaceCursor | null>(null);
  const cur: WorkspaceCursor = useMemo(
    () => cursor ?? localCursor ?? { sessionId, runId: null, seq: null, blockIndex: 0, mode: "live" },
    [cursor, localCursor, sessionId],
  );
  const setCursor = useCallback(
    (c: WorkspaceCursor) => { if (onCursor) onCursor(c); else setLocalCursor(c); },
    [onCursor],
  );
  const replaying = cur.mode === "replay";
  const audit = useMemo(() => auditActionLog(entries), [entries]);
  const filtered = useMemo(() => filterActionLog(entries, { query, errorsOnly }), [entries, query, errorsOnly]);
  const bar = searchBarState({ query, errorsOnly, filtered: filtered.length, total: entries.length, errorCount: trajectoryErrorCount(entries) });
  const [foldSignal, setFoldSignal] = useState<StepFoldSignal | null>(null);
  const clearSearch = () => { setQuery(""); setErrorsOnly(false); };
  // Replay prefix is by identity over the FULL list; the filter only hides rows.
  const visible = useMemo(() => {
    const prefix = replayPrefix(cur, entries);
    return filtered.filter((e) => prefix.includes(e) && !(isInternalEntry(e) && e.tag !== "router"));
  }, [cur, entries, filtered]);
  const replayPos = replaying ? cursorIndex(cur, entries) : -1;
  const windowAudit = useMemo(
    () => auditItemsInWindow(normalizeAuditEvents(auditEvents), entries.map((e) => e.at), { running, now: auditFetchedAt }),
    [auditEvents, auditFetchedAt, entries, running],
  );
  const visibleAudit = useMemo(
    () => (showAudit && !replaying ? filterAuditItems(windowAudit, { query, errorsOnly }) : []),
    [showAudit, replaying, windowAudit, query, errorsOnly],
  );
  const planItems = useMemo(() => latestPlan(visible), [visible]);
  const changedFiles = useMemo(() => changedFilesSummary(visible), [visible]);
  const loopJournal = useMemo(() => visible.flatMap((e) => (e.loopBreaker?.source === "journal" ? [e.loopBreaker] : [])), [visible]);
  const timelineRows = useMemo(
    () => mergeAuditIntoBlocks(toBlocks(visible), (b) => (b.kind === "entry" ? b.entry.at ?? null : b.entries[0]?.at ?? null), visibleAudit),
    [visible, visibleAudit],
  );
  const fold = stepFoldState({ stepCount: stepBlockCount(timelineRows), signal: foldSignal });
  const selectEntry = (e: Entry) => setCursor(cursorSelect(cur, sessionId, e));
  useEffect(() => {
    const onVmFocus = () => {
      const idx = entryIndexAtTime(entries, Date.now());
      const e = entries[idx];
      if (e) { setCursor(cursorSelect(cur, sessionId, e)); document.querySelector(`[data-entry-id="${e.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }); }
    };
    window.addEventListener("winkit:vm-focus", onVmFocus);
    return () => window.removeEventListener("winkit:vm-focus", onVmFocus);
  }, [entries, cur, sessionId, setCursor]);
  const restored = onRestored ?? (() => undefined);

  useEffect(() => {
    if (!stats.runStartedAt) return;
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [stats.runStartedAt]);

  useEffect(() => {
    const el = box.current;
    if (el && (stick.current || nearBottom)) el.scrollTop = el.scrollHeight;
  }, [entries, visibleAudit.length, nearBottom]);
  // A new session starts at the latest: reset the pill bookkeeping
  // (render-phase adjust, the React-endorsed reset-on-prop-change).
  const [pillSession, setPillSession] = useState(sessionId);
  if (pillSession !== sessionId) {
    setPillSession(sessionId);
    setNearBottom(true);
    setSeenCount(0);
  }
  useEffect(() => {
    if (nearBottom) stick.current = true;
  }, [nearBottom]);
  const pill = pillState({ nearBottom, seenCount, totalCount: entries.length });
  const jumpToLatest = () => {
    const el = box.current;
    if (!el) return;
    stick.current = true;
    el.scrollTop = el.scrollHeight;
    setNearBottom(true);
    setSeenCount(entries.length);
  };

  const tok = stats.tokens >= 1000 ? `${(stats.tokens / 1000).toFixed(1)}k` : String(stats.tokens);
  const has = entries.length > 0;
  const [captureNotice, setCaptureNotice] = useState("");
  // Capture affordance: only for a finished run with real tool work.
  // Saving registers a replayable playbook; nothing executes.
  const capturable = !running && has && distillProcedure(entries) !== null;
  const captureProcedure = () => {
    const procedure = distillProcedure(entries, { sourceRunId: entries.find((e) => e.runId)?.runId ?? null });
    if (!procedure) return;
    saveCapturedProcedure(procedure);
    setCaptureNotice(`Saved procedure “${procedure.title}” — replay it from Playbooks.`);
  };
  return (
    <Panel
      title="Agent"
      className="min-h-0 flex-1"
      action={
        <span className="flex items-center gap-1">
          {onSessions && (
            <button
              onClick={onSessions}
              className="neo-btn flex h-6 items-center gap-1 rounded-lg px-1.5 font-mono text-[10px]"
              aria-label="Session history"
              title="Session history: switch, rename, pin, archive, branch"
            >
              <History size={11} />
            </button>
          )}
          <button onClick={() => setFilesOpen(true)} className="neo-btn flex h-6 items-center gap-1 rounded-lg px-1.5 font-mono text-[10px] uppercase" aria-label="Open workspace files" title="Workspace deliverables">
            <FolderOpen size={10} />
            Files
          </button>
          {onCollapse && (
            <button
              onClick={onCollapse}
              className="neo-btn h-6 w-6 rounded-lg"
              aria-label="Collapse conversation log"
              title="Collapse conversation log"
            >
              <PanelLeftClose size={13} />
            </button>
          )}
          {capturable && (
            <button
              onClick={captureProcedure}
              className="neo-btn flex h-6 items-center gap-1 rounded-lg px-1.5 font-mono text-[10px] uppercase"
              aria-label="Save this run as a replayable procedure"
              title="Save this run as a replayable procedure (Playbooks)"
            >
              <BookmarkPlus size={10} />
              Procedure
            </button>
          )}
          {(["md", "json"] as const).map((ext) => (
            <button
              key={ext}
              onClick={() => exportTimeline(entries, stats, ext)}
              disabled={!has}
              className="neo-btn flex h-6 items-center gap-1 rounded-lg px-1.5 font-mono text-[10px] uppercase disabled:opacity-30"
              aria-label={`Export session timeline as ${ext === "md" ? "Markdown" : "JSON"}`}
              title={`Export session timeline (${ext === "md" ? "Markdown" : "JSON"})`}
            >
              <Download size={10} />
              {ext}
            </button>
          ))}
          <button onClick={onReset} disabled={!has && !running} className="neo-btn h-6 w-6 rounded-lg disabled:opacity-30" aria-label="New session" title="New session (Alt+N)">
            <Plus size={13} />
          </button>
        </span>
      }
    >
      {captureNotice && (
        <div className="border-b border-white/[0.05] px-3 py-1.5 font-mono text-[10px] text-amber-200/80" role="status">
          {captureNotice}
        </div>
      )}
      {has && (
        <div className="flex items-center gap-1.5 border-b border-white/[0.05] px-3 py-1.5">
          <Search size={11} className="shrink-0 text-white/25" />
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); } }}
            placeholder="Search trajectory (text, model, file…)"
            aria-label="Search trajectory" className="min-w-0 flex-1 bg-transparent font-mono text-[10.5px] text-white/70 outline-none placeholder:text-white/20" />
          {bar.showClear && (
            <button type="button" onClick={clearSearch} aria-label={bar.clearLabel} title={`${bar.clearLabel} (Esc clears the query)`}
              className="flex shrink-0 items-center gap-0.5 rounded-full border border-amber-300/30 px-1.5 py-px font-mono text-[9px] text-amber-100/90 hover:text-white">
              <X size={9} /> clear
            </button>
          )}
          <button type="button" aria-pressed={errorsOnly} onClick={() => setErrorsOnly((v) => !v)}
            className={`rounded-full border px-1.5 py-px font-mono text-[9px] tabular-nums ${errorsOnly ? "border-red-300/30 text-red-200" : "border-white/[0.08] text-white/35"}`}>{bar.errorsLabel}</button>
          {windowAudit.length > 0 && (
            <button type="button" aria-pressed={showAudit}
              onClick={() => setShowAudit((v) => { try { localStorage.setItem("winkit:audit-in-log", v ? "0" : "1"); } catch (e) { console.warn("winkit: audit-in-log preference not persisted", e); } return !v; })}
              title={replaying ? "Adapter audit events in this session (hidden during replay)" : "Adapter audit events recorded by the daemon during this session, interleaved in the trajectory"}
              className={`rounded-full border px-1.5 py-px font-mono text-[9px] tabular-nums ${showAudit ? "border-amber-300/30 text-amber-100/90" : "border-white/[0.08] text-white/35"}`}>audit {windowAudit.length}</button>
          )}
          {fold.show && (
            <button type="button" aria-label={fold.ariaLabel} title={`${fold.ariaLabel} — individual steps still toggle on their own`}
              onClick={() => setFoldSignal((v) => nextFoldSignal(v))}
              className="shrink-0 rounded-full border border-white/[0.08] px-1.5 py-px font-mono text-[9px] tabular-nums text-white/35 hover:text-white/80">{fold.label}</button>
          )}
          <span className="font-mono text-[9px] tabular-nums text-white/25" title={[...audit.violations, ...audit.gaps].join("\n") || "Sequence integrity verified"}>
            {bar.countLabel}{audit.violations.length ? ` · ⚠ ${audit.violations.length}` : " · ✓"}
          </span>
          {replaying ? (
            <span className="flex items-center gap-1 font-mono text-[9px] text-amber-200/70">
              <button type="button" aria-label="Replay previous" onClick={() => setCursor(stepReplay(cur, entries, -1))}>‹</button>
              <span className="tabular-nums">{replayPos + 1}/{entries.length}</span>
              <button type="button" aria-label="Replay next" onClick={() => setCursor(stepReplay(cur, entries, 1))}>›</button>
              <button type="button" onClick={() => setCursor(returnToLive(cur))} className="text-amber-100/80 hover:text-white">Return to live</button>
            </span>
          ) : (
            <button type="button" onClick={() => entries[0] && setCursor(enterReplay(cur, sessionId, entries[0]))} className="rounded-full border border-white/[0.08] px-1.5 py-px font-mono text-[9px] text-white/35 hover:text-white/80">replay</button>
          )}
        </div>
      )}
      <PhaseRail entries={entries} running={running} />
      <FormlessStatus entries={entries} running={running} />
      {planItems && <PlanCard items={planItems} running={running} />}
      {changedFiles && <ChangedFilesCard summary={changedFiles} defaultOpen={!planItems} />}
      <WatchdogBadge verdict={watchdogVerdict} />
      <SculptingProgress />
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = isNearBottom(el);
          // Leaving the bottom freezes the seen total; entries that
          // arrive after this moment are the pill's honest count.
          if (!near && stick.current) setSeenCount(entries.length);
          stick.current = near;
          setNearBottom(near);
        }}
        className="scroll min-h-0 flex-1 overflow-y-auto pb-2"
      >
        {has ? (
          <ul>
            {timelineRows.map((r) => {
              if (r.kind === "audit") return <AuditRow key={r.item.id} item={r.item} />;
              const b = r.block;
              if (b.kind === "step") return <Step key={b.key} entries={b.entries} isRunActive={running} onRestored={restored} loopJournal={loopJournal} foldSignal={foldSignal} />;
              const e = b.entry;
              return (
                <div key={e.id} data-entry-id={e.id} onClick={() => selectEntry(e)}
                  className={cur.seq !== null && e.seq === cur.seq && (e.blockIndex ?? 0) === cur.blockIndex ? "rounded-lg bg-amber-300/[0.05] outline outline-1 outline-amber-300/20" : undefined} tabIndex={0} role="button" aria-label={`Select step ${e.tag}`} onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); selectEntry(e); } if (replaying && ev.key === "ArrowDown") setCursor(stepReplay(cur, entries, 1)); if (replaying && ev.key === "ArrowUp") setCursor(stepReplay(cur, entries, -1)); }}>
                  <Row e={e} isRunActive={running} onRestored={restored} onRetry={onRetry} loopJournal={loopJournal} />
                </div>
              );
            })}
            {has && !visible.length && !visibleAudit.length && (
              <li className="flex items-center gap-2 px-4 py-3 font-mono text-[10.5px] text-white/25">
                No trajectory entries match.
                {bar.showClear && <button type="button" onClick={clearSearch} className="rounded-full border border-amber-300/30 px-1.5 py-px text-[9px] text-amber-100/90 hover:text-white">clear search</button>}
              </li>
            )}
          </ul>
        ) : (
          <EmptyState starters={starters} onStarter={onStarter} />
        )}
        {has && !query && !errorsOnly && !replaying && (
          <RunReceiptCard entries={entries} running={running} showCost={showCost} now={now} />
        )}
      </div>
      {pill.visible && (
        <button
          type="button"
          onClick={jumpToLatest}
          aria-label="Jump to latest"
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-amber-300/30 bg-[#171512]/95 px-3 py-1.5 font-mono text-[10.5px] text-amber-100/90 shadow-lg shadow-black/50 transition-colors hover:border-amber-300/60 hover:text-white"
        >
          <ArrowDown size={11} />
          {pill.label}
        </button>
      )}
      </div>
      {filesOpen && <FilesDrawer onClose={() => setFilesOpen(false)} />}
      {(has || running) && (
        <footer className="flex h-10 flex-none items-center gap-3 border-t border-white/[0.05] px-4 font-mono text-[11px] tabular-nums text-white/40">
          <TimeDetail entries={entries} running={running} stats={stats} now={now ?? stats.runStartedAt ?? 0} />
          <span className="h-3 w-px bg-white/[0.07]" aria-hidden />
          <span>{stats.tools} calls</span>
          <span>{tok} tok</span>
          {showCost && <span title={stats.cost > 0 ? undefined : "Price unknown for served model"}>{stats.cost > 0 ? `$${stats.cost.toFixed(2)}` : "—"}</span>}
          <span className="ml-auto text-white/25">{running ? "running" : "idle"}</span>
        </footer>
      )}
    </Panel>
  );
}
