"use client";

import { Archive, ArchiveRestore, ChevronDown, ChevronRight, GitBranch, History, Pencil, Pin, PinOff, Plus, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { autoTitle, confirmTwice, relativeTime, SESSION_TITLE_DEFAULT, sessionStatus } from "@/lib/sessionHistory";
import { getSettings } from "@/lib/settings";
import { forkBadge } from "@/lib/timeTravel";
import { WinkitPersistenceClient, type StoredRun, type StoredSession } from "@/lib/storage";

const short = (id: string) => id.slice(0, 14);

/**
 * Session history drawer: lists every persisted session (Postgres or the IndexedDB
 * fallback) with search, switching, inline rename, pin, archive and delete, and
 * per-turn branching. Fork lineage (CHRONOS) renders from the session row itself:
 * a "forked · step N" badge on forks and a parent/children tree in the expanded
 * panel, for Postgres and local sessions alike.
 */
export function SessionHistory({
  open,
  currentSessionId,
  onClose,
  onOpenSession,
}: {
  open: boolean;
  currentSessionId: string | null;
  onClose: () => void;
  /** Called with an existing or newly created/branched session id to open it. */
  onOpenSession: (id: string) => void;
}) {
  const [client] = useState(() => new WinkitPersistenceClient());
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string | null; at: number }>({ id: null, at: 0 });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [runs, setRuns] = useState<StoredRun[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const rows = query.trim() ? await client.searchSessions(query) : await client.listSessions({ includeArchived: showArchived });
      // Backfill titles for sessions created before auto-titling: the first prompt is the title.
      const titled: StoredSession[] = [];
      for (const s of rows) {
        if ((s.title || SESSION_TITLE_DEFAULT) !== SESSION_TITLE_DEFAULT) {
          titled.push(s);
          continue;
        }
        const firstPrompt = (await client.loadSession(s.id))?.runs.find((r) => r.prompt?.trim())?.prompt ?? "";
        const title = autoTitle(firstPrompt);
        if (title !== SESSION_TITLE_DEFAULT) {
          await client.updateSession(s.id, { title });
          titled.push({ ...s, title });
        } else {
          titled.push(s);
        }
      }
      setSessions(titled);
    } catch (e) {
      setError((e as Error).message || "could not load sessions");
    } finally {
      setLoading(false);
    }
  }, [client, query, showArchived]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [open, load, query]);

  if (!open) return null;

  const patch = async (id: string, p: Parameters<WinkitPersistenceClient["updateSession"]>[1]) => {
    await client.updateSession(id, p);
    await load();
  };

  const saveRename = async () => {
    if (!renaming) return;
    const value = renaming.value.trim().slice(0, 200);
    if (value && value !== SESSION_TITLE_DEFAULT) await patch(renaming.id, { title: value });
    setRenaming(null);
  };

  const remove = async (id: string) => {
    const c = confirmTwice(confirmDelete, id);
    setConfirmDelete(c.next);
    if (!c.confirmed) return;
    await client.deleteSession(id);
    await load();
  };

  const toggleRuns = async (id: string) => {
    if (expanded === id) {
      setExpanded(null);
      setRuns([]);
      return;
    }
    setExpanded(id);
    setRuns((await client.loadSession(id))?.runs ?? []);
  };

  const branch = async (id: string, fromRunId?: string) => {
    const s = await client.branchSession(id, { fromRunId: fromRunId ?? null });
    if (!s) return;
    onOpenSession(s.id);
    onClose();
  };

  const newSession = async () => {
    const s = await client.createSession({ workspaceId: getSettings().workspaceId || "default" });
    onOpenSession(s.id);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[3px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="glass slide-in m-3 flex w-[440px] max-w-[calc(100vw-1.5rem)] flex-col rounded-[26px] !bg-[#0a0d13]/85" aria-label="Session history">
        <header className="flex h-14 flex-none items-center justify-between px-3 pl-4">
          <div className="flex items-center gap-2">
            <History size={15} className="text-white/50" />
            <h2 className="label !text-white/75">Sessions</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={() => void newSession()} className="neo-btn flex h-8 items-center gap-1 rounded-lg px-2.5 font-mono text-[11px]" aria-label="Start new session" title="Start a fresh session (the current one stays in history)">
              <Plus size={12} /> New
            </button>
            <button onClick={onClose} className="neo-btn h-8 w-8 rounded-lg" aria-label="Close session history">
              <X size={14} />
            </button>
          </div>
        </header>

        <div className="flex-none space-y-2 px-3 pb-2">
          <label className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2.5 text-white/35" />
            <input
              className="field h-8 pl-7 text-[12px]"
              placeholder="Search titles, prompts and activity…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search sessions"
            />
          </label>
          <div className="flex items-center justify-between font-mono text-[10.5px] text-white/35">
            <span>{loading ? "loading…" : sessions.length + (query ? " match" + (sessions.length === 1 ? "" : "es") : " session" + (sessions.length === 1 ? "" : "s"))}</span>
            <button onClick={() => setShowArchived((v) => !v)} className="rounded px-1 py-0.5 hover:bg-white/[0.06] hover:text-white/70">
              {showArchived ? "hide archived" : "show archived"}
            </button>
          </div>
          {error && <div className="font-mono text-[10.5px] text-red-300/80">{error}</div>}
        </div>

        <ul className="scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {sessions.map((s) => {
            const active = s.id === currentSessionId;
            const status = sessionStatus(s);
            const isRenaming = renaming?.id === s.id;
            const armed = confirmDelete.id === s.id;
            const parentId = s.parentSessionId ?? null;
            // Lineage tree: the loaded sessions already carry parent links, so
            // children render without an extra round-trip.
            const children = sessions.filter((c) => c.parentSessionId === s.id);
            return (
              <li key={s.id} className={`rounded-xl border p-2 ${active ? "border-teal-300/30 bg-teal-300/[0.06]" : "border-white/[0.05] bg-white/[0.015] hover:border-white/10"}`}>
                <div className="flex items-start gap-1.5">
                  <button onClick={() => void toggleRuns(s.id)} className="mt-0.5 text-white/35 hover:text-white" aria-label={expanded === s.id ? "Hide turns" : "Show turns"} aria-expanded={expanded === s.id}>
                    {expanded === s.id ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <div className="min-w-0 flex-1">
                    {isRenaming ? (
                      <input
                        autoFocus
                        className="field h-7 text-[12px]"
                        value={renaming.value}
                        onChange={(e) => setRenaming({ id: s.id, value: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveRename();
                          if (e.key === "Escape") setRenaming(null);
                        }}
                        onBlur={() => void saveRename()}
                        aria-label="Session title"
                      />
                    ) : (
                      <button onClick={() => { onOpenSession(s.id); onClose(); }} className="block w-full truncate text-left text-[12.5px] text-white/85 hover:text-white" title={s.title}>
                        {s.title || SESSION_TITLE_DEFAULT}
                      </button>
                    )}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[10px] text-white/35">
                      <span>{relativeTime(s.updatedAt)}</span>
                      <span>· {s.runCount ?? 0} run{(s.runCount ?? 0) === 1 ? "" : "s"}</span>
                      {s.archivedAt && <span className="text-amber-200/60">archived</span>}
                      {parentId && (
                        <span className="flex items-center gap-0.5 text-teal-200/70" title={typeof s.forkedFromStep === "number" ? `Forked from ${parentId} at step ${s.forkedFromStep}` : `Forked from ${parentId}`}>
                          <GitBranch size={9} />
                          {forkBadge(s) ?? "forked"}
                        </span>
                      )}
                      {active && <span className="text-teal-200/80">active</span>}
                      {status === "running" && <span className="text-emerald-300/80">running</span>}
                      <span className="text-white/20">{short(s.id)}</span>
                    </div>
                  </div>
                  <div className="flex flex-none items-center">
                    <button onClick={() => void patch(s.id, { pinned: !s.pinned })} className="neo-btn h-6 w-6 rounded-md text-white/40 hover:text-amber-200" aria-label={s.pinned ? "Unpin session" : "Pin session"} title={s.pinned ? "Unpin" : "Pin"}>
                      {s.pinned ? <Pin size={11} className="text-amber-200/80" /> : <PinOff size={11} />}
                    </button>
                    <button onClick={() => setRenaming({ id: s.id, value: s.title || "" })} className="neo-btn h-6 w-6 rounded-md text-white/40 hover:text-white" aria-label="Rename session" title="Rename">
                      <Pencil size={11} />
                    </button>
                    <button onClick={() => void patch(s.id, { archived: !s.archivedAt })} className="neo-btn h-6 w-6 rounded-md text-white/40 hover:text-white" aria-label={s.archivedAt ? "Unarchive session" : "Archive session"} title={s.archivedAt ? "Unarchive" : "Archive"}>
                      {s.archivedAt ? <ArchiveRestore size={11} /> : <Archive size={11} />}
                    </button>
                    <button onClick={() => void remove(s.id)} className={`neo-btn h-6 rounded-md px-1 ${armed ? "w-auto bg-red-400/15 font-mono text-[10px] text-red-200" : "w-6 text-white/40 hover:text-red-300"}`} aria-label="Delete session" title="Delete (click twice to confirm)">
                      {armed ? "confirm" : <Trash2 size={11} />}
                    </button>
                  </div>
                </div>
                {expanded === s.id && (
                  <div className="mt-1.5 border-t border-white/[0.05] pt-1.5">
                    {parentId && (
                      <button
                        onClick={() => { onOpenSession(parentId); onClose(); }}
                        className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left font-mono text-[10.5px] text-teal-200/70 hover:bg-white/[0.04] hover:text-teal-100"
                        title="Open the parent session"
                      >
                        <GitBranch size={10} />
                        <span className="min-w-0 flex-1 truncate">forked from {short(parentId)}</span>
                        {typeof s.forkedFromStep === "number" && <span className="flex-none text-white/30">step {s.forkedFromStep}</span>}
                      </button>
                    )}
                    {children.length > 0 && (
                      <div className="px-1 pt-1">
                        <div className="font-mono text-[10px] uppercase tracking-wide text-white/25">forks</div>
                        <ul className="mt-0.5 space-y-0.5">
                          {children.map((c) => (
                            <li key={c.id}>
                              <button
                                onClick={() => { onOpenSession(c.id); onClose(); }}
                                className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left font-mono text-[10.5px] text-white/50 hover:bg-white/[0.04] hover:text-white"
                                title="Open this fork"
                              >
                                <GitBranch size={10} />
                                <span className="min-w-0 flex-1 truncate">{c.title || SESSION_TITLE_DEFAULT}</span>
                                {typeof c.forkedFromStep === "number" && <span className="flex-none text-white/25">step {c.forkedFromStep}</span>}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {runs.length === 0 && <div className="px-1 font-mono text-[10.5px] text-white/30">No turns recorded yet.</div>}
                    <ul className="space-y-0.5">
                      {runs.map((r, i) => (
                        <li key={r.id} className="group flex items-center gap-2 rounded-md px-1 py-0.5 font-mono text-[10.5px] text-white/50 hover:bg-white/[0.04]">
                          <span className="w-8 flex-none text-white/25">#{i + 1}</span>
                          <span className="min-w-0 flex-1 truncate" title={r.prompt}>{r.prompt || "(no prompt)"}</span>
                          <span className="flex-none text-white/25">{r.status}</span>
                          <button
                            onClick={() => void branch(s.id, r.id)}
                            className="flex flex-none items-center gap-1 rounded px-1 py-0.5 text-white/40 opacity-0 hover:bg-white/[0.06] hover:text-white group-hover:opacity-100"
                            aria-label={`Branch from turn ${i + 1}`}
                            title="Fork a new session from this turn"
                          >
                            <GitBranch size={10} /> Branch
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
          {!loading && !sessions.length && (
            <li className="px-2 py-6 text-center font-mono text-[11px] text-white/30">{query ? "No sessions match that search." : "No sessions yet."}</li>
          )}
        </ul>
      </aside>
    </div>
  );
}
