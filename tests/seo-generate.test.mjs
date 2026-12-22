/* Programmatic SEO: pages must come from real catalog fields, cite primary
   sources, escape hostile catalog strings, and produce a valid sitemap
   index. Catalog input is untrusted (live refresh), so XSS via provider or
   model names must never reach generated HTML. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generate, esc, slug } from "../ops/scripts/seo-generate.mjs";

const catalog = { fetched: "2026-12-21", providers: [
  { id: "acme", name: "Acme <script>alert(1)</script>", api: "https://api.acme.example/v1", env: ["ACME_API_KEY"], doc: "https://acme.example/docs", models: [
    { id: "m-1", name: "Model One", in: 1, out: 2, ctx: 128000 },
    { id: "m/1", name: "Model One alt", in: 0, out: 0, ctx: 64000 } ] },
  { id: "beta", name: "Beta", api: "http://insecure.example/v1", doc: "javascript:alert(1)", models: [
    { id: "m-1", name: "Model One", in: 0.5, out: 1, ctx: 128000 } ] },
]};

test("generates interlinked provider/model/guide/compare pages with citations", () => {
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-"));
  const r = generate(catalog, out);
  assert.equal(r.providers, 2); assert.equal(r.models, 3); assert.ok(r.pages >= 20);
  const prov = readFileSync(join(out, "seo/providers/acme/index.html"), "utf8");
  assert.ok(!prov.includes("<script>alert(1)"), "hostile name escaped");
  assert.ok(prov.includes("https://acme.example/docs"), "primary source cited");
  assert.ok(prov.includes("models.dev"), "catalog source cited");
  assert.ok(prov.includes("2026-12-21"), "freshness labeled");
  assert.ok(prov.includes('rel="canonical"') || prov.includes("canonical"));
  const model = readFileSync(join(out, "seo/models/acme/m-1/index.html"), "utf8");
  assert.ok(model.includes("Same model at other providers"), "cross-provider comparison");
  assert.ok(model.includes("/seo/providers/beta/"), "internal link graph");
  const beta = readFileSync(join(out, "seo/providers/beta/index.html"), "utf8");
  assert.ok(!beta.includes("javascript:"), "unsafe doc link dropped");
  assert.ok(existsSync(join(out, "seo/guides/visible-agent-trajectory/index.html")));
  assert.ok(existsSync(join(out, "seo/compare/free-llm-apis/index.html")));
  const idx = readFileSync(join(out, "sitemap.xml"), "utf8");
  assert.ok(idx.includes("sitemapindex") && idx.includes("/sitemaps/sitemap-0.xml"));
  const chunk = readFileSync(join(out, "sitemaps/sitemap-0.xml"), "utf8");
  assert.ok(chunk.includes("https://winkit.live/seo/providers/acme/"));
});
test("esc/slug basics", () => { assert.equal(esc("<a>"), "&lt;a&gt;"); assert.equal(slug("GPT 5.6 Luna!"), "gpt-5-6-luna"); });

import { statSync, writeFileSync, mkdirSync } from "node:fs";
import { validateLinkGraph, submissionPlan } from "../ops/scripts/seo-generate.mjs";

test("step88 incremental: unchanged pages skipped (mtime preserved), changed rewritten, removed pruned", () => {
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-inc-"));
  const r1 = generate(catalog, out);
  assert.equal(r1.skipped, 0); assert.equal(r1.written, r1.pages);
  const f = join(out, "seo/providers/acme/index.html");
  const m1 = statSync(f).mtimeMs;
  const r2 = generate(catalog, out);
  assert.equal(r2.written, 0, "second run writes nothing");
  assert.equal(r2.skipped, r2.pages);
  assert.equal(statSync(f).mtimeMs, m1, "mtime preserved for CDN/cache validators");
  // Change one model price -> only affected pages rewrite, not the whole tree.
  const changed = JSON.parse(JSON.stringify(catalog));
  changed.providers[0].models[0].in = 9;
  const r3 = generate(changed, out);
  assert.ok(r3.written > 0 && r3.written < r3.pages / 2, `partial rewrite ${r3.written}/${r3.pages}`);
  // Remove a provider -> its pages are pruned, manifest cannot escape outRoot.
  const smaller = { fetched: catalog.fetched, providers: [catalog.providers[0]] };
  const r4 = generate(smaller, out);
  assert.ok(r4.removed >= 2, `removed ${r4.removed}`);
  assert.ok(!existsSync(join(out, "seo/providers/beta/index.html")), "stale provider page pruned");
  const manifest = JSON.parse(readFileSync(join(out, "seo-manifest.json"), "utf8"));
  assert.ok(manifest.pages["/seo/providers/acme/"], "manifest keyed by path");
  assert.ok(!Object.keys(manifest.pages).some((p) => p.includes("..")), "no traversal keys");
});

test("step88 sitemap carries lastmod/changefreq/priority; link graph validated", () => {
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-map-"));
  const r = generate(catalog, out);
  const chunk = readFileSync(join(out, "sitemaps/sitemap-0.xml"), "utf8");
  assert.ok(chunk.includes("<lastmod>2026-12-21</lastmod>"), "lastmod from catalog fetch date");
  assert.ok(chunk.includes("<changefreq>weekly</changefreq>"));
  assert.ok(/<priority>0\.\d<\/priority>/.test(chunk));
  assert.equal(r.linkGraph.broken.length, 0, JSON.stringify(r.linkGraph.broken));
  assert.ok(r.linkGraph.checked > r.pages, "every page's internal links checked");
  assert.deepEqual(validateLinkGraph({ "/a/": ["/b/", "/missing/", "https://x.example/", "/#providers"] }, ["/a/", "/b/", "/"]),
    { checked: 3, broken: [{ from: "/a/", to: "/missing/" }], orphans: ["/a/"] });
  assert.deepEqual(validateLinkGraph({}, ["/z/", "/a/", "/m/"]).orphans, ["/a/", "/m/", "/z/"]);
});

test("step88 submission plan is honest dry-run, never fake-submitted", () => {
  const plan = submissionPlan({ sitemaps: 3 });
  assert.equal(plan.status, "not-submitted");
  assert.ok(plan.sitemapIndex.endsWith("/sitemap.xml"));
  assert.ok(plan.reason.includes("IndexNow") && plan.reason.includes("go-ahead"));
  assert.equal(plan.chunks, 3);
});

test("step88 provider with >60 models orphans no model page", () => {
  const big = { fetched: "2026-12-21", providers: [{ id: "big", name: "Big",
    models: Array.from({ length: 65 }, (_, i) => ({ id: "m" + i, name: "M" + i, in: i + 1, out: 1, ctx: 1000 })) }] };
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-orphan-"));
  const r = generate(big, out);
  assert.equal(r.linkGraph.brokenCount, 0);
  assert.ok(!r.linkGraph.orphans.some((o) => o.startsWith("/seo/")), JSON.stringify(r.linkGraph.orphans));
});

test("audit 0915: tampered page on disk is rewritten, not skipped by manifest", () => {
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-tamper-"));
  generate(catalog, out);
  const page = join(out, "seo/providers/acme/index.html");
  writeFileSync(page, "<html>tampered</html>");
  const r = generate(catalog, out);
  assert.ok(r.written >= 1);
  assert.ok(!readFileSync(page, "utf8").includes("tampered"));
});

test("audit 0915: stale sitemap chunks pruned, invalid lastmod omitted", () => {
  const out = mkdtempSync(join(tmpdir(), "winkit-seo-chunks-"));
  mkdirSync(join(out, "sitemaps"), { recursive: true });
  writeFileSync(join(out, "sitemaps/sitemap-9.xml"), "stale");
  const bad = { ...catalog, fetched: "2026-99-99" };
  generate(bad, out);
  assert.equal(existsSync(join(out, "sitemaps/sitemap-9.xml")), false);
  const chunk = readFileSync(join(out, "sitemaps/sitemap-0.xml"), "utf8");
  assert.ok(!chunk.includes("<lastmod>"), chunk.slice(0, 300));
});

test("audit 0915: protocol-relative links are external, broken deduped", () => {
  const g = validateLinkGraph(
    { "/a/": ["//evil.example/x", "/missing/", "/missing/"] }, ["/a/", "/"]);
  assert.deepEqual(g.broken, [{ from: "/a/", to: "/missing/" }]);
  assert.equal(g.checked, 1);
});
