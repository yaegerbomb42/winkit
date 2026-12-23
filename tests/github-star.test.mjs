/* GitHub star integration: live count only, cached 6h, stale/error
   hides the count (plain link remains), never a fake number.
   Post-success CTA appears only for done runs. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
new Script(scripts[0], { filename: "index.html:inline" });
const js = scripts[0];

function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const consts = ["GITHUB_REPO_URL", "STAR_CACHE_TTL_MS"].map((n) => {
  const m = js.match(new RegExp("const " + n + " = [^;]+;"));
  assert.ok(m, n + " exists");
  return m[0];
}).join("\n");
const fns = eval(`(() => {
  ${consts}
  ${["formatStarCount", "starCountDecision", "starCtaVisible"].map(extract).join("\n")};
  return { GITHUB_REPO_URL, STAR_CACHE_TTL_MS, formatStarCount, starCountDecision, starCtaVisible };
})()`);

assert.equal(fns.GITHUB_REPO_URL, "https://github.com/yaegerbomb42/winkit");
assert.ok(html.includes('id="github-star"'), "header star link");
assert.ok(html.includes('href="https://github.com/yaegerbomb42/winkit"'), "link target");
assert.ok(html.includes('id="output-star"'), "post-success CTA element");

assert.equal(fns.formatStarCount(0), "0");
assert.equal(fns.formatStarCount(999), "999");
assert.equal(fns.formatStarCount(1234), "1.2k");
assert.equal(fns.formatStarCount(12000), "12k");
assert.equal(fns.formatStarCount(1234567), "1.2M");
assert.equal(fns.formatStarCount(-1), null);
assert.equal(fns.formatStarCount(NaN), null);
assert.equal(fns.formatStarCount("42"), null);

const now = 1_000_000_000_000, ttl = fns.STAR_CACHE_TTL_MS;
assert.ok(ttl > 0 && ttl <= 24 * 3600e3, "bounded TTL");
assert.deepEqual(fns.starCountDecision({ count: 42, at: now - 1000 }, now), { show: 42, fetch: false }, "fresh cache shows, no fetch");
assert.deepEqual(fns.starCountDecision({ count: 42, at: now - ttl - 1 }, now), { show: null, fetch: true }, "stale cache hides count, refetch");
assert.deepEqual(fns.starCountDecision(null, now), { show: null, fetch: true }, "no cache hides, fetch");
assert.deepEqual(fns.starCountDecision({ count: "42", at: now }, now), { show: null, fetch: true }, "corrupt cache hides");
assert.deepEqual(fns.starCountDecision({ count: 42, at: now + 999999 }, now), { show: null, fetch: true }, "future cache hides");

assert.equal(fns.starCtaVisible({ status: "done" }), true);
assert.equal(fns.starCtaVisible({ status: "done", shared: true }), false, "shared replay no CTA");
for (const s of ["running", "error", "killed", "interrupted", undefined]) {
  assert.equal(fns.starCtaVisible({ status: s }), false, "no CTA on " + s);
}
assert.equal(fns.starCtaVisible(null), false);
console.log("github-star ok");
