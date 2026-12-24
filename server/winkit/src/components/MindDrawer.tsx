"use client";

/**
 * Mind drawer (Cmd+M): Soul / Memory / Why / Contexts on one calm
 * surface. Memory + Contexts are the real existing panels; Soul/Why
 * have no daemon contract yet, so they render honest empty states —
 * never invented documents.
 */
import { useState } from "react";
import { X } from "lucide-react";
import { MemoryPanel } from "./MemoryPanel";
import { ContextPanel } from "./ContextPanels";
import type { DaemonState } from "@/lib/daemon";
import type { CtxItem, Entry } from "@/lib/agent";

type MindTab = "soul" | "memory" | "why" | "contexts";
const TABS: { id: MindTab; label: string }[] = [
  { id: "soul", label: "Soul" },
  { id: "memory", label: "Memory" },
  { id: "why", label: "Why" },
  { id: "contexts", label: "Contexts" },
];

function HonestEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="px-4 py-6">
      <h4 className="text-[13px] font-medium text-white/80">{title}</h4>
      <p className="mt-1 max-w-md text-[12px] leading-relaxed text-white/40">{body}</p>
    </div>
  );
}

export function MindDrawer({ entries, running, sessionId, ctx, state, onClose }: {
  entries: Entry[]; running: boolean; sessionId: string | null;
  ctx: CtxItem[]; state: DaemonState | null; onClose: () => void;
}) {
  const [tab, setTab] = useState<MindTab>("memory");
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" role="dialog" aria-label="Mind" onClick={onClose}>
      <aside className="flex h-full w-full max-w-xl flex-col border-l border-white/[0.08] bg-[#0a0a09]" onClick={(e) => e.stopPropagation()}>
        <header className="flex h-12 flex-none items-center gap-1 border-b border-white/[0.06] px-3">
          <span className="mr-2 text-[12px] font-medium text-white/80">Mind</span>
          {TABS.map((t) => (
            <button key={t.id} className="seg !h-7 !px-2.5 text-[11.5px]" data-on={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
          <span className="flex-1" />
          <span className="font-mono text-[10px] text-white/25">⌘M</span>
          <button className="seg !h-7 !px-2" aria-label="Close Mind" onClick={onClose}><X size={13} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "soul" && <HonestEmpty title="Soul" body="No soul document is wired to this daemon yet. When the contract lands, the agent's standing character doc renders here as a readable card with visible diffs — nothing is invented in the meantime." />}
          {tab === "why" && <HonestEmpty title="Why" body="No why-file contract yet. Decisions and their reasons will land here as a searchable timeline once the daemon exposes them; trajectory receipts already carry per-run evidence." />}
          {tab === "memory" && <MemoryPanel standalone entries={entries} running={running} sessionId={sessionId} />}
          {tab === "contexts" && <ContextPanel embedded ctx={ctx} entries={entries} running={running} sessionId={sessionId} state={state} />}
        </div>
      </aside>
    </div>
  );
}
