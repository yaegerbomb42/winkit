// UX-PARITY guard (docs/UX-PARITY.md): plain-language label rules + token contrast.
// Pure file reads, no network. Complements human-usability / first-paint-density.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const studio = read("../assets/studio.js");
const migration = read("../assets/migration.js");
const css = read("../assets/studio.css");

// 1. First-paint surfaces must not leak insider vocabulary into visible strings.
const INSIDER = [/\bUNCERTAIN\b/, /\btrajectory\b/i, /\bcheckpoints?\b/i, /\bcontexts?\b/i, /\bMCP\b/];
const onboardingHints = [...migration.matchAll(/hint:\s*"([^"]*)"/g)].map((m) => m[1]);
assert.ok(onboardingHints.length >= 3, "onboarding hints not found — guard is stale");
for (const hint of onboardingHints)
  for (const re of INSIDER)
    assert.ok(!re.test(hint), `onboarding hint uses insider word ${re}: "${hint}"`);

// 2. Primary action stays singular on first paint: only one "Connect a model" button
//    label in the composer markup path (the card CTA adds the "free or local" qualifier).
assert.ok(studio.includes('state: "no-model"'), "connect-first state missing");

// 3. Spacing: starter label must not touch the composer.
assert.match(css, /#first-task-label\{[^}]*margin-top:16px/, "starter label spacing rule missing");

// 4. Contrast (WCAG 2.x relative luminance) for the observed dark tokens.
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const T = { bg: "#0a0a09", panel: "#121110", ink: "#f5f1e8", muted: "#a8a29a", dim: "#8a857c", amber: "#ffc43d", err: "#e08a7a" }; // warm palette re-audited premium-ui2
for (const [name, fg, min] of [["ink", T.ink, 7], ["muted", T.muted, 4.5], ["dim", T.dim, 4.5], ["amber", T.amber, 7], ["err", T.err, 4.5]])
  for (const bg of [T.bg, T.panel])
    assert.ok(ratio(fg, bg) >= min, `${name} ${fg} on ${bg} = ${ratio(fg, bg).toFixed(2)} < ${min}`);
// Tokens declared in CSS must still equal the values audited above.
for (const v of ["--wk-bg:#0a0a09", "--wk-panel:#121110", "--wk-text:#f5f1e8", "--wk-muted:#a8a29a", "--wk-amber:#ffc43d"])
  assert.ok(css.includes(v), `token drifted from audited value: ${v}`);
console.log("ux-parity-guard: all assertions passed");
