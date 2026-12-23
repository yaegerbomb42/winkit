/* Admin UI stored-XSS guard (queued 00:31 hunt item, personal-first):
   assets/admin.js interpolated provider fields (id, label, note,
   fingerprint, configuredModel/defaultModel, configuredBaseUrl/baseUrl)
   unescaped into innerHTML text and attribute values. Model/baseUrl are
   admin-entered and persisted in the vault profile; label/note come from
   catalog data. A value like `"><img src=x onerror=...>` broke out of
   the value attribute and executed in the admin origin on every load.
   Fix: one esc() helper (& < > " ') applied to every interpolation in
   loadProviders. Run: node --test tests/admin-xss.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const src = readFileSync(new URL("assets/admin.js", root), "utf8");
const sw = readFileSync(new URL("sw.js", root), "utf8");

test("esc() helper escapes text and attribute metacharacters", () => {
  const m = src.match(/function esc\(v\) \{[\s\S]*?\n\}/);
  assert.ok(m, "esc() helper present");
  const esc = new Function(`${m[0]}; return esc;`)();
  assert.equal(esc(`"><img src=x onerror="pwn()">`), "&quot;&gt;&lt;img src=x onerror=&quot;pwn()&quot;&gt;");
  assert.equal(esc("a & b 'c'"), "a &amp; b &#39;c&#39;");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc("pool"), "pool");
});

test("loadProviders interpolates no raw provider field into innerHTML", () => {
  const full = src.slice(src.indexOf("async function loadProviders"), src.indexOf("async function refreshRuns"));
  assert.ok(full.includes("innerHTML"), "loadProviders still renders via innerHTML templates");
  // Only the render templates (opts + provider-list), not the
  // querySelector wiring below them.
  const body = full.slice(full.indexOf("const opts"), full.indexOf("for (const btn"));
  // Every ${...} in the render templates must be esc(...), a boolean
  // ternary of literals, or the fixed requiresAccountId block.
  for (const [, expr] of body.matchAll(/\$\{([^}]*)\}/g)) {
    const e = expr.trim();
    assert.ok(
      e.startsWith("esc(") || e.includes("?") || e === '" disabled"',
      `unescaped interpolation in admin render: \${${e}}`,
    );
    if (e.includes("?") && !e.startsWith("esc(")) {
      assert.ok(!/p\.(id|label|note|fingerprint|configuredModel|defaultModel|configuredBaseUrl|baseUrl)/.test(e.replace(/esc\([^)]*\)/g, "")),
        `provider field outside esc() in ternary: \${${e}}`);
    }
  }
  for (const field of ["p.id", "p.label", "p.note", "p.fingerprint", "p.configuredModel", "p.defaultModel", "p.configuredBaseUrl", "p.baseUrl"]) {
    assert.ok(!new RegExp(`\\$\\{${field.replace(".", "\\.")}[}]`).test(body), `raw \${${field}} still present`);
  }
});

test("sw cache bumped for admin-xss", () => {
  assert.ok(sw.includes("admin-xss"), "sw VERSION carries admin-xss");
});
