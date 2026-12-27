"use client";

import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { Attachment } from "@/lib/agent";
import { Dials } from "./Dials";

const DRAFT = "winkit.draft.v2";
let n = 0;

export function Composer({ running, onSend, onStop, inputRef, autoFocus }: {
  running: boolean;
  /** Resolves false when the task could not start; the text stays put. */
  onSend: (text: string, atts: Attachment[]) => Promise<boolean>;
  onStop: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      try { setText((cur) => cur || localStorage.getItem(DRAFT) || ""); } catch { /* no saved draft */ }
      if (autoFocus && window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [autoFocus, inputRef]);
  useEffect(() => {
    const el = inputRef.current;
    if (el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 260) + "px"; }
  }, [text, inputRef]);

  const write = (v: string) => { setText(v); try { if (v) localStorage.setItem(DRAFT, v); else localStorage.removeItem(DRAFT); } catch { /* draft lasts for this tab */ } };
  const add = (files: Iterable<File>) => setAtts((a) => [...a, ...[...files].map((f) => ({ id: "f" + ++n, kind: f.type.startsWith("image/") ? ("image" as const) : ("file" as const), name: f.name || "pasted-image.png", file: f }))].slice(0, 12));
  const send = async () => {
    if (!text.trim() || running || busy) return;
    setBusy(true);
    try { if (await onSend(text.trim(), atts)) { write(""); setAtts([]); } } finally { setBusy(false); }
  };

  return (
    <form className="wk-composer" data-drag={drag || undefined} onSubmit={(e) => { e.preventDefault(); void send(); }}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
      {atts.length > 0 && (
        <ul className="wk-atts">{atts.map((a) => <li key={a.id}><span>{a.name}</span><button type="button" aria-label={`Remove ${a.name}`} onClick={() => setAtts((x) => x.filter((y) => y.id !== a.id))}><X size={12} /></button></li>)}</ul>
      )}
      <textarea ref={inputRef} rows={1} value={text} aria-label="Task" placeholder={running ? "Winkit is working. Stop it to send something new." : "Describe the result you want"}
        onChange={(e) => write(e.target.value)}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files); } }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <div className="wk-composer-row">
        <button type="button" className="wk-icon" aria-label="Attach files" title="Attach files" onClick={() => file.current?.click()}><Paperclip size={16} /></button>
        <input ref={file} type="file" multiple hidden onChange={(e) => { add(e.target.files ?? []); e.target.value = ""; }} />
        <Dials />
        {running
          ? <button type="button" className="wk-send stop" aria-label="Stop" onClick={onStop}><Square size={13} fill="currentColor" /></button>
          : <button type="submit" className="wk-send" aria-label="Start" disabled={!text.trim() || busy}><ArrowUp size={17} /></button>}
      </div>
    </form>
  );
}
