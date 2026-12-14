/**
 * Coarse-to-fine sculpting: shared depth levels, rubric/critic/gate shapes and status
 * formatting for the UI. The state machine lives host-side in public/winkit.mjs
 * (SculptingEngine); SCULPT_DEPTHS, completion gating and gate decisions here mirror the
 * daemon copies exactly and are covered by tests/sculptor.test.mjs.
 */

export type DepthLevel = 1 | 2 | 3 | 4 | 5;

export type DepthInfo = {
  level: DepthLevel;
  id: "blockout" | "structure" | "detail" | "masterwork" | "continuous";
  label: string;
  targetScore: number;
  summary: string;
};

export const DEPTH_LEVELS: DepthInfo[] = [
  { level: 1, id: "blockout", label: "Blockout", targetScore: 60, summary: "Working end-to-end draft; the core flow exists." },
  { level: 2, id: "structure", label: "Structure", targetScore: 75, summary: "Clean proportions/architecture; major parts complete." },
  { level: 3, id: "detail", label: "Detail", targetScore: 88, summary: "Secondary craftsmanship, edge cases and polish." },
  { level: 4, id: "masterwork", label: "Masterwork", targetScore: 95, summary: "Micro-details, multi-angle verification, zero rough edges." },
  { level: 5, id: "continuous", label: "Continuous 24/7", targetScore: 100, summary: "Never stops on its own; ships strictly verified improvements." },
];

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function normalizeDepthLevel(value: unknown): DepthLevel {
  const n = Math.round(Number(value));
  return (n >= 1 && n <= 5 ? n : 3) as DepthLevel;
}

export function depthInfo(level: DepthLevel | number): DepthInfo {
  return DEPTH_LEVELS[normalizeDepthLevel(level) - 1];
}

export function targetScoreFor(level: DepthLevel | number): number {
  return depthInfo(level).targetScore;
}

export const isContinuousDepth = (level: DepthLevel | number): boolean => normalizeDepthLevel(level) === 5;

/**
 * Default depth from the user's Quality/Speed attributes. Level 5 is deliberately never
 * inferred: continuous mode is an explicit choice.
 */
export function inferDepthLevel(attributes?: { Quality?: number; Speed?: number } | null): DepthLevel {
  const q = clamp(Number(attributes?.Quality ?? 78) || 0, 0, 100);
  const s = clamp(Number(attributes?.Speed ?? 64) || 0, 0, 100);
  if (s >= 80 && q < 80) return 1;
  if (q >= 85 && s < 70) return 4;
  if (q >= 70) return 3;
  if (q >= 45) return 2;
  return 1;
}

/* ── rubric / critic / gate shapes ── */

export type RubricCriterion = { id: string; label: string; weight: number; pass: string; verify: string };
export type RubricLevel = { pass: string; verify: string };
export type Rubric = {
  objective: string;
  deliverable: string;
  criteria: RubricCriterion[];
  levels: Record<"1" | "2" | "3" | "4", RubricLevel>;
};

export type CriticResult = {
  score: number;
  criteriaScores: Record<string, number>;
  currentLevel: DepthLevel;
  topFlaws: string[];
  readyForTargetLevel: boolean;
};

export type GateResult = { score: number; verified: boolean; regressed: boolean; milestone: boolean; reason: string };

export type SculptPhase = "init" | "critic" | "sculptor" | "gate" | "architect" | "focus";

export type SculptStatus = {
  targetDepth: DepthLevel;
  level: DepthLevel;
  score: number | null;
  targetScore: number;
  bestScore: number;
  kept: number;
  reverted: number;
  flaw: string | null;
  phase: SculptPhase | null;
  rubric: Rubric | null;
  deadEnds: string[];
  cycles: number;
};

export type SculptProgressEntry = {
  cycle: number;
  score: number | null;
  level: number | null;
  flawFixed: string | null;
  kept: boolean;
  reason?: string;
  checkpoint?: string | null;
  at?: string;
};

/* ── display helpers ── */

export function depthBadge(sculpt: Pick<SculptStatus, "level" | "targetDepth">): string {
  const level = normalizeDepthLevel(sculpt.level);
  const target = normalizeDepthLevel(sculpt.targetDepth);
  return `Level ${level}/${target} · ${depthInfo(level).label}`;
}

export function scoreLabel(current: number | null | undefined, target: number): string {
  return `${current === null || current === undefined || !Number.isFinite(Number(current)) ? "–" : Math.round(Number(current))} / ${target}`;
}

export function summarizeSculptProgress(entries: SculptProgressEntry[]): { kept: number; reverted: number; best: number } {
  let kept = 0;
  let reverted = 0;
  let best = 0;
  for (const e of entries) {
    if (e.kept) kept++;
    else reverted++;
    best = Math.max(best, Number(e.score) || 0);
  }
  return { kept, reverted, best };
}

/* ── gating rules (mirrors public/winkit.mjs) ── */

/** Blocks completion until the target score is reached AND the critic marks the level ready. */
export function criticBlocksCompletion(critic: CriticResult | null, targetDepth: DepthLevel): { blocked: boolean; reason: string } {
  const depth = normalizeDepthLevel(targetDepth);
  if (depth === 5) return { blocked: true, reason: "Level 5 is continuous: it never self-completes." };
  if (!critic || !Number.isFinite(Number(critic.score))) return { blocked: true, reason: "No valid critic score yet." };
  const target = targetScoreFor(depth);
  if (critic.score < target) return { blocked: true, reason: `Score ${critic.score} is below the ${target} target.` };
  if (critic.readyForTargetLevel !== true) return { blocked: true, reason: "Critic says the artifact is not ready for the target level." };
  return { blocked: false, reason: "Target reached and verified." };
}

export type GateDecision = { keep: boolean; promoted: boolean; newBest: number; reason: string };

/** Keep-or-rollback rule for one checkpoint gate. bestScore is monotonic. */
export function gateDecision({ beforeScore = 0, gate = null, bestScore = 0 }: { beforeScore?: number; gate?: GateResult | null; bestScore?: number }): GateDecision {
  const best = Math.max(0, Number(bestScore) || 0);
  const before = Math.max(0, Number(beforeScore) || 0);
  if (!gate) return { keep: false, promoted: false, newBest: best, reason: "gate produced no valid result" };
  if (!gate.verified) return { keep: false, promoted: false, newBest: best, reason: gate.reason || "verification failed" };
  if (gate.regressed) return { keep: false, promoted: false, newBest: best, reason: gate.reason || "quality regressed" };
  if (gate.score < best) {
    return {
      keep: false,
      promoted: false,
      newBest: best,
      reason: `score ${gate.score} is below the best verified checkpoint (${best})${before > gate.score ? `; critic had scored ${before}` : ""}`,
    };
  }
  const newBest = Math.max(best, gate.score);
  return { keep: true, promoted: newBest > best || gate.milestone === true, newBest, reason: "" };
}
