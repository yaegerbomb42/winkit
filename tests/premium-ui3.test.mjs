/* Premium custom UI slice 3 (James 2026-12-22 priorities): the last
   cold palette (slate/blue/teal/emerald categorical fills + env-import
   slate text) deleted from studio surfaces, not overridden. Warm
   near-black, amber #ffc43d wink/CTA only, sage = verified/ok only,
   warm err. Category = hairline chip + semantic label, never a
   rainbow fill. Run: node --test tests/premium-ui3.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const index = read("landing/index.html");
const sw = read("sw.js");

// Cold = blue channel clearly above red (slate/blue/teal/emerald
// families). Warm sage ok #7fb069 and amber/err pass by construction.
function coldHexes(src) {
  const out = [];
  for (const m of src.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const h = m[1];
    const r = parseInt(h.slice(0, 2), 16), b = parseInt(h.slice(4, 6), 16);
    if (b > r + 20) out.push("#" + h.toLowerCase());
  }
  return [...new Set(out)];
}

test("no cold blue/teal/slate hex remains in studio.css or index.html", () => {
  assert.deepEqual(coldHexes(css), [], `studio.css cold: ${coldHexes(css)}`);
  assert.deepEqual(coldHexes(index), [], `index.html cold: ${coldHexes(index)}`);
});

test("categorical chips are hairline + semantic label, no saturated fills", () => {
  for (const sel of [".pp-tag.free", ".pp-tag.local", ".pp-tag.paid", ".pp-tag.on",
                     ".ext-ready", ".ext-available", ".ext-planned", ".ext-blocked"]) {
    const rule = css.match(new RegExp(sel.replace(".", "\\.") + "(?:,[^{]*)?\\{([^}]*)\\}"))?.[1] ?? "";
    assert.ok(rule, `${sel} rule present`);
    assert.ok(!/background:#(?:14532d|1e3a5f|0f766e|4a2c14|3f3f46|7f1d1d)/i.test(rule),
      `${sel} legacy saturated fill remains: ${rule}`);
  }
  assert.match(css, /\.pp-tag\{[^}]*border:1px solid/, "pp-tag hairline border");
  assert.match(css, /\.ext-badge\{[^}]*border:1px solid/, "ext-badge hairline border");
});

test("env-import + status text uses warm tokens only", () => {
  assert.ok(!/#(?:9aa6ba|c4cddc|7f89a0|a9b2c7|34d399|f87171|fcd34d|4ade80)/i.test(css),
    "legacy slate/emerald/red/yellow hex remains in studio.css");
  assert.match(css, /\.pp-env-status\.connected\{color:var\(--wk-ok/, "connected = sage ok token");
  assert.match(css, /\.pp-env-status\.failed\{color:var\(--wk-err/, "failed = warm err token");
});

test("sw cache bumped for premium-ui3", () => {
  assert.ok(sw.includes("premium-ui3"), "sw VERSION carries premium-ui3");
});
