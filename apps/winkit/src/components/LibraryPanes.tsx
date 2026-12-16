"use client";

import { Copy, Download, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { daemonBase } from "@/lib/daemon";
import { getSettings, useSettings, type Settings } from "@/lib/settings";
import { skillExportJson, STARTER_SKILLS, type SkillDef, type SkillDraft } from "@/lib/skills";
import { loadCatalog, refreshCatalog } from "./CatalogBrowser";
import { ConnectorsManager } from "./ConnectorsManager";
import { SkillEditorModal, type SkillEditorMode } from "./SkillEditorModal";
import { Panel, TINT } from "./ui";
import type { CatalogEntry } from "@/lib/catalog-schema";
import { formatErrorForLog } from "@/lib/errorInfo";

type LibraryItem = { id: string; kind: "tool" | "connector" | "mcp" | "skill"; name: string; description?: string; server?: string };
type LibraryState = { generatedAt: string | null; items: LibraryItem[]; pinned: string[]; activeForTask: string[] };

const headers = (s: Settings) => ({ authorization: "Bearer " + s.daemonToken, "content-type": "application/json", "x-winkit-workspace": s.workspaceId || "default" });

async function fetchLibrary(s: Settings): Promise<LibraryState | null> {
  try {
    const r = await fetch(daemonBase(s) + "/library", { headers: headers(s), credentials: "include", cache: "no-store" });
    if (!r.ok) return null;
    return (await r.json()) as LibraryState;
  } catch {
    return null;
  }
}

async function savePins(s: Settings, pinned: string[]) {
  const r = await fetch(daemonBase(s) + "/library/pins", { method: "POST", headers: headers(s), credentials: "include", body: JSON.stringify({ pinned }) });
  if (!r.ok) throw new Error("could not save pins");
}

function useLibrary() {
  const s = useSettings();
  const [lib, setLib] = useState<LibraryState | null>(null);
  const reload = useCallback(async () => setLib(await fetchLibrary(getSettings())), []);
  useEffect(() => {
    const first = setTimeout(() => void reload(), 0);
    const t = setInterval(() => void reload(), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [reload, s.workspaceId, s.daemonToken]);
  const togglePin = async (id: string) => {
    const cur = lib?.pinned ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setLib((l) => (l ? { ...l, pinned: next } : l));
    try {
      await savePins(getSettings(), next);
    } catch {
      void reload();
    }
  };
  return { lib, reload, togglePin };
}

function useCatalogEntries() {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const { snapshot } = await loadCatalog();
      setEntries(snapshot.entries.filter((e) => e.trust !== "blocked"));
      setGeneratedAt(snapshot.generatedAt);
    } catch (e) {
      console.warn("[b3:useCatalogEntries]", formatErrorForLog(e));
      /* catalog unavailable: built-ins still show */
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    // Periodic refresh keeps the full library current (stale-while-revalidate via catalog cache headers).
    const t = setInterval(() => void load(), 10 * 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);
  const refresh = async () => {
    setBusy(true);
    try {
      await refreshCatalog();
    } catch (e) { console.warn("[b3:refresh]", formatErrorForLog(e)); }
    await load();
    setBusy(false);
  };
  return { entries, generatedAt, busy, refresh };
}

type Filter = "all" | "connected" | "connectors" | "tools" | "custom";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "connected", label: "Connected" },
  { id: "connectors", label: "Connectors" },
  { id: "tools", label: "Tools" },
  { id: "custom", label: "Custom MCP" },
];

function PinButton({ pinned, onClick, name }: { pinned: boolean; onClick: () => void; name: string }) {
  return (
    <button onClick={onClick} className={"shrink-0 " + (pinned ? "text-teal-200" : "text-white/30 hover:text-white")} title={pinned ? "Unpin workspace default" : "Pin as workspace default"} aria-label={(pinned ? "Unpin " : "Pin ") + name}>
      {pinned ? <Pin size={12} /> : <PinOff size={12} />}
    </button>
  );
}

/** Unified searchable Tools & Connectors content: built-in tools, connectors, MCP servers and the live catalog. */
export function ToolsConnectorsContent({ used }: { used: Set<string> }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [manage, setManage] = useState(false);
  const s = useSettings();
  const { lib, togglePin, reload } = useLibrary();
  const catalog = useCatalogEntries();
  const q = query.trim().toLowerCase();

  const rows = useMemo(() => {
    const out: { id: string; name: string; kind: string; description: string; connected: boolean; custom: boolean }[] = [];
    for (const it of lib?.items ?? []) {
      if (it.kind === "skill") continue;
      out.push({ id: it.id, name: it.name, kind: it.kind, description: it.description ?? "", connected: true, custom: it.id.startsWith("connector:custom:") });
    }
    const seen = new Set(out.map((r) => r.name.toLowerCase()));
    const seenIds = new Set(out.map((r) => r.id));
    for (const e of catalog.entries) {
      // The live catalog can repeat a built-in under a different title; dedupe by id as well as
      // by name so React keys stay unique.
      if (seen.has(e.title.toLowerCase()) || seenIds.has(e.id)) continue;
      seenIds.add(e.id);
      out.push({ id: e.id, name: e.title, kind: e.kind, description: e.description ?? "", connected: false, custom: false });
    }
    return out.filter((r) => {
      if (q && !(r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q))) return false;
      if (filter === "connected") return r.connected;
      if (filter === "connectors") return r.kind === "connector";
      if (filter === "tools") return r.kind === "tool" || r.kind === "mcp";
      if (filter === "custom") return r.custom || r.id.startsWith("custom:");
      return true;
    });
  }, [lib, catalog.entries, q, filter]);

  const pinned = new Set(lib?.pinned ?? []);
  const active = new Set(lib?.activeForTask ?? []);

  return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5">
          <label className="relative min-w-0 flex-1">
            <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/35" />
            <input className="field !h-8 !pl-7 text-[12px]" placeholder="Search tools, connectors, MCPs…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search tools and connectors" />
          </label>
          <button
            onClick={() => {
              void catalog.refresh();
              void reload();
            }}
            disabled={catalog.busy}
            className="neo-btn h-8 w-8 rounded-lg disabled:opacity-40"
            title="Refresh library"
            aria-label="Refresh library"
          >
            <RefreshCw size={12} className={catalog.busy ? "animate-spin" : ""} />
          </button>
          <button onClick={() => setManage((v) => !v)} className="neo-btn h-8 rounded-lg px-2.5 text-[11.5px]" data-on={manage}>
            {manage ? "Library" : "Manage"}
          </button>
        </div>
        {manage ? (
          <div className="scroll mt-2 min-h-0 flex-1 overflow-y-auto">
            <ConnectorsManager s={s} />
          </div>
        ) : (
          <>
            <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="Library filters">
              {FILTERS.map((f) => (
                <button key={f.id} role="tab" aria-selected={filter === f.id} className="seg !h-6 !px-2 text-[10.5px]" data-on={filter === f.id} onClick={() => setFilter(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            <div className="mt-1 font-mono text-[10px] text-white/30">
              {rows.length} items{catalog.generatedAt ? " · catalog " + new Date(catalog.generatedAt).toLocaleTimeString() : ""}
              {active.size ? " · " + active.size + " active for this task" : ""}
            </div>
            <div className="scroll mt-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
              {rows.map((r) => (
                <div key={r.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
                  <i className={"h-1.5 w-1.5 shrink-0 rounded-full " + (active.has(r.id) || used.has(r.id) ? "bg-teal-300" : r.connected ? "bg-emerald-300/70" : "bg-white/20")} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] text-white/80">{r.name}</div>
                    {r.description && <div className="truncate text-[10.5px] text-white/35">{r.description}</div>}
                  </div>
                  <span className="shrink-0 rounded-full border border-white/10 px-1.5 py-px font-mono text-[9.5px] uppercase text-white/40">{r.kind}</span>
                  <PinButton pinned={pinned.has(r.id)} onClick={() => void togglePin(r.id)} name={r.name} />
                </div>
              ))}
              {!rows.length && <div className="py-6 text-center text-[12px] text-white/35">No matches.</div>}
            </div>
          </>
        )}
      </div>
  );
}

export function ToolsConnectorsPane({ used }: { used: Set<string> }) {
  return (
    <Panel title="Tools & Connectors" tint={TINT.connectors} className="min-h-0">
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
        <ToolsConnectorsContent used={used} />
      </div>
    </Panel>
  );
}

/** Skills content: starter library, custom Skills Studio skills, and daemon-discovered skills. */
export function SkillsContent() {
  const [query, setQuery] = useState("");
  const { lib, togglePin, reload } = useLibrary();
  const s = useSettings();
  const [custom, setCustom] = useState<SkillDef[]>([]);
  const [editor, setEditor] = useState<{ mode: SkillEditorMode; initial?: SkillDraft | null; previousSlug?: string } | null>(null);
  const [error, setError] = useState("");
  const q = query.trim().toLowerCase();

  const loadCustom = useCallback(async () => {
    try {
      const r = await fetch("/api/skills?workspaceId=" + encodeURIComponent(getSettings().workspaceId || "default"), {
        credentials: "include",
        cache: "no-store",
      });
      if (!r.ok) return;
      const j = (await r.json()) as { custom?: SkillDef[] };
      setCustom(Array.isArray(j.custom) ? j.custom : []);
    } catch (e) {
      console.warn("[b3:j]", formatErrorForLog(e));
      /* custom skills unavailable: starters and daemon skills still show */
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void loadCustom(), 0);
    return () => clearTimeout(first);
  }, [loadCustom, s.workspaceId]);

  const saveSkill = useCallback(
    async (draft: SkillDraft, previousSlug?: string) => {
      const r = await fetch("/api/skills", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: getSettings().workspaceId || "default", skill: draft, previousSlug }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; custom?: SkillDef[] };
      if (!r.ok) throw new Error(j.error || "could not save skill");
      if (Array.isArray(j.custom)) setCustom(j.custom);
      void reload();
    },
    [reload],
  );

  const deleteSkill = async (slug: string) => {
    setError("");
    try {
      const r = await fetch("/api/skills", {
        method: "DELETE",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: getSettings().workspaceId || "default", slug }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; custom?: SkillDef[] };
      if (!r.ok) throw new Error(j.error || "could not delete skill");
      if (Array.isArray(j.custom)) setCustom(j.custom);
      void reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not delete skill");
    }
  };

  const installStarter = async (starter: SkillDef) => {
    setError("");
    try {
      await saveSkill({ name: starter.name, description: starter.description, tags: starter.tags, body: starter.body });
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not install skill");
    }
  };

  const exportSkill = (skill: SkillDef) => {
    const blob = new Blob([skillExportJson(skill)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = skill.slug + ".skill.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const customSlugs = new Set(custom.map((c) => c.slug));
  const matches = (name: string, description?: string) =>
    !q || name.toLowerCase().includes(q) || (description ?? "").toLowerCase().includes(q);
  const daemonSkills = (lib?.items ?? []).filter(
    (i) => i.kind === "skill" && !customSlugs.has(i.id.replace(/^skill:workspace:/, "")) && matches(i.name, i.description),
  );
  const starters = STARTER_SKILLS.filter((sk) => !customSlugs.has(sk.slug) && matches(sk.name, sk.description));
  const customShown = custom.filter((c) => matches(c.name, c.description));
  const pinned = new Set(lib?.pinned ?? []);
  const active = new Set(lib?.activeForTask ?? []);
  const total = daemonSkills.length + starters.length + customShown.length;

  const iconBtn = "shrink-0 text-white/30 hover:text-white";
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5">
          <label className="relative min-w-0 flex-1">
            <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/35" />
            <input className="field !h-8 !pl-7 text-[12px]" placeholder="Search skills…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search skills" />
          </label>
          <button onClick={() => setEditor({ mode: "create" })} className="neo-btn h-8 gap-1 rounded-lg px-2.5 text-[11.5px]" title="Create a custom skill">
            <Plus size={12} /> New
          </button>
          <button onClick={() => setEditor({ mode: "import" })} className="neo-btn h-8 w-8 rounded-lg" title="Import skill JSON" aria-label="Import skill JSON">
            <Upload size={12} />
          </button>
          <button
            onClick={() => {
              void reload();
              void loadCustom();
            }}
            className="neo-btn h-8 w-8 rounded-lg"
            title="Refresh skills"
            aria-label="Refresh skills"
          >
            <RefreshCw size={12} />
          </button>
        </div>
        <div className="mt-1.5 text-[10.5px] text-white/35">Claude Code discovers and activates skills per task; task activations reset when the task ends. Pinned skills stay as workspace defaults.</div>
        {error && (
          <div role="alert" className="mt-2 rounded-lg border border-red-300/20 bg-red-400/10 px-3 py-2 text-[12px] text-red-100/90">
            {error}
          </div>
        )}
        <div className="scroll mt-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {customShown.map((sk) => {
            const id = "skill:workspace:" + sk.slug;
            return (
              <div key={id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
                <i className={"mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full " + (active.has(id) ? "bg-teal-300" : pinned.has(id) ? "bg-emerald-300/70" : "bg-white/20")} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] text-white/80">
                    {sk.name}
                    <span className="ml-1.5 rounded-full border border-teal-300/20 px-1.5 py-px font-mono text-[9.5px] uppercase text-teal-200/70">custom</span>
                    {active.has(id) && <span className="ml-1.5 text-[10px] text-teal-200/80">active this task</span>}
                  </div>
                  {sk.description && <div className="line-clamp-2 text-[10.5px] text-white/35">{sk.description}</div>}
                </div>
                <button
                  className={iconBtn}
                  title={"Edit " + sk.name}
                  aria-label={"Edit " + sk.name}
                  onClick={() => setEditor({ mode: "edit", initial: { name: sk.name, description: sk.description, tags: sk.tags, body: sk.body }, previousSlug: sk.slug })}
                >
                  <Pencil size={12} />
                </button>
                <button className={iconBtn} title={"Export " + sk.name} aria-label={"Export " + sk.name} onClick={() => exportSkill(sk)}>
                  <Download size={12} />
                </button>
                <button className={iconBtn} title={"Delete " + sk.name} aria-label={"Delete " + sk.name} onClick={() => void deleteSkill(sk.slug)}>
                  <Trash2 size={12} />
                </button>
                <PinButton pinned={pinned.has(id)} onClick={() => void togglePin(id)} name={sk.name} />
              </div>
            );
          })}
          {starters.map((sk) => (
            <div key={"starter:" + sk.slug} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
              <i className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-white/20" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] text-white/80">
                  {sk.name}
                  <span className="ml-1.5 rounded-full border border-white/10 px-1.5 py-px font-mono text-[9.5px] uppercase text-white/40">starter</span>
                </div>
                <div className="line-clamp-2 text-[10.5px] text-white/35">{sk.description}</div>
              </div>
              <button
                className={iconBtn}
                title={"Duplicate " + sk.name + " as a custom skill"}
                aria-label={"Duplicate " + sk.name}
                onClick={() => setEditor({ mode: "create", initial: { name: sk.name + " (custom)", description: sk.description, tags: sk.tags, body: sk.body } })}
              >
                <Copy size={12} />
              </button>
              <button onClick={() => void installStarter(sk)} className="neo-btn h-6 shrink-0 rounded-md px-2 text-[10.5px]" title={"Install " + sk.name + " into this workspace"}>
                Install
              </button>
            </div>
          ))}
          {daemonSkills.map((sk) => (
            <div key={sk.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
              <i className={"mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full " + (active.has(sk.id) ? "bg-teal-300" : pinned.has(sk.id) ? "bg-emerald-300/70" : "bg-white/20")} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] text-white/80">
                  {sk.name}
                  {active.has(sk.id) && <span className="ml-1.5 text-[10px] text-teal-200/80">active this task</span>}
                </div>
                {sk.description && <div className="line-clamp-2 text-[10.5px] text-white/35">{sk.description}</div>}
              </div>
              <PinButton pinned={pinned.has(sk.id)} onClick={() => void togglePin(sk.id)} name={sk.name} />
            </div>
          ))}
          {!total && <div className="py-6 text-center text-[12px] text-white/35">No skills match.</div>}
        </div>
      </div>
      {editor && (
        <SkillEditorModal
          mode={editor.mode}
          initial={editor.initial}
          previousSlug={editor.previousSlug}
          onClose={() => setEditor(null)}
          onSave={saveSkill}
        />
      )}
    </>
  );
}

export function SkillsPane() {
  return (
    <Panel title="Skills" tint={TINT.tools} className="min-h-0">
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
        <SkillsContent />
      </div>
    </Panel>
  );
}
