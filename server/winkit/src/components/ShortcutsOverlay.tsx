"use client";

import { Keyboard, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { filterShortcuts, type Shortcut } from "../lib/shortcuts";

/**
 * Keyboard shortcuts overlay: every binding in the registry (src/lib/shortcuts),
 * grouped, filterable. Opened with "?" or ⌘/ (wired in Workspace), Escape or
 * backdrop click closes, focus returns to where it came from, Tab stays inside.
 */
export function ShortcutsOverlay({ shortcuts, onClose }: { shortcuts: Shortcut[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const results = useMemo(() => filterShortcuts(shortcuts, query), [shortcuts, query]);

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      const current = document.activeElement;
      if (!current || current === document.body || panel?.contains(current)) restoreRef.current?.focus?.();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      // Focus trap: cycle between the filter field and the close button.
      const focusables = panelRef.current?.querySelectorAll<HTMLElement>("input, button");
      if (!focusables?.length) return;
      e.preventDefault();
      const items = [...focusables];
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? items[(i - 1 + items.length) % items.length] : items[(i + 1) % items.length];
      next.focus();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="menu rise flex max-h-[min(560px,72vh)] w-full max-w-[520px] flex-col overflow-hidden"
        onKeyDown={onKeyDown}
      >
        <div className="flex flex-none items-center gap-2.5 border-b border-white/[0.06] px-3.5 py-2.5">
          <Keyboard size={14} className="flex-none text-white/35" />
          <span className="text-[13px] font-medium text-white/90">Keyboard shortcuts</span>
          <span className="ml-auto flex items-center gap-1.5">
            <Search size={12} className="flex-none text-white/25" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter…"
              aria-label="Filter shortcuts"
              autoComplete="off"
              spellCheck={false}
              className="w-28 bg-transparent text-[12.5px] text-white outline-none placeholder:text-white/25"
            />
            <button type="button" onClick={onClose} aria-label="Close keyboard shortcuts" className="icon-btn h-6 w-6 rounded-full">
              <X size={12} />
            </button>
          </span>
        </div>

        <div className="scroll min-h-0 flex-1 overflow-y-auto p-1.5" aria-live="polite">
          {results.map((s, i) => {
            const showGroup = i === 0 || results[i - 1].group !== s.group;
            return (
              <div key={s.id}>
                {showGroup && <div className="px-2.5 pb-1 pt-2 text-[9.5px] font-medium uppercase tracking-[0.14em] text-white/25">{s.group}</div>}
                <div className="flex items-baseline gap-2.5 rounded-[10px] px-2.5 py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="text-[12.5px] text-white/85">{s.label}</span>
                    {s.note && <span className="ml-2 text-[10.5px] text-white/30">{s.note}</span>}
                  </span>
                  <span className="flex flex-none items-center gap-1" aria-label={s.keys.join(" ")}>
                    {s.keys.map((k) => (
                      <kbd key={k} className="kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              </div>
            );
          })}
          {!results.length && <div className="px-3 py-8 text-center text-[12px] text-white/30">No matching shortcuts</div>}
        </div>

        <div className="flex flex-none items-center gap-3 border-t border-white/[0.06] px-3.5 py-1.5 font-mono text-[10px] text-white/25">
          <span className="flex items-center gap-1">
            <kbd className="kbd">?</kbd> toggle
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd">esc</kbd> close
          </span>
          <span className="ml-auto tabular-nums">{results.length ? `${results.length} shortcut${results.length === 1 ? "" : "s"}` : ""}</span>
        </div>
      </div>
    </div>
  );
}
