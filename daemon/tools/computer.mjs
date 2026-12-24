/**
 * Computer-use core: grounding + action verification.
 * Screenshot pixels alone are weak; Winkit grounds against the accessibility/
 * DOM element list when available (exact bbox, role, label), falls back to
 * vision candidates with explicit confidence, and verifies every action by
 * state diff — never "clicked, assume worked".
 * Pure logic; the computer broker/executor supplies elements + screenshots.
 */

/** Score elements against a target description. Returns ranked candidates. */
export function groundElement(elements, target) {
  const want = String(target?.text || "").toLowerCase().trim();
  const role = target?.role || null;
  const scored = (elements || []).map((el) => {
    const label = String(el.label || el.text || "").toLowerCase().trim();
    let score = 0;
    if (want && label === want) score += 0.6;
    else if (want && label.includes(want)) score += 0.4;
    else if (want && want.split(/\s+/).some((w) => w.length > 2 && label.includes(w))) score += 0.15;
    if (role && el.role === role) score += 0.25;
    if (el.visible !== false) score += 0.1;
    if (el.enabled !== false) score += 0.05;
    if (typeof el.confidence === "number") score *= 0.5 + 0.5 * el.confidence;
    const bbox = el.bbox || null;
    return { element: el, score: Math.round(score * 1000) / 1000,
      point: bbox ? { x: Math.round(bbox.x + bbox.width / 2), y: Math.round(bbox.y + bbox.height / 2) } : null };
  }).filter((c) => c.score > 0).sort((a, b) => b.score - a.score);
  const top = scored[0] || null;
  const ambiguous = scored.length > 1 && top && scored[1].score >= top.score - 0.05;
  return { candidates: scored.slice(0, 5), best: ambiguous ? null : top, ambiguous,
    verdict: !top ? "NOT_FOUND" : ambiguous ? "AMBIGUOUS" : top.score >= 0.6 ? "GROUNDED" : "LOW_CONFIDENCE" };
}

/** Build an action plan; refuses to act on ambiguous/low-confidence grounding. */
export function planComputerAction(grounding, action = "click", { minScore = 0.6 } = {}) {
  if (!grounding?.best || grounding.best.score < minScore)
    return { ok: false, reason: `grounding ${grounding?.verdict || "none"} below ${minScore}; re-screenshot or ask`, action: null };
  return { ok: true, action: { type: action, point: grounding.best.point, elementId: grounding.best.element.id || null, score: grounding.best.score } };
}

/**
 * Verify an action by before/after state: screenshot hash change, element
 * presence/value, or URL change. No observable change = UNCERTAIN, not pass.
 */
export function verifyComputerAction(before, after, expectation = {}) {
  const checks = [];
  if (expectation.urlIncludes) checks.push({ name: "url", ok: String(after?.url || "").includes(expectation.urlIncludes) });
  if (expectation.elementText) checks.push({ name: "element", ok: (after?.elements || []).some((e) => String(e.label || e.text || "").toLowerCase().includes(expectation.elementText.toLowerCase())) });
  if (expectation.valueEquals != null) checks.push({ name: "value", ok: after?.value === expectation.valueEquals });
  if (!checks.length && before?.screenshotHash && after?.screenshotHash)
    checks.push({ name: "screenshot-changed", ok: before.screenshotHash !== after.screenshotHash });
  if (!checks.length) return { verdict: "UNCERTAIN", checks, reason: "no expectation and no screenshot hash to diff" };
  return { verdict: checks.every((c) => c.ok) ? "VERIFIED" : "FAILED", checks };
}

export function computerTools() {
  return [
    {
      id: "computer.ground", category: "computer", status: "implemented", version: "1.0.0",
      description: "Ground a target description to an element bbox/point from accessibility/DOM/vision candidates with ambiguity detection.",
      permissions: ["computer"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 200, reliability: 0.92,
      verification: "ambiguity + confidence verdict; refuses low-confidence action",
      input: { type: "object", required: ["elements", "target"], properties: { elements: { type: "array" }, target: { type: "object" } } },
      output: { type: "object", required: ["verdict", "candidates"] },
      handler: ({ elements, target }) => groundElement(elements, target),
    },
    {
      id: "computer.verify_action", category: "computer", status: "implemented", version: "1.0.0",
      description: "Verify a computer action by before/after state diff (URL, element, value, screenshot hash); no diff means UNCERTAIN.",
      permissions: ["computer"], costCredits: 0, latencyP50Ms: 10, latencyP95Ms: 100, reliability: 0.95,
      verification: "state-diff checks listed in result",
      input: { type: "object", required: ["before", "after"], properties: { before: { type: "object" }, after: { type: "object" }, expectation: { type: "object" } } },
      output: { type: "object", required: ["verdict", "checks"] },
      handler: ({ before, after, expectation }) => verifyComputerAction(before, after, expectation || {}),
    },
  ];
}
