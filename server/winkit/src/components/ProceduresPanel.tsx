"use client";

import {
  Check, ChevronDown, ChevronUp, Download, Pencil, Play, Plus, Sparkles, Trash2, Undo2, Upload, User, X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  addProcedureStep,
  captureProcedure,
  exportProcedure,
  exportProcedureLibrary,
  getProcedure,
  isApprovalForcingStep,
  isSensitiveStep,
  listProcedures,
  loadProcedureLibrary,
  markProcedureReady,
  moveProcedureStep,
  parseProcedureImport,
  parseProcedureLibraryImport,
  planProcedureReplay,
  removeProcedure,
  removeProcedureStep,
  saveProcedureLibrary,
  setStepHumanOnly,
  STEP_ACTIONS,
  updateProcedureMeta,
  updateProcedureStep,
  upsertProcedure,
  type CaptureEntryLike,
  type Procedure,
  type ProcedureLibrary,
  type TakeoverSegmentInput,
} from "@/lib/procedures";

const inputCls =
  "w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[12px] text-white/85 outline-none placeholder:text-white/25 focus:border-teal-300/40";
const btnCls =
  "flex items-center gap-1 rounded-md border border-white/[0.1] px-2 py-1 text-[11px] text-white/60 transition hover:border-teal-300/40 hover:text-white/90 disabled:opacity-40";
const chip = "rounded-full border px-1.5 py-px text-[9.5px] leading-4";

export type ProceduresPanelProps = {
  /**
   * Completed-run trajectory entries the host already has (the action log).
   * When provided, "Capture" uses them directly; otherwise the user pastes
   * trajectory JSON. Segments interleave by timestamp as human-only steps.
   */
  trajectoryEntries?: readonly CaptureEntryLike[];
  takeoverSegments?: readonly TakeoverSegmentInput[];
  sourceRunId?: string | null;
  /**
   * Optional host hook a future host could pass to run replay through its
   * computer tools. The current mount (SettingsDrawer) passes NO props, so
   * in practice this panel is paste-JSON capture + local library + plan
   * preview only, and it says so in the UI. It never executes steps itself.
   */
  onRequestReplay?: (procedure: Procedure, params: Record<string, unknown>) => void;
};

function download(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

const humanCount = (p: Procedure) => p.steps.filter((s) => s.humanOnly).length;
const approvalCount = (p: Procedure) => p.steps.filter((s) => s.approvalBoundary === "required" && !s.humanOnly).length;

/**
 * Teach Winkit library: locally stored procedures + plan preview.
 *
 * Capture a demonstrated workflow into semantic candidate steps, review/edit
 * them here, and save them locally. Everything stays in this browser's
 * local storage unless the user explicitly exports JSON. Live replay is
 * NOT wired up: this panel only previews the plan (goals, targets, pause
 * points) and never executes or fakes execution.
 */
/**
 * Step-by-step editor shared by candidate review and saved-procedure
 * editing. Every change goes through the core edit functions, so sensitive
 * steps stay human-only and approval-forcing steps keep their pause no
 * matter what the controls say.
 */
function StepListEditor({ procedure, onChange }: { procedure: Procedure; onChange: (next: Procedure) => void }) {
  return (
    <div className="mt-1.5 space-y-1.5">
      {procedure.steps.map((step, i) => {
        const sensitive = isSensitiveStep(step);
        return (
          <div key={step.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-white/60">{i + 1}.</span>
              <select className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 text-[11px] text-white/70 outline-none"
                value={step.action} aria-label={`Step ${i + 1} action`}
                onChange={(e) => onChange(updateProcedureStep(procedure, step.id, { action: e.target.value as Procedure["steps"][number]["action"] }).procedure)}>
                {STEP_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              {step.humanOnly && <span className={`${chip} border-violet-300/30 bg-violet-300/[0.08] text-violet-200/90`}>human-only</span>}
              {step.needsReview && <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>needs review</span>}
              {step.approvalBoundary === "required" && !step.humanOnly && <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>approval required</span>}
              {sensitive && <span className={`${chip} border-red-300/30 bg-red-300/[0.08] text-red-200/90`}>login/credential — always yours</span>}
              <span className="flex-1" />
              <button className={btnCls} title="Add step after this one"
                onClick={() => onChange(addProcedureStep(procedure, step.id).procedure)}><Plus size={11} /></button>
              <button className={btnCls} title="Move up" disabled={i === 0}
                onClick={() => onChange(moveProcedureStep(procedure, step.id, "up").procedure)}><ChevronUp size={11} /></button>
              <button className={btnCls} title="Move down" disabled={i === procedure.steps.length - 1}
                onClick={() => onChange(moveProcedureStep(procedure, step.id, "down").procedure)}><ChevronDown size={11} /></button>
              <button className={btnCls} title="Remove step"
                onClick={() => onChange(removeProcedureStep(procedure, step.id).procedure)}><X size={11} /></button>
            </div>
            <input className={`${inputCls} mt-1.5`} value={step.intention} aria-label={`Step ${i + 1} intention`}
              placeholder="What this step achieves"
              onChange={(e) => onChange(updateProcedureStep(procedure, step.id, { intention: e.target.value }).procedure)} />
            <input className={`${inputCls} mt-1.5`} value={step.targetDescription} aria-label={`Step ${i + 1} target`}
              placeholder="Target, described semantically (no coordinates, no secrets)"
              onChange={(e) => onChange(updateProcedureStep(procedure, step.id, { targetDescription: e.target.value }).procedure)} />
            <input className={`${inputCls} mt-1.5`} value={step.postcondition.description} aria-label={`Step ${i + 1} postcondition`}
              placeholder="How you know it worked"
              onChange={(e) => onChange(updateProcedureStep(procedure, step.id, { postcondition: { ...step.postcondition, description: e.target.value } }).procedure)} />
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-white/60">
                <input type="checkbox" className="accent-violet-300" checked={step.humanOnly} disabled={sensitive}
                  onChange={(e) => onChange(setStepHumanOnly(procedure, step.id, e.target.checked).procedure)} />
                <User size={11} /> Human does this step
              </label>
              <select className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 text-[11px] text-white/70 outline-none"
                value={step.approvalBoundary} aria-label={`Step ${i + 1} approval boundary`} disabled={step.humanOnly || isApprovalForcingStep(step)}
                title={isApprovalForcingStep(step) ? "Irreversible/external, command, and file steps always pause for approval" : undefined}
                onChange={(e) => onChange(updateProcedureStep(procedure, step.id, { approvalBoundary: e.target.value as "none" | "required" }).procedure)}>
                <option value="none">no approval pause</option>
                <option value="required">pause for my approval</option>
              </select>
              <span className="text-[10.5px] text-white/35">postcondition evidence: {step.postcondition.evidenceKind}</span>
            </div>
          </div>
        );
      })}
      <button className={btnCls} onClick={() => onChange(addProcedureStep(procedure).procedure)}>
        <Plus size={11} /> Add step
      </button>
    </div>
  );
}

export function ProceduresPanel(props: ProceduresPanelProps) {
  const [library, setLibrary] = useState<ProcedureLibrary>(() => loadProcedureLibrary());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<Procedure | null>(null);
  const [captureTitle, setCaptureTitle] = useState("");
  const [captureJson, setCaptureJson] = useState("");
  const [captureError, setCaptureError] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Procedure | null>(null);
  const [deleted, setDeleted] = useState<Procedure | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const persist = (next: ProcedureLibrary) => {
    setLibrary(next);
    if (!saveProcedureLibrary(next)) setNotice("Saved for this view only — local storage is unavailable in this browser context.");
  };

  const saved = listProcedures(library);
  const selected = selectedId ? getProcedure(library, selectedId) : null;
  const candidateIssues = useMemo(() => (candidate ? planProcedureReplay(candidate).issues : []), [candidate]);
  const candidateErrors = candidateIssues.filter((i) => i.severity === "error");

  const doCapture = () => {
    setCaptureError("");
    let entries: CaptureEntryLike[] = [];
    const text = captureJson.trim();
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed
          : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
            ? (parsed as { entries: CaptureEntryLike[] }).entries
            : null;
        if (!list) { setCaptureError("Paste a JSON array of trajectory entries (or { \"entries\": [...] })."); return; }
        entries = list;
      } catch {
        setCaptureError("That trajectory JSON did not parse.");
        return;
      }
    } else if (props.trajectoryEntries?.length) {
      entries = [...props.trajectoryEntries];
    } else {
      setCaptureError("No trajectory to capture yet — finish a run first, or paste its action-log JSON above.");
      return;
    }
    const next = captureProcedure({
      title: captureTitle || undefined,
      entries,
      takeoverSegments: props.takeoverSegments,
      sourceRunId: props.sourceRunId ?? null,
    });
    setCandidate(next);
    setNotice(`Candidate captured: ${next.steps.length} semantic step(s), ${humanCount(next)} human-only. Review every step before saving.`);
  };

  const saveCandidate = () => {
    if (!candidate) return;
    const ready = markProcedureReady(candidate);
    if (ready.issues.some((i) => i.severity === "error")) {
      setCaptureError(ready.issues.map((i) => i.message).join(" "));
      return;
    }
    const next = upsertProcedure(library, ready.procedure);
    persist(next);
    setSelectedId(ready.procedure.id);
    setCandidate(null);
    setNotice("Saved locally after your review. It stays on this machine until you export it. Live replay is not wired up yet — the preview below only shows the plan.");
  };

  const saveEdits = () => {
    if (!editing) return;
    const ready = markProcedureReady(editing);
    if (ready.issues.some((i) => i.severity === "error")) {
      setNotice(`Edits not saved: ${ready.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" ")}`);
      return;
    }
    persist(upsertProcedure(library, ready.procedure));
    setEditing(null);
    setNotice(`Saved edits to "${ready.procedure.title}" locally and marked it reviewed.`);
  };

  const deleteProcedure = (p: Procedure) => {
    persist(removeProcedure(library, p.id));
    if (selectedId === p.id) setSelectedId(null);
    if (editing?.id === p.id) setEditing(null);
    setDeleted(p);
    setNotice(`Deleted "${p.title}" from this machine.`);
  };

  const undoDelete = () => {
    if (!deleted) return;
    persist(upsertProcedure(library, deleted));
    setSelectedId(deleted.id);
    setNotice(`Restored "${deleted.title}".`);
    setDeleted(null);
  };

  const doImport = async (file: File) => {
    const text = await file.text();
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { setNotice("Import failed: file is not valid JSON."); return; }
    const isLibrary = parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      (parsed as { format?: unknown }).format === "winkit-procedure-library";
    if (isLibrary) {
      const result = parseProcedureLibraryImport(parsed);
      if (!result.ok || !result.library) {
        setNotice(`Import rejected: ${result.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" ")}`);
        return;
      }
      let next = library;
      for (const proc of result.library.procedures) next = upsertProcedure(next, proc);
      persist(next);
      setNotice(`Imported ${result.library.procedures.length} procedure(s) as candidates needing review — imported ready status is never honored.`);
      return;
    }
    const result = parseProcedureImport(parsed);
    if (!result.ok || !result.procedure) {
      setNotice(`Import rejected: ${result.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" ")}`);
      return;
    }
    persist(upsertProcedure(library, result.procedure));
    setSelectedId(result.procedure.id);
    setNotice(`Imported "${result.procedure.title}" as a candidate needing review — imported ready status is never honored.`);
  };

  const plan = selected ? planProcedureReplay(selected, paramValues) : null;

  return (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <div className="flex items-center gap-1.5">
        <Sparkles size={13} className="text-teal-300/80" />
        <span className="text-[12px] font-medium text-white/85">Teach Winkit</span>
        <span className={`${chip} border-white/[0.1] text-white/40`}>local library · plan preview</span>
        <span className="flex-1" />
        <button className={btnCls} title="Export whole library JSON" disabled={!saved.length}
          onClick={() => download("winkit-procedures.json", exportProcedureLibrary(library))}>
          <Download size={11} />
        </button>
        <button className={btnCls} title="Import procedure or library JSON" onClick={() => importRef.current?.click()}>
          <Upload size={11} />
        </button>
        <input ref={importRef} type="file" accept="application/json" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }} />
      </div>
      <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
        Capture a demonstrated workflow into reviewable steps, stored only on this machine.
        This panel does not run procedures — live replay is not wired up yet; it previews plans and pause points.
      </p>
      {notice && (
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-teal-300/20 bg-teal-300/[0.05] px-2.5 py-1.5 text-[11px] text-teal-100/80">
          <span className="flex-1">{notice}</span>
          {deleted && <button className={btnCls} onClick={undoDelete}><Undo2 size={11} /> Undo delete</button>}
        </div>
      )}
      {captureError && <div className="mt-2 rounded-lg border border-amber-300/20 bg-amber-300/[0.05] px-2.5 py-1.5 text-[11px] text-amber-200/80">{captureError}</div>}

      <section className="mt-3">
        <h3 className="text-[10px] uppercase tracking-wider text-white/35">Capture from a completed run</h3>
        <div className="mt-1.5 rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
          <input className={inputCls} placeholder="Procedure title (e.g. Export the monthly report)" value={captureTitle}
            onChange={(e) => setCaptureTitle(e.target.value)} />
          <textarea className={`${inputCls} mt-1.5`} rows={3}
            placeholder={props.trajectoryEntries?.length
              ? "Leave empty to capture the trajectory the host passed in — or paste trajectory JSON to capture a different run."
              : "Paste trajectory / action-log JSON here (array of entries). This panel is not connected to a live run."}
            value={captureJson} onChange={(e) => setCaptureJson(e.target.value)} />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button className={btnCls} onClick={doCapture}><Sparkles size={11} /> Capture candidate steps</button>
            <span className="text-[10.5px] text-white/35">Takeover segments become human-only steps; typed values become required parameters (never stored); logins are never learned; delete/pay/send, command, and file steps pause for approval.</span>
          </div>
        </div>
      </section>

      {candidate && (
        <section className="mt-3">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[10px] uppercase tracking-wider text-white/35">Review candidate before saving</h3>
            <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>not saved yet</span>
          </div>
          <input className={`${inputCls} mt-1.5`} value={candidate.title} aria-label="Candidate title"
            onChange={(e) => setCandidate(updateProcedureMeta(candidate, { title: e.target.value }).procedure)} />
          <StepListEditor procedure={candidate} onChange={setCandidate} />
          {candidate.parameters.length > 0 && (
            <p className="mt-1.5 text-[11px] text-white/45">
              Parameters from the demonstration: {candidate.parameters.map((p) => `${p.key}${p.default !== undefined ? ` = ${String(p.default)}` : " (required)"}`).join(", ")}
            </p>
          )}
          {candidateErrors.length > 0 && (
            <div className="mt-1.5 rounded-lg border border-red-300/20 bg-red-300/[0.05] px-2.5 py-1.5 text-[11px] text-red-200/85">
              {candidateErrors.map((iss) => <div key={`${iss.path}-${iss.code}`}>{iss.message}</div>)}
            </div>
          )}
          <div className="mt-2 flex gap-1.5">
            <button className={btnCls} disabled={candidateErrors.length > 0 || !candidate.steps.length} onClick={saveCandidate}>
              <Check size={11} /> Save reviewed procedure locally
            </button>
            <button className={btnCls} onClick={() => setCandidate(null)}><X size={11} /> Discard candidate</button>
          </div>
        </section>
      )}

      <section className="mt-4">
        <h3 className="text-[10px] uppercase tracking-wider text-white/35">Procedure library (this machine only)</h3>
        {saved.length === 0 && !candidate && (
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-white/35">
            No saved procedures yet. Capture a demonstrated workflow above and fix the wording;
            saved procedures can be previewed as plans here. Live replay is not wired up yet.
          </p>
        )}
        {saved.map((p) => (
          <div key={p.id} className={`mt-1.5 rounded-xl border px-2.5 py-2 ${selectedId === p.id ? "border-teal-300/30 bg-teal-300/[0.04]" : "border-white/[0.06] bg-white/[0.02]"}`}>
            <button className="flex w-full items-center gap-2 text-left" onClick={() => setSelectedId(selectedId === p.id ? null : p.id)}>
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-white/88">{p.title}</span>
              <span className={`${chip} border-white/[0.1] text-white/40`}>{p.steps.length} steps</span>
              {humanCount(p) > 0 && <span className={`${chip} border-violet-300/30 bg-violet-300/[0.08] text-violet-200/90`}>{humanCount(p)} human</span>}
              {approvalCount(p) > 0 && <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>{approvalCount(p)} approval</span>}
              <span className={`${chip} ${p.status === "ready" ? "border-emerald-300/25 text-emerald-200/85" : "border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90"}`}>{p.status === "ready" ? "reviewed" : "candidate — needs review"}</span>
              {p.steps.some((s) => s.needsReview) && <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>{p.steps.filter((s) => s.needsReview).length} step(s) flagged</span>}
            </button>
            {selectedId === p.id && selected && editing?.id === p.id && (
              <div className="mt-2">
                <input className={inputCls} value={editing.title} aria-label="Procedure title"
                  onChange={(e) => setEditing(updateProcedureMeta(editing, { title: e.target.value }).procedure)} />
                <textarea className={`${inputCls} mt-1.5`} rows={2} value={editing.description} aria-label="Procedure description"
                  placeholder="What this procedure is for (optional)"
                  onChange={(e) => setEditing(updateProcedureMeta(editing, { description: e.target.value }).procedure)} />
                <StepListEditor procedure={editing} onChange={setEditing} />
                {planProcedureReplay(editing).issues.filter((i) => i.severity === "error").length > 0 && (
                  <div className="mt-1.5 rounded-lg border border-red-300/20 bg-red-300/[0.05] px-2.5 py-1.5 text-[11px] text-red-200/85">
                    {planProcedureReplay(editing).issues.filter((i) => i.severity === "error").map((iss) => <div key={`${iss.path}-${iss.code}`}>{iss.message}</div>)}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button className={btnCls} disabled={!editing.steps.length} onClick={saveEdits}>
                    <Check size={11} /> Save edits (marks reviewed)
                  </button>
                  <button className={btnCls} onClick={() => setEditing(null)}><X size={11} /> Cancel</button>
                </div>
              </div>
            )}
            {selectedId === p.id && selected && editing?.id !== p.id && (
              <div className="mt-2">
                {p.description && <p className="text-[11.5px] leading-relaxed text-white/50">{p.description}</p>}
                <p className="mt-1 text-[10.5px] text-white/40">
                  capabilities: {p.requiredCapabilities.join(", ") || "none declared"} · captured from{" "}
                  {p.provenance.sourceRunId ? `run ${p.provenance.sourceRunId}` : "a completed run"}
                  {p.provenance.takeoverSegments > 0 ? ` · ${p.provenance.takeoverSegments} takeover segment(s)` : ""}
                </p>
                <ol className="mt-1.5 space-y-1">
                  {p.steps.map((s) => (
                    <li key={s.id} className="text-[11.5px] leading-relaxed text-white/60">
                      <span className="text-white/35">{s.action} · </span>{s.intention}
                      <span className="text-white/40"> → {s.postcondition.description}</span>
                      {s.humanOnly && <span className="text-violet-200/80"> · you do this step</span>}
                      {s.approvalBoundary === "required" && !s.humanOnly && <span className="text-amber-200/80"> · pauses for approval</span>}
                    </li>
                  ))}
                </ol>
                {p.parameters.map((param) => (
                  <label key={param.key} className="mt-1.5 block text-[11px] text-white/55">
                    {param.label}{param.required ? " (required)" : ""}
                    <input className={`${inputCls} mt-0.5`} value={paramValues[param.key] ?? ""}
                      placeholder={param.default !== undefined ? String(param.default) : ""}
                      onChange={(e) => setParamValues((v) => ({ ...v, [param.key]: e.target.value }))} />
                  </label>
                ))}
                {plan && (!plan.ok || plan.planned.length > 0) && (
                  <div className="mt-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-white/35">Replay plan preview — nothing runs from this panel</div>
                    {plan.issues.filter((i) => i.severity === "error").map((iss) => (
                      <div key={`${iss.path}-${iss.code}`} className="mt-1 text-[11px] text-red-200/85">{iss.message}</div>
                    ))}
                    <ol className="mt-1 space-y-0.5">
                      {plan.planned.map((s) => (
                        <li key={s.stepId} className="text-[11px] text-white/55">
                          {s.intention} <span className="text-white/30">({s.targetDescription})</span>
                          {s.humanOnly && <span className="text-violet-200/80"> — pauses for you</span>}
                          {!s.humanOnly && s.approvalBoundary === "required" && <span className="text-amber-200/80"> — pauses for approval</span>}
                        </li>
                      ))}
                    </ol>
                    {!props.onRequestReplay && (
                      <p className="mt-1 text-[10.5px] text-white/35">
                        Live replay is not wired up — no host is connected to run this, so nothing executes from here.
                      </p>
                    )}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {props.onRequestReplay && plan && (
                    <button className={btnCls} disabled={!plan.ok || !p.steps.length}
                      onClick={() => props.onRequestReplay?.(p, plan.values)}>
                      <Play size={11} /> Request replay via host
                    </button>
                  )}
                  <button className={btnCls} onClick={() => setEditing(p)}>
                    <Pencil size={11} /> Edit
                  </button>
                  <button className={btnCls} onClick={() => download(`winkit-procedure-${p.id}.json`, exportProcedure(p))}>
                    <Download size={11} /> Export JSON
                  </button>
                  <button className={btnCls} onClick={() => deleteProcedure(p)}>
                    <Trash2 size={11} /> Delete
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
