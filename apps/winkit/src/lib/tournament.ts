// Tournament engine: entropy injector + 3 sandcastles + shootout/archival.
// Runs entirely on local git; never leaves stray worktrees/branches.

export type Bet = {
  id: string;
  title: string;
  summary: string;
  impact: number; // 1-10
  novelty: number;
  complexity: number;
  preMortem: string;
};

export type SandcastleName = "A" | "B" | "C";

export const SANDCASTLE_CONSTRAINTS: Record<SandcastleName, string> = {
  A: "Castle A (Minimalist): achieve the goal while deleting code and adding 0 new dependencies.",
  B: "Castle B (Competitor Hybrid): adapt a proven external architecture pattern natively into the repo's conventions.",
  C: "Castle C (Clean-Sheet): rebuild the target subsystem from scratch around a cleaner primitive.",
};

export function packContext(opts: {
  repoSummary: string;
  files?: string[];
  referenceBriefs?: { name: string; brief: string }[];
  failureTranscripts?: string[];
  scoreboardGaps?: string[];
}): { prompt: string; guardrails: string } {
  const guardrails =
    "<reference_only>Competitor/library briefs are REFERENCE ONLY. Do NOT copy code, APIs, or naming. Translate patterns into this repo's conventions. Anti-pollution: no external deps unless already present.</reference_only>";
  const refs = (opts.referenceBriefs || [])
    .map((r) => `<reference_only name="${r.name}">\n${r.brief}\n</reference_only>`)
    .join("\n");
  const failures = (opts.failureTranscripts || []).map((f) => `- ${f}`).join("\n");
  const gaps = (opts.scoreboardGaps || []).map((g) => `- ${g}`).join("\n");
  const files = (opts.files || []).map((f) => `- ${f}`).join("\n");
  const prompt = `You are an architect generating 5 distinct bets.\nRepo summary:\n${opts.repoSummary}\nFiles:\n${files}\n${refs}\nRecent failures:\n${failures}\nScoreboard gaps:\n${gaps}\n${guardrails}\nOutput JSON array of 5 bets: {id,title,summary,impact,novelty,complexity,preMortem}.`;
  return { prompt, guardrails };
}

export function generateBets(input: ReturnType<typeof packContext>): Bet[] {
  // Deterministic placeholder generator; real LLM routing happens via providers.
  const base = [
    { title: "Minimalist deletion", summary: "Remove indirection, inline paths." },
    { title: "Hybrid adapter", summary: "Adapt external pattern natively." },
    { title: "Clean primitive", summary: "Rebuild around a single primitive." },
    { title: "Caching layer", summary: "Add memoization at boundary." },
    { title: "Async pipeline", summary: "Convert sync hot path to async." },
  ];
  return base.map((b, i) => ({
    id: `bet-${i + 1}`,
    title: b.title,
    summary: b.summary,
    impact: 5 + (i % 5),
    novelty: 4 + (i % 6),
    complexity: 2 + (i % 4),
    preMortem: `Risk: bet ${i + 1} may break ${i === 0 ? "compat" : "perf"}.`,
  }));
}

export function betScore(b: Bet): number {
  return b.impact * 2 + b.novelty - b.complexity;
}

export function chooseBest(bets: Bet[]): Bet {
  return [...bets].sort((a, c) => betScore(c) - betScore(a))[0];
}

export function constraintPrompt(name: SandcastleName, bet: Bet, goal: string): string {
  return `${SANDCASTLE_CONSTRAINTS[name]}\nGoal: ${goal}\nBet: ${bet.title} - ${bet.summary}\nImplement only within worktree. No stray files.`;
}

export type Worktree = { name: SandcastleName; path: string; branch: string };

export function worktreeBranch(betId: string, name: SandcastleName): string {
  return `tournament/${betId}/${name}`;
}

export function experimentPath(root: string, betId: string, name: SandcastleName): string {
  return `${root}/.winkit/experiments/${betId}-${name}`;
}

export function shootoutReport(results: { name: SandcastleName; diffStat: string; testsPassed: boolean; trick?: string }[]): string {
  const lines = ["# Shootout", ""];
  for (const r of results) {
    lines.push(`## Castle ${r.name}`);
    lines.push(`- tests: ${r.testsPassed ? "PASS" : "FAIL"}`);
    lines.push(`- diff: ${r.diffStat}`);
    if (r.trick) lines.push(`- trick: ${r.trick}`);
    lines.push("");
  }
  const winner = results.find((r) => r.testsPassed) || results[0];
  lines.push(`## Recommendation: Castle ${winner.name}`);
  return lines.join("\n");
}

export function cleanupPlan(worktrees: Worktree[]): { remove: string[]; branches: string[] } {
  return { remove: worktrees.map((w) => w.path), branches: worktrees.map((w) => w.branch) };
}