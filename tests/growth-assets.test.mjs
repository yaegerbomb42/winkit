/* Growth-asset guards: social card twins stay in sync and referenced.
   Run: node tests/growth-assets.test.mjs */
import { readFileSync, statSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

/* PNG twin: real PNG, exactly 1200x630 (og:image / GitHub social preview),
   small enough to serve from Pages without hurting first paint. */
const png = readFileSync(new URL("assets/og-card.png", root));
assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
assert.equal(png.readUInt32BE(16), 1200, "og-card.png width");
assert.equal(png.readUInt32BE(20), 630, "og-card.png height");
assert.ok(statSync(new URL("assets/og-card.png", root)).size < 200_000, "og-card.png < 200KB");

/* SVG source: same canvas, same measured copy as the PNG generator. */
const svg = read("assets/og-card.svg");
const gen = read("assets/make-og-card.py");
assert.match(svg, /viewBox="0 0 1200 630"/);
for (const copy of ["Give it a deadline,", "not a dial.", "10m to 24h",
                    "No account", "Keys stay in your browser", "winkit.live"]) {
  assert.ok(svg.includes(copy), `svg copy: ${copy}`);
  assert.ok(gen.includes(copy), `generator copy: ${copy}`);
}
/* Honest-claims guard: no unmeasured superlatives on the card. */
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /#1\b/, /unlimited/i]) {
  assert.ok(!banned.test(svg), `card must not claim ${banned}`);
}

/* README shows the card (GitHub landing) and launch doc names the asset
   plus the two owner/CEO-1 wiring steps that cannot happen in this PR. */
assert.ok(read("README.md").includes("assets/og-card.png"), "README banner references og-card.png");
const launch = read("docs/launch.md");
assert.ok(launch.includes("assets/og-card.png"), "launch doc references og-card.png");
assert.ok(launch.includes("og:image"), "launch doc carries the og:image wiring snippet");


/* Live wiring: index.html must actually reference the card (absolute URL,
   summary_large_image), and the site deploy must publish assets/ — a missing
   SITE_PATHS entry is a 404 on winkit.live even though the file is in repo. */
const index = read("index.html");
const landing = read("landing/index.html"); // S1: studio/landing preserved here
for (const meta of [
  'property="og:image" content="https://winkit.live/assets/og-card.png"',
  'property="og:image:width" content="1200"',
  'property="og:image:height" content="630"',
  'name="twitter:card" content="summary_large_image"',
  'name="twitter:image" content="https://winkit.live/assets/og-card.png"',
]) assert.ok(index.includes(meta), `index.html meta: ${meta}`);
const vps = read("ops/scripts/vps.mjs");
assert.match(vps, /SITE_PATHS = \[[\s\S]*?"assets"/, "deploy-site SITE_PATHS includes assets/");

/* Stranger-path guards: OG card wired into index.html; dead mirror and
   card-gated trial never presented as free/live. */
assert.ok(index.includes('property="og:image" content="https://winkit.live/assets/og-card.png"'), "og:image wired");
assert.ok(index.includes('name="twitter:card" content="summary_large_image"'), "twitter large card");
assert.ok(index.includes('name="twitter:image"'), "twitter:image wired");
const readme = read("README.md");
assert.ok(!readme.includes("yaegerbomb42.github.io"), "README must not link dead mirror");
assert.ok(!/Cerebras \(paste key/.test(readme), "Cerebras trial not in free connect list");

/* Root /og.png alias: external tools probe it; must byte-match card. */
assert.ok(readFileSync(new URL("og.png", root)).equals(png), "og.png matches assets/og-card.png");
assert.match(vps, /SITE_PATHS = \[[\s\S]*?"og\.png"/, "deploy-site publishes og.png");
console.log("growth-assets: ok");

/* Dead-domain guard: yaegerbomb42.github.io 404s since the repo rename
   (verified 2026-12-19); no growth surface may advertise it. Historical
   docs/archives and the AGENTS.md do-not-link warning are out of scope — only what strangers/shares see. */
for (const f of ["README.md", "assets/og-card.svg",
                 "apps/winkit/src/lib/machines.ts",
                 "server/winkit/src/lib/machines.ts",
                 "server/winkit/scripts/install.sh",
                 "server/winkit/scripts/install.ps1",
                 "server/winkit/scripts/helper.mjs",
                 "assets/make-og-card.py", "docs/launch.md", "llms.txt",
                 "index.html", "robots.txt", "sitemap.xml"]) {
  assert.ok(!read(f).includes("yaegerbomb42.github.io"),
            `${f} must not advertise the dead github.io domain`);
}

/* llms.txt: AI-crawler summary exists, carries the honest-labels facts,
   and is in the deploy SITE_PATHS (a missing entry is a live 404). */
const llms = read("llms.txt");
for (const fact of ["https://winkit.live/", "No account",
                    "keys stay in the user's browser", "UNCERTAIN",
                    "synthetic/simulation", "github.com/yaegerbomb42/winkit"]) {
  assert.ok(llms.includes(fact), `llms.txt fact: ${fact}`);
}
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /unlimited/i]) {
  assert.ok(!banned.test(llms), `llms.txt must not claim ${banned}`);
}
assert.match(vps, /SITE_PATHS = \[[\s\S]*?"llms\.txt"/,
             "deploy-site SITE_PATHS includes llms.txt");
console.log("growth-assets: domain+llms ok");

/* Discoverability completeness: every public page linked from the footer /
   llms.txt is in the sitemap (2 of 6 were listed), the landing page carries
   parseable JSON-LD with no invented ratings, and legal/status pages carry
   description + canonical so search snippets are not scraped body text. */
import { existsSync } from "node:fs";
const PUBLIC_PAGES = [
  ["https://winkit.live/", "index.html"],
  ["https://winkit.live/legal/privacy.html", "legal/privacy.html"],
  ["https://winkit.live/legal/terms.html", "legal/terms.html"],
  ["https://winkit.live/legal/aup.html", "legal/aup.html"],
  ["https://winkit.live/status.html", "status.html"],
];
const sitemap = read("sitemap.xml");
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
/* sitemap.xml is now an index of generated chunks (programmatic SEO);
   public pages are seeded into chunk 0 by the generator. */
assert.ok(sitemap.includes("<sitemapindex"), "sitemap.xml is a sitemap index");
assert.ok(locs.length >= 1 && locs.every((u) => /^https:\/\/winkit\.live\/sitemaps\/sitemap-\d+\.xml$/.test(u)),
          "sitemap index lists only generated chunks");
const seoGen = read("ops/scripts/seo-generate.mjs");
for (const [u] of PUBLIC_PAGES)
  assert.ok(seoGen.includes(JSON.stringify(u.replace("https://winkit.live", "") || "/")),
            `generator seeds public page into sitemap: ${u}`);
for (const [, file] of PUBLIC_PAGES)
  assert.ok(existsSync(new URL(file, root)), `sitemap target exists: ${file}`);
for (const p of ["sitemap.xml", "robots.txt", "legal", "status.html", "seo", "sitemaps"])
  assert.match(vps, new RegExp(`SITE_PATHS = \\[[\\s\\S]*?"${p.replace(".", "\\.")}"`),
               `deploy-site SITE_PATHS includes ${p}`);

const ld = index.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
assert.ok(ld, "index.html carries JSON-LD");
const graph = JSON.parse(ld[1])["@graph"];
const app = graph.find((n) => n["@type"] === "SoftwareApplication");
assert.ok(app, "JSON-LD SoftwareApplication node");
assert.equal(app.url, "https://winkit.live/");
assert.equal(app.isAccessibleForFree, true, "core is free (terms.html)");
assert.ok(!("aggregateRating" in app) && !("review" in app),
          "no invented ratings/reviews in structured data");
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /unlimited/i])
  assert.ok(!banned.test(app.description), `JSON-LD must not claim ${banned}`);
assert.ok(graph.some((n) => n["@type"] === "WebSite"), "JSON-LD WebSite node");

for (const [url, file] of PUBLIC_PAGES.slice(1)) {
  const html = read(file);
  assert.match(html, /<meta name=["']?description["']? content=["'][^"']{20,}["']/,
               `${file} meta description`);
  assert.ok(html.includes(`rel="canonical" href="${url}"`) ||
            html.includes(`rel='canonical' href='${url}'`),
            `${file} canonical ${url}`);
}
assert.ok(llms.includes("https://winkit.live/status.html"),
          "llms.txt links status page");
console.log("growth-assets: discoverability ok");

/* Demo script: record-ready, gated on the P0 launch gate, grounded in real
   UI labels, and free of unmeasured claims. */
const demo = read("docs/demo-script.md");
assert.match(demo, /NO-GO/, "demo script carries the P0 launch gate");
for (const label of ["Connect a free model", "Start", "Dashboard", "UNCERTAIN"])
  assert.ok(landing.includes(label) && demo.includes(label),
            `demo script label grounded in index.html: ${label}`);
assert.match(demo, /never (show|paste)[^\n]*key/i, "key-redaction safety beat");
assert.match(demo, /10m/, "demo uses a real duration option");
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /unlimited/i,
                      /guarantee/i])
  assert.ok(!banned.test(demo), `demo script must not claim ${banned}`);
assert.ok(read("docs/launch.md").includes("demo-script.md"),
          "launch doc links the demo script");
console.log("growth-assets: demo script ok");

/* FAQ: visible answers and FAQPage JSON-LD must stay in sync (structured
   data that says more than the page is a search-policy and honesty bug),
   carry the honest free/hosted labels, and make no unmeasured claims. */
const faqSection = landing.match(/<section class="faq" id="faq"[\s\S]*?<\/section>/);
assert.ok(faqSection, "index.html carries a visible FAQ section");
const visibleFaq = [...faqSection[0].matchAll(
  /<details><summary>([^<]+)<\/summary><p>([^<]+)<\/p><\/details>/g)]
  .map((m) => ({ q: m[1].trim(), a: m[2].trim() }));
assert.ok(visibleFaq.length >= 5, `FAQ has >=5 questions (got ${visibleFaq.length})`);
const landingLd = JSON.parse(landing.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const faqNode = landingLd["@graph"].find((n) => n["@type"] === "FAQPage");
assert.ok(faqNode, "JSON-LD FAQPage node");
assert.deepEqual(
  faqNode.mainEntity.map((e) => ({ q: e.name, a: e.acceptedAnswer.text })),
  visibleFaq, "FAQPage JSON-LD exactly matches visible FAQ");
const faqText = visibleFaq.map((e) => `${e.q} ${e.a}`).join("\n");
for (const fact of [/no account/i, /key stays in (this|your) browser/i,
                    /Mistral/, /Cerebras is a trial/i, /UNCERTAIN/,
                    /not yet available/i, /10 minutes to 24 hours/i])
  assert.match(faqText, fact, `FAQ states: ${fact}`);
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i,
                      /unlimited/i, /guarantee/i])
  assert.ok(!banned.test(faqText), `FAQ must not claim ${banned}`);
assert.ok(llms.includes("https://winkit.live/#faq"), "llms.txt links FAQ");
console.log("growth-assets: faq ok");

/* Community health: GitHub only surfaces SECURITY.md / CONTRIBUTING.md from
   the repo root, docs/, or .github/ — the daemon policy nested at
   server/winkit/SECURITY.md is invisible to the Security tab and community
   profile. Root files must exist, agree with security.txt + issue templates
   on the private-reporting URL, and keep the honest no-SLA / pre-1.0 labels. */
const advisory = "https://github.com/yaegerbomb42/winkit/security/advisories/new";
const secRoot = read("SECURITY.md");
const contrib = read("CONTRIBUTING.md");
for (const [name, text] of [["SECURITY.md", secRoot], ["CONTRIBUTING.md", contrib]]) {
  assert.ok(!text.includes("yaegerbomb42.github.io"),
            `${name} must not advertise the dead github.io domain`);
  for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /unlimited/i])
    assert.ok(!banned.test(text), `${name} must not claim ${banned}`);
}
assert.ok(secRoot.includes(advisory), "root SECURITY.md carries private advisory URL");
assert.match(secRoot, /do not open a public issue/i, "SECURITY.md routes vulns private");
assert.match(secRoot, /no guaranteed response-time SLA/i, "SECURITY.md keeps no-SLA honesty");
assert.match(secRoot, /pre-1\.0/, "SECURITY.md keeps pre-1.0 supported-version label");
assert.ok(secRoot.includes("server/winkit/SECURITY.md"),
          "root SECURITY.md links the detailed daemon policy");
assert.ok(read(".well-known/security.txt").includes(
            "Policy: https://github.com/yaegerbomb42/winkit/blob/main/SECURITY.md"),
          "security.txt Policy points at root SECURITY.md");
assert.ok(read(".github/ISSUE_TEMPLATE/config.yml").includes("SECURITY.md"),
          "issue config references SECURITY.md");
for (const fact of [/pull request/i, /never push (to )?main/i, /npm test/,
                    /no secrets/i, /measured/i, /UNCERTAIN/])
  assert.match(contrib, fact, `CONTRIBUTING.md states: ${fact}`);
assert.ok(contrib.includes(advisory),
          "CONTRIBUTING.md routes security reports private, not public issues");
console.log("growth-assets: community health ok");

/* Old UI restored: apps/winkit/index.html is the real Next export (VM
   screen workspace), not a redirect stub. It stays out of the sitemap
   (root is canonical) but must reference its export assets. */
const stub = read("apps/winkit/index.html");
assert.ok(!stub.includes('http-equiv="refresh"'), "apps/winkit is not a redirect stub");
assert.match(stub, /\/apps\/winkit\/_next\//, "old UI export assets referenced");
assert.ok(!locs.includes("https://winkit.live/apps/winkit/"),
          "sitemap lists root canonical, not the app shell");
console.log("growth-assets: old UI restored ok");

/* Doctor coverage: ops doctor siteChecks probed only root + apps/*, so it
   stayed green while live llms.txt 404'd and the live sitemap was a stale
   228B copy vs 434B in repo (measured 2026-12-20). Every public growth
   surface must be a strict-200 doctor target, and the fallback site base
   must not be the dead github.io domain. */
const probeBlock = vps.match(/SITE_PUBLIC_PATHS = \[([\s\S]*?)\];/);
assert.ok(probeBlock, "vps.mjs declares SITE_PUBLIC_PATHS doctor targets");
for (const p of ["llms.txt", "robots.txt", "sitemap.xml", "status.html",
                 "legal/privacy.html", "legal/terms.html", "legal/aup.html",
                 "assets/og-card.png", "manifest.webmanifest",
                 ".well-known/security.txt"]) {
  assert.ok(probeBlock[1].includes(`"${p}"`),
            `doctor siteChecks must probe ${p}`);
}
assert.match(vps, /SITE_PUBLIC_PATHS\.map/,
             "siteChecks actually probes SITE_PUBLIC_PATHS");
assert.ok(!vps.includes('"https://yaegerbomb42.github.io"'),
          "doctor fallback base must not be the dead github.io domain");
console.log("growth-assets: doctor coverage ok");

/* Privacy/README disclosure must match behavior: landing.html sends anonymous
   funnel counts (event type + random anon id + UTM slugs) to Winkit's own
   daemon, and the waitlist POSTs email+tier+UTM+consent to the server
   (James approved capture 2026-12-22). Email must never enter funnel
   payloads. Form, privacy, and endpoint field lists must agree. */
assert.ok(landing.includes("/winkit/metrics/public/events"),
          "landing still emits anonymous funnel counts (disclosure anchor)");
const privacy = read("legal/privacy.html");
assert.ok(!/analytics are local-only/i.test(privacy),
          "privacy must not claim analytics are local-only");
assert.match(privacy, /waitlist sends your email to Winkit's server/i,
          "privacy discloses server-side waitlist email storage");
assert.match(landing, /\/winkit\/waitlist/, "waitlist form posts to server endpoint");
assert.match(landing, /waitlist-consent/, "waitlist consent checkbox present");
assert.ok(!/waitlist[^<]{0,80}stored only in this browser/i.test(landing), "index must not claim browser-only waitlist");
assert.ok(!/trackEvent\("waitlist_join", \{[^}]*email/.test(landing),
          "funnel waitlist_join payload must not carry email");
for (const fact of [/anonymous funnel/i, /random anonymous id/i, /UTM/i,
                    /no third-party tracker/i, /deletion token/i,
                    /launch decision plus 90 days/i, /no task text, keys, or email/i])
  assert.match(privacy, fact, `privacy discloses: ${fact}`);
assert.ok(!/analytics stay in this browser/i.test(readme),
          "README must not claim analytics stay in this browser");
assert.ok(!/no paid tier/i.test(readme),
          "README must not claim no paid tier (hosted is waitlist-only)");
assert.match(readme, /anonymous funnel/i, "README discloses anonymous funnel counts");
assert.match(readme, /waitlist-only/i, "README labels hosted tier waitlist-only");
assert.ok(!landing.includes("Winkit local-only analytics"),
          "analytics export note must not claim local-only");
console.log("growth-assets: privacy disclosure ok");

/* Default-off qualifier must travel with every funnel mention a stranger
   reads (footer, analytics export note), not only privacy/README: counts
   are dropped unless the operator enabled public metrics. And key-storage
   copy must name the optional encrypted browser vault shipped in #460,
   not imply plaintext local storage is the only option. */
assert.match(landing, /anonymous funnel counts only if you opt in \(default off; even then dropped unless the operator enabled public metrics\)/,
             "footer funnel copy carries default-off qualifier");
assert.match(landing, /anonymous funnel counts are sent to Winkit's own daemon only if you opt in \(default off; even then dropped unless the operator enabled public metrics\)/,
             "analytics export note carries default-off qualifier");
assert.match(landing, /optional encrypted vault/i, "FAQ/connect copy names optional encrypted vault");
assert.match(privacy, /optional encrypted vault/i, "privacy names optional encrypted vault");
console.log("growth-assets: default-off + vault copy ok");

/* Funnel consent gate (growth 2026-12-22): anonymous counts must not leave
   the browser until the user opts in client-side. Send-then-drop on the
   daemon is defense in depth, not consent. Root + both metricsClient
   mirrors share one consent key; privacy/README/footer/export copy must
   say "only if you opt in", never imply unconditional send. */
assert.match(landing, /winkit\.metrics\.consent\.v1/, "root consent key present");
assert.match(landing, /function metricsConsentOn\(\)/, "root consent check present");
const emitBlock = landing.match(/function emitPublicMetric\(entry\) \{[\s\S]*?\n\}/);
assert.ok(emitBlock, "emitPublicMetric found");
assert.ok(emitBlock[0].indexOf("metricsConsentOn()") > -1 &&
          emitBlock[0].indexOf("metricsConsentOn()") < emitBlock[0].indexOf("fetch("),
          "consent check gates the funnel fetch");
assert.match(landing, /id="metrics-consent"/, "analytics consent toggle present");
for (const f of ["apps/winkit/src/lib/metricsClient.ts", "server/winkit/src/lib/metricsClient.ts"]) {
  const src = read(f);
  assert.match(src, /winkit\.metrics\.consent\.v1/, `${f} shares consent key`);
  assert.match(src, /export function metricsConsentOn/, `${f} exports consent check`);
  for (const fn of ["emitMetric", "emitPublicMetric"]) {
    const m = src.match(new RegExp("export function " + fn + "\\([\\s\\S]*?\\n\\}"));
    if (m) assert.ok(m[0].indexOf("metricsConsentOn()") > -1 &&
                     m[0].indexOf("metricsConsentOn()") < m[0].indexOf("fetch("),
                     `${f} ${fn} consent-gated before fetch`);
  }
}
assert.match(privacy, /only if you opt in/i, "privacy: funnel sent only on opt-in");
assert.match(readme, /only if you opt in/i, "README: funnel sent only on opt-in");
assert.match(landing, /anonymous funnel counts only if you opt in/i, "footer: opt-in qualifier");
assert.match(landing, /second_task_qualified: "second_task_qualified"/,
  "qualified ST7 event forwarded through the consent-gated public funnel, not dropped client-side");
assert.match(landing, /first_task_qualified: "first_task_qualified"/,
  "ST7 anchor (first qualified completion) forwarded through the same consent gate");
assert.match(landing, /trackEvent\("first_task_qualified"/,
  "root client emits the ST7 anchor on first qualified completion");
console.log("growth-assets: funnel consent gate ok");

/* Stranger README first screen (lane/stranger-readme): ELI5 hook, install
   one-liner present (was missing entirely), honest proof table keeps the
   hosted vmAttach:false limit next to the paired-Mac claim. */
for (const fact of [/get work done without staying to watch/, /One agent\. Many models/, /No VM\./,
                    /winkit-source\/scripts\/install\.sh/,
                    /vmAttach:true/, /vmAttach:false/, /3,158/, /92 input \/ 54 output/])
  assert.match(readme, fact, `README stranger surface: ${fact}`);
console.log("growth-assets: stranger README ok");

/* Public-surface hygiene (hunt27, measured 2026-12-20): the post-ready
   Show HN draft listed Cerebras among "free providers" — it is a $5/30-day
   trial (index.html catalog note), and every other surface labels it so;
   a launch post repeating the draft would break the honest-label rule.
   The 4 public subpages (legal x3 + status) carried description+canonical
   but 0 favicon/theme-color/og/twitter tags, so shared links rendered bare
   and tabs showed no icon, unlike index.html. The 404 page sent its two
   "Open Winkit" links through the apps/winkit meta-refresh stub instead
   of straight to the app at /. */
const freeList = launch.match(/free providers\s*\(([^)]*)\)/);
assert.ok(freeList, "launch draft names its free providers");
assert.ok(!freeList[1].includes("Cerebras") || /trial/i.test(freeList[1]),
          "launch draft must not list Cerebras (trial) as a free provider");
assert.match(launch, /Cerebras[^.\n]*trial/i,
             "launch draft labels Cerebras a trial");
for (const [url, file] of PUBLIC_PAGES.slice(1)) {
  const html = read(file);
  const title = html.match(/<title>([^<]+)<\/title>/)[1];
  const desc = html.match(/<meta name="description" content="([^"]+)">/)[1];
  for (const tag of [
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<meta name="theme-color" content="#faf8f3">',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${desc}">`,
    `<meta property="og:url" content="${url}">`,
    '<meta property="og:image" content="https://winkit.live/assets/og-card.png">',
    '<meta name="twitter:card" content="summary_large_image">',
  ]) assert.ok(html.includes(tag), `${file} share/tab metadata: ${tag}`);
}
const notFound = read("404.html");
assert.ok(!notFound.includes('href="/apps/winkit/"'),
          "404 links go straight to / , not via the apps/winkit redirect stub");
console.log("growth-assets: public-surface hygiene ok");

/* License discoverability (hunt33, measured 2026-12-20): legal/terms.html
   calls Winkit "free, open-source" and server/winkit/package.json declares
   MIT with the text nested at server/winkit/LICENSE, but the repo root had
   no LICENSE and README never mentioned one — GitHub's license detection
   and community profile read the root, so the landing page showed no
   license at all and strangers could not tell the terms for the root/site
   code. Root LICENSE must be byte-identical to the already-declared MIT
   text (no new terms invented) and README must link it. */
assert.ok(existsSync(new URL("LICENSE", root)),
          "root LICENSE exists (GitHub detects license from repo root)");
assert.equal(read("LICENSE"), read("server/winkit/LICENSE"),
             "root LICENSE identical to declared server/winkit MIT text");
assert.match(read("LICENSE"), /^MIT License\n\nCopyright \(c\) 2026 James Yaeger/,
             "root LICENSE is the declared MIT text");
assert.match(readme, /\[`LICENSE`\]\(LICENSE\) — MIT/,
             "README links the root LICENSE as MIT");
assert.match(read("legal/terms.html"), /open-source/,
             "terms open-source claim anchored to root LICENSE guard");
console.log("growth-assets: license discoverability ok");

/* README badges (hunt37, measured 2026-12-20): board growth item — the
   GitHub landing showed no CI/license/live signal at all (0 badge refs in
   README), so a stranger landing from search could not tell the project is
   maintained, MIT, or live without scrolling. Badge URLs verified 200
   before wiring; guard pins each badge to a workflow file that exists in
   repo (a renamed workflow silently 404s its badge) and the license badge
   to the declared MIT text. */
for (const wf of ["winkit-ci", "quality-ci"]) {
  assert.ok(existsSync(new URL(`.github/workflows/${wf}.yml`, root)),
            `badge workflow exists: ${wf}.yml`);
  assert.ok(readme.includes(
    `https://github.com/yaegerbomb42/winkit/actions/workflows/${wf}.yml/badge.svg`),
    `README carries ${wf} status badge`);
  assert.ok(readme.includes(
    `https://github.com/yaegerbomb42/winkit/actions/workflows/${wf}.yml)`),
    `README ${wf} badge links to its workflow runs`);
}
assert.ok(readme.includes("badge/license-MIT-"),
          "README carries MIT license badge");
assert.match(read("LICENSE"), /^MIT License/,
             "license badge matches declared LICENSE");
assert.ok(readme.includes("badge/live-winkit.live-"),
          "README carries live-site badge");
assert.ok(!/badge\/[^)]*(passing|coverage|downloads|stars)/i.test(readme),
          "no static badge claiming a measured status it cannot know");
console.log("growth-assets: readme badges ok");

/* Waitlist capture honesty: server capture shipped 2026-12-22, so the
   recipient-less mailto dead-end must be gone and copy must state server
   storage, consent, deletion token, and the public-issue warning. */
assert.ok(!/mailto:\?subject=Winkit/.test(landing), "recipient-less waitlist mailto removed");
for (const fact of [/sends your email to Winkit's server/i, /deletion token/i,
                    /don'?t post your email in a public issue/i, /nothing charged/i])
  assert.match(landing, fact, `landing waitlist honesty: ${fact}`);
console.log("growth-assets: waitlist email honesty ok");

/* PWA richer install UI (hunt49, measured 2026-12-20): manifest carried
   icons/shortcuts/categories but ZERO screenshots, so Chrome's richer
   install dialog (which requires at least one screenshot >=320px with a
   form_factor) could never show the product at the install decision
   point — the one growth surface where a stranger is already sold.
   Screenshots must be real captures of index.html (assets/), declared
   sizes must match the PNG IHDR exactly, both form factors present,
   and lang/dir declared so install UI localizes direction correctly. */
const manifest = JSON.parse(read("manifest.webmanifest"));
assert.equal(manifest.lang, "en", "manifest lang");
assert.equal(manifest.dir, "ltr", "manifest dir");
assert.ok(Array.isArray(manifest.screenshots) && manifest.screenshots.length >= 2,
          "manifest screenshots present for richer install UI");
const formFactors = new Set(manifest.screenshots.map((s) => s.form_factor));
assert.ok(formFactors.has("wide") && formFactors.has("narrow"),
          "screenshots cover wide + narrow form factors");
for (const shot of manifest.screenshots) {
  assert.ok(shot.src.startsWith("./assets/"), `screenshot under assets/ (deploy SITE_PATHS): ${shot.src}`);
  assert.ok(shot.label && shot.label.length >= 10, `screenshot label: ${shot.src}`);
  assert.equal(shot.type, "image/png", `screenshot type: ${shot.src}`);
  const file = readFileSync(new URL(shot.src.slice(2), root));
  assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
                   `screenshot PNG signature: ${shot.src}`);
  const declared = `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
  assert.equal(shot.sizes, declared, `screenshot sizes match IHDR: ${shot.src}`);
  assert.ok(file.readUInt32BE(16) >= 320 && file.readUInt32BE(20) >= 320,
            `screenshot >=320px both sides (richer install minimum): ${shot.src}`);
  assert.ok(file.length < 300_000, `screenshot < 300KB: ${shot.src}`);
}
console.log("growth-assets: pwa screenshots ok");

/* Source discoverability (hunt53, measured 2026-12-20): terms call Winkit
   open-source and legal/status all say "Questions: see GitHub repo
   issues", yet 0 of 6 public pages (index, legal x3, status, 404) carried
   a visible anchor to the repo — the only github.com mention on the
   landing was invisible JSON-LD sameAs. A stranger could not reach the
   source, issues, or security reporting from winkit.live at all. Every
   public page must link the repo visibly, and pages that direct readers
   to GitHub issues must link the issues page itself. */
const REPO_URL = "https://github.com/yaegerbomb42/winkit";
for (const f of ["index.html", "legal/privacy.html", "legal/terms.html",
                 "legal/aup.html", "status.html", "404.html"]) {
  const html = read(f);
  assert.match(html, new RegExp(`<a[^>]+href="${REPO_URL.replaceAll("/", "\\/")}(/issues)?"`),
               `${f} carries a visible anchor to the GitHub repo`);
}
for (const f of ["legal/privacy.html", "legal/terms.html",
                 "legal/aup.html", "status.html"]) {
  assert.ok(read(f).includes(`href="${REPO_URL}/issues"`),
            `${f} "GitHub repo issues" direction links the issues page`);
}
console.log("growth-assets: source link ok");

/* Pro $12 consistency (growth lane, 2026-12-20): pricing card says
   $12/mo test waitlist-only, but the waitlist <select> still offered
   Always-On $19 / Pro $49 / Team $149 — a stranger saw two prices for
   Pro on one screen and funnel tier data was meaningless. One offer,
   one price, no checkout/Stripe claim anywhere in the pricing section. */
const pricing = landing.match(/<section class="pricing"[\s\S]*?<\/section>/)[0];
assert.match(pricing, /\$12\/mo test/, "pricing card carries $12 test price");
assert.match(pricing, /waitlist only/i, "pricing says waitlist only");
assert.match(pricing, /<option value="pro">Pro \$12\/mo test/, "waitlist select matches card");
for (const stale of ["$19", "$49", "$149", "Always-On", "Team $"])
  assert.ok(!pricing.includes(stale), `pricing must not offer stale tier: ${stale}`);
assert.ok(!/stripe|checkout\.|buy now|subscribe now/i.test(pricing),
          "no checkout/Stripe claim before it exists");
console.log("growth-assets: pro $12 consistency ok");

/* Pricing-panel drift (growth/money 2026-12-22): landing/README sell one
   offer — Free local + Pro $12/mo test, waitlist only — but the legacy
   app Settings PricingPanel (apps + server mirrors, served bundle built
   from this source) still rendered Always-On $19 / Pro $49 / Team $149
   hosted tiers, so one product showed two prices for "Pro". Panel source
   must carry the same single offer; plans.ts stays the internal
   entitlement/pilot model and is not a price surface. */
for (const f of ["apps/winkit/src/components/PricingPanel.tsx",
                 "server/winkit/src/components/PricingPanel.tsx"]) {
  const panel = read(f);
  assert.match(panel, /\$12\/mo test/, `${f} carries $12 test price`);
  assert.match(panel, /waitlist only/i, `${f} says waitlist only`);
  assert.match(panel, /nothing (is )?charged/i, `${f} says nothing charged`);
  for (const stale of ["$19", "$49", "$149", "Always-On", "PLANS.map",
                       "checkoutUrl", "Subscribe"])
    assert.ok(!panel.includes(stale), `${f} must not render stale tier: ${stale}`);
}
assert.equal(read("apps/winkit/src/components/PricingPanel.tsx"),
             read("server/winkit/src/components/PricingPanel.tsx"),
             "PricingPanel mirrors identical");
console.log("growth-assets: pricing panel one-offer ok");

/* Served-bundle pricing guard (growth/money 2026-12-22): the committed
   Pages export under apps/winkit/_next is what strangers actually load.
   Source-panel guards passed for three cycles while the stale export
   chunk still carried priceUsdMo 19/49/149 + "Always-On hosting".
   Scan the committed chunks so a stale export can never pass silently. */
import { readdirSync } from "node:fs";
const chunkDir = new URL("apps/winkit/_next/static/chunks/", root);
let bundleHasPro12 = false;
for (const name of readdirSync(chunkDir)) {
  if (!name.endsWith(".js")) continue;
  const js = readFileSync(new URL(name, chunkDir), "utf8");
  for (const stale of [/priceUsdMo:(19|49|149)\b/, /Always-On hosting/])
    assert.ok(!stale.test(js), `served chunk ${name} must not carry stale tier: ${stale}`);
  if (js.includes("$12/mo test")) bundleHasPro12 = true;
}
assert.ok(bundleHasPro12, "served bundle carries Pro $12/mo test one-offer");
console.log("growth-assets: served bundle one-offer ok");

/* Launch-truth reconciliation (2026-12-22 growth lane): distribution pack
   must match the no-VM root + corrected sequence, Pro readiness must not
   claim a browser-only waitlist after server capture shipped, and README
   deploy must name the Actions auto-deploy that actually ships main. */
{
  const dist = read("docs/distribution/README.md");
  assert.match(dist, /No-VM root/, "distribution wedge is the no-VM one-agent root");
  assert.ok(!/watch the VM\/agent work/.test(dist), "distribution wedge must not pitch watching a VM");
  assert.match(dist, /r\/Ollama first testers/, "distribution order starts r/Ollama");
  assert.match(dist, /Show HN is temporarily restricted/, "HN labeled restricted/future, not launch plan");
  const launchDoc = read("docs/launch.md");
  assert.match(launchDoc, /James rewrites in his own words/, "HN draft labeled scaffold for James rewrite");
  const pro12 = read("docs/growth-pro12-readiness.md");
  assert.ok(!/entries are browser-local only/.test(pro12), "Pro doc must not claim browser-only waitlist");
  assert.match(pro12, /server capture shipped/, "Pro doc records shipped waitlist capture");
  assert.match(read("README.md"), /auto-deploys via GitHub Actions/, "README deploy names Actions auto-deploy");
  console.log("growth-assets: launch-truth ok");
}

/* Distribution-pack wedge drift (2026-12-22 20:31 growth lane): channel
   scaffolds must not pitch the retired VM-first product or old prices.
   The README wedge was fixed earlier; hn/PH/checklist/tester docs lagged. */
{
  const pack = ["docs/distribution/hn.md", "docs/distribution/product-hunt.md",
                "docs/distribution/launch-checklist.md",
                "docs/distribution/tester-invites.md",
                "docs/distribution/reddit.md"];
  for (const f of pack) {
    const text = read(f);
    for (const stale of [/Give AI a computer/, /watch (the )?(agent\/)?VM/i,
                         /VM screen/, /VM-visible/, /six[- ]choices/i,
                         /\$(19|49|149)\b/])
      assert.ok(!stale.test(text), `${f} must not carry stale wedge/price ${stale}`);
    assert.match(text, /deadline/i, `${f} carries the deadline wedge`);
  }
  assert.match(read("docs/distribution/hn.md"), /temporarily restricted/,
               "HN scaffold labeled restricted/future");
  assert.match(read("docs/distribution/product-hunt.md"), /\$12\/mo continuity\s+is waitlist-only/,
               "PH draft carries the one Pro offer, waitlist-only");
  assert.match(read("docs/distribution/launch-checklist.md"),
               /Start the work\. Walk away\./,
               "checklist headline matches live landing H1");
  /* Reddit scaffold (2026-12-22 22:31 growth lane): it was missing from
     the pack above, so VM-first copy + LocalLLaMA-first order survived
     two reconciliations. r/Ollama is the first-tester channel. */
  const reddit = read("docs/distribution/reddit.md");
  for (const stale of [/local AI computer/i, /no-click model provisioning/i,
                       /isolated workspace/i, /agent workspace/i])
    assert.ok(!stale.test(reddit), `reddit.md must not carry stale VM-first copy ${stale}`);
  assert.ok(reddit.indexOf("r/Ollama") < reddit.indexOf("r/LocalLLaMA"),
            "reddit.md order: r/Ollama first testers before r/LocalLLaMA");
  assert.match(reddit, /participation is earned/i,
               "reddit.md: LocalLLaMA only once participation is earned");
  assert.match(reddit, /AI disclosure/i, "reddit.md requires AI disclosure");
  assert.match(reddit, /per-post approval/i, "reddit.md requires per-post approval");
  assert.match(reddit, /James approves UI\/bugs/i,
               "reddit.md gated on James UI/bugs approval");
  console.log("growth-assets: distribution-pack wedge ok");
}

/* Anon-id unification (2026-12-23 12:31 growth lane): root used
   winkit.metrics.anon.v1 while app mirrors used winkit-metrics-anon-id,
   so one browser was two funnel users and visit->second_task never
   joined. Canonical key everywhere; legacy adopted when canonical is
   absent; both keys kept in sync for cached old bundles. */
{
  const surfaces = {
    "landing/index.html": read("landing/index.html"),
    "apps/winkit/src/lib/metricsClient.ts": read("apps/winkit/src/lib/metricsClient.ts"),
    "server/winkit/src/lib/metricsClient.ts": read("server/winkit/src/lib/metricsClient.ts"),
  };
  for (const [name, text] of Object.entries(surfaces)) {
    assert.ok(text.includes('"winkit.metrics.anon.v1"'),
              `${name} uses canonical anon key`);
    assert.ok(text.includes('"winkit-metrics-anon-id"'),
              `${name} still reads legacy anon key for adoption`);
  }
  for (const name of ["apps/winkit/src/lib/metricsClient.ts",
                      "server/winkit/src/lib/metricsClient.ts"]) {
    assert.match(surfaces[name], /const ANON_KEY = "winkit\.metrics\.anon\.v1";/,
                 `${name} primary ANON_KEY is canonical, not legacy`);
    assert.match(surfaces[name], /const LEGACY_ANON_KEY = "winkit-metrics-anon-id";/,
                 `${name} names the legacy key explicitly`);
  }
  assert.match(surfaces["landing/index.html"],
               /const METRICS_ANON_KEY = "winkit\.metrics\.anon\.v1";/,
               "index.html names the canonical anon key");
  assert.match(surfaces["landing/index.html"],
               /const LEGACY_METRICS_ANON_KEY = "winkit-metrics-anon-id";/,
               "index.html names the legacy anon key for adoption");
  console.log("growth-assets: anon-id unification ok");
}

/* ST7 quotable-rate honesty (growth lane 2026-12-23): the dashboard SQL in
   metrics-st7.md still counted raw second_task after second_task_qualified
   became the quotable ST7 — anyone running it would overstate retention.
   SQL + funnel companion must name the qualified event. */
{
  const st7doc = read("docs/distribution/metrics-st7.md");
  assert.match(st7doc, /WHERE e\.type = 'second_task_qualified'/,
               "ST7 dashboard SQL counts qualified second tasks");
  assert.doesNotMatch(st7doc, /WHERE e\.type = 'second_task'\n/,
               "ST7 dashboard SQL must not count raw second_task as ST7");
  assert.match(st7doc, /qualified_second_task_7d_users/,
               "ST7 SQL names the qualified numerator");
  assert.match(st7doc, /first_task_qualified/,
               "ST7 SQL anchors eligibility on first qualified completion, not first run start");
  const meta = read("docs/repo-meta.md");
  assert.match(meta, /Verified 2026-12-23/, "repo-meta verification date is current");
  console.log("growth-assets: ST7 qualified SQL ok");
}

/* ST7 panel + interview counter (2026-12-23 16:31 growth lane):
   aggregateMetrics/metricsClient carried st7 and funnel CLI printed it,
   but BusinessPanel rendered none of it — quotable qualified ST7 was
   invisible in the dashboard. recordTaskCompleted was never called, so
   FeedbackPanel's post-second-task interview could never trigger. */
{
  for (const name of ["apps/winkit/src/components/BusinessPanel.tsx",
                      "server/winkit/src/components/BusinessPanel.tsx"]) {
    const text = read(name);
    assert.ok(text.includes("summary.st7"), `${name} renders ST7 summary`);
    assert.ok(text.includes("qualifiedRate"), `${name} shows qualified (quotable) ST7`);
    assert.ok(text.includes("n/a yet"), `${name} shows immature ST7 as n/a, never 0%`);
    assert.ok(text.includes("immatureFirstTaskUsers"),
              `${name} names immature first-task users`);
  }
  for (const name of ["apps/winkit/src/components/Workspace.tsx",
                      "server/winkit/src/components/Workspace.tsx"]) {
    const text = read(name);
    assert.ok(text.includes('if (outcome === "success") recordTaskCompleted();'),
              `${name} records completed tasks for the interview counter`);
  }
  console.log("growth-assets: ST7 panel + interview counter ok");
}
