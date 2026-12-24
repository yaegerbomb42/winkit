"use client";

import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** One runnable action in the palette. Commands are grouped in the empty-query view. */
export type PaletteCommand = {
  id: string;
  label: string;
  /** Short second line explaining what the action does. */
  hint?: string;
  /** Group heading shown while the query is empty. */
  group: string;
  icon?: ReactNode;
  /** Extra search terms that are not part of the visible label. */
  keywords?: string;
  /** Key hint shown on the right of the row, e.g. "Alt N". */
  shortcut?: string;
  run: () => void;
};

const isMacPlatform = () => typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

/**
 * Rank commands against the query: every token must appear somewhere, and
 * label matches outrank hint/group matches. Stable for equal scores.
 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  const tokens = q.split(/\s+/).filter(Boolean);
  const ranked: { cmd: PaletteCommand; score: number; order: number }[] = [];
  commands.forEach((cmd, order) => {
    const label = cmd.label.toLowerCase();
    const haystack = `${label} ${cmd.hint ?? ""} ${cmd.group} ${cmd.keywords ?? ""}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (!haystack.includes(token)) return;
      score += label.startsWith(token) ? 3 : label.includes(token) ? 2 : 1;
    }
    ranked.push({ cmd, score, order });
  });
  return ranked.sort((a, b) => b.score - a.score || a.order - b.order).map((r) => r.cmd);
}

/**
 * Global command palette: one search field over every workspace action
 * (sessions, settings, views, compute, starter tasks). Keyboard first:
 * arrows move, Enter runs, Escape closes. Mounted on demand, opened with ⌘K.
 */
export function CommandPalette({ onClose, commands }: { onClose: () => void; commands: PaletteCommand[] }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [mac] = useState(isMacPlatform);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const active = Math.min(index, Math.max(0, results.length - 1));

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      // Give focus back to where it came from, unless a command already moved it
      // (e.g. a drawer that just opened and autofocused its own field).
      const current = document.activeElement;
      if (!current || current === document.body || panel?.contains(current)) restoreRef.current?.focus?.();
    };
  }, []);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex(Math.min(active + 1, Math.max(0, results.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex(Math.max(active - 1, 0));
    } else if (e.key === "Home" && !query) {
      e.preventDefault();
      setIndex(0);
    } else if (e.key === "End" && !query) {
      e.preventDefault();
      setIndex(Math.max(0, results.length - 1));
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      run(results[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      // Keep focus in the palette; Tab would otherwise strand it behind the backdrop.
      e.preventDefault();
      inputRef.current?.focus();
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
        aria-label="Command palette"
        className="menu rise flex max-h-[min(560px,72vh)] w-full max-w-[560px] flex-col overflow-hidden"
        onKeyDown={onKeyDown}
      >
        <div className="flex flex-none items-center gap-2.5 border-b border-white/[0.06] px-3.5 py-2.5">
          <Search size={14} className="flex-none text-white/35" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            placeholder="Search actions, settings, sessions…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded
            aria-controls="command-palette-list"
            aria-activedescendant={results[active] ? `palette-${results[active].id}` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-white outline-none placeholder:text-white/25"
          />
          <kbd className="kbd flex-none">{mac ? "⌘K" : "Ctrl K"}</kbd>
        </div>

        <div ref={listRef} id="command-palette-list" role="listbox" aria-label="Commands" className="scroll min-h-0 flex-1 overflow-y-auto p-1.5">
          {results.map((cmd, i) => {
            const showGroup = !query && (i === 0 || results[i - 1].group !== cmd.group);
            const on = i === active;
            return (
              <div key={cmd.id}>
                {showGroup && <div className="px-2.5 pb-1 pt-2 text-[9.5px] font-medium uppercase tracking-[0.14em] text-white/25">{cmd.group}</div>}
                <button
                  type="button"
                  id={`palette-${cmd.id}`}
                  role="option"
                  aria-selected={on}
                  data-active={on}
                  onMouseEnter={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(cmd)}
                  className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-left transition-colors duration-150 ${
                    on ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"
                  }`}
                >
                  <span className={`flex h-6 w-6 flex-none items-center justify-center rounded-[7px] border border-white/[0.06] ${on ? "bg-white/[0.06] text-teal-100/80" : "bg-white/[0.03] text-white/45"}`}>
                    {cmd.icon ?? <CornerDownLeft size={12} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[12.5px] ${on ? "text-white/95" : "text-white/80"}`}>{cmd.label}</span>
                    {cmd.hint && <span className="block truncate text-[10.5px] text-white/30">{cmd.hint}</span>}
                  </span>
                  {cmd.shortcut && <kbd className="kbd flex-none">{cmd.shortcut}</kbd>}
                  {on && <CornerDownLeft size={11} className="flex-none text-white/30" />}
                </button>
              </div>
            );
          })}
          {!results.length && (
            <div className="px-3 py-8 text-center text-[12px] text-white/30">
              No matching commands<span className="text-white/20"> · try “settings”, “session”, “vm”</span>
            </div>
          )}
        </div>

        <div className="flex flex-none items-center gap-3 border-t border-white/[0.06] px-3.5 py-1.5 font-mono text-[10px] text-white/25">
          <span className="flex items-center gap-1">
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd> navigate
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd">↵</kbd> run
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd">esc</kbd> close
          </span>
          <span className="ml-auto tabular-nums">{results.length ? `${results.length} action${results.length === 1 ? "" : "s"}` : ""}</span>
        </div>
      </div>
    </div>
  );
}
