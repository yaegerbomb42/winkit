/**
 * Token-saving and safety primitives shared by the daemon rails and the sample.
 * No model calls, no node imports.
 */
import { compressToolOutputText } from "../tools/result-budget.mjs";

/** ~4 chars per token. Always shown as an estimate. */
export const estTokens = (chars) => Math.ceil(Math.max(0, chars) / 4);

export function compress(text) {
  const raw = String(text ?? "");
  const { text: sent } = compressToolOutputText(raw);
  return { text: sent, rawChars: raw.length, sentChars: sent.length, savedTokens: estTokens(raw.length) - estTokens(sent.length) };
}

/** Observation masking: keep the last N tool results verbatim, stub older ones. */
export function maskObservations(messages, { keepLast = 3 } = {}) {
  const toolIdx = [];
  messages.forEach((m, i) => { if (m && m.role === "tool") toolIdx.push(i); });
  const masked = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - keepLast)));
  let savedChars = 0;
  const out = messages.map((m, i) => {
    if (!masked.has(i)) return m;
    const content = String(m.content ?? "");
    const stub = `[winkit: observation masked, ${content.length} chars${m.name ? ` from ${m.name}` : ""}]`;
    if (stub.length >= content.length) return m;
    savedChars += content.length - stub.length;
    return { ...m, content: stub };
  });
  return { messages: out, savedTokens: estTokens(savedChars) };
}

const SECRET_PATTERNS = [
  /\b(?:sk|gsk|rk|pk)[-_][A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(\b(?:password|passwd|secret|api[_-]?key|token|authorization)\b\s*[:=]\s*(?:bearer\s+)?["']?)[^\s"',}]{8,}/gi,
];

/** Strip credentials before anything can reach a model or a log. */
export function redactSecrets(text) {
  let out = String(text ?? "");
  let count = 0;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, prefix) => {
      count++;
      return typeof prefix === "string" ? `${prefix}[redacted]` : "[redacted]";
    });
  }
  return { text: out, count };
}

const DENY = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)[a-z]*\s+(\/|~|\$HOME)(\s|$|\*)/i,
  /\bgit\s+clean\b[^\n|;&]*\s-[a-z]*f/i,
  /\bgit\s+push\b[^\n|;&]*(--force\b|\s-f\b)/i,
  /\bmkfs(\.\w+)?\s|\bdd\s+[^\n]*of=\/dev\//i,
  /\bdrop\s+(database|schema)\b/i,
];
const ASK = [
  /\bgit\s+push\b/i, /\bgit\s+reset\s+--hard\b/i, /\bgh\s+(pr\s+merge|release)\b/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i, /\b(vercel|netlify|flyctl|fly)\s+(deploy|--prod)|\bkubectl\s+(apply|delete)\b|\bterraform\s+(apply|destroy)\b/i,
  /\bcurl\b[^\n]*(-X\s*(POST|PUT|PATCH|DELETE)|--data\b|\s-d\s)/i,
  /\brm\s+-[a-z]*r[a-z]*\s+(?!(\.\/)?(node_modules|dist|build|coverage|\.next|tmp)\/?(\s|$))/i, /\b(drop|truncate)\s+table\b/i, /\bdelete\s+from\b/i, /\bsendmail\b|\bsend_email\b|\bpurchase\b/i,
];

/**
 * System-1 gate: deterministic, zero tokens. `deny` is never run; `ask` needs a
 * human unless the owner chose Autopilot; read-only autonomy turns any write into `deny`.
 */
export function gate(action, { autonomy = "local-edits" } = {}) {
  const tool = String(action?.tool ?? "");
  const command = typeof action?.input === "string" ? action.input : String(action?.input?.command ?? "");
  if (command && DENY.some((re) => re.test(command))) return { verdict: "deny", reason: "destructive command is never allowed" };
  if (autonomy === "read-only" && /^(write|edit|multiedit|notebookedit)$/i.test(tool)) return { verdict: "deny", reason: "run is read-only" };
  if (autonomy === "full") return { verdict: "allow", reason: "" };
  if (command && ASK.some((re) => re.test(command))) return { verdict: "ask", reason: "irreversible or leaves this machine" };
  if (/send|publish|deploy|purchase/i.test(tool)) return { verdict: "ask", reason: "external action" };
  return { verdict: "allow", reason: "" };
}

/** Stable JSON so the same call fingerprints the same regardless of key order. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function fingerprint(value) {
  let h = 0x811c9dc5;
  for (const ch of stable(value)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/**
 * Loop breaker: the same call failing the same way `limit` times trips once and
 * returns a 5-line brief for the retry. A success resets that call.
 */
export function createLoopBreaker({ limit = 2 } = {}) {
  const failures = new Map();
  return {
    record({ tool, input, ok, error = "" }) {
      const key = fingerprint([tool, input]);
      if (ok) { failures.delete(key); return { tripped: false, count: 0 }; }
      const signature = String(error).replace(/\d+/g, "#").slice(0, 200);
      const prev = failures.get(key);
      const count = prev && prev.signature === signature ? prev.count + 1 : 1;
      failures.set(key, { signature, count });
      if (count !== limit) return { tripped: false, count };
      const oneLine = (s, n) => redactSecrets(String(s)).text.replace(/\s+/g, " ").trim().slice(0, n);
      const firstError = String(error).split("\n").find((l) => l.trim()) || "no error text reported";
      const brief = [
        `Tried: ${oneLine(`${tool} ${typeof input === "string" ? input : input?.command ?? stable(input)}`, 140)}`,
        `Failed ${count}× identically: ${oneLine(firstError, 140)}`,
        "Rolled back: workspace returns to the last green checkpoint.",
        "Do not: repeat this exact call with the same input.",
        "Next: read the failing source first, then change the approach or escalate.",
      ];
      return { tripped: true, count, brief, fingerprint: key };
    },
  };
}

/** Frozen prompt prefix: identical bytes every turn, so provider caches can hit. */
export function frozenPrefix({ system = "", tools = [], rules = [] } = {}) {
  const text = [String(system).trim(), ...[...tools].map((t) => stable(t)).sort(), ...rules.map((r) => String(r).trim())].join("\n");
  return Object.freeze({ text, hash: fingerprint(text) });
}

/** Commands whose exit status is a zero-token oracle. */
const CHECK_COMMAND = /(^|[;&|]\s*)(npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|typecheck|build)\b|\b(node\s+(--[\w-]+(=\S+)?\s+)*--test|pytest|go\s+test|cargo\s+(test|check|clippy)|tsc\b|eslint\b|vitest|jest|mypy|ruff\s+check|make\s+(test|check|lint))/i;
/** A pipe, `|| …` or a trailing `; …` hides the exit status, so it proves nothing. */
const MASKED_STATUS = /\|\||(^|[^|])\|([^|]|$)|;\s*\S/;
export const isCheckCommand = (command) => {
  const text = String(command ?? "").trim();
  return CHECK_COMMAND.test(text) && (!MASKED_STATUS.test(text) || /\bpipefail\b/.test(text) && !/\|\|/.test(text));
};
