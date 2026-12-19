"use client";

/**
 * Backup & transfer — export this device's Winkit (preferences, memories,
 * taught procedures, captured playbooks) as one secret-free JSON bundle, and
 * import a bundle from another device with a preview before anything lands.
 *
 * Export is allowlist-only (lib/transferBundle): keys, pairing tokens and
 * connector secrets never enter the file. Import validates every section,
 * memories re-enter through the normal save planner, and procedures land as
 * review-flagged candidates — importing can never silently arm anything.
 */

import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { getSettings, updateSettings } from "@/lib/settings";
import { loadProcedureLibrary, saveProcedureLibrary } from "@/lib/procedures";
import {
  CAPTURED_PROCEDURES_KEY,
  loadCapturedProcedures,
  procedureToPlaybook,
} from "@/lib/procedureCapture";
import { registerCapturedPlaybooks } from "@/lib/playbooks";
import {
  buildTransferBundle,
  bundleMemoryCandidates,
  bundleSummary,
  mergeCapturedProcedures,
  mergeProcedureLibraries,
  parseTransferBundle,
  transferBundleFilename,
  type TransferBundle,
} from "@/lib/transferBundle";
import { MEMORY_CHANGED_EVENT, memoryClient } from "./MemoryPanel";

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "preview"; bundle: TransferBundle; warnings: string[]; fileName: string }
  | { kind: "done"; message: string }
  | { kind: "error"; message: string };

const btn =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[12px] text-white/80 transition hover:bg-white/[0.08] disabled:opacity-40";

export function TransferBundlePanel() {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [include, setInclude] = useState({ settings: true, memories: true, procedures: true });
  const fileRef = useRef<HTMLInputElement>(null);

  const exportBundle = async () => {
    setPhase({ kind: "busy", label: "Gathering memories…" });
    try {
      const memories = await memoryClient().list({ includeSuperseded: true });
      const bundle = buildTransferBundle({
        settings: getSettings(),
        memories,
        procedures: loadProcedureLibrary(),
        capturedProcedures: loadCapturedProcedures(),
      });
      const blob = new Blob([JSON.stringify(bundle, null, 2) + "\n"], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = transferBundleFilename(bundle.exportedAt);
      a.click();
      URL.revokeObjectURL(url);
      const s = bundleSummary(bundle);
      setPhase({
        kind: "done",
        message: `Exported ${s.activeMemories} memories, ${s.procedures} procedures, ${s.capturedProcedures} captured playbooks and ${s.settingsFields} preference fields. No keys or tokens in the file.`,
      });
    } catch {
      setPhase({ kind: "error", message: "Export failed — memories could not be read on this device." });
    }
  };

  const pickFile = async (file: File) => {
    setPhase({ kind: "busy", label: "Reading bundle…" });
    const text = await file.text().catch(() => "");
    const parsed = parseTransferBundle(text);
    if (!parsed.ok) {
      setPhase({ kind: "error", message: parsed.error });
      return;
    }
    setInclude({ settings: true, memories: true, procedures: true });
    setPhase({ kind: "preview", bundle: parsed.bundle, warnings: parsed.warnings, fileName: file.name });
  };

  const applyImport = async (bundle: TransferBundle) => {
    setPhase({ kind: "busy", label: "Importing…" });
    const parts: string[] = [];
    try {
      if (include.settings && Object.keys(bundle.settings).length) {
        updateSettings(bundle.settings);
        parts.push(`${Object.keys(bundle.settings).length} preference fields applied`);
      }
      if (include.memories && bundle.memories.length) {
        const { candidates, retiredSkipped } = bundleMemoryCandidates(bundle.memories);
        const result = await memoryClient().saveMany(candidates);
        window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
        parts.push(
          `${result.saved.length} memories saved, ${result.skipped} already known${retiredSkipped ? `, ${retiredSkipped} retired skipped` : ""}`,
        );
      }
      if (include.procedures && (bundle.procedures.procedures.length || bundle.capturedProcedures.length)) {
        const merged = mergeProcedureLibraries(loadProcedureLibrary(), bundle.procedures);
        const saved = saveProcedureLibrary(merged.library);
        const captured = mergeCapturedProcedures(loadCapturedProcedures(), bundle.capturedProcedures);
        let capturedSaved = true;
        try {
          window.localStorage.setItem(CAPTURED_PROCEDURES_KEY, JSON.stringify(captured.merged));
          registerCapturedPlaybooks(captured.merged.map(procedureToPlaybook));
        } catch (e) {
          // Not silent: captured playbooks did not persist on this device.
          capturedSaved = false;
          console.warn("winkit: captured procedures not persisted (storage unavailable)", e);
        }
        parts.push(
          `${merged.added} procedures added as review candidates, ${merged.updated} updated, ${merged.keptLocal} kept local; ${captured.added} captured playbooks added${saved && capturedSaved ? "" : " (local storage unavailable — captured playbooks will not survive reload)"}`,
        );
      }
      setPhase({ kind: "done", message: parts.length ? `Imported: ${parts.join("; ")}.` : "Nothing selected to import." });
    } catch {
      setPhase({ kind: "error", message: "Import stopped partway — check memories and procedures before retrying." });
    }
  };

  const summary = phase.kind === "preview" ? bundleSummary(phase.bundle) : null;

  return (
    <div className="space-y-3 px-4 py-3">
      <p className="text-[12px] leading-relaxed text-white/50">
        One file with your preferences, memories, taught procedures and captured playbooks — for backup or moving
        to another device. API keys, pairing and connector secrets never leave this device.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={phase.kind === "busy"} onClick={() => void exportBundle()}>
          <Download size={13} /> Export bundle
        </button>
        <button type="button" className={btn} disabled={phase.kind === "busy"} onClick={() => fileRef.current?.click()}>
          <Upload size={13} /> Import bundle…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Choose a Winkit transfer bundle"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void pickFile(file);
          }}
        />
      </div>

      {phase.kind === "busy" && <p className="text-[12px] text-white/50">{phase.label}</p>}
      {phase.kind === "error" && <p className="text-[12px] text-amber-300/90">{phase.message}</p>}
      {phase.kind === "done" && <p className="text-[12px] text-white/60">{phase.message}</p>}

      {phase.kind === "preview" && summary && (
        <div className="space-y-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
          <p className="text-[12px] text-white/70">
            <span className="font-mono text-[11px] text-white/50">{phase.fileName}</span>
            {summary.exportedAt ? ` · exported ${summary.exportedAt.slice(0, 10)}` : ""}
          </p>
          {(
            [
              ["settings", `Preferences (${summary.settingsFields} fields)`],
              ["memories", `Memories (${summary.activeMemories} active of ${summary.memories})`],
              ["procedures", `Procedures (${summary.procedures}) + captured playbooks (${summary.capturedProcedures}) — land as review candidates`],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-[12px] text-white/70">
              <input
                type="checkbox"
                checked={include[key]}
                onChange={(e) => setInclude((prev) => ({ ...prev, [key]: e.target.checked }))}
                className="accent-white/70"
              />
              {label}
            </label>
          ))}
          {phase.warnings.map((w) => (
            <p key={w} className="text-[11.5px] text-amber-300/80">{w}</p>
          ))}
          <div className="flex gap-2 pt-1">
            <button type="button" className={btn} onClick={() => void applyImport(phase.bundle)}>
              Import selected
            </button>
            <button type="button" className={btn} onClick={() => setPhase({ kind: "idle" })}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
