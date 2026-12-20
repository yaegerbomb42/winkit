// Deterministic document verifier: structure, required spans, length.
// Never calls a model. Abstains when the claim carries no document body.

const vote = (verdict, confidence, reasons = [], evidence = []) =>
  ({ verdict, confidence, reasons, evidence });

const asText = (claim) => {
  if (typeof claim === "string") return claim;
  if (typeof claim?.text === "string") return claim.text;
  if (typeof claim?.document === "string") return claim.document;
  if (typeof claim?.body === "string") return claim.body;
  return null;
};

export function docVerifier({ id = "doc", minChars = 0, maxChars = Infinity,
  requiredHeadings = [], mustInclude = [], mustExclude = [] } = {}) {
  return {
    id, kind: "doc",
    verify(claim) {
      const text = asText(claim);
      if (text == null) return vote("abstain", 0, ["no document body"]);
      const reasons = [];
      if (text.length < minChars) reasons.push(`document shorter than ${minChars} chars`);
      if (text.length > maxChars) reasons.push(`document longer than ${maxChars} chars`);
      for (const h of requiredHeadings) {
        const re = new RegExp(`^#{1,6}\\s+${escapeRe(h)}\\s*$`, "im");
        if (!re.test(text) && !text.toLowerCase().includes(String(h).toLowerCase())) {
          reasons.push(`missing heading: ${h}`);
        }
      }
      for (const s of mustInclude) {
        if (!text.includes(s)) reasons.push(`missing required span: ${s}`);
      }
      for (const s of mustExclude) {
        if (text.includes(s)) reasons.push(`forbidden span present: ${s}`);
      }
      return reasons.length
        ? vote("reject", 1, reasons, [{ chars: text.length }])
        : vote("accept", 1, ["document checks passed"], [{ chars: text.length }]);
    },
  };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
