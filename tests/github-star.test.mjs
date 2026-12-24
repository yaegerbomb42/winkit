/* Star surface honesty: count is live-or-hidden, CTA verified-only + once. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const body = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const grab = (re) => { const m = body.match(re); assert.ok(m, String(re)); return m[0]; };
const block = (name) => {
  let i = body.indexOf("{", body.indexOf("function " + name)), d = 0, j = i;
  for (; j < body.length; j++) { d += body[j] === "{" ? 1 : body[j] === "}" ? -1 : 0; if (!d) break; }
  return body.slice(body.indexOf("function " + name), j + 1);
};
const api = new Function([
  grab(/const GITHUB_REPO_URL = [^;]+;/), grab(/const STAR_CACHE_TTL_MS = [^;]+;/),
  grab(/const STAR_CTA_KEY = [^;]+;/),
  block("formatStarCount"), block("starCountDecision"), block("starCtaVisible"),
  "return { GITHUB_REPO_URL, STAR_CACHE_TTL_MS, STAR_CTA_KEY, formatStarCount, starCountDecision, starCtaVisible };"
].join("\n"))();

assert.equal(api.GITHUB_REPO_URL, "https://github.com/yaegerbomb42/winkit");
for (const marker of ['id="github-star"', 'id="output-star"', 'href="https://github.com/yaegerbomb42/winkit"'])
  assert.ok(page.includes(marker), marker);

/* Footer placement, hand-built SVG, no third-party button script/tracker. */
const footer = page.slice(page.indexOf("<footer>"), page.indexOf("</footer>"));
assert.ok(footer.includes('id="github-star"'), "star link lives in footer");
assert.ok(footer.includes("<svg"), "hand-built inline SVG star");
assert.ok(!/buttons\.github\.io|ghbtns|github-button/i.test(page), "no third-party star script");
assert.ok(!/<script[^>]+src="https?:/i.test(page), "no external script src");
/* Count source + no hardcoded number baked into the star link. */
assert.ok(body.includes("https://api.github.com/repos/yaegerbomb42/winkit"), "api source");
assert.ok(body.includes("stargazers_count"), "stargazers_count");
const starLink = footer.match(/<a[^>]*id="github-star"[\s\S]*?<\/a>/)[0];
assert.ok(!/>\s*[\d][\d.,kM]*\s*</.test(starLink.replace(/<svg[\s\S]*?<\/svg>/, "")), "no hardcoded count");
assert.ok(starLink.includes('id="github-star-count" hidden'), "count starts hidden");
/* Deferred, failure-silent init; 44px target + focus-visible. */
assert.ok(/requestIdleCallback|setTimeout\(initGithubStar/.test(body), "deferred init");
assert.ok(/\.github-star\{[^}]*min-height:44px/.test(page), "44px touch target");
assert.ok(page.includes(":focus-visible"), "focus-visible style");

const fmt = [[0,"0"],[999,"999"],[1234,"1.2k"],[12000,"12k"],[1234567,"1.2M"],[-1,null],[NaN,null],["42",null]];
for (const [input, want] of fmt) assert.equal(api.formatStarCount(input), want, `fmt ${input}`);

const T = 1_000_000_000_000, ttl = api.STAR_CACHE_TTL_MS;
assert.equal(ttl, 6 * 3600 * 1000, "6h TTL");
const decisions = [
  [{ count: 42, at: T - 1e3 }, { show: 42, fetch: false }],
  [{ count: 42, at: T - ttl - 1 }, { show: null, fetch: true }],
  [null, { show: null, fetch: true }],
  [{ count: "42", at: T }, { show: null, fetch: true }],
  [{ count: 42, at: T + 999999 }, { show: null, fetch: true }]
];
for (const [cache, want] of decisions) assert.deepEqual(api.starCountDecision(cache, T), want);

/* CTA: verified runs only, once per browser, dismissible. */
assert.ok(api.STAR_CTA_KEY.includes("githubStarCta"), "once-only flag key");
assert.ok(page.includes('id="output-star-dismiss"'), "dismiss control");
const done = { status: "done", verification: "verified" };
const cta = [
  [done, false, true], [done, true, false],
  [{ status: "done", verification: "unverified" }, false, false],
  [{ status: "done" }, false, false],
  [{ status: "done", verification: "verified", shared: true }, false, false],
  [null, false, false],
  ...["running", "error", "killed", "interrupted", undefined]
    .map((s) => [{ status: s, verification: "verified" }, false, false])
];
for (const [run, seen, want] of cta)
  assert.equal(api.starCtaVisible(run, seen), want, JSON.stringify(run) + " seen=" + seen);
console.log("github-star ok");
