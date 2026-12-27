/**
 * Pre-flight: classify a task and price five paths BEFORE any real tokens.
 * Pure and dependency-free so the daemon and the browser run the same code
 * (mirrored to assets/loop/ by ops/scripts/sync-loop.mjs).
 *
 * Every number here is a HEURISTIC until calibration has enough receipts for
 * the (taskType, lane) pair; cards say which one they are showing.
 */
export const TASK_TYPES = Object.freeze(["code", "browser", "research", "planning", "file"]);
export const CALIBRATION_MIN_SAMPLES = 20;

const TYPE_RULES = [
  ["code", [/\b(code|bug|function|refactor|compile|typescript|javascript|python|rust|golang|sql|api|endpoint|unit tests?|tests?|lint|build|repo|commit|pull request|stack ?trace|exception|css|component)\b/i, /\.(m?[jt]sx?|py|rs|go|java|rb|c|cpp|h|css|html|sql|sh)\b/i]],
  ["browser", [/\b(browser|website|web ?page|click|log ?in|sign ?up|fill (in|out)|form|checkout|scrape|screenshot|navigate|open (the )?(site|url|page)|book|order|add to cart)\b/i, /https?:\/\//i]],
  ["research", [/\b(research|compare|find out|investigate|sources?|survey|analy[sz]e|what is|why does|which (is|one)|benchmark|literature|market|pros and cons)\b/i]],
  ["planning", [/\b(plan|roadmap|strategy|outline|brainstorm|schedule|itinerary|proposal|design (a|an|the)|prioriti[sz]e|agenda|architecture)\b/i]],
  ["file", [/\b(file|folder|directory|rename|move|convert|csv|xlsx|pdf|spreadsheet|document|extract|merge|organi[sz]e|zip|json)\b/i]],
];

const VERIFIABLE = /\b(tests?|pass(es|ing)?|fix|bug|lint|type ?check|build|compile|schema|valid|exact(ly)?|count|sum|convert|rename|migrate|returns?|error|crash|exists|extract|dedupe|sort)\b/i;
const OPINIONATED = /\b(design|beautiful|nicer?|better|taste|style|tone|brand|naming|name ideas|write (a|an|the)? ?(blog|post|email|story|copy|tagline)|opinion|suggest|recommend|ideas?|feel|look(s)? good|polish|redesign|strategy)\b/i;
/** Actions that leave the machine or cannot be undone. */
const EXTERNAL = /\b(send|email|post|publish|tweet|deploy|push|merge|release|buy|purchase|pay|order|book|submit|delete|drop table|unsubscribe|transfer)\b/i;
const WRITES = /\b(fix|edit|change|add|create|write|implement|refactor|rename|move|update|remove|convert|migrate|install|generate|build)\b/i;
const HEAVY = /\b(entire|whole|all (the )?(files|tests|pages|modules)|across|codebase|end[- ]to[- ]end|migrat\w+|rewrite|architecture|production|security|audit)\b/i;
const LIGHT = /\b(typo|small|quick|one[- ]line|simple|rename|tiny|just)\b/i;

export function classify(prompt, { attachments = 0 } = {}) {
  const text = String(prompt ?? "").slice(0, 8000);
  const scores = {};
  for (const [type, rules] of TYPE_RULES) {
    let score = 0;
    for (const rule of rules) {
      const hits = text.match(new RegExp(rule.source, rule.flags.includes("g") ? rule.flags : rule.flags + "g"));
      if (hits) score += Math.min(3, hits.length);
    }
    scores[type] = score;
  }
  if (attachments > 0) scores.file += 1;
  let taskType = "planning";
  let best = 0;
  for (const type of TASK_TYPES) if (scores[type] > best) { best = scores[type]; taskType = type; }
  const verifiableHit = VERIFIABLE.test(text);
  const opinionatedHit = OPINIONATED.test(text);
  let kind;
  if (verifiableHit && !opinionatedHit) kind = "verifiable";
  else if (opinionatedHit && !verifiableHit) kind = "opinionated";
  else kind = taskType === "code" || taskType === "file" || taskType === "browser" ? "verifiable" : "opinionated";
  let complexity = 1;
  if (HEAVY.test(text) || text.length > 600) complexity = 2;
  else if (LIGHT.test(text) && text.length < 200) complexity = 0;
  const external = EXTERNAL.test(text);
  const autonomy = external ? "external-ask"
    : (taskType === "code" || taskType === "file" || taskType === "browser") && WRITES.test(text) ? "local-edits"
    : "read-only";
  return { taskType, kind, complexity, external, autonomy, source: "rules", matched: best };
}

/**
 * Optional refinement by a LOCAL model (Ollama), strictly time-boxed. Any
 * failure or timeout returns the rules result unchanged: pre-flight never
 * blocks on a model and never spends paid tokens.
 */
export async function refineWithLocalModel(prompt, base, { fetchImpl = fetch, baseUrl, model, timeoutMs = 220 } = {}) {
  if (!baseUrl || !model) return base;
  try {
    const res = await fetchImpl(String(baseUrl).replace(/\/+$/, "") + "/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model, stream: false, format: "json", options: { num_predict: 40, temperature: 0 },
        prompt: `Classify. Reply JSON {"taskType":"${TASK_TYPES.join("|")}","kind":"verifiable|opinionated"}. Task: ${String(prompt).slice(0, 600)}` }),
    });
    if (!res.ok) return base;
    const out = JSON.parse((await res.json()).response);
    if (!TASK_TYPES.includes(out.taskType) || !["verifiable", "opinionated"].includes(out.kind)) return base;
    return { ...base, taskType: out.taskType, kind: out.kind, source: "local-model" };
  } catch {
    return base;
  }
}

export const AUTONOMY = Object.freeze({
  "read-only": "Read-only",
  "local-edits": "Local edits",
  "external-ask": "External ask",
  full: "Autopilot",
});
const AUTONOMY_RANK = ["read-only", "local-edits", "external-ask", "full"];

/** Base lane table: USD range, hard cap, deadline seconds, confidence. */
export const LANES = Object.freeze([
  { id: "scout", name: "Scout", tag: "Free · local/cheap", blurb: "A rough, read-only draft.", cost: [0, 0.01], cap: 0.02, seconds: 60, eta: "~1 min", confidence: 45, proof: "none", escalation: "Never escalates." },
  { id: "fast", name: "Fast", tag: "One cheap pass", blurb: "One quick pass that asks for a lint check.", cost: [0.02, 0.08], cap: 0.15, seconds: 120, eta: "1–2 min", confidence: 60, proof: "lint", escalation: "No auto-escalation. Retry higher from the receipt." },
  { id: "balanced", name: "Balanced", tag: "Recommended", blurb: "Verifies with your tests; one tap escalates.", cost: [0.06, 0.25], cap: 0.5, seconds: 180, eta: "~3 min", confidence: 74, proof: "tests", escalation: "If a check fails, the receipt offers Retry higher.", recommended: true },
  { id: "thorough", name: "Thorough", tag: "All checks", blurb: "Max effort, every check you have.", cost: [0.3, 1.1], cap: 2, seconds: 600, eta: "8–10 min", confidence: 83, proof: "full", escalation: "Max effort. Automatic parallel attempts are not wired yet." },
  { id: "max", name: "Max Verified", tag: "Deep review", blurb: "Max effort plus an adversarial self-review.", cost: [1.2, 4], cap: 6, seconds: 1500, eta: "up to 25 min", confidence: 89, proof: "audit", escalation: "Self-review only. A separate auditor is not wired yet." },
]);

export const PROOF_LABELS = Object.freeze({
  none: "Draft · unverified",
  lint: "Lint / syntax",
  tests: "Tests + types",
  full: "All checks",
  audit: "Checks + self-review",
});

const COMPLEXITY_COST = [0.6, 1, 1.8];
const COMPLEXITY_PENALTY = [-4, 0, 9];
const money = (n) => Math.round(n * 100) / 100;

/**
 * @param {ReturnType<typeof classify>} c
 * @param {Record<string,{n:number,passRate:number,costP50:number|null,costP90:number|null}>} calibration keyed `${taskType}:${lane}`
 */
export function buildPathCards(c, { calibration = {} } = {}) {
  return LANES.map((lane) => {
    const cal = calibration[`${c.taskType}:${lane.id}`];
    const calibrated = !!cal && cal.n >= CALIBRATION_MIN_SAMPLES;
    const k = COMPLEXITY_COST[c.complexity] ?? 1;
    let cost = [money(lane.cost[0] * k), money(Math.max(lane.cost[1] * k, lane.cost[0] * k))];
    if (calibrated && cal.costP50 != null && cal.costP90 != null) cost = [money(cal.costP50), money(cal.costP90)];
    // Scout stays read-only; no other lane exceeds what the task itself needs.
    const autonomy = lane.id === "scout" ? "read-only" : c.autonomy;
    const proof = c.kind === "opinionated" && lane.proof !== "none" ? "constraints" : lane.proof;
    const confidence = calibrated
      ? Math.round(cal.passRate * 100)
      : Math.max(20, Math.min(92, lane.confidence - (COMPLEXITY_PENALTY[c.complexity] ?? 0)));
    return {
      lane: lane.id,
      name: lane.name,
      tag: lane.tag,
      blurb: lane.blurb,
      recommended: !!lane.recommended,
      costRange: cost,
      capUsd: money(Math.max(lane.cap * Math.max(1, k), cost[1])),
      deadlineSec: lane.seconds,
      eta: lane.eta,
      confidence,
      confidenceBasis: calibrated ? "calibrated" : "heuristic",
      confidenceLabel: calibrated ? `Calibrated on ${cal.n} runs` : "Heuristic estimate",
      autonomy,
      autonomyLabel: AUTONOMY[autonomy],
      proof,
      proofLabel: proof === "constraints" ? "Constraints, then you pick" : PROOF_LABELS[proof],
      escalation: c.kind === "opinionated" && lane.id !== "scout"
        ? "When constraints pass: offers 2–3 crisp choices and stops polishing."
        : lane.escalation,
      onTimeout: "best",
    };
  });
}

/** Apply user overrides. Values are clamped; autonomy can only be chosen from the known four. */
export function customizeCard(card, overrides = {}) {
  const out = { ...card };
  const cap = Number(overrides.capUsd);
  if (overrides.capUsd !== "" && overrides.capUsd != null && Number.isFinite(cap)) out.capUsd = money(Math.max(0, Math.min(100, cap)));
  const sec = Number(overrides.deadlineSec);
  if (Number.isFinite(sec) && sec > 0) out.deadlineSec = Math.round(Math.max(10, Math.min(12 * 3600, sec)));
  if (AUTONOMY_RANK.includes(overrides.autonomy)) { out.autonomy = overrides.autonomy; out.autonomyLabel = AUTONOMY[overrides.autonomy]; }
  // The app shows approvals inline, so a risky step waits for a person instead of ending the run.
  if (overrides.askVia === "approvals") out.askVia = "approvals";
  if (overrides.onTimeout === "best" || overrides.onTimeout === "pause") out.onTimeout = overrides.onTimeout;
  return out;
}

export function preflight(prompt, options = {}) {
  const classification = classify(prompt, options);
  return { classification, cards: buildPathCards(classification, options) };
}
