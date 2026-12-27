import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import { callHostedSearch, fitArgs, pageSlice, readRpc, searchWeb } from "../daemon/tools/web-search.mjs";
import { egressConfig, proxyEnv } from "../daemon/computer/egress.mjs";
const require = createRequire(import.meta.url);
const { isPublic, parseTarget, createProxy } = require("../deploy/computer/egress-proxy.cjs");

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));

test("only public addresses count as public, however they are written", () => {
  for (const ip of ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPublic(ip), true, ip);
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.17.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "localhost", ""]) assert.equal(isPublic(ip), false, ip);
});

test("only web ports and well-formed targets are accepted", () => {
  assert.deepEqual(parseTarget("example.com:443", 443), { host: "example.com", port: 443 });
  for (const t of ["example.com:22", "example.com:7777", "user@example.com:443", "a b:443", ""]) assert.equal(parseTarget(t, 443), null, t);
});

test("the proxy tunnels to the checked address and refuses names that resolve privately", async () => {
  const site = net.createServer((c) => c.once("data", () => c.end("hello")));
  const port = await listen(site);
  const dialled = [];
  const names = { "good.example": "93.184.216.34", "rebind.example": "172.17.0.1", "mixed.example": "93.184.216.34,10.0.0.5" };
  const proxy = createProxy({
    lookup: async (n) => { if (!names[n]) throw new Error("ENOTFOUND"); return names[n].split(",").map((address) => ({ address })); },
    connect: (o) => { dialled.push(o.host); return net.connect(port, "127.0.0.1"); },
  });
  const proxyPort = await listen(proxy);
  const tunnel = (target) => new Promise((resolve) => {
    const req = http.request({ port: proxyPort, host: "127.0.0.1", method: "CONNECT", path: target });
    req.on("connect", (res, sock) => {
      if (res.statusCode !== 200) { sock.destroy(); return resolve(res.statusCode); }
      sock.on("data", (d) => { resolve(String(d)); sock.destroy(); }); sock.write("x");
    });
    req.end();
  });
  assert.equal(await tunnel("good.example:443"), "hello");
  assert.deepEqual(dialled, ["93.184.216.34"]);
  for (const t of ["rebind.example:443", "mixed.example:443", "127.0.0.1:443", "169.254.169.254:80", "[::ffff:10.0.0.1]:443", "good.example:22"]) assert.equal(await tunnel(t), 403, t);
  assert.equal(await tunnel("nowhere.example:443"), 502, "a name that does not exist is not reported as blocked");
  const plain = (url) => new Promise((resolve) => http.get({ port: proxyPort, host: "127.0.0.1", path: url }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(await plain("http://169.254.169.254/latest/meta-data/"), 403);
  assert.equal(await plain("http://localhost:7777/"), 403);
  assert.equal(dialled.length, 1, "nothing private was ever dialled");
  proxy.close(); proxy.closeAllConnections(); site.close();
});

test("the web policy routes the desktop through the proxy", () => {
  const cfg = egressConfig({ WINKIT_COMPUTER_EGRESS: "web" });
  assert.equal(cfg.policy, "web");
  assert.match(proxyEnv(cfg).https_proxy, /winkit-egress-proxy:8888/);
  assert.deepEqual(proxyEnv(egressConfig({ WINKIT_COMPUTER_EGRESS: "open" })), {});
});

/** A hosted MCP search server answering in either wire format. */
function searchServer({ fail = 0, sse = false, schema, text = "Result one https://a.example" } = {}) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => {
    const m = JSON.parse(init.body);
    calls.push([m.method, m.params, init.headers["mcp-session-id"]]);
    if (fail) return { ok: false, status: fail, headers: new Headers(), text: async () => "" };
    const result = m.method === "tools/list" ? { tools: [{ name: "other" }, { name: "web_search_exa", inputSchema: schema || { properties: { query: { type: "string" }, numResults: { type: "number" } }, required: ["query"] } }] }
      : m.method === "tools/call" ? { content: [{ type: "text", text }] } : { protocolVersion: "2025-06-18" };
    const body = JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
    return { ok: true, status: 200, headers: new Headers({ "mcp-session-id": "s1" }), text: async () => (sse ? `event: message\ndata: ${body}\n\n` : body) };
  } };
}
const exa = { id: "exa", url: "https://x.example", tool: /^web_search/ };

for (const sse of [false, true]) test("hosted search works over " + (sse ? "an event stream" : "plain JSON"), async () => {
  const s = searchServer({ sse });
  assert.equal(await callHostedSearch(exa, { query: "cats", count: 3, fetchImpl: s.fetchImpl }), "Result one https://a.example");
  assert.deepEqual(s.calls.map((c) => c[0]), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.deepEqual(s.calls[3][1], { name: "web_search_exa", arguments: { query: "cats", numResults: 3 } });
  assert.equal(s.calls[3][2], "s1");
});

test("arguments follow the schema the service publishes", () => {
  assert.deepEqual(fitArgs({ properties: { objective: { type: "string" }, search_queries: { type: "array" } }, required: ["objective", "search_queries"] }, { query: "q", count: 5 }), { objective: "q", search_queries: ["q"] });
  assert.throws(() => fitArgs({ properties: { query: {}, plan: {} }, required: ["plan"] }, { query: "q", count: 5 }), /changed its inputs/);
  assert.throws(() => readRpc("<html>down</html>", 1), /no answer/);
});

test("the next service is used when one hits its limit, and total failure says what to do", async () => {
  const down = searchServer({ fail: 429 }), up = searchServer({ text: "x".repeat(20_000) });
  const services = [{ ...exa, id: "first", url: "https://first.example" }, { ...exa, id: "second", url: "https://second.example" }];
  const fetchImpl = (u, i) => (u.includes("first") ? down : up).fetchImpl(u, i);
  const r = await searchWeb("cats", { fetchImpl, services });
  assert.equal(r.service, "second");
  assert.equal(r.text.length, 9000);
  assert.equal(r.truncated, true);
  await assert.rejects(searchWeb("cats", { fetchImpl: down.fetchImpl, services }), /first: daily free limit reached.*computer's browser/);
});

test("long pages are read in slices", () => {
  const page = { url: "u", text: "a".repeat(10_000) + "needle" + "b".repeat(10_000) };
  const first = pageSlice(page);
  assert.equal(first.nextOffset, 8000);
  const hit = pageSlice(page, { find: "NEEDLE", chars: 1000 });
  assert.equal(hit.found, true);
  assert.ok(hit.text.includes("needle") && hit.text.length === 1000);
  assert.equal(pageSlice(page, { find: "absent" }).found, false);
  assert.match(pageSlice({ url: "u", text: "" }).note, /real browser/);
});
