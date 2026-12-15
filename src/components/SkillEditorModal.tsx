"use client";

import { Copy, Download, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import {
  parseSkillImport,
  skillExportJson,
  validateSkillDraft,
  type SkillDef,
  type SkillDraft,
} from "@/lib/skills";

export type SkillEditorMode = "create" | "edit" | "import";

type Props = {
  mode: SkillEditorMode;
  /** Prefill for edit / duplicate-to-custom. */
  initial?: SkillDraft | null;
  onClose: () => void;
  /** Persist one skill; reject with an Error to surface it inline. */
  onSave: (draft: SkillDraft, previousSlug?: string) => Promise<void>;
  previousSlug?: string;
};

const inputCls = "field w-full text-[13px]";
const labelCls = "mb-1 block text-[11px] font-medium uppercase tracking-wide text-white/40";

function downloadSkill(skill: SkillDef) {
  const blob = new Blob([skillExportJson(skill)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = skill.slug + ".skill.json";
  a.click();
  URL.revokeObjectURL(url);
}

/** Create / edit / import a custom skill; export the current draft as JSON. */
export function SkillEditorModal({ mode, initial, onClose, onSave, previousSlug }: Props) {
  const [tab, setTab] = useState<"edit" | "import">(mode === "import" ? "import" : "edit");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [tags, setTags] = useState((initial?.tags ?? []).join(", "));
  const [body, setBody] = useState(initial?.body ?? "");
  const [importText, setImportText] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const draft = (): SkillDraft => ({
    name,
    description,
    tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
    body,
  });

  const save = async () => {
    const v = validateSkillDraft(draft());
    if (!v.ok) {
      setError(v.errors.join("; "));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(draft(), previousSlug);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not save skill");
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    const { skills, errors } = parseSkillImport(importText);
    if (!skills.length) {
      setError(errors.join("; ") || "nothing to import");
      return;
    }
    setBusy(true);
    setError("");
    try {
      for (const s of skills) await onSave({ name: s.name, description: s.description, tags: s.tags, body: s.body });
      if (errors.length) {
        setNotice(`Imported ${skills.length} skill(s). Skipped: ${errors.join("; ")}`);
        setImportText("");
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "import failed");
    } finally {
      setBusy(false);
    }
  };

  const exportDraft = async (how: "download" | "copy") => {
    const v = validateSkillDraft(draft());
    if (!v.ok) {
      setError("Fix the skill before exporting: " + v.errors.join("; "));
      return;
    }
    setError("");
    if (how === "download") downloadSkill(v.skill);
    else {
      try {
        await navigator.clipboard.writeText(skillExportJson(v.skill));
        setNotice("Skill JSON copied to clipboard.");
      } catch {
        setError("clipboard unavailable — use Download instead");
      }
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setImportText(await file.text());
    setError("");
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-[3px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="glass flex max-h-[calc(100vh-3rem)] w-[560px] max-w-[calc(100vw-2rem)] flex-col rounded-[24px] !bg-[#0a0d13]/90 p-6"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "edit" ? "Edit skill" : "Skill editor"}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold">
            {mode === "edit" ? "Edit skill" : tab === "import" ? "Import skill" : "Create skill"}
          </h2>
          <button onClick={onClose} className="neo-btn h-8 w-8 rounded-full" aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="mb-4 flex gap-1" role="tablist" aria-label="Skill editor mode">
          <button role="tab" aria-selected={tab === "edit"} className="seg !h-7 !px-3 text-[11.5px]" data-on={tab === "edit"} onClick={() => setTab("edit")}>
            {mode === "edit" ? "Edit" : "Create"}
          </button>
          <button role="tab" aria-selected={tab === "import"} className="seg !h-7 !px-3 text-[11.5px]" data-on={tab === "import"} onClick={() => setTab("import")}>
            Import JSON
          </button>
        </div>

        <div className="scroll min-h-0 flex-1 overflow-y-auto pr-1">
          {tab === "edit" ? (
            <div className="space-y-3">
              <div>
                <label className={labelCls} htmlFor="skill-name">Name</label>
                <input id="skill-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Release Notes Writer" maxLength={60} />
              </div>
              <div>
                <label className={labelCls} htmlFor="skill-desc">Description (used for discovery)</label>
                <input id="skill-desc" className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line: when should the agent activate this skill?" maxLength={300} />
              </div>
              <div>
                <label className={labelCls} htmlFor="skill-tags">Tags (comma separated)</label>
                <input id="skill-tags" className={inputCls} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="code, review, git" />
              </div>
              <div>
                <label className={labelCls} htmlFor="skill-body">Workflow</label>
                <textarea
                  id="skill-body"
                  className={inputCls + " min-h-[220px] resize-y font-mono !text-[12px] leading-relaxed"}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={"## Workflow\n1. First concrete step, naming the tools to use…\n2. …\n\n## Output format\nWhat the finished result must look like."}
                />
                <div className="mt-1 text-[10.5px] text-white/35">
                  Saved to the workspace as .winkit/skills/&lt;name&gt;/SKILL.md — the library MCP picks it up automatically.
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className={labelCls} htmlFor="skill-import">Paste skill JSON</label>
                <textarea
                  id="skill-import"
                  className={inputCls + " min-h-[220px] resize-y font-mono !text-[12px] leading-relaxed"}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={'{ "name": "My Skill", "description": "…", "tags": ["code"], "body": "## Workflow\\n1. …" }'}
                />
                <div className="mt-1 text-[10.5px] text-white/35">
                  Accepts one skill, an array, or {"{ skills: [...] }"}. Invalid entries are reported, valid ones still import.
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                aria-label="Import skill JSON file"
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
              <button onClick={() => fileRef.current?.click()} className="neo-btn h-8 gap-1.5 rounded-lg px-3 text-[12px]">
                <Upload size={12} /> Load from file…
              </button>
            </div>
          )}

          {error && (
            <div role="alert" className="mt-3 rounded-lg border border-red-300/20 bg-red-400/10 px-3 py-2 text-[12px] text-red-100/90">
              {error}
            </div>
          )}
          {notice && !error && (
            <div className="mt-3 rounded-lg border border-teal-300/20 bg-teal-400/10 px-3 py-2 text-[12px] text-teal-100/90">{notice}</div>
          )}
        </div>

        <div className="mt-5 flex items-center gap-2">
          {tab === "edit" && (
            <>
              <button onClick={() => void exportDraft("download")} className="neo-btn h-9 gap-1.5 rounded-lg px-3 text-[12px]" title="Download skill JSON">
                <Download size={12} /> Export
              </button>
              <button onClick={() => void exportDraft("copy")} className="neo-btn h-9 gap-1.5 rounded-lg px-3 text-[12px]" title="Copy skill JSON">
                <Copy size={12} /> Copy JSON
              </button>
            </>
          )}
          <div className="flex-1" />
          <button onClick={onClose} className="neo-btn h-9 rounded-lg px-3.5 text-[12.5px]">
            Cancel
          </button>
          <button
            onClick={() => void (tab === "import" ? runImport() : save())}
            disabled={busy}
            className="neo-btn h-9 rounded-lg px-4 text-[12.5px] font-medium text-teal-100 disabled:opacity-40"
          >
            {busy ? "Saving…" : tab === "import" ? "Import" : mode === "edit" ? "Save changes" : "Create skill"}
          </button>
        </div>
      </div>
    </div>
  );
}
