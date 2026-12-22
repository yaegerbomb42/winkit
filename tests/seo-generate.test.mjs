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
