/**
 * S2 trajectory phase + receipt verdict, derived client-side from entry
 * kinds/tags (contracts §3: no phase field on frames yet).
 * Honesty: a journal gap / error / unknown outcome is UNCERTAIN, never
 * Verified; no verify evidence is Unverified, not Verified.
 */
export const PHASES = ["Plan", "Work", "Checkpoint", "Proof"] as const;
export type Phase = (typeof PHASES)[number];

export type PhaseEntry = {
  kind?: string;
  tag?: string;
  text?: string;
  err?: boolean;
  checkpoint?: { filesChanged?: number } | null;
};

const WORK_KINDS = new Set(["bash", "file", "computer", "browser", "tool"]);

/** Latest phase the trajectory has actually reached. */
export function derivePhase(entries: readonly PhaseEntry[], running: boolean): Phase {
  let phase: Phase = "Plan";
  for (const e of entries) {
    if (e.kind === "checkpoint" && (e.checkpoint?.filesChanged ?? 0) > 0) phase = "Checkpoint";
    else if (e.tag === "verify" || e.tag === "receipt") phase = "Proof";
    else if (WORK_KINDS.has(e.kind ?? "") && phase === "Plan") phase = "Work";
    else if (WORK_KINDS.has(e.kind ?? "") && phase === "Checkpoint") phase = "Work";
  }
  if (!running && entries.length && phase !== "Plan") {
    // Finished run with work done: proof stage (verdict may be UNCERTAIN).
    if (phase === "Work" || phase === "Checkpoint") phase = "Proof";
  }
  return phase;
}

export type ReceiptVerdict = "Verified" | "UNCERTAIN" | "Failed" | "Unverified";

/** Verdict from evidence only: verify-pass → Verified; gap/error → UNCERTAIN/Failed. */
export function receiptVerdict(entries: readonly PhaseEntry[], running: boolean): ReceiptVerdict {
  if (running) return "Unverified";
  let verifyPass = false;
  let verifyFail = false;
  let uncertain = false;
  let errors = 0;
  for (const e of entries) {
    const t = (e.text ?? "").toLowerCase();
    if (e.tag === "verify") {
      if (/fail|error/.test(t)) verifyFail = true;
      else if (/pass|ok|verified|success/.test(t)) verifyPass = true;
    }
    if (/journal-gap|uncertain|human_control|paused-by-human/.test(t)) uncertain = true;
    if (e.kind === "error" || e.err) errors++;
  }
  if (verifyFail) return "Failed";
  if (uncertain) return "UNCERTAIN";
  if (verifyPass && errors === 0) return "Verified";
  if (errors > 0) return "UNCERTAIN";
  return "Unverified";
}
