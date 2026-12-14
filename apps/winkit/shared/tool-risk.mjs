/**
 * Single source of truth for tool-risk classification and the destructive/high-stakes command
 * patterns. Imported by the browser-side compiler (src/lib/agentConfigCompiler.ts) and the host
 * daemon (public/winkit.mjs) so their regexes can never drift apart.
 */

// `dd\s+if=\S*` keeps the trailing \b satisfiable: a bare `dd\s+if=` ends in a
// non-word char, so `dd if=/dev/sda` never matched (only `dd if=word` did).
export const DESTRUCTIVE_COMMAND =
  /\b(rm\s+-[a-z]*r[a-z]*f?|rm\s+-[a-z]*f[a-z]*r|mkfs(\.\w+)?|dd\s+if=\S*|shutdown|reboot|git\s+push\s+[^\n]*(--force|-f)\b|git\s+reset\s+--hard|drop\s+(table|database)|truncate\s+table)\b|curl[^\n|]*\|\s*(ba)?sh\b/i;

// "checkout" is only high-stakes in a payment context: a bare `checkout` (or
// `git checkout`) is routine developer work, while pay/purchase/buy/place order
// already cover the payment cases.
export const HIGH_STAKES_ACTION = /\b(pay|payment|purchase|buy now|checkout\s+(?:page|cart|order|payment|now)|place order|delete account|transfer|send email|send message|publish|wire funds)\b/i;

const EXTERNAL_SIDE_EFFECT_WORDS = new Set(["send", "publish", "post", "email", "deploy"]);

/**
 * Classifies a tool call into read / write / execute / destructive_or_external.
 * @param {string} name
 * @param {Record<string, unknown>} [input]
 * @returns {"read" | "write" | "execute" | "destructive_or_external"}
 */
export function classifyToolRisk(name, input = {}) {
  const n = String(name || "");
  const cmd = input && typeof input.command === "string" ? input.command : "";
  if (DESTRUCTIVE_COMMAND.test(cmd)) return "destructive_or_external";
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/i.test(n) || /write|edit|create_file|delete/i.test(n)) return /delete|remove/i.test(n) ? "destructive_or_external" : "write";
  if (/^Bash$/i.test(n) || /shell|terminal|exec/i.test(n)) return "execute";
  // Match whole words, not substrings: `postgres_query` must not read as `post`.
  const words = n.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  if (words.some((w) => EXTERNAL_SIDE_EFFECT_WORDS.has(w))) return "destructive_or_external";
  return "read";
}
