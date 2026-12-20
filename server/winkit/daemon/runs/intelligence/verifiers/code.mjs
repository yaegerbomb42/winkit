// Deterministic code verifier: static checks only. Claim source is never
// executed. Abstains when the claim carries no source.

const vote = (verdict, confidence, reasons = [], evidence = []) =>
  ({ verdict, confidence, reasons, evidence });

const FORBIDDEN = [
  { re: /\beval\s*\(/, why: "eval() is forbidden" },
  { re: /\bnew\s+Function\s*\(/, why: "Function constructor is forbidden" },
  { re: /\bchild_process\b/, why: "child_process is forbidden" },
  { re: /\bprocess\.exit\s*\(/, why: "process.exit is forbidden" },
];

const sourceOf = (claim) => {
  if (typeof claim?.code === "string") return claim.code;
  if (typeof claim?.source === "string") return claim.source;
  if (claim?.language && typeof claim?.text === "string") return claim.text;
  return null;
};

export function codeVerifier({ id = "code", requiredSymbols = [],
  forbidden = FORBIDDEN } = {}) {
  return {
    id, kind: "code",
    verify(claim) {
      const src = sourceOf(claim);
      if (src == null) return vote("abstain", 0, ["no source to check"]);
      const reasons = [];
      const balance = delimiterBalance(src);
      if (balance) reasons.push(balance);
      for (const rule of forbidden) {
        if (rule.re.test(src)) reasons.push(rule.why);
      }
      const symbols = claim?.requiredSymbols ?? requiredSymbols;
      for (const name of symbols) {
        const re = new RegExp(`\\b(?:function|class|const|let|var|export)\\s+${escapeRe(name)}\\b`);
        if (!re.test(src) && !new RegExp(`\\b${escapeRe(name)}\\s*[=:(]`).test(src)) {
          reasons.push(`missing symbol: ${name}`);
        }
      }
      if (claim?.mustMatch) {
        const re = claim.mustMatch instanceof RegExp ? claim.mustMatch : new RegExp(claim.mustMatch);
        if (!re.test(src)) reasons.push(`source does not match ${re}`);
      }
      return reasons.length
        ? vote("reject", 1, reasons, [{ chars: src.length }])
        : vote("accept", 1, ["static code checks passed"], [{ chars: src.length }]);
    },
  };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function delimiterBalance(src) {
  const stack = [];
  const open = { "(": ")", "[": "]", "{": "}" };
  const close = { ")": "(", "]": "[", "}": "{" };
  let quote = null, escape = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (escape) { escape = false; continue; }
      if (c === "\\") { escape = true; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
      continue;
    }
    if (open[c]) stack.push(c);
    else if (close[c]) {
      if (stack.pop() !== close[c]) return `unbalanced delimiter near index ${i}`;
    }
  }
  if (quote) return "unterminated string";
  if (stack.length) return `unclosed delimiter: ${stack[stack.length - 1]}`;
  return null;
}
