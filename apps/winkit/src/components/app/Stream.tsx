"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isSilentEntry, type Entry } from "@/lib/agent";
import type { ApprovalRecord } from "@/lib/daemon";
import { latestPlan } from "@/lib/planCard";
import { clock, describeWork, groupStream } from "@/lib/runTrace";
import { Prose } from "./Prose";

const LABEL: Partial<Record<Entry["kind"], string>> = { bash: "Ran", file: "File", computer: "Computer", browser: "Browser", tool: "Tool", thinking: "Thought", thought: "Thought", checkpoint: "Saved", rollback: "Restored", status: "Note", error: "Problem" };

function Work({ entries, live }: { entries: Entry[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const ms = entries.reduce((a, e) => a + (e.toolLatencyMs ?? 0), 0);
  const last = entries[entries.length - 1];
  return (
    <div className="wk-work">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={13} aria-hidden="true" />
        <span className={live ? "wk-live" : undefined}>{live ? (LABEL[last.kind] ?? "Working") + ": " + last.text : describeWork(entries)}</span>
        {!live && ms >= 1000 && <time>{clock(ms)}</time>}
      </button>
      {open && (
        <ol>{entries.map((e) => (
          <li key={e.id} data-err={e.err || undefined}>
            <span>{e.context ? "Context" : LABEL[e.kind] ?? e.tag}</span>
            {e.detail || e.text.length > 140
              ? <details><summary>{e.text.slice(0, 140)}</summary><pre>{e.detail || e.text}</pre></details>
              : <code>{e.kind === "checkpoint" && e.checkpoint ? `${e.checkpoint.filesChanged} files, +${e.checkpoint.insertions} −${e.checkpoint.deletions}` : e.text}</code>}
          </li>))}
        </ol>
      )}
    </div>
  );
}

export function Stream({ entries, running, approvals, onApprove, onRetry }: {
  entries: Entry[]; running: boolean; approvals: ApprovalRecord[];
  onApprove: (id: string, decision: "approve" | "deny") => void; onRetry: () => void;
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
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView({ block: "end" }); }, [entries.length, approvals.length]);

  return (
    <div className="wk-stream" aria-live="polite" aria-busy={running}>
      {blocks.map((b, i) => {
        if (b.type === "work") return <Work key={"w" + b.id} entries={b.entries} live={running && i === blocks.length - 1} />;
        const e = b.entry;
        if (e.kind === "user") return <div key={e.id} className="wk-ask">{e.text}</div>;
        if (e.kind === "error") return <div key={e.id} className="wk-problem"><p>{e.text}</p>{i === blocks.length - 1 && !running && <button type="button" className="wk-text-btn" onClick={onRetry}>Try again</button>}</div>;
        return <Prose key={e.id} text={e.text} />;
      })}
      {plan && plan.length > 0 && <ol className="wk-plan">{plan.map((p, i) => <li key={i} data-s={p.status}>{(p.status === "in_progress" && p.activeForm) || p.content}</li>)}</ol>}
      {approvals.map((a) => (
        <div key={a.id} className="wk-approval" role="group" aria-label="Needs your approval">
          <p>{a.reason || `Winkit wants to use ${a.tool}`}</p>
          {a.input && <pre>{a.input.slice(0, 600)}</pre>}
          <div><button type="button" className="wk-btn primary" onClick={() => onApprove(a.id, "approve")}>Allow once</button><button type="button" className="wk-btn" onClick={() => onApprove(a.id, "deny")}>Don’t allow</button></div>
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}
