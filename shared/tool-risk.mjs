/**
 * Single source of truth for tool-risk classification and the destructive/high-stakes command
 * patterns. Imported by the browser-side compiler (src/lib/agentConfigCompiler.ts) and the host
 * daemon (public/winkit.mjs) so their regexes can never drift apart.
 */

// `dd\s+if=\S*` keeps the trailing \b satisfiable: a bare `dd\s+if=` ends in a
// non-word char, so `dd if=/dev/sda` never matched (only `dd if=word` did).
export const DESTRUCTIVE_COMMAND =
  /\b(rm\s+-[a-z]*r[a-z]*f?|rm\s+-[a-z]*f[a-z]*r|rm\s+--[^\n|;&]*recursive|mkfs(\.\w+)?|dd\s+if=\S*|shutdown|reboot|git\s+push\s+[^\n]*(--force|-f)\b|git\s+reset\s+--hard|git\s+clean\b[^\n|;&]*\s-[a-z]*f|find\s+[^\n|;&]*\s-delete|shred|wipefs|drop\s+(table|database)|truncate\s+table)\b|curl[^\n|]*\|\s*(ba)?sh\b/i;

// "checkout" is only high-stakes in a payment context: a bare `checkout` (or
// `git checkout`) is routine developer work, while pay/purchase/buy/place order
// already cover the payment cases.
export const HIGH_STAKES_ACTION = /\b(pay|payment|purchase|buy now|checkout\s+(?:page|cart|order|payment|now)|place order|delete account|transfer|send email|send message|publish|wire funds)\b/i;

const EXTERNAL_SIDE_EFFECT_WORDS = new Set([
  "send", "publish", "post", "email", "deploy", "merge", "pay", "payment",
  "purchase", "charge", "transfer", "wire", "refund", "submit", "upload",
  "invite", "share", "revoke", "remove", "trash", "wipe",
]);

/**
 * Classifies a tool call into read / write / execute / destructive_or_external.
 * @param {string} name
 * @param {Record<string, unknown>} [input]
 * @returns {"read" | "write" | "execute" | "destructive_or_external"}
 */
/* Action-multiplexed tools (comms.message {action:"send"}, calendar
 * {action:"create"}, terminal {action:"restore"}) carry their risk in
 * input.action, not the tool name: name-only classification read
 * comms.message send as "read", so the registry approval gate never fired
 * and the only remaining check was a model-supplied approval boolean.
 * Unknown actions fail closed to the approval gate. input.approval is
 * model-controlled and must never lower risk. */
const ACTION_RISK = new Map([
  ...["send", "publish", "post", "deploy", "schedule", "share", "invite", "transfer", "pay",
      "delete", "remove", "trash", "restore", "reset", "wipe", "revoke", "kill",
      "merge", "submit", "upload", "charge", "refund"]
    .map((a) => [a, "destructive_or_external"]),
  ...["create", "update", "upsert", "edit", "write", "draft", "add", "generate", "checkpoint", "resume", "tick", "deadline"]
    .map((a) => [a, "write"]),
  ...["search", "read", "list", "get", "fetch", "thread", "free", "convert", "alerts", "job_log", "job_wait"]
    .map((a) => [a, "read"]),
  ...["run", "install", "job_start"].map((a) => [a, "execute"]),
]);

export function classifyToolRisk(name, input = {}) {
  const n = String(name || "");
  const cmd = input && typeof input.command === "string" ? input.command : "";
  if (DESTRUCTIVE_COMMAND.test(cmd)) return "destructive_or_external";
  const action = input && typeof input.action === "string" ? input.action.trim().toLowerCase() : "";
  if (action) return ACTION_RISK.get(action) ?? "destructive_or_external";
  // Form submit / file upload are external side effects whatever the tool
  // is named; merely filling a form mutates page state (write).
  if (input && input.submit === true) return "destructive_or_external";
  const nameWords = n.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  if (nameWords.includes("upload") || nameWords.includes("submit")) return "destructive_or_external";
  if (nameWords.includes("fill") && nameWords.includes("form")) return "write";
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/i.test(n) || /write|edit|create_file|delete/i.test(n)) return /delete|remove/i.test(n) ? "destructive_or_external" : "write";
  if (/^Bash$/i.test(n) || /shell|terminal|exec/i.test(n)) return "execute";
  // Match whole words, not substrings: `postgres_query` must not read as `post`.
  const words = n.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  // Read-only connector verbs are reads even on side-effect nouns: email_read,
  // email_search and email_draft (a draft is explicitly NOT sent) must not be
  // approval-gated as external actions. A strong verb (send/delete/publish/…)
  // anywhere in the name still wins over the safe verb.
  const SAFE_VERBS = new Set(["draft", "read", "search", "list", "get", "fetch"]);
  const STRONG_VERBS = new Set(["send", "publish", "post", "deploy", "delete", "remove", "trash", "merge", "pay", "payment", "charge", "transfer", "submit", "upload", "invite", "revoke", "wipe"]);
  if (words.some((w) => SAFE_VERBS.has(w)) && !words.some((w) => STRONG_VERBS.has(w))) return "read";
  if (words.some((w) => EXTERNAL_SIDE_EFFECT_WORDS.has(w))) return "destructive_or_external";
  return "read";
}
