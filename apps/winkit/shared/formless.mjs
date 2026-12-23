/**
 * Formless agent harness core (daemon mirror of assets/formless.js lanes).
 * One agent morphs through intelligence roles inside a single trajectory;
 * transitions are checkpointed, reversible, and approval-gated when the
 * new form escalates to external/destructive/spend action. Pure, no
 * network. Exists identically in apps/winkit/shared/ and
 * server/winkit/shared/. Winkit owns deadline/budget/approvals/
 * checkpoints/verification/replay; runners (native/OpenCode/Codex/user
 * Claude/Browser Use/Cua) are compute behind the RunnerAdapter seam.
 */
export const FORMLESS_ROLES = [
  { id: "architect", label: "Architect", routeTier: "strong" },
  { id: "researchers", label: "Researchers", routeTier: "fast" },
  { id: "engineers", label: "Engineers", routeTier: "strong" },
  { id: "critics", label: "Critics", routeTier: "reasoning" },
  { id: "mathematicians", label: "Mathematicians", routeTier: "reasoning" },
  { id: "security", label: "Security specialists", routeTier: "reasoning" },
  { id: "economists", label: "Economists", routeTier: "fast" },
  { id: "synthesizers", label: "Synthesizers", routeTier: "strong" },
  { id: "validators", label: "Validators", routeTier: "strong", independent: true },
];
const RISKY = /\b(delet\w*|send\w*|publish\w*|pay\w*|buy\w*|post\w*|email\w*|deploy\w*|drop\w*|remov\w*|transfer\w*|charg\w*|refund\w*|grant\w*|revok\w*|merg\w*|push\w*|purchas\w*|checkout|cancel\w*|destroy\w*|spend\w*|overwrit\w*)\b/i;
export function morphTransition(from, to, task = "") {
  const f = String(from || "generalist"), t = String(to || "generalist");
  return { from: f, to: t, checkpoint: true, reversible: true,
    approvalRequired: RISKY.test(String(task || "")) };
}
export function formLanes(state = {}) {
  const completed = new Set(Array.isArray(state.completed) ? state.completed : []);
  let activeTaken = false;
  return FORMLESS_ROLES.map((r) => {
    const done = completed.has(r.id) && !(r.id === "engineers" && state.engineerDone !== true);
    const stateName = done ? "done" : !activeTaken ? (activeTaken = true, "active") : "wait";
    return { ...r, checkpoint: true, independent: r.independent === true, state: stateName };
  });
}
