// Predict -> Choose Your Path -> Execute with Hard Rails -> Receipt.
// Pure, dependency-free, <300ms rules classifier. Confidence is a
// HEURISTIC until calibrated by recorded receipts (see calibrationSummary);
// never present it as measured. Cost/time on a path are hard caps the
// runner enforces via checkRails(), not marketing estimates.
import fs from "node:fs";
import path from "node:path";

const TYPES = [
  ["browser", /\b(browse|website|web ?page|click|login|sign in|computer|desktop|vm|screen)\b/i],
  ["code", /\b(code|bug|fix|test|repo|pr\b|function|refactor|build|deploy|api|script)\b/i],
  ["research", /\b(research|compare|find|search|investigate|what is|who|when|sources?)\b/i],
  ["file", /\b(file|csv|spreadsheet|sheet|pdf|document|data|export|import)\b/i],
  ["planning", /\b(plan|roadmap|strategy|design|idea|outline|decide)\b/i],
];
const OPINIONATED = /\b(design|beautiful|taste|style|name|brand|copy|write|poem|story|look|feel|vibe)\b/i;
const VERIFIABLE = /\b(test|fix|build|pass|schema|assert|deploy|migrate|calculate|convert|extract|count)\b/i;
const EXTERNAL = /\b(send|email|post|publish|deploy|delete|pay|buy|purchase|tweet)\b/i;

export function classifyTask(task = "") {
  const text = String(task).slice(0, 8000);
  const type = (TYPES.find(([, re]) => re.test(text)) || ["planning"])[0];
  const verifiable = VERIFIABLE.test(text) && !OPINIONATED.test(text);
  return {
    type,
    outcome: verifiable ? "verifiable" : "opinionated",
    external: EXTERNAL.test(text),
    chars: text.length,
    complexity: Math.min(5, 1 + Math.floor(text.length / 400) + (/\b(and|then|also|multiple|all)\b/gi.test(text) ? 1 : 0)),
  };
}

const PATHS = [
  { id: "scout", name: "Scout / Free-tier", minutes: 1, cost: [0, 0.01], confidence: 45, autonomy: "Read-only", escalation: "Stay local/cheap", model: "local/ultra-cheap" },
  { id: "fast", name: "Fast", minutes: 2, cost: [0.01, 0.05], confidence: 60, autonomy: "Local edits/draft", escalation: "Stay local/cheap", model: "cheap fast" },
  { id: "balanced", name: "Balanced (Recommended)", minutes: 3, cost: [0.03, 0.15], confidence: 75, autonomy: "Local edits/draft", escalation: "Escalate on failed check", model: "cheap-first + verifier" },
  { id: "thorough", name: "Thorough", minutes: 10, cost: [0.15, 0.6], confidence: 86, autonomy: "External actions ask first", escalation: "Escalate on failed check", model: "stronger + parallel sub-agents" },
  { id: "max", name: "Max Verified", minutes: 20, cost: [0.6, 2.5], confidence: 93, autonomy: "External actions ask first", escalation: "Ask before escalating", model: "frontier + audit" },
];
const PROOF = { code: "Passing tests / PR diff", browser: "Screenshot + DOM assertion", research: "Report with sources", file: "Report/Sheet", planning: "3 crisp options" };

export function buildPaths(task = "", overrides = {}) {
  const c = classifyTask(task);
  const scale = 0.7 + c.complexity * 0.15;
  return {
    classification: c,
    confidenceLabel: "Heuristic estimate — not calibrated yet",
    paths: PATHS.map((p) => ({
      ...p,
      minutes: Math.max(1, Math.round(p.minutes * scale)),
      costUsd: p.cost.map((v) => Math.round(v * scale * 100) / 100),
      confidence: Math.max(20, Math.min(97, p.confidence - (c.complexity - 2) * 3 + (c.outcome === "verifiable" ? 3 : -4))),
      proof: PROOF[c.type],
      autonomy: c.external && p.autonomy !== "Read-only" ? "External actions ask first" : p.autonomy,
      hardCap: { maxSpendUsd: Math.round(p.cost[1] * scale * 100) / 100, maxMinutes: Math.max(1, Math.round(p.minutes * scale)), onTimeout: overrides.onTimeout === "pause" ? "Pause & ask" : "Return best checkpoint" },
    })),
  };
}

export function customizePath(pathCard, o = {}) {
  const cap = { ...pathCard.hardCap };
  if (Number.isFinite(o.maxSpendUsd)) cap.maxSpendUsd = Math.max(0, Math.min(100, o.maxSpendUsd));
  if (Number.isFinite(o.maxMinutes)) cap.maxMinutes = Math.max(1, Math.min(1440, Math.round(o.maxMinutes)));
  if (o.onTimeout) cap.onTimeout = o.onTimeout === "pause" ? "Pause & ask" : "Return best checkpoint";
  return { ...pathCard, hardCap: cap, autonomy: o.autonomy || pathCard.autonomy };
}

// Hard rails: call before each model/tool slice. Returns stop decision.
export function checkRails({ startedAt, now = Date.now(), spentUsd = 0, cap }) {
  if (!cap) return { ok: true };
  if (spentUsd >= cap.maxSpendUsd) return { ok: false, reason: "spend-cap", action: cap.onTimeout };
  if (startedAt != null && now - startedAt >= cap.maxMinutes * 60000) return { ok: false, reason: "time-cap", action: cap.onTimeout };
  return { ok: true, remainingUsd: Math.max(0, cap.maxSpendUsd - spentUsd), remainingMs: startedAt != null ? Math.max(0, cap.maxMinutes * 60000 - (now - startedAt)) : null };
}

// Tool-output compression: ANSI, passing noise, duplicate lines out;
// failing assertions + file:line kept. Returns savings for the live counter.
export function compressToolOutput(raw = "", maxChars = 4000) {
  const text = String(raw);
  const seen = new Set(); const kept = [];
  for (const line of text.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    if (/^\s*(PASS|ok \d+|✓|✔)/.test(line) && !/fail/i.test(line)) continue;
    const key = line.trim();
    if (key && seen.has(key)) continue;
    seen.add(key); kept.push(line);
  }
  let out = kept.join("\n");
  if (out.length > maxChars) out = out.slice(0, maxChars) + `\n…[${out.length - maxChars} chars compressed]`;
  const est = (s) => Math.ceil(s.length / 4);
  return { text: out, rawTokens: est(text), sentTokens: est(out), savedTokens: Math.max(0, est(text) - est(out)) };
}

// Observation masking: stale raw outputs become stubs, no LLM summary cost.
export function maskStaleObservations(turns = [], keepLast = 3) {
  return turns.map((t, i) => i < turns.length - keepLast && t && t.role === "tool"
    ? { ...t, content: `[masked stale tool output · ${String(t.content || "").length} chars · sha-stub]` } : t);
}

// Loop breaker: 2 identical failures -> rollback + 5-line brief.
export function loopBreaker(history = []) {
  const fails = history.filter((h) => h && h.ok === false);
  const last = fails[fails.length - 1];
  if (!last) return { tripped: false };
  const same = fails.filter((f) => f.fingerprint === last.fingerprint);
  if (same.length < 2) return { tripped: false, count: same.length };
  return { tripped: true, count: same.length, action: "rollback-to-last-green", brief: [
    `failed: ${String(last.tool || "call").slice(0, 80)} x${same.length}`,
    `error: ${String(last.error || "").slice(0, 160)}`,
    "dead-end context wiped", "retry with changed input or escalate", "do not repeat identical call",
  ].join("\n") };
}

// Frozen prompt prefix: stable bytes first for cache hits, dynamic last.
export function frozenPrefix({ system = "", tools = [], task = "" } = {}) {
  const prefix = [system, ...tools.map((t) => `tool:${t}`)].join("\n");
  return { prefix, suffix: `\n---\n${task}`, cacheableChars: prefix.length };
}

export function buildReceipt({ predicted, actual = {}, outcome }) {
  const verdict = outcome || (actual.verified ? "Verified Pass" : actual.checkpoint ? "Best Checkpoint Returned" : actual.needsInput ? "Needs Input" : "Failed");
  return {
    outcome: verdict,
    predicted: { costUsd: predicted?.costUsd ?? null, minutes: predicted?.minutes ?? null, confidence: predicted?.confidence ?? null, confidenceLabel: "Heuristic estimate" },
    actual: { costUsd: actual.costUsd ?? null, minutes: actual.minutes ?? null, verified: !!actual.verified },
    tokensSaved: actual.tokensSaved ?? 0, rollbacks: actual.rollbacks ?? 0,
    actions: ["Fork from checkpoint", "Retry with higher path", "Start next task"],
  };
}

// Calibration log: append-only JSONL (SQLite-compatible shape), bounded.
export function appendReceipt(file, receipt) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...receipt }) + "\n");
}
export function calibrationSummary(file) {
  let rows = [];
  try { rows = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).slice(-1000).map((l) => JSON.parse(l)); } catch { return { n: 0, calibrated: false }; }
  const done = rows.filter((r) => r.outcome === "Verified Pass");
  return { n: rows.length, calibrated: rows.length >= 20, passRate: rows.length ? done.length / rows.length : null,
    cpstUsd: done.length ? rows.reduce((s, r) => s + (r.actual?.costUsd || 0), 0) / done.length : null };
}
