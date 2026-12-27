import test from "node:test";
import assert from "node:assert/strict";
import * as web from "../shared/web-tools.mjs";
import { daemon } from "./helpers.mjs";

const htmlResponse = (body, { status = 200, contentType = "text/html; charset=utf-8", headers = {} } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { "content-type": contentType, ...headers },
  text: async () => body,
});

const jsonResponse = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { "content-type": "application/json" },
  json: async () => payload,
});

/* ───────────────────────── URL decisions ───────────────────────── */

test("validateWebUrl accepts public http(s) and refuses other schemes, credentials and junk", () => {
  for (const url of ["https://example.com/a?b=c", "http://example.com/a", "https://93.184.216.34/", "https://[2606:4700:4700::1111]/"]) {
    assert.equal(web.validateWebUrl(url).ok, true, url);
  }
  for (const url of ["ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "ws://example.com/"]) {
    assert.equal(web.validateWebUrl(url).reason, "unsupported-scheme", url);
  }
  assert.equal(web.validateWebUrl("http://user:pass@example.com/").reason, "credentials-in-url");
  assert.equal(web.validateWebUrl("http://user@example.com/").reason, "credentials-in-url");
  assert.equal(web.validateWebUrl("not a url").reason, "invalid-url");
  assert.equal(web.validateWebUrl("").reason, "empty-url");
  assert.equal(web.validateWebUrl("https://example.com/" + "a".repeat(5000)).reason, "url-too-long");
  assert.equal(web.validateWebUrl("http://example.com/", { allowHttp: false }).reason, "unsupported-scheme");
  assert.equal(web.validateWebUrl("https://example.com/", { maxLength: 10 }).reason, "url-too-long");
});

test("private, loopback, link-local, metadata and local names are refused", () => {
  const blocked = {
    "http://localhost/": "localhost",
    "http://foo.localhost/": "localhost",
    "http://127.0.0.1/": "loopback",
    "http://127.8.9.10/": "loopback",
    "http://0.0.0.0/": "unspecified",
    "http://10.1.2.3/": "private-ip",
    "http://172.16.0.1/": "private-ip",
    "http://172.31.255.255/": "private-ip",
    "http://192.168.1.1/": "private-ip",
    "http://169.254.169.254/latest/meta-data/": "link-local",
    "http://100.64.0.1/": "shared-address",
    "http://192.0.2.1/": "reserved",
    "http://224.0.0.1/": "multicast",
    "http://255.255.255.255/": "broadcast",
    "http://[::1]/": "loopback",
    "http://[fe80::1]/": "link-local",
    "http://[fc00::1]/": "private-ip",
    "http://[::ffff:127.0.0.1]/": "loopback",
    "http://[::ffff:169.254.169.254]/": "link-local",
    "http://metadata.google.internal/": "metadata-host",
    "http://printer.local/": "local-hostname",
    "http://intranet/": "single-label",
    "http://2130706433/": "loopback",
    "http://0x7f000001/": "loopback",
    "http://017700000001/": "loopback",
    "http://127.1/": "loopback",
  };
  for (const [url, reason] of Object.entries(blocked)) {
    const result = web.validateWebUrl(url);
    assert.equal(result.ok, false, url);
    assert.equal(result.reason, reason, url);
  }
  // 172.32/16 is outside 172.16/12: genuinely public.
  assert.equal(web.validateWebUrl("http://172.32.0.1/").ok, true);
  assert.equal(web.validateWebUrl("https://8.8.8.8/").ok, true);
});

test("IP helpers parse loose IPv4/IPv6 and classify addresses", () => {
  assert.deepEqual(web.parseIPv4("127.1"), [127, 0, 0, 1]);
  assert.deepEqual(web.parseIPv4("2130706433"), [127, 0, 0, 1]);
  assert.deepEqual(web.parseIPv4("0x7f.1"), [127, 0, 0, 1]);
  assert.equal(web.parseIPv4("example.com"), null);
  assert.equal(web.parseIPv4("999.1.1.1"), null);
  assert.deepEqual(web.parseIPv6("::1"), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(web.parseIPv6("2001:db8::1"), [0x2001, 0x0db8, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(web.parseIPv6("[::ffff:127.0.0.1]"), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
  assert.equal(web.parseIPv6("nope"), null);
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.1"]) {
    assert.equal(web.isBlockedIpAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
    assert.equal(web.isBlockedIpAddress(ip), false, ip);
  }
});

test("redirects are re-validated per hop (host, scheme, credentials, downgrade, budget)", () => {
  const ok = web.validateWebRedirect("https://example.com/a", "/b");
  assert.equal(ok.ok, true);
  assert.equal(ok.url, "https://example.com/b");
  assert.equal(web.validateWebRedirect("https://example.com/a", "http://127.0.0.1/").reason, "redirect-loopback");
  assert.equal(web.validateWebRedirect("https://example.com/a", "file:///etc/passwd").reason, "redirect-unsupported-scheme");
  assert.equal(web.validateWebRedirect("https://example.com/a", "http://user:pass@example.com/").reason, "redirect-credentials-in-url");
  assert.equal(web.validateWebRedirect("https://example.com/a", "http://example.com/").reason, "https-downgrade");
  assert.equal(web.validateWebRedirect("https://example.com/a", "http://example.com/", { allowHttpsDowngrade: true }).ok, true);
  assert.equal(web.validateWebRedirect("https://example.com/a", "//169.254.169.254/").reason, "redirect-link-local");
  assert.equal(web.validateWebRedirect("https://example.com/a", "", {}).reason, "missing-location");
  assert.equal(web.validateWebRedirect("https://example.com/a", "/b", { redirectCount: 5, maxRedirects: 5 }).reason, "too-many-redirects");
  assert.equal(web.validateWebRedirect("https://example.com/a", "/b", { redirectCount: 0, maxRedirects: 0 }).reason, "too-many-redirects");
});

/* ───────────────────────── response handling ───────────────────────── */

test("content types: text-ish allowed, binary refused, parameters normalized", () => {
  for (const ct of ["text/html; charset=utf-8", "text/plain", "application/json", "application/ld+json", "application/problem+json", "application/xml", "application/rss+xml", ""]) {
    assert.equal(web.isWebTextContentType(ct), true, ct || "(missing)");
  }
  for (const ct of ["image/png", "application/octet-stream", "application/pdf", "video/mp4"]) {
    assert.equal(web.isWebTextContentType(ct), false, ct);
  }
  assert.equal(web.normalizeContentType("Text/HTML; charset=x"), "text/html");
});

test("capUtf8 cuts on a UTF-8 boundary; readCappedBody enforces byte caps", async () => {
  assert.deepEqual(web.capUtf8("hello", 10), { text: "hello", bytes: 5, truncated: false });
  assert.deepEqual(web.capUtf8("héllo", 2), { text: "h", bytes: 1, truncated: true });
  assert.deepEqual(web.capUtf8("é", 1), { text: "", bytes: 0, truncated: true });
  assert.deepEqual(web.capUtf8("é", 2), { text: "é", bytes: 2, truncated: false });

  await assert.rejects(() => web.readCappedBody({ headers: { "content-length": "100" }, text: async () => "x" }, 10), /too large/);
  const capped = await web.readCappedBody({ headers: {}, text: async () => "abcdef" }, 4);
  assert.equal(capped.text, "abcd");
  assert.equal(capped.truncated, true);
  const exact = await web.readCappedBody({ headers: { "content-length": "4" }, text: async () => "abcd" }, 4);
  assert.equal(exact.truncated, false);
  const fromJson = await web.readCappedBody({ headers: {}, json: async () => ({ a: 1 }) }, 100);
  assert.equal(fromJson.text, '{"a":1}');
  const body = (async function* () {
    yield new TextEncoder().encode("abc");
    yield new TextEncoder().encode("def");
  })();
  const streamed = await web.readCappedBody({ headers: {}, body }, 4);
  assert.equal(streamed.text, "abcd");
  assert.equal(streamed.bytes, 4);
  assert.equal(streamed.truncated, true);
});

test("HTML extraction drops scripts/styles/comments, decodes entities, keeps structure", () => {
  const html = `<html><head><title>Hi &amp; bye</title><style>body{color:red}</style></head><body><!-- hidden --><h1>Hello</h1><script>alert("x")</script><p>World &mdash; ok</p><p>Second&#33; &#x41;</p><br><div>  spaced   text </div></body></html>`;
  const text = web.extractHtmlText(html);
  assert.match(text, /^Hi & bye\n\nHello/);
  assert.equal(text.includes("alert"), false);
  assert.equal(text.includes("color:red"), false);
  assert.equal(text.includes("hidden"), false);
  assert.match(text, /World — ok/);
  assert.match(text, /Second! A/);
  assert.match(text, /spaced text/);
  assert.equal(/\n{3,}/.test(text), false);
  assert.equal(web.decodeHtmlEntities("&amp;&lt;&gt;&quot;&#65;&#x42;&nbsp;&bogus;"), '&<>"AB &bogus;');
  assert.equal(web.decodeHtmlEntities("&#0;&#xD800;"), "&#0;&#xD800;");
  const capped = web.extractHtmlText("<p>" + "x".repeat(100) + "</p>", { maxChars: 20 });
  assert.ok(capped.endsWith("…[truncated]"));
  assert.equal(web.extractWebText("text/plain", "abc", { maxChars: 10 }), "abc");
});

/* ───────────────────────── webFetch ───────────────────────── */

test("webFetch follows a redirect with manual re-validation and extracts HTML text", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url === "https://example.com/start") {
      return { ok: false, status: 302, headers: { location: "https://example.com/final" }, text: async () => "" };
    }
    if (url === "https://example.com/final") return htmlResponse("<title>T</title><p>Body text</p>");
    throw new Error("unexpected " + url);
  };
  const out = await web.webFetch("https://example.com/start", { fetchImpl });
  assert.equal(out.url, "https://example.com/final");
  assert.equal(out.redirects, 1);
  assert.equal(out.hops[0].status, 302);
  assert.match(out.text, /Body text/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.redirect, "manual");
  assert.equal(calls[0].opts.method, "GET");
});

test("webFetch refuses a redirect to a private host before the second request", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: false, status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" }, text: async () => "" };
  };
  await assert.rejects(() => web.webFetch("https://example.com/", { fetchImpl }), /refused redirect: redirect-link-local/);
  assert.equal(calls, 1);
});

test("webFetch consults an injected resolver and refuses private answers", async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return htmlResponse("<p>ok</p>"); };
  await assert.rejects(
    () => web.webFetch("https://public.example/", { fetchImpl, resolveHost: async () => ["93.184.216.34", "10.0.0.5"] }),
    /refused resolved address private-ip/,
  );
  assert.equal(fetched, 0, "no request after a private answer");

  const out = await web.webFetch("https://public.example/", { fetchImpl, resolveHost: async () => ["93.184.216.34"] });
  assert.match(out.text, /ok/);
  assert.equal(fetched, 1);

  // IP literals skip the resolver entirely.
  await web.webFetch("https://93.184.216.34/", { fetchImpl, resolveHost: async () => { throw new Error("should not resolve"); } });

  // Redirect targets are resolved too.
  const redirecting = async (url) => (url === "https://public.example/"
    ? { ok: false, status: 302, headers: { location: "https://other.example/" }, text: async () => "" }
    : htmlResponse("x"));
  await assert.rejects(
    () => web.webFetch("https://public.example/", { fetchImpl: redirecting, resolveHost: async (host) => (host === "other.example" ? ["127.0.0.1"] : ["93.184.216.34"]) }),
    /refused resolved address loopback/,
  );

  // Resolver failure or an empty answer is an honest refusal, never a bypass.
  await assert.rejects(
    () => web.webFetch("https://public.example/", { fetchImpl, resolveHost: async () => { throw new Error("nxdomain"); } }),
    /could not resolve host/,
  );
  await assert.rejects(
    () => web.webFetch("https://public.example/", { fetchImpl, resolveHost: async () => [] }),
    /could not resolve host/,
  );
  assert.equal(web.isIpLiteralHost("127.0.0.1"), true);
  assert.equal(web.isIpLiteralHost("[::1]"), true);
  assert.equal(web.isIpLiteralHost("example.com"), false);
  assert.equal(web.resolvedAddressBlockReason(["93.184.216.34"]), "");
  assert.equal(web.resolvedAddressBlockReason(["169.254.169.254"]), "link-local");
});

test("webFetch enforces content type, size, status, redirect budget and URL policy", async () => {
  await assert.rejects(
    () => web.webFetch("https://example.com/", { fetchImpl: async () => htmlResponse("png", { contentType: "image/png" }) }),
    /refused content type image\/png/,
  );
  await assert.rejects(
    () => web.webFetch("https://example.com/", { fetchImpl: async () => htmlResponse("x", { headers: { "content-length": "99999999" } }) }),
    /too large/,
  );
  await assert.rejects(
    () => web.webFetch("https://example.com/", { fetchImpl: async () => ({ ok: false, status: 500, headers: {}, text: async () => "" }) }),
    /HTTP 500/,
  );
  await assert.rejects(
    () => web.webFetch("https://example.com/", { maxRedirects: 0, fetchImpl: async () => ({ ok: false, status: 302, headers: { location: "/next" }, text: async () => "" }) }),
    /too-many-redirects/,
  );
  await assert.rejects(
    () => web.webFetch("http://127.0.0.1/", { fetchImpl: async () => { throw new Error("must not fetch"); } }),
    /refused loopback/,
  );
  let capCalls = 0;
  const capped = await web.webFetch("https://example.com/", {
    maxBytes: 10, // clamped up to the 1 KiB floor
    fetchImpl: async () => { capCalls++; return htmlResponse("x".repeat(5000), { contentType: "text/plain" }); },
  });
  assert.equal(capCalls, 1);
  assert.equal(capped.bytes, 1024);
  assert.equal(capped.truncated, true);
  assert.equal(capped.text.length, 1024);
});

/* ───────────────────────── Brave search ───────────────────────── */

test("Brave key resolution is vault-first and fails closed when absent", () => {
  assert.equal(web.resolveBraveSearchKey({}), "");
  assert.equal(web.resolveBraveSearchKey({ vault: {}, env: {} }), "");
  assert.equal(web.resolveBraveSearchKey({ vault: { BRAVE_SEARCH_API_KEY: " vault-key " }, env: { BRAVE_SEARCH_API_KEY: "env-key" } }), "vault-key");
  assert.equal(web.resolveBraveSearchKey({ env: { BRAVE_SEARCH_API_KEY: "env-key" } }), "env-key");
  assert.deepEqual(web.normalizeWebSecrets("raw-key"), { BRAVE_SEARCH_API_KEY: "raw-key" });
  assert.deepEqual(web.normalizeWebSecrets('{"BRAVE_SEARCH_API_KEY":"json-key"}'), { BRAVE_SEARCH_API_KEY: "json-key" });
  assert.deepEqual(web.normalizeWebSecrets({ BRAVE_SEARCH_API_KEY: "obj-key" }), { BRAVE_SEARCH_API_KEY: "obj-key" });
  assert.deepEqual(web.normalizeWebSecrets(""), {});
});

test("Brave URL building and result parsing are bounded and defensive", () => {
  const url = web.buildBraveSearchUrl("hello world & more", { count: 99 });
  assert.ok(url.startsWith(web.BRAVE_SEARCH_ENDPOINT + "?"));
  assert.match(url, /q=hello\+world\+%26\+more/);
  assert.match(url, /count=20/);
  assert.throws(() => web.buildBraveSearchUrl("  "), /needs a query/);
  const parsed = web.parseBraveSearchResults({
    web: { results: [{ title: "A &amp; B", url: "https://a.example/", description: "d &mdash; x" }, { url: "" }, { title: "C", url: "https://c.example/" }] },
  }, { maxResults: 1 });
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], { title: "A & B", url: "https://a.example/", description: "d — x" });
  assert.deepEqual(web.parseBraveSearchResults({ nope: true }), []);
});

test("webSearch calls the Brave endpoint with an explicit key and never leaks it", async () => {
  const KEY = "brave-secret-key-value";
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return jsonResponse({ web: { results: [{ title: "W", url: "https://w.example/", description: "d" }] } });
  };
  const out = await web.webSearch("winkit", { fetchImpl, apiKey: KEY });
  assert.equal(out.count, 1);
  assert.equal(out.results[0].title, "W");
  assert.ok(seen.url.startsWith(web.BRAVE_SEARCH_ENDPOINT));
  assert.equal(seen.opts.headers["x-subscription-token"], KEY);
  assert.equal(seen.opts.headers.accept, "application/json");
  assert.equal(seen.opts.redirect, "manual");

  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: async () => { throw new Error("must not fetch"); } }),
    /not configured/,
  );
  await assert.rejects(() => web.webSearch("", { fetchImpl, apiKey: KEY }), /needs a query/);

  const rejected = async () => jsonResponse({}, 401);
  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: rejected, apiKey: KEY }),
    (err) => /rejected the Brave Search API key/.test(err.message) && !err.message.includes(KEY),
  );
  await assert.rejects(() => web.webSearch("winkit", { fetchImpl: async () => jsonResponse({}, 429), apiKey: KEY }), /rate limited/);
  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }), apiKey: KEY }),
    /unreadable response/,
  );
});

test("webSearch caps the Brave response body instead of buffering it whole", async () => {
  const KEY = "brave-secret-key-value";
  // Streaming body well past the 2MiB cap: reader must stop early, honest error.
  let pulled = 0;
  const chunk = new Uint8Array(65536).fill(32);
  async function* body() {
    yield new TextEncoder().encode('{"web":{"results":[]},"pad":"');
    for (let i = 0; i < 128; i++) { pulled += chunk.length; yield chunk; }
    yield new TextEncoder().encode('"}');
  }
  const streaming = { ok: true, status: 200, headers: { "content-type": "application/json" }, body: body() };
  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: async () => streaming, apiKey: KEY }),
    (err) => /too large|unreadable/.test(err.message) && !err.message.includes(KEY),
  );
  assert.ok(pulled <= web.WEB_FETCH_LIMITS.maxBytes + chunk.length, "pulled " + pulled);
  // Declared oversize is refused before reading.
  const declared = {
    ok: true, status: 200,
    headers: { "content-type": "application/json", "content-length": String(web.WEB_FETCH_LIMITS.maxBytes + 1) },
    body: body(),
  };
  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: async () => declared, apiKey: KEY }),
    /too large|unreadable/,
  );
  // A normal streaming JSON body still parses.
  async function* small() { yield new TextEncoder().encode('{"web":{"results":[{"title":"W","url":"https://w.example/"}]}}'); }
  const okRes = { ok: true, status: 200, headers: { "content-type": "application/json" }, body: small() };
  const out = await web.webSearch("winkit", { fetchImpl: async () => okRes, apiKey: KEY });
  assert.equal(out.count, 1);
});

test("webSearch cancels error response bodies", async () => {
  let cancelled = false;
  const errRes = { ok: false, status: 500, headers: {}, body: { cancel: async () => { cancelled = true; } } };
  await assert.rejects(
    () => web.webSearch("winkit", { fetchImpl: async () => errRes, apiKey: "k" }),
    /web\.search HTTP 500/,
  );
  assert.equal(cancelled, true);
});

/* ───────────────────────── daemon wiring ───────────────────────── */

test("daemon exposes web.fetch/web.search as read-only connector actions", async () => {
  assert.equal(daemon.serviceForConnectorId("conn:web"), "web");
  assert.equal(daemon.CONNECTOR_ACTIONS.has("web.fetch"), true);
  assert.equal(daemon.CONNECTOR_ACTIONS.has("web.search"), true);
  assert.equal(daemon.CONNECTOR_APPROVAL_ACTIONS.has("web.fetch"), false);
  assert.equal(daemon.CONNECTOR_APPROVAL_ACTIONS.has("web.search"), false);
  assert.equal(daemon.SERVICE_ENV_NAMES.has("BRAVE_SEARCH_API_KEY"), true);
  const plan = daemon.planAgentEnv({ BRAVE_SEARCH_API_KEY: "host-key" });
  assert.equal(plan.env.BRAVE_SEARCH_API_KEY, undefined, "Brave key never enters the agent env");

  const audit = [];
  const fetched = await daemon.executeConnectorAction({
    connector: "conn:web",
    action: "web.fetch",
    args: { url: "https://example.com/page" },
    audit: (entry) => audit.push(entry),
    fetchImpl: async () => htmlResponse("<h1>Hello</h1>"),
  });
  assert.match(fetched.text, /Hello/);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].connector, "web");
  assert.equal(audit[0].approvalRequired, false);
  assert.equal(audit[0].ok, true);

  await assert.rejects(
    () => daemon.executeConnectorAction({
      connector: "conn:web", action: "web.fetch", args: { url: "http://127.0.0.1/" },
      fetchImpl: async () => { throw new Error("must not fetch"); },
    }),
    /refused loopback/,
  );
  await assert.rejects(
    () => daemon.executeConnectorAction({ connector: "conn:web", action: "web.explode", args: {}, fetchImpl: async () => htmlResponse("x") }),
    /unknown connector action/,
  );
});

test("daemon web.search reads the optional Brave key from the vault and names every failure without it", async () => {
  await assert.rejects(
    () => daemon.executeConnectorAction({
      connector: "conn:web", action: "web.search", args: { query: "winkit" },
      fetchImpl: async () => { throw new Error("offline"); },
    }),
    /unavailable \(exa: offline; parallel: offline\)/,
  );

  daemon.saveConnectorItem("ws-web-tools", { id: "conn:web", secrets: { BRAVE_SEARCH_API_KEY: "vault-brave-key" } });
  const secrets = daemon.resolveServiceSecrets("ws-web-tools", {});
  assert.equal(secrets.web, "vault-brave-key", "vault value resolves for the web service");
  let seenKey = null;
  const results = await daemon.executeConnectorAction({
    secrets,
    connector: "conn:web",
    action: "web.search",
    args: { query: "winkit" },
    fetchImpl: async (url, opts) => {
      seenKey = opts.headers["x-subscription-token"];
      assert.match(url, /q=winkit/);
      return jsonResponse({ web: { results: [{ title: "Winkit", url: "https://winkit.example/", description: "agent" }] } });
    },
  });
  assert.equal(seenKey, "vault-brave-key");
  assert.equal(results.results[0].title, "Winkit");

  // A JSON bundle (as executeConnectorAction tests can pass directly) works too.
  const bundled = await daemon.executeConnectorAction({
    secrets: { web: JSON.stringify({ BRAVE_SEARCH_API_KEY: "bundle-key" }) },
    connector: "web",
    action: "web.search",
    args: { query: "x" },
    fetchImpl: async (url, opts) => {
      assert.equal(opts.headers["x-subscription-token"], "bundle-key");
      return jsonResponse({ web: { results: [] } });
    },
  });
  assert.deepEqual(bundled.results, []);
});

test("connector registry lists conn:web with an optional vault-first Brave field", async () => {
  const registry = await import("../src/lib/connectors.ts");
  const def = registry.BUILTIN_CONNECTORS.find((c) => c.id === "conn:web");
  assert.ok(def, "conn:web is registered");
  assert.equal(def.keyless, true, "web.fetch works without a key");
  assert.equal(def.fields.length, 1);
  assert.equal(def.fields[0].name, "BRAVE_SEARCH_API_KEY");
  assert.equal(def.fields[0].secret, true);
  assert.equal(registry.serviceOfConnector("conn:web"), "web");
  assert.match(def.description, /live-unverified/i);
  assert.match(def.description, /SSRF/i);
  assert.equal(registry.connectorStatus(def, null, { connectors: {}, browserUseKey: "", mcpEnabled: [] }), "connected");
});
