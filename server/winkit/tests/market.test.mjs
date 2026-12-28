import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLedger, QUOTE_TTL_MS } from "../daemon/market/ledger.mjs";
import { createPriceBook, parsePrices } from "../daemon/market/prices.mjs";
import { amountDue, buildOffers, estimate, hostedPriceUsd, micro, normalizeCustom, routeKind } from "../daemon/market/quotes.mjs";
import { classify } from "../daemon/loop/preflight.mjs";

const PROMPT = "Fix the failing unit tests in the parser";
const sonnet = { id: "anthropic/claude-sonnet-x", input: 3, output: 15, cacheRead: 0.3, source: "OpenRouter public list", asOf: "2026-12-27" };
const home = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "wk-market-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const paid = { profileId: "p1", providerId: "anthropic", provider: "Claude", model: "claude-sonnet-x", baseUrl: "https://api.anthropic.com", hasKey: true };
const ollama = { profileId: "o1", providerId: "ollama", provider: "Ollama", model: "qwen", baseUrl: "http://localhost:11434/v1", hasKey: false };
const freeOr = { profileId: "f1", providerId: "openrouter", provider: "OpenRouter", model: "openrouter/free", baseUrl: "https://openrouter.ai/api/v1", hasKey: true };
const quote = (extra = {}) => buildOffers({ prompt: PROMPT, routes: [paid, ollama, freeOr], priceFor: () => sonnet, ...extra });
const hostedOffers = (balanceMicro) => quote({ routes: [], hosted: [paid], balanceMicro });

test("quote math: tokens times list price, plus margin, in whole steps", () => {
  const e = estimate({ classification: { ...classify(PROMPT), complexity: 1 }, lane: "balanced", local: false, price: sonnet });
  assert.equal(e.tokens, 15 * 18_700);
  assert.equal(e.costUsd, 0.97); // 270k in at $3, 10.5k out at $15, rounded up to a cent
  assert.equal(e.confidenceLabel, "Heuristic estimate");
  assert.equal(hostedPriceUsd(0.97), 1.5);
  assert.equal(hostedPriceUsd(0.01), 0.5);
  assert.equal(estimate({ classification: classify(PROMPT), lane: "balanced", local: false, price: null }).costUsd, null, "no price stays unknown");
});

test("own receipts replace the heuristic, and confidence waits for 20 of them", () => {
  const past = (n) => Array.from({ length: n }, (_, i) => ({ outcome: i % 4 ? "verified" : "failed", costUsd: 0.2, seconds: 90 }));
  const at = (n) => estimate({ classification: classify(PROMPT), lane: "balanced", local: false, price: sonnet, past: past(n) });
  assert.equal(at(4).basis, "Heuristic estimate");
  assert.equal(at(5).seconds, 90);
  assert.equal(at(5).confidenceLabel, "Heuristic estimate");
  assert.equal(at(20).confidence, 75);
  assert.match(at(20).confidenceLabel, /last 20 runs/);
});

test("offers: own keys and local models carry no Winkit fee and say who bills", () => {
  const { offers, recommended } = quote();
  const by = Object.fromEntries(offers.map((o) => [o.title, o]));
  assert.equal(by.Claude.priceUsd, 0);
  assert.ok(by.Claude.providerCostUsd > 0);
  assert.match(by.Claude.rule, /provider bills you/);
  assert.equal(by.Ollama.mode, "local");
  assert.equal(by.Ollama.providerCostUsd, 0);
  assert.equal(by.Ollama.available, true, "a local model needs no key");
  assert.equal(recommended, by.OpenRouter.id, "free and quicker than local comes first");
  assert.equal(JSON.stringify(offers).includes("baseUrl"), false);
});

test("offers: a hosted model that is not configured is shown closed, never for sale", () => {
  const o = quote({ routes: [], showcase: [{ name: "Claude", price: sonnet }, { name: "Gemini", price: null }] });
  assert.equal(o.offers.length, 1, "no published price, no card");
  assert.equal(o.offers[0].available, false);
  assert.equal(o.offers[0].route, null);
  assert.equal(o.recommended, null);
  assert.match(hostedOffers(0).offers[0].reason, /of credit/);
});

test("free is only what is known to be free", () => {
  assert.equal(routeKind(freeOr), "free");
  assert.equal(routeKind({ ...freeOr, model: "openai/gpt-x" }), "byok");
  assert.equal(routeKind(ollama), "local");
  assert.equal(routeKind({ baseUrl: "https://localhost.evil.com/v1", model: "x" }), "byok");
});

test("what is owed: full price only for a pass, at most half for a checkpoint, else nothing", () => {
  const due = (outcome, costUsd, mode = "hosted") => amountDue({ mode, priceMicro: micro(1.5), outcome, costUsd });
  assert.equal(due("verified", 9), micro(1.5));
  assert.equal(due("best", 0.2), micro(0.2));
  assert.equal(due("best", 5), micro(0.75));
  assert.equal(due("best", null), 0);
  for (const o of ["failed", "input", "uncertain"]) assert.equal(due(o, 5), 0);
  assert.equal(due("verified", 1, "byok"), 0);
});

test("custom limits are clamped, and Autopilot is the owner's to choose", () => {
  assert.deepEqual(normalizeCustom({ capUsd: 1e9, minutes: 1e9, autonomy: "full", onTimeout: "pause" }), { capUsd: 100, minutes: 720, autonomy: "external-ask", onTimeout: "pause" });
  assert.equal(normalizeCustom({ autonomy: "full" }, { allowFull: true }).autonomy, "full");
  assert.deepEqual(normalizeCustom({ capUsd: "x", minutes: -4, autonomy: "constructor", onTimeout: "?" }), {});
});

test("escrow: hold, settle and refund each happen once however often they are asked", (t) => {
  const l = createLedger({ home: home(t) });
  l.grant("a", { amountUsd: 5, key: "grant-0001" });
  l.grant("a", { amountUsd: 5, key: "grant-0001" });
  assert.equal(l.account("a").balanceUsd, 5);
  const offers = hostedOffers(micro(5)).offers, price = offers[0].priceUsd;
  const run = (outcome, costUsd) => {
    const { id } = l.open("a", { prompt: PROMPT, offers, taskType: "code" }), runId = "run-" + id;
    const hold = () => l.hold("a", { id, offerId: offers[0].id, prompt: PROMPT, runId });
    hold(); hold();
    assert.equal(l.account("a").heldUsd, price);
    assert.throws(() => l.hold("a", { id, offerId: offers[0].id, prompt: PROMPT, runId: "other" }), { code: "quote_used" });
    const first = l.settle("a", id, { runId, outcome, costUsd, seconds: 60, tokens: 10 });
    assert.deepEqual(l.settle("a", id, { runId, outcome: "verified", costUsd: 9 }), first, "a second settlement changes nothing");
    assert.equal(first.chargedUsd + first.returnedUsd, first.priceUsd);
    return first;
  };
  assert.equal(run("failed", 0.4).chargedUsd, 0);
  assert.equal(l.account("a").balanceUsd, 5);
  assert.equal(run("best", 0.1).chargedUsd, 0.1);
  assert.equal(run("verified", 0.4).chargedUsd, price);
  assert.equal(l.account("a").balanceUsd, Math.round((4.9 - price) * 100) / 100);
  assert.equal(l.account("a").heldUsd, 0);
});

test("two holds cannot spend the same credit", (t) => {
  const l = createLedger({ home: home(t) });
  const offers = hostedOffers(micro(100)).offers;
  l.grant("a", { amountUsd: offers[0].priceUsd, key: "grant-0001" });
  const ids = [1, 2].map(() => l.open("a", { prompt: PROMPT, offers, taskType: "code" }).id);
  l.hold("a", { id: ids[0], offerId: offers[0].id, prompt: PROMPT, runId: "r1" });
  assert.throws(() => l.hold("a", { id: ids[1], offerId: offers[0].id, prompt: PROMPT, runId: "r2" }), { status: 402 });
});

test("a quote belongs to one owner, one task and fifteen minutes", (t) => {
  let now = 1e12;
  const l = createLedger({ home: home(t), now: () => now });
  const { offers } = quote();
  const id = l.open("a", { prompt: PROMPT, offers, taskType: "code" }).id;
  const take = (owner, o = {}) => () => l.hold(owner, { id, offerId: offers[0].id, prompt: PROMPT, runId: "r", ...o });
  assert.throws(() => l.get("b", id), { status: 404 });
  assert.throws(take("b"), { status: 404 });
  assert.throws(() => l.get("a", "__proto__"), { status: 404 });
  assert.throws(take("a", { prompt: "something bigger" }), { code: "quote_mismatch" });
  assert.throws(take("a", { offerId: "hosted:none" }), { status: 404 });
  now += QUOTE_TTL_MS + 1;
  assert.throws(take("a"), { status: 410 });
});

test("own-key runs need a real cap; a hosted cap can only be lowered", (t) => {
  const l = createLedger({ home: home(t) });
  l.grant("a", { amountUsd: 50, key: "grant-0001" });
  const hold = (offers, o, custom) => l.hold("a", { id: l.open("a", { prompt: PROMPT, offers, taskType: "code" }).id, offerId: o.id, prompt: PROMPT, runId: "r" + Math.random(), custom });
  const claude = quote().offers.find((o) => o.title === "Claude");
  assert.throws(() => hold([claude], claude, { capUsd: 0 }), { code: "cap_required" });
  assert.equal(hold([claude], claude, { capUsd: 0.4 }).capUsd, 0.4);
  const h = hostedOffers(micro(50)).offers[0];
  assert.equal(hold([h], h, { capUsd: 99 }).capUsd, h.priceUsd);
});

test("restart: a receipt settles the run; no receipt means uncertain, refunded, not repeated", (t) => {
  const dir = home(t), l = createLedger({ home: dir });
  l.grant("a", { amountUsd: 10, key: "grant-0001" });
  const offers = hostedOffers(micro(10)).offers;
  for (const r of ["done", "lost", "alive"]) l.hold("a", { id: l.open("a", { prompt: PROMPT, offers, taskType: "code" }).id, offerId: offers[0].id, prompt: PROMPT, runId: r });
  const again = createLedger({ home: dir });
  const deps = { isActive: (id) => id === "alive", receiptFor: (id) => (id === "done" ? { outcome: "verified", costUsd: 0.3, seconds: 5, tokens: 1 } : null) };
  assert.deepEqual(again.recover(deps).map((s) => [s.runId, s.outcome, s.chargedUsd]).sort(), [["done", "verified", offers[0].priceUsd], ["lost", "uncertain", 0]]);
  assert.deepEqual(again.recover(deps), []);
  assert.equal(again.account("a").heldUsd, offers[0].priceUsd, "the live run keeps its hold");
});

test("the ledger file is private, and a damaged one is an error rather than an empty balance", (t) => {
  const dir = home(t), l = createLedger({ home: dir });
  l.grant("a@b.c", { amountUsd: 1, key: "grant-0001" });
  const accounts = path.join(dir, "market", "accounts"), [name] = fs.readdirSync(accounts), file = path.join(accounts, name);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!name.includes("@"));
  l.open("a@b.c", { prompt: "secret plan sk-ant-123", offers: [], taskType: "code" });
  assert.ok(!fs.readFileSync(file, "utf8").includes("secret plan"), "the task text is never stored");
  fs.writeFileSync(file, "{");
  assert.throws(() => l.account("a@b.c"), { code: "store_corrupt" });
});

test("prices: only published ones, with source and date, kept when the list is down", async (t) => {
  const rows = [{ id: "anthropic/claude-sonnet-4.5", created: 2, pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" } },
    { id: "google/gemini-3-flash", created: 3, pricing: { prompt: "0", completion: "0" } }, { id: "bad", pricing: { prompt: "-1", completion: "x" } }];
  assert.equal(Object.keys(parsePrices(rows)).length, 2);
  const dir = home(t);
  let now = Date.UTC(2026, 11, 27), up = true;
  const make = () => createPriceBook({ home: dir, now: () => now, fetchImpl: async () => { if (!up) throw new Error("down"); return { ok: true, json: async () => ({ data: rows }) }; } });
  await make().refresh();
  up = false; now += 3 * 24 * 3600e3;
  const b = make();
  await b.refresh();
  assert.deepEqual(b.priceFor({ baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" }), { id: "anthropic/claude-sonnet-4.5", input: 3, output: 15, cacheRead: 0.3, source: "OpenRouter public list", asOf: "2026-12-27" });
  assert.equal(b.priceFor({ baseUrl: "https://api.groq.com/openai/v1", model: "claude-sonnet-4-5" }), null, "another host may charge something else");
  assert.equal(b.newest(/^google\//), null, "a free listing is not a hosted price");
});
