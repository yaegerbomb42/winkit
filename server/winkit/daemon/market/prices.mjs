/**
 * What a model costs, with where the number came from and when. The only source
 * is OpenRouter's public model list, which needs no key. A model that is not on
 * it has no price here: unknown is shown as unknown, never as zero or a guess.
 */
import path from "node:path";
import { readJsonStoreSync, writeFileAtomicSync } from "../core/atomic-files.mjs";

export const PRICE_SOURCE = "https://openrouter.ai/api/v1/models";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
/** Providers whose own list price OpenRouter passes through, by API host. */
const VENDOR = { "api.anthropic.com": "anthropic/", "api.openai.com": "openai/", "generativelanguage.googleapis.com": "google/", "api.x.ai": "x-ai/", "api.deepseek.com": "deepseek/", "api.mistral.ai": "mistralai/" };

/** Public list -> { id: [input, output, cacheRead|null, created] } in USD per million tokens. */
export function parsePrices(rows) {
  const models = {};
  for (const m of Array.isArray(rows) ? rows.slice(0, 5000) : []) {
    const per = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v) * 1e6);
    const input = per(m?.pricing?.prompt), output = per(m?.pricing?.completion), cached = per(m?.pricing?.input_cache_read);
    if (typeof m?.id !== "string" || !(input >= 0) || !(output >= 0)) continue;
    models[m.id.slice(0, 160)] = [input, output, cached >= 0 ? cached : null, Number(m.created) || 0];
  }
  return models;
}

const squash = (id) => String(id).toLowerCase().replace(/-\d{8}$/, "").replace(/[._]/g, "-");

export function createPriceBook({ home, fetchImpl = fetch, now = () => Date.now() }) {
  const file = path.join(home, "market", "prices.json");
  let book = null, triedAt = 0, inflight = null;
  const load = () => {
    if (book) return book;
    try { book = readJsonStoreSync(file, { label: "price list" }); } catch { book = null; }
    if (!book || typeof book.models !== "object" || !book.models) book = { fetchedAt: 0, models: {} };
    return book;
  };
  async function refresh() {
    load();
    if (now() - book.fetchedAt < MAX_AGE_MS || now() - triedAt < RETRY_MS) return book;
    triedAt = now();
    inflight ??= (async () => {
      const res = await fetchImpl(PRICE_SOURCE, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
      if (!res.ok) throw new Error("price list answered " + res.status);
      const models = parsePrices((await res.json()).data);
      if (!Object.keys(models).length) throw new Error("price list was empty");
      book = { fetchedAt: now(), models };
      writeFileAtomicSync(file, JSON.stringify(book));
    })().catch((e) => { console.error("prices: " + e.message + "; using " + (book.fetchedAt ? "the last list" : "no prices")); }).finally(() => { inflight = null; });
    await inflight;
    return book;
  }
  const describe = (id) => {
    const row = load().models[id];
    return row ? { id, input: row[0], output: row[1], cacheRead: row[2], source: "OpenRouter public list", asOf: new Date(book.fetchedAt).toISOString().slice(0, 10) } : null;
  };
  return {
    refresh,
    /** Price of a saved route, or null when nobody publishes one we can cite. */
    priceFor({ baseUrl, model }) {
      let host = "";
      try { host = new URL(baseUrl).hostname; } catch { return null; }
      if (host === "openrouter.ai") return describe(model);
      const vendor = VENDOR[host];
      if (!vendor) return null;
      const want = squash(vendor + model);
      const id = Object.keys(load().models).find((k) => !k.includes(":") && squash(k) === want);
      return id ? describe(id) : null;
    },
    /** Newest published model of a family, so the hosted cards never name a retired one. */
    newest(pattern) {
      const hit = Object.entries(load().models).filter(([id, r]) => pattern.test(id) && !id.includes(":") && r[0] > 0).sort((a, b) => b[1][3] - a[1][3])[0];
      return hit ? describe(hit[0]) : null;
    },
  };
}
