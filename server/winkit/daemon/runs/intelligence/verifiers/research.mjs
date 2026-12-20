// Deterministic research verifier: citations must ground in provided
// sources; optional minSources / minCitations floors. Reuses the same
// quote-in-source rule as the society's citation verifier.

const vote = (verdict, confidence, reasons = [], evidence = []) =>
  ({ verdict, confidence, reasons, evidence });

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export function researchVerifier({ id = "research", sources = {} } = {}) {
  const lookup = (sourceId) => {
    const raw = sources instanceof Map ? sources.get(sourceId) : sources[sourceId];
    return raw == null ? null : norm(typeof raw === "string" ? raw : raw.text);
  };
  return {
    id, kind: "research",
    verify(claim) {
      const citations = claim?.citations ?? [];
      const required = claim?.minCitations ?? 0;
      const minSources = claim?.minSources ?? 0;
      if (citations.length === 0 && required === 0 && minSources === 0) {
        return vote("abstain", 0, ["no research citations to check"]);
      }
      const reasons = [];
      if (citations.length < required) {
        reasons.push(`only ${citations.length} citation(s), need ${required}`);
      }
      const used = new Set();
      let grounded = 0;
      for (const c of citations) {
        const text = lookup(c.sourceId);
        if (text === null) { reasons.push(`unknown source: ${c.sourceId}`); continue; }
        used.add(c.sourceId);
        if (!c.quote || !text.includes(norm(c.quote))) {
          reasons.push(`quote not found in ${c.sourceId}`);
          continue;
        }
        grounded++;
      }
      if (used.size < minSources) {
        reasons.push(`only ${used.size} grounded source(s), need ${minSources}`);
      }
      if (claim?.claimText) {
        const corpus = [...used].map(lookup).filter(Boolean).join(" ");
        if (corpus && !corpus.includes(norm(claim.claimText))) {
          reasons.push("claim text is not grounded in cited sources");
        }
      }
      return reasons.length
        ? vote("reject", citations.length ? Math.max(0.5, 1 - grounded / citations.length) : 0.8, reasons)
        : vote("accept", 0.95, [`${grounded} citation(s) grounded`], [{ sources: [...used] }]);
    },
  };
}
