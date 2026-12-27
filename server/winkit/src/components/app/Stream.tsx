"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isSilentEntry, type Entry } from "@/lib/agent";
import type { ApprovalRecord } from "@/lib/daemon";
import { latestPlan } from "@/lib/planCard";
import { clock, describeWork, groupStream } from "@/lib/runTrace";
import type { WorkspaceFile } from "@/lib/daemon";
import { Prose } from "./Prose";
import { Receipt } from "./Quotes";
import { ResultChips } from "./Results";

const LABEL: Partial<Record<Entry["kind"], string>> = { bash: "Ran", file: "File", computer: "Computer", browser: "Browser", tool: "Tool", thinking: "Thought", thought: "Thought", checkpoint: "Saved", rollback: "Restored", status: "Note", error: "Problem" };

/** Steps already written as a sentence. */
const SPEAKS = new Set(["computer", "web"]);

function Work({ entries, live }: { entries: Entry[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const ms = entries.reduce((a, e) => a + (e.toolLatencyMs ?? 0), 0);
  const last = entries[entries.length - 1];
  return (
    <div className="wk-work">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={13} aria-hidden="true" />
        <span className={live ? "wk-live" : undefined}>{live ? (SPEAKS.has(last.tag) ? last.text : (LABEL[last.kind] ?? "Working") + ": " + last.text) : describeWork(entries)}</span>
        {!live && ms >= 1000 && <time>{clock(ms)}</time>}
      </button>
      {open && (
        <ol>{entries.map((e) => (
          <li key={e.id} data-err={e.err || undefined}>
            <span>{e.context ? "Context" : e.tag === "web" ? "Web" : LABEL[e.kind] ?? e.tag}</span>
            {e.detail || e.text.length > 140
              ? <details><summary>{e.text.slice(0, 140)}</summary><pre>{e.detail || e.text}</pre></details>
              : <code>{e.kind === "checkpoint" && e.checkpoint ? `${e.checkpoint.filesChanged} files, +${e.checkpoint.insertions} −${e.checkpoint.deletions}` : e.text}</code>}
          </li>))}
        </ol>
      )}
    </div>
  );
}

export function Stream({ entries, running, approvals, results, onOpen, onApprove, onRetry, onStronger, onFork, pending }: {
  entries: Entry[]; running: boolean; approvals: ApprovalRecord[];
  results: WorkspaceFile[]; onOpen: (f: WorkspaceFile) => void;
  onApprove: (id: string, decision: "approve" | "deny") => void; onRetry: () => void;
  onStronger: (lane: string) => void; onFork: () => void;
  /** A task waiting for a choice, drawn after everything that already ran. */
  pending?: { text: string; cards: ReactNode } | null;
}) {
  const end = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const visible = entries.filter((e) => !isSilentEntry(e) && e.tag !== "approval");
  const blocks = groupStream(visible);
  const plan = running ? latestPlan(entries) : null;
  useEffect(() => {
    const box = end.current?.closest(".wk-scroll");
    if (!box) return;
    const on = () => { pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; };
    box.addEventListener("scroll", on, { passive: true });
    return () => box.removeEventListener("scroll", on);
  }, []);
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView({ block: "end" }); }, [entries.length, approvals.length, results.length, pending]);

  return (
    <div className="wk-stream" aria-live="polite" aria-busy={running}>
      {blocks.map((b, i) => {
        if (b.type === "work") return <Work key={"w" + b.id} entries={b.entries} live={running && i === blocks.length - 1} />;
        const e = b.entry;
        if (e.kind === "user") return <div key={e.id} className="wk-ask" data-waiting={e.waiting ? true : undefined}>{e.text}{e.waiting && <small>Winkit sees this at its next step</small>}</div>;
        if (e.kind === "error") return <div key={e.id} className="wk-problem"><p>{e.text}</p>{i === blocks.length - 1 && !running && <button type="button" className="wk-text-btn" onClick={onRetry}>Try again</button>}</div>;
        if (e.settlement) {
          const s = e.settlement, latest = i === blocks.length - 1 && !running && !pending;
          return <Receipt key={e.id} s={s} latest={latest} onStronger={latest && s.lane !== "max" ? () => onStronger(s.lane) : undefined} onFork={latest ? onFork : undefined} />;
        }
        return <Prose key={e.id} text={e.text} />;
      })}
      {!running && !pending && <ResultChips files={results} onOpen={onOpen} />}
      {plan && plan.length > 0 && <ol className="wk-plan">{plan.map((p, i) => <li key={i} data-s={p.status}>{(p.status === "in_progress" && p.activeForm) || p.content}</li>)}</ol>}
      {approvals.map((a) => (
        <div key={a.id} className="wk-approval" role="group" aria-label="Needs your approval">
          <p>{a.reason || `Winkit wants to use ${a.tool}`}</p>
          {a.input && <pre>{a.input.slice(0, 600)}</pre>}
          <div><button type="button" className="wk-btn primary" onClick={() => onApprove(a.id, "approve")}>Allow once</button><button type="button" className="wk-btn" onClick={() => onApprove(a.id, "deny")}>Don’t allow</button></div>
        </div>
      ))}
      {pending && <><div className="wk-ask">{pending.text}</div>{pending.cards}</>}
      <div ref={end} />
    </div>
  );
}
