import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decomposeQuery, detectContradictions, scoreSourceQuality, deepResearch,
  gateCitations, verifyCitations, mergeSearchResults, SEARCH_TOOL_IDS,
  extractStructured, assertPublicUrl, assertNoRawCredentials, browserTools,
  BROWSER_TOOL_IDS, createSiteMemory, withRetries, builtinCatalog, createToolRegistry,
} from "../daemon/tools/index.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-sb-"));
const shot = (hash = "abc") => ({ hash, width: 10, height: 10 });

test("query decomposition splits vs/and questions and keeps the original", () => {
  const d = decomposeQuery("What is the boiling point of water vs ethanol and why does altitude matter?");
  assert.ok(d.subqueries.length >= 3);
  assert.equal(d.subqueries[0].text.toLowerCase().includes("boiling point"), true);
  assert.ok(d.subqueries.some((s) => /ethanol/i.test(s.text)));
  assert.ok(d.subqueries.some((s) => s.intent === "compare" || s.intent === "causal"));
  assert.deepEqual(decomposeQuery("").subqueries, []);
});

test("contradiction detection flags numeric, year and polarity clashes", () => {
  const num = detectContradictions([
    { text: "The product costs $10.", source: "a", citation: 1 },
    { text: "The product costs $25.", source: "b", citation: 2 },
  ]);
  assert.equal(num.ok, false);
  assert.ok(num.count >= 1);
  assert.equal(num.contradictions[0].kind, "number");

  const year = detectContradictions([
    { text: "Acme was founded in 1998.", source: "wiki" },
    { text: "Acme was founded in 2004.", source: "filing" },
  ]);
  assert.equal(year.ok, false);
  assert.equal(year.contradictions[0].kind, "year");

  const polar = detectContradictions([
    { text: "The drug is approved.", source: "fda" },
    { text: "The drug is not approved.", source: "blog" },
  ]);
  assert.equal(polar.ok, false);
  assert.equal(polar.contradictions[0].kind, "polar");

  const agree = detectContradictions([
    { text: "The product costs $10.", source: "a" },
    { text: "The product costs $10.", source: "b" },
  ]);
  assert.equal(agree.ok, true);
});

test("source quality ranks primary HTTPS hosts above social HTTP", () => {
  const now = Date.now();
  const gov = scoreSourceQuality({ url: "https://www.nih.gov/paper", publishedAt: now, corroboration: 2 }, { now });
  const social = scoreSourceQuality({ url: "http://reddit.com/r/x", publishedAt: now - 400 * 86400000, corroboration: 1 }, { now });
  assert.equal(gov.class, "primary");
  assert.equal(social.class, "low");
  assert.ok(gov.score > social.score);
});

test("citation gate requires every claim sentence to cite a live result", () => {
  const { results } = mergeSearchResults([
    [{ url: "https://example.com/a", title: "A", snippet: "s", source: "docs" }],
    [{ url: "https://example.com/b", title: "B", snippet: "s", source: "brave" }],
  ]);
  const good = gateCitations("Sky is blue [1]. Water is wet [2].", results);
  assert.equal(good.ok, true);
  assert.equal(good.coverage, 1);
  const missing = gateCitations("Sky is blue. Water is wet [2].", results);
  assert.equal(missing.ok, false);
  assert.ok(missing.uncited.some((s) => /Sky is blue/.test(s)));
  assert.ok(missing.coverage < 1);
  const dangling = verifyCitations("Sky is blue [9].", results);
  assert.deepEqual(dangling.dangling, [9]);
  assert.equal(dangling.ok, false);
});

test("deadline deep-research returns partial honest results when sources stall", async () => {
  const a = async (q) => [{ url: "https://nih.gov/" + encodeURIComponent(q).slice(0, 24), title: "NIH " + q, snippet: "The dose is 5.", publishedAt: Date.now() }];
  const b = async (q) => [{ url: "https://example.com/" + encodeURIComponent(q).slice(0, 24), title: "Blog " + q, snippet: "The dose is 10.", publishedAt: Date.now() }];
  const clash = await deepResearch({ query: "recommended dose vs placebo", sources: { a, b }, deadlineMs: 2000, limit: 10 });
  assert.ok(clash.results.length >= 2);
  assert.ok(clash.citations.length >= 2);
  assert.ok(clash.contradictions.length >= 1);

  const slow = async () => { await new Promise((r) => setTimeout(r, 80)); return [{ url: "https://nih.gov/slow", title: "Slow", snippet: "late" }]; };
  const fast = async (q) => [{ url: "https://example.com/fast", title: "Fast " + q, snippet: "ok", publishedAt: Date.now() }];
  const out = await deepResearch({ query: "recommended dose vs placebo", sources: { fast, slow }, deadlineMs: 25, limit: 10 });
  assert.ok(out.results.length >= 1);
  assert.equal(out.incomplete, true);
});

test("structured extraction pulls headings, links, tables and forms", () => {
  const html = `<html><head><title>Shop</title></head><body>
    <h1>Widgets</h1><h2>Sale</h2>
    <a href="/buy">Buy now</a>
    <table><tr><th>Name</th><th>Price</th></tr><tr><td>A</td><td>3</td></tr></table>
    <form action="/cart" method="post"><input name="sku" type="text" required><input name="qty" type="number"></form>
  </body></html>`;
  const x = extractStructured(html, { baseUrl: "https://shop.example.com/item" });
  assert.equal(x.title, "Shop");
  assert.equal(x.headings[0].text, "Widgets");
  assert.equal(x.links[0].href, "https://shop.example.com/buy");
  assert.deepEqual(x.tables[0].rows[1], ["A", "3"]);
  assert.equal(x.forms[0].fields[0].name, "sku");
  assert.equal(x.counts.forms, 1);
});

test("SSRF: browser refuses loopback, metadata, credentials-in-URL and non-http", () => {
  for (const url of ["http://127.0.0.1/", "http://localhost/x", "http://169.254.169.254/latest", "http://[::1]/", "file:///etc/passwd", "https://user:pass@example.com/"]) {
    assert.throws(() => assertPublicUrl(url), /refused/);
  }
  assert.equal(assertPublicUrl("https://example.com/ok").ok, true);
});

test("login handoff refuses raw credentials; forms refuse password fields", async () => {
  assert.throws(() => assertNoRawCredentials({ password: "hunter2" }), /raw credentials/);
  const mem = createSiteMemory();
  const tools = browserTools({
    memory: mem, root: tmp(),
    driver: {
      loginHandoff: async ({ origin, handoffId }) => ({ ok: true, url: origin + "/home", screenshot: shot("login"), handoffId }),
      fillForm: async () => ({ ok: true, screenshot: shot("form") }),
    },
  });
  const login = tools.find((t) => t.id === "browser.login_handoff");
  await assert.rejects(() => login.handler({ origin: "https://example.com", handoffId: "h1", password: "x" }), /raw credentials/);
  const ok = await login.handler({ origin: "https://example.com", handoffId: "h1" });
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.screenshot.hash, "login");
  const form = tools.find((t) => t.id === "browser.fill_form");
  await assert.rejects(() => form.handler({ fields: { password: "x" } }), /credential|raw/);
  const filled = await form.handler({ fields: { q: "winkit" }, submit: true });
  assert.equal(filled.evidence.missing, false);
});

test("navigate retries flakes, records screenshot evidence and site memory", async () => {
  let n = 0;
  const mem = createSiteMemory();
  const tools = browserTools({
    memory: mem, root: tmp(),
    driver: {
      navigate: async ({ url }) => {
        n++;
        if (n < 2) throw new Error("flake");
        return { url, title: "Example", screenshot: shot("nav") };
      },
    },
  });
  const nav = tools.find((t) => t.id === "browser.agent_navigate");
  await assert.rejects(() => nav.handler({ url: "http://127.0.0.1/" }), /refused/);
  const page = await nav.handler({ url: "https://example.com/" });
  assert.equal(page.attempts, 2);
  assert.equal(page.evidence.screenshot.hash, "nav");
  assert.equal(mem.recall("https://example.com").title, "Example");
});

test("download/upload stay jailed; download SSRF and traversal fail", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "up.txt"), "hello");
  const tools = browserTools({
    root,
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/plain" }, arrayBuffer: async () => Buffer.from("payload") }),
    driver: {
      upload: async ({ bytes }) => ({ ok: bytes.length === 5, screenshot: shot("up") }),
    },
  });
  const dl = tools.find((t) => t.id === "browser.download");
  await assert.rejects(() => dl.handler({ url: "http://localhost/secret", file: "a.txt" }), /refused/);
  await assert.rejects(() => dl.handler({ url: "https://example.com/f", file: "../escape.txt" }), /escapes/);
  const got = await dl.handler({ url: "https://example.com/f", file: "dl.txt" });
  assert.equal(got.bytes, 7);
  assert.equal(fs.readFileSync(path.join(root, "dl.txt"), "utf8"), "payload");
  const up = tools.find((t) => t.id === "browser.upload");
  await assert.rejects(() => up.handler({ file: "../up.txt" }), /escapes/);
  const sent = await up.handler({ file: "up.txt" });
  assert.equal(sent.bytes, 5);
  assert.equal(sent.evidence.screenshot.hash, "up");
});

test("withRetries demands screenshot evidence", async () => {
  await assert.rejects(() => withRetries(async () => ({ url: "https://example.com" }), { attempts: 2 }), /screenshot|retries/);
  const ok = await withRetries(async () => ({ screenshot: shot("z") }), { attempts: 1 });
  assert.equal(ok.evidence.screenshot.hash, "z");
});

test("catalog freeze: search+browser descriptor ids are registered and unique", () => {
  const cat = builtinCatalog({ root: tmp() });
  const ids = cat.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of SEARCH_TOOL_IDS) assert.ok(ids.includes(id), id);
  for (const id of BROWSER_TOOL_IDS) assert.ok(ids.includes(id), id);
  assert.ok(ids.includes("browser.navigate"));
  assert.ok(ids.includes("browser.fetch"));
  assert.ok(ids.includes("search.multi"));
  const frozen = [
    "browser.agent_navigate", "browser.download", "browser.extract_structured",
    "browser.fetch", "browser.fill_form", "browser.login_handoff", "browser.navigate",
    "browser.site_memory", "browser.upload",
    "calendar.manage", "code.ast_slice", "code.git", "code.grep", "code.lint_typecheck",
    "code.patch", "code.symbols", "code.test", "comms.contacts", "comms.email", "comms.message",
    "computer.act", "computer.ground", "computer.screenshot", "computer.verify_action",
    "data.chart", "data.query", "docs.extract", "docs.generate", "files.read_write",
    "media.image", "media.library", "media.transcribe", "media.tts",
    "memory.context", "monitor.watch",
    "schedule.recurring", "search.cite_gate", "search.contradict", "search.decompose",
    "search.deep", "search.multi", "search.quality", "terminal.sandbox",
    "verify.citations", "verify.outcome",
  ];
  // Every frozen id must remain registered; other PRs may union in more tools.
  for (const id of frozen) assert.ok(ids.includes(id), "missing frozen tool: " + id);
  const sorted = [...ids].sort();
  assert.deepEqual(sorted, [...new Set(sorted)], "catalog ids must be unique");
});

test("registry invokes search.cite_gate and refuses browser.agent_navigate without net permission", async () => {
  const { results } = mergeSearchResults([[{ url: "https://example.com/a", title: "A", snippet: "s", source: "docs" }]]);
  const reg = createToolRegistry({ root: tmp() });
  const gate = await reg.invoke("search.cite_gate", { draft: "A fact [1].", results }, { granted: [] });
  assert.equal(gate.outcome, "ok");
  assert.equal(gate.result.ok, true);
  const denied = await reg.invoke("browser.agent_navigate", { url: "https://example.com/" }, { granted: ["computer"] });
  assert.equal(denied.outcome, "denied");
});
