/* Star surface honesty: count is live-or-hidden, CTA success-only. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const body = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const grab = (re) => { const m = body.match(re); assert.ok(m, String(re)); return m[0]; };
const block = (name) => {
  let i = body.indexOf("{", body.indexOf("function " + name)), d = 0, j = i;
  for (; j < body.length; j++) { d += body[j] === "{" ? 1 : body[j] === "}" ? -1 : 0; if (!d) break; }
  return body.slice(body.indexOf("function " + name), j + 1);
};
const api = new Function([
  grab(/const GITHUB_REPO_URL = [^;]+;/), grab(/const STAR_CACHE_TTL_MS = [^;]+;/),
  block("formatStarCount"), block("starCountDecision"), block("starCtaVisible"),
  "return { GITHUB_REPO_URL, STAR_CACHE_TTL_MS, formatStarCount, starCountDecision, starCtaVisible };"
].join("\n"))();

assert.equal(api.GITHUB_REPO_URL, "https://github.com/yaegerbomb42/winkit");
for (const marker of ['id="github-star"', 'id="output-star"', 'href="https://github.com/yaegerbomb42/winkit"'])
  assert.ok(page.includes(marker), marker);

const fmt = [[0,"0"],[999,"999"],[1234,"1.2k"],[12000,"12k"],[1234567,"1.2M"],[-1,null],[NaN,null],["42",null]];
for (const [input, want] of fmt) assert.equal(api.formatStarCount(input), want, `fmt ${input}`);

const T = 1_000_000_000_000, ttl = api.STAR_CACHE_TTL_MS;
assert.ok(ttl > 0 && ttl <= 86400e3);
const decisions = [
  [{ count: 42, at: T - 1e3 }, { show: 42, fetch: false }],
  [{ count: 42, at: T - ttl - 1 }, { show: null, fetch: true }],
  [null, { show: null, fetch: true }],
  [{ count: "42", at: T }, { show: null, fetch: true }],
  [{ count: 42, at: T + 999999 }, { show: null, fetch: true }]
];
for (const [cache, want] of decisions) assert.deepEqual(api.starCountDecision(cache, T), want);

const cta = [[{status:"done"},true],[{status:"done",shared:true},false],[null,false],
  ...["running","error","killed","interrupted",undefined].map((s) => [{status:s},false])];
for (const [run, want] of cta) assert.equal(api.starCtaVisible(run), want, JSON.stringify(run));
console.log("github-star ok");
