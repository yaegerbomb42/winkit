// Role-lane journal events: per-step role derived from REAL journal frames
// (tool actually invoked, event actually recorded), not from prompt/preview
// text. The formless lanes (#678) previously guessed roles client-side from
// the task string; replay steps now carry {role, laneId, phase} so the
// dashboard trajectory renders lanes from evidence. Additive fields only —
// replay ordering/hash behavior unchanged. Role ids match assets/formless.js.
export const ROLE_LANES = Object.freeze([
  "architect", "researchers", "engineers", "critics", "mathematicians",
  "security", "economists", "synthesizers", "validators",
]);

const PHASES = {
  architect: "planning", researchers: "research", engineers: "building",
  critics: "review", mathematicians: "verification", security: "security",
  economists: "cost", synthesizers: "synthesis", validators: "validation",
};

const RESEARCH_TOOLS = /^(websearch|webfetch|search|grep|glob|read|ls|find|fetch|browser_search)/i;
const VALIDATE_TOOLS = /(test|verify|validate|lint|typecheck|check)/i;

/**
 * Role for one replay step. An explicit valid frame role wins; otherwise the
 * step kind + actual tool/event name decides. Deterministic, no clocks.
 */
export function roleForStep(step = {}) {
  if (ROLE_LANES.includes(step.role)) return { role: step.role, laneId: step.role, phase: PHASES[step.role] };
  const kind = String(step.kind || "");
  const title = String(step.title || "") + " " + String(step.detail || "");
  let role = "engineers";
  if (kind === "system" || kind === "user") role = "architect";
  else if (kind === "thinking") role = "architect";
  else if (kind === "assistant") role = "synthesizers";
  else if (kind === "result" || kind === "error") role = "validators";
  else if (kind === "tool" || kind === "tool-result" || kind === "tool-error") {
    if (VALIDATE_TOOLS.test(title)) role = "validators";
    else if (RESEARCH_TOOLS.test(title)) role = "researchers";
    else role = "engineers";
  } else if (kind === "event") {
    if (/approval|security|secret|credential/i.test(title)) role = "security";
    else if (/checkpoint|review|critic/i.test(title)) role = "critics";
    else if (/cost|budget|quota|spend/i.test(title)) role = "economists";
    else if (/verif|valid/i.test(title)) role = "validators";
    else role = "architect";
  }
  return { role, laneId: role, phase: PHASES[role] };
}

/** Per-lane rollup for trajectory lane headers: steps, seq span, last title. */
export function summarizeRoleLanes(steps) {
  const byRole = new Map();
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || !ROLE_LANES.includes(s.role)) continue;
    const lane = byRole.get(s.role) || { role: s.role, laneId: s.role, phase: PHASES[s.role], steps: 0, firstSeq: s.seq, lastSeq: s.seq, lastTitle: "" };
    lane.steps += 1;
    lane.firstSeq = Math.min(lane.firstSeq, s.seq);
    lane.lastSeq = Math.max(lane.lastSeq, s.seq);
    lane.lastTitle = String(s.title || "");
    byRole.set(s.role, lane);
  }
  return ROLE_LANES.filter((r) => byRole.has(r)).map((r) => byRole.get(r));
}
