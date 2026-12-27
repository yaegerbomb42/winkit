/**
 * Quotes and credit for each owner. One JSON file per owner, written whole and
 * atomically with mode 0600, so a crash leaves the state before or after a step
 * and never between. Balances are always the sum of the entries.
 *
 * Quote life: open -> running -> settled. Holding, settling and refunding are
 * safe to repeat: the second call returns the first one's result.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonStoreSync, writeFileAtomicSync } from "../core/atomic-files.mjs";
import { amountDue, micro, normalizeCustom, usd } from "./quotes.mjs";

export const QUOTE_TTL_MS = 15 * 60 * 1000;
const KEEP_QUOTES = 400, KEEP_OPEN = 20;
export const OUTCOMES = Object.freeze({ verified: "Verified Pass", best: "Best Checkpoint", input: "Needs Input", failed: "Failed", uncertain: "Uncertain" });

export class MarketError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const notFound = () => new MarketError(404, "quote_not_found", "quote not found");
export const promptHash = (p) => crypto.createHash("sha256").update(String(p).trim()).digest("hex");

export function createLedger({ home, now = () => Date.now() }) {
  const dir = path.join(home, "market", "accounts");
  const fileOf = (owner) => path.join(dir, crypto.createHash("sha256").update(String(owner)).digest("hex").slice(0, 32) + ".json");
  const read = (owner) => readJsonStoreSync(fileOf(owner), { label: "credit ledger" }) ?? { owner: String(owner), entries: [], quotes: {} };
  /** Runs one change against fresh state and saves it before anyone sees the result. */
  function change(owner, fn) {
    const data = read(owner);
    const out = fn(data);
    const all = Object.values(data.quotes).sort((a, b) => b.createdAt - a.createdAt);
    const open = all.filter((q) => q.state === "open"), done = all.filter((q) => q.state === "settled");
    for (const q of [...open.slice(KEEP_OPEN), ...done.slice(KEEP_QUOTES)]) delete data.quotes[q.id];
    writeFileAtomicSync(fileOf(owner), JSON.stringify(data));
    return out;
  }
  const own = (data, id) => { const q = Object.hasOwn(data.quotes, String(id)) ? data.quotes[id] : null; if (!q) throw notFound(); return q; };
  const total = (data) => data.entries.reduce((n, e) => n + e.micro, 0);
  const held = (data) => Object.values(data.quotes).reduce((n, q) => n + (q.state === "running" ? q.heldMicro : 0), 0);
  const entry = (data, type, amount, extra) => data.entries.push({ id: crypto.randomUUID(), at: now(), type, micro: amount, ...extra });

  return {
    account(owner) {
      const d = read(owner);
      const h = held(d);
      return {
        balanceUsd: usd(total(d) - h), heldUsd: usd(h),
        entries: d.entries.slice(-50).reverse().map((e) => ({ id: e.id, at: new Date(e.at).toISOString(), type: e.type, usd: usd(e.micro), note: e.note ?? null, quoteId: e.quoteId ?? null })),
      };
    },
    availableMicro: (owner) => { const d = read(owner); return total(d) - held(d); },
    /** Past settled runs, for estimates. */
    history(owner) {
      const rows = Object.values(read(owner).quotes).filter((q) => q.state === "settled" && q.settlement.outcome !== "uncertain");
      return (routeKey, lane, taskType) => rows.filter((q) => q.offer.route && q.offer.route.profileId + "::" + q.offer.route.model === routeKey && q.offer.lane === lane && q.taskType === taskType)
        .map((q) => ({ outcome: q.settlement.outcome, costUsd: q.settlement.actual.costUsd, seconds: q.settlement.actual.seconds }));
    },
    open(owner, { prompt, offers, taskType }) {
      return change(owner, (d) => {
        const id = "q_" + crypto.randomBytes(12).toString("hex");
        const q = { id, state: "open", createdAt: now(), expiresAt: now() + QUOTE_TTL_MS, promptHash: promptHash(prompt), taskType, offers };
        d.quotes[id] = q;
        return { id, expiresAt: new Date(q.expiresAt).toISOString() };
      });
    },
    get(owner, id) {
      const q = own(read(owner), id);
      return { id: q.id, state: q.state === "open" && now() > q.expiresAt ? "expired" : q.state, expiresAt: new Date(q.expiresAt).toISOString(), offers: q.offers ?? null, offer: q.offer ?? null, runId: q.runId ?? null, settlement: q.settlement ?? null };
    },
    /** Takes one offer for one run and, for a paid one, sets its price aside. */
    hold(owner, { id, offerId, prompt, runId, custom = {}, allowFull = false }) {
      return change(owner, (d) => {
        const q = own(d, id);
        if (q.state !== "open") {
          if (q.runId === runId && q.offer?.id === offerId) return q.offer;
          throw new MarketError(409, "quote_used", "This quote already started a run. Ask for a new one.");
        }
        if (now() > q.expiresAt) throw new MarketError(410, "quote_expired", "This quote has expired. Ask for a new one.");
        if (promptHash(prompt) !== q.promptHash) throw new MarketError(409, "quote_mismatch", "This quote is for a different task.");
        const offer = q.offers.find((o) => o.id === offerId);
        if (!offer) throw notFound();
        if (!offer.available) throw new MarketError(409, "offer_unavailable", offer.reason || "This option is not available.");
        const c = normalizeCustom(custom, { allowFull });
        const price = micro(offer.priceUsd);
        // A paid price already covers the work, so a hosted cap can only go down.
        const capUsd = offer.mode === "hosted" ? Math.min(offer.priceUsd, c.capUsd ?? offer.priceUsd) : offer.free ? 0 : c.capUsd ?? offer.capUsd;
        if (!offer.free && !(capUsd > 0)) throw new MarketError(400, "cap_required", "Set a spending limit above $0 for this model, or pick a free one.");
        if (price > total(d) - held(d)) throw new MarketError(402, "credit_needed", `This needs $${usd(price).toFixed(2)} of credit.`);
        Object.assign(q, { state: "running", runId, startedAt: now(), heldMicro: price, offer: { ...offer, ...c, capUsd } });
        delete q.offers;
        return q.offer;
      });
    },
    /** Ends a quote. Charges by the published rule and lets go of the rest. */
    settle(owner, id, { runId, outcome, costUsd = null, seconds = null, tokens = null, reason = null }) {
      return change(owner, (d) => {
        const q = own(d, id);
        if (q.state === "settled") return q.settlement;
        if (q.state !== "running" || q.runId !== runId) throw new MarketError(409, "quote_not_running", "This quote has no such run.");
        if (!Object.hasOwn(OUTCOMES, outcome)) throw new MarketError(400, "bad_outcome", "unknown outcome");
        const due = Math.min(q.heldMicro, amountDue({ mode: q.offer.mode, priceMicro: q.heldMicro, outcome, costUsd }));
        if (due > 0) entry(d, "charge", -due, { quoteId: id, note: OUTCOMES[outcome] });
        q.settlement = {
          quoteId: id, runId, at: new Date(now()).toISOString(), mode: q.offer.mode, title: q.offer.title, model: q.offer.model, lane: q.offer.lane,
          outcome, outcomeLabel: OUTCOMES[outcome], reason, priceUsd: usd(q.heldMicro), chargedUsd: usd(due), returnedUsd: usd(q.heldMicro - due), rule: q.offer.rule,
          predicted: { costUsd: q.offer.mode === "hosted" ? q.offer.priceUsd : q.offer.providerCostUsd, seconds: q.offer.etaSeconds, tokens: q.offer.tokens, basis: q.offer.basis },
          actual: { costUsd, seconds, tokens },
        };
        q.state = "settled";
        return q.settlement;
      });
    },
    /** Admin only at the route. `key` makes a repeated request a no-op. */
    grant(owner, { amountUsd, key, note = "Credit added by the owner" }) {
      const m = micro(amountUsd);
      if (!(m > 0) || m > micro(1000)) throw new MarketError(400, "bad_amount", "amount must be between $0 and $1000");
      if (!/^[\w-]{8,80}$/.test(String(key || ""))) throw new MarketError(400, "bad_key", "a request key is required");
      return change(owner, (d) => { if (!d.entries.some((e) => e.key === key)) entry(d, "credit", m, { key, note: String(note).slice(0, 120) }); return { balanceUsd: usd(total(d) - held(d)) }; });
    },
    /** After a restart: settle runs that left a receipt, and release money held for ones that did not. */
    recover({ receiptFor, isActive }) {
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => /^[0-9a-f]{32}\.json$/.test(f)); } catch (e) { if (e.code !== "ENOENT") throw e; }
      const done = [];
      for (const f of files) {
        const { owner, quotes } = readJsonStoreSync(path.join(dir, f), { label: "credit ledger" });
        for (const q of Object.values(quotes)) {
          if (q.state !== "running" || isActive(q.runId)) continue;
          const r = receiptFor(q.runId);
          done.push(this.settle(owner, q.id, r ? { ...r, runId: q.runId } : { runId: q.runId, outcome: "uncertain", reason: "Winkit restarted before this run reported a result. Nothing was charged and it was not run again." }));
        }
      }
      return done;
    },
  };
}
