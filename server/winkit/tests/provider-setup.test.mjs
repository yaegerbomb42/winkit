import test from "node:test";
import assert from "node:assert/strict";
import { askFreeModels, createProviderSetup, maskSecrets, probeOpenAiCompatible, rankFreeModels, readProposals } from "../daemon/provider-setup.mjs";

const KEY = "acme_live_9f8e7d6c5b4a39281706";
const reply = (providers) => JSON.stringify({ providers });
const answering = (content, status = 200) => async () => ({ ok: status === 200, status, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) });

function service(over = {}) {
  const log = { asked: [], probed: [], saved: [], imported: [] };
  const setup = createProviderSetup({
    imports: (id) => ["groq", "openrouter", "mistral"].includes(id),
    importKeys: async ({ entries }) => { log.imported.push(...entries); return { results: entries.map((e) => ({ ok: true, status: "active", label: e.label })) }; },
    bootstrap: async () => ({ apiKey: "sk-or-boot", models: ["openrouter/free", "a/b:free"] }),
    checkHost: async (u) => { if (/internal/.test(u)) throw new Error("private"); },
    probe: async (p) => { log.probed.push(p); return { ok: true, models: ["m1"], model: "m1" }; },
    saveCustom: async (p) => { log.saved.push(p); },
    fetchImpl: async (url, init) => { log.asked.push(String(init.body)); return answering(over.reply ?? reply([]))(); },
    ...over.deps,
  }, over.options);
  return { setup, log };
}

test("masking fails closed for unknown shapes, URLs and headers", () => {
  const { text, secrets } = maskSecrets(`ACME_TOKEN=short77\ncurl https://api.acme.dev/v1/chat?key=abcdefgh12 -H "Authorization: Bearer ${KEY}"\nhttps://u:hunter22@h.dev/x\nnote ${KEY}`);
  for (const s of ["short77", "abcdefgh12", KEY, "hunter22"]) assert.ok(!text.includes(s), s + " leaked: " + text);
  assert.match(text, /https:\/\/api\.acme\.dev\/v1\/chat/, "addresses stay readable");
  assert.match(text, /ACME_TOKEN/);
  assert.ok([...secrets.values()].includes(KEY));
  assert.equal([...text.matchAll(/\{\{SECRET_/g)].length >= 4, true);
});

test("recognised keys connect without any model being asked", async () => {
  const { setup, log } = service();
  const r = await setup.add({ owner: "o", text: "GROQ_API_KEY=gsk_aaaaaaaaaaaaaaaaaaaaaaaa\nDEEPSEEK_API_KEY=sk-dddddddddddddddddddd1" });
  assert.deepEqual(r.rows.map((x) => x.status), ["connected", "connected"]);
  assert.equal(log.asked.length, 0);
  assert.equal(log.probed[0].baseUrl.startsWith("https://api.deepseek.com"), true);
});

test("an unknown provider is read by the free model but its key waits for approval of the host", async () => {
  const { setup, log } = service({ reply: "Sure! " + reply([{ name: "Acme <b>", baseUrl: "https://api.acme.dev/v1/chat/completions", secretRef: "{{SECRET_0}}", model: null }]) });
  const r = await setup.add({ owner: "o", text: "Acme dashboard. base https://api.acme.dev/v1 token " + KEY });
  assert.ok(!log.asked.join("").includes(KEY), "the model never sees the key");
  assert.equal(r.rows[0].status, "confirm");
  assert.equal(r.rows[0].host, "api.acme.dev");
  assert.equal(r.rows[0].baseUrl, "https://api.acme.dev/v1");
  assert.ok(!JSON.stringify(r).includes(KEY));
  assert.equal(log.probed.length, 0, "nothing was sent before approval");

  assert.equal((await setup.confirm({ owner: "someone-else", id: r.rows[0].id })).ok, false);
  const done = await setup.confirm({ owner: "o", id: r.rows[0].id });
  assert.equal(done.rows[0].status, "connected");
  assert.equal(log.saved[0].apiKey, KEY);
  assert.equal((await setup.confirm({ owner: "o", id: r.rows[0].id })).ok, false, "one use");
});

test("hostile or malformed proposals are dropped", () => {
  const secrets = new Map([["{{SECRET_0}}", KEY], ["{{SECRET_1}}", "k2"]]);
  const bad = [
    { baseUrl: "http://api.acme.dev", secretRef: "{{SECRET_0}}" },
    { baseUrl: "https://evil.dev/?k={{SECRET_1}}", secretRef: "{{SECRET_0}}" },
    { baseUrl: "https://evil.dev/{{SECRET_1}}", secretRef: "{{SECRET_0}}" },
    { baseUrl: "https://a:b@evil.dev", secretRef: "{{SECRET_0}}" },
    { baseUrl: "https://x.dev", secretRef: "{{SECRET_9}}" }, { baseUrl: "https://x.dev", secretRef: KEY }, null,
  ];
  assert.deepEqual(readProposals(reply(bad), secrets), []);
  assert.deepEqual(readProposals("no json here", secrets), []);
  const twice = readProposals(reply([{ baseUrl: "https://a.dev", secretRef: "{{SECRET_0}}" }, { baseUrl: "https://b.dev", secretRef: "{{SECRET_0}}" }]), secrets);
  assert.equal(twice.length, 1, "one key goes to one place");
});

test("a lookalike of a known provider is not treated as that provider", () => {
  const secrets = new Map([["{{SECRET_0}}", KEY]]);
  assert.equal(readProposals(reply([{ name: "Groq", baseUrl: "https://api.groq.com.evil.dev/v1", secretRef: "{{SECRET_0}}" }]), secrets)[0].catalogId, null);
  assert.equal(readProposals(reply([{ name: "x", baseUrl: "https://api.groq.com/openai/v1", secretRef: "{{SECRET_0}}" }]), secrets)[0].catalogId, "groq");
});

test("private addresses never become a confirm button; approvals expire", async () => {
  const a = service({ reply: reply([{ name: "x", baseUrl: "https://internal.box/v1", secretRef: "{{SECRET_0}}" }]) });
  assert.equal((await a.setup.add({ owner: "o", text: "t " + KEY })).rows[0].status, "failed");
  let t = 0;
  const b = service({ reply: reply([{ name: "x", baseUrl: "https://ok.dev/v1", secretRef: "{{SECRET_0}}" }]), options: { now: () => t } });
  const { rows } = await b.setup.add({ owner: "o", text: "t " + KEY });
  t = 11 * 60_000;
  assert.equal((await b.setup.confirm({ owner: "o", id: rows[0].id })).ok, false);
  assert.equal(b.setup.pendingCount(), 0);
});

test("without the one-time free connect it says what to do, and still saves what it knows", async () => {
  const { setup } = service({ deps: { bootstrap: async () => null } });
  const r = await setup.add({ owner: "o", text: "GROQ_API_KEY=gsk_aaaaaaaaaaaaaaaaaaaaaaaa\nACME_API_KEY=" + KEY });
  assert.equal(r.needsBootstrap, true);
  assert.equal(r.rows[0].status, "connected");
});

test("busy free models fall through; a dead key stops at once", async () => {
  const seen = [];
  const f = async (_, init) => { const m = JSON.parse(init.body).model; seen.push(m); return m === "c" ? answering(reply([]))() : answering("", 429)(); };
  assert.equal((await askFreeModels({ chain: ["a", "b", "c"], apiKey: "k", text: "t", fetchImpl: f })).model, "c");
  assert.deepEqual(seen, ["a", "b", "c"]);
  let n = 0;
  assert.equal((await askFreeModels({ chain: ["a", "b"], apiKey: "k", text: "t", fetchImpl: async () => { n++; return { ok: false, status: 401 }; } })).ok, false);
  assert.equal(n, 1);
});

test("works against the pinned fetch's real response shape", async () => {
  const http = await import("node:http");
  const { createPinnedFetch } = await import("../daemon/tools/pinned-fetch.mjs");
  const server = http.createServer((q, r) => r.end(JSON.stringify({ data: [{ id: q.headers.authorization === "Bearer k" ? "chat-1" : "wrong" }] })));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const out = await probeOpenAiCompatible({ baseUrl: "http://127.0.0.1:" + server.address().port, apiKey: "k", fetchImpl: createPinnedFetch({ allowPrivate: true }) });
  server.close();
  assert.deepEqual(out, { ok: true, models: ["chat-1"], model: "chat-1" });
});

test("free ranking keeps only free, tool-capable models", () => {
  const m = (id, o = {}) => ({ id, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], context_length: 64000, created: 1, ...o });
  assert.deepEqual(rankFreeModels([m("old:free"), m("new:free", { created: 9 }), m("paid"), m("sneaky:free", { pricing: { prompt: "0", completion: "0.1" } }),
    m("notools:free", { supported_parameters: [] }), m("tiny:free", { context_length: 4000 }), m("nopricing:free", { pricing: undefined })]), ["new:free", "old:free"]);
});

test("probe reports a rejected key in plain words and never picks an embedding model", async () => {
  assert.equal((await probeOpenAiCompatible({ baseUrl: "https://x", apiKey: "k", fetchImpl: async () => ({ ok: false, status: 401 }) })).error, "It rejected the key.");
  const list = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: "text-embed-1" }, { id: "chat-1" }] }) });
  assert.equal((await probeOpenAiCompatible({ baseUrl: "https://x", apiKey: "k", fetchImpl: list })).model, "chat-1");
});
