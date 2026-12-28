/**
 * Turns a task into offers: who runs it, what it costs, how long it takes, and
 * the limits that will stop it. Pure. Token and time figures are heuristics
 * until enough of the owner's own receipts exist for the same model and kind of
 * task; every offer says which of the two it is showing.
 */
import { AUTONOMY, CALIBRATION_MIN_SAMPLES, LANES, PROOF_LABELS, buildPathCards, classify } from "../loop/preflight.mjs";
import { FREE_TIER } from "../../shared/providers.mjs";

export const HISTORY_MIN = 5;
export const HOSTED_MARGIN = 0.3;
export const PRICE_STEP_USD = 0.5;
export const micro = (usd) => Math.round(Number(usd) * 1e6);
export const usd = (m) => Math.round(m) / 1e6;
const cents = (n) => Math.round(n * 100) / 100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Model turns a lane usually takes; each re-sends the context, so input dominates. */
const TURNS = { scout: 3, fast: 6, balanced: 15, thorough: 40, max: 80 };
const TOKENS_PER_TURN = { input: 18_000, output: 700 };
const SECONDS_PER_TURN = { cloud: 14, local: 90 };
const SIZE = [0.6, 1, 1.8];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "host.docker.internal"]);
export function routeKind({ baseUrl, model, providerId }) {
  let host = "";
  try { host = new URL(baseUrl).hostname; } catch { return "byok"; }
  if (LOCAL_HOSTS.has(host)) return "local";
  if (host === "openrouter.ai") return /(^openrouter\/free$|:free$)/.test(model) ? "free" : "byok";
  return FREE_TIER[providerId]?.status === "free" && FREE_TIER[providerId].freeModels.includes(model) ? "free" : "byok";
}

const median = (list) => { const s = list.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

/** Work, cost and time for one route. `past` is this owner's settled runs on the same model, lane and task type. */
export function estimate({ classification, lane, local, price, past = [] }) {
  const size = SIZE[classification.complexity] ?? 1;
  const turns = Math.max(2, Math.round((TURNS[lane] ?? TURNS.balanced) * size));
  const tokens = { input: turns * TOKENS_PER_TURN.input, output: turns * TOKENS_PER_TURN.output };
  let costUsd = price ? (tokens.input * price.input + tokens.output * price.output) / 1e6 : null;
  let seconds = turns * SECONDS_PER_TURN[local ? "local" : "cloud"];
  const known = past.length >= HISTORY_MIN;
  if (known) {
    const cost = median(past.map((p) => p.costUsd)), time = median(past.map((p) => p.seconds));
    if (cost !== null) costUsd = cost;
    if (time !== null) seconds = time;
  }
  const base = LANES.find((l) => l.id === lane)?.confidence ?? 60;
  const calibrated = past.length >= CALIBRATION_MIN_SAMPLES;
  return {
    turns, tokens: tokens.input + tokens.output, costUsd: costUsd === null ? null : cents(costUsd + 0.004), seconds: Math.round(seconds),
    basis: known ? `Median of your ${past.length} runs` : "Heuristic estimate",
    confidence: calibrated ? Math.round((past.filter((p) => p.outcome === "verified").length / past.length) * 100) : clamp(base - [-4, 0, 9][classification.complexity], 20, 92),
    confidenceLabel: calibrated ? `Passed in your last ${past.length} runs` : "Heuristic estimate",
  };
}

export const hostedPriceUsd = (costUsd) => Math.max(PRICE_STEP_USD, Math.ceil((costUsd * (1 + HOSTED_MARGIN)) / PRICE_STEP_USD - 1e-9) * PRICE_STEP_USD);

export const RULES = Object.freeze({
  hosted: "You pay only for a Verified Pass. A Best Checkpoint costs what it used, never more than half the price. Failed or Needs Input is free.",
  own: "Winkit charges nothing. Your provider bills you as usual.",
  free: "Winkit charges nothing, and neither does this model.",
});

/** What a finished run owes, in micro-dollars. The one place money is decided. */
export function amountDue({ mode, priceMicro, outcome, costUsd }) {
  if (mode !== "hosted") return 0;
  if (outcome === "verified") return priceMicro;
  if (outcome === "best") return Number.isFinite(costUsd) ? Math.min(Math.floor(priceMicro / 2), Math.max(0, micro(costUsd))) : 0;
  return 0; // failed, needs input, uncertain
}

export function normalizeCustom(c = {}, { allowFull = false } = {}) {
  const out = {};
  if (c.capUsd !== "" && c.capUsd != null && Number.isFinite(Number(c.capUsd))) out.capUsd = cents(clamp(Number(c.capUsd), 0, 100));
  if (Number(c.minutes) > 0) out.minutes = clamp(Math.round(Number(c.minutes)), 1, 720);
  if (Object.hasOwn(AUTONOMY, String(c.autonomy))) out.autonomy = c.autonomy === "full" && !allowFull ? "external-ask" : c.autonomy;
  if (c.onTimeout === "best" || c.onTimeout === "pause") out.onTimeout = c.onTimeout;
  return out;
}

function offerFrom({ id, mode, kind, route, label, est, card, priceMicro = 0, price, custom, allowFull, available = true, reason = null, quota = null }) {
  const paidByOwner = mode === "byok" && kind === "byok";
  const cap = mode === "hosted" ? usd(priceMicro) : paidByOwner ? (custom.capUsd || Math.max(0.25, cents((est.costUsd ?? 1) * 2))) : 0;
  return {
    id, mode, free: kind === "free" || kind === "local", ...label, route, available, reason,
    priceUsd: usd(priceMicro), providerCostUsd: mode === "hosted" ? null : kind === "byok" ? est.costUsd : 0,
    priceSource: price ? { source: price.source, asOf: price.asOf } : null, quota,
    tokens: est.tokens, etaSeconds: est.seconds, basis: est.basis, confidence: est.confidence, confidenceLabel: est.confidenceLabel,
    capUsd: cap, minutes: custom.minutes ?? Math.max(5, Math.ceil((est.seconds * 2) / 60)),
    autonomy: custom.autonomy ?? (allowFull ? "full" : "external-ask"), onTimeout: custom.onTimeout ?? "best",
    lane: card.lane, proof: card.proof === "constraints" ? "Meets the brief, you pick" : PROOF_LABELS[card.proof],
    escalation: card.escalation, rule: mode === "hosted" ? RULES.hosted : kind === "byok" ? RULES.own : RULES.free,
  };
}

/**
 * @param routes saved models: [{ profileId, providerId, provider, model, baseUrl, hasKey }]
 * @param hosted configured hosted routes, same shape, run on Winkit's keys
 * @param history (route, lane, taskType) => past settled runs
 */
export function buildOffers({ prompt, lane = "balanced", routes = [], hosted = [], showcase = [], priceFor, history = () => [], custom = {}, allowFull = false, balanceMicro = 0 }) {
  const classification = classify(prompt);
  const card = buildPathCards(classification).find((c) => c.lane === lane) ?? buildPathCards(classification).find((c) => c.lane === "balanced");
  const key = (r) => r.profileId + "::" + r.model;
  const own = routes.filter((r) => r.model).map((r) => {
    const kind = routeKind(r), local = kind === "local", price = kind === "byok" ? priceFor(r) : null;
    const est = estimate({ classification, lane: card.lane, local, price, past: history(key(r), card.lane, classification.taskType) });
    const ready = local || r.hasKey;
    return offerFrom({
      id: (local ? "local:" : "byok:") + key(r), mode: local ? "local" : "byok", kind, route: { profileId: r.profileId, model: r.model }, est, card, price, custom, allowFull,
      label: { title: r.provider, model: r.model }, available: ready, reason: ready ? null : "This model has no key saved",
      quota: local ? "Runs on your machine. No quota." : kind === "free" ? `About ${est.turns} free requests` : null,
    });
  });
  // What your own runs proved first, then cheapest, then quickest.
  const proven = (o) => (o.basis === "Heuristic estimate" ? -1 : o.confidence);
  const spend = (o) => o.providerCostUsd ?? 1;
  own.sort((a, b) => Number(b.available) - Number(a.available) || proven(b) - proven(a) || spend(a) - spend(b) || a.etaSeconds - b.etaSeconds || a.id.localeCompare(b.id));

  const sell = (r, price, open, reason) => {
    const est = estimate({ classification, lane: card.lane, local: false, price, past: open ? history(key(r), card.lane, classification.taskType) : [] });
    const priceMicro = micro(hostedPriceUsd(est.costUsd));
    const short = open && balanceMicro < priceMicro;
    return offerFrom({ id: "hosted:" + key(r), mode: "hosted", kind: "hosted", route: open ? { profileId: r.profileId, model: r.model } : null, est, card, price, priceMicro, custom, allowFull,
      label: { title: r.provider, model: r.model }, available: open && !short, reason: open ? (short ? `Needs $${usd(priceMicro).toFixed(2)} of credit` : null) : reason });
  };
  const selling = hosted.map((r) => [r, priceFor(r)]).filter(([, p]) => p).map(([r, p]) => sell(r, p, true, null));
  const shown = selling.length ? selling : showcase.filter((s) => s.price).map((s) => sell({ profileId: "winkit", model: s.price.id, provider: s.name }, s.price, false, "Not open yet"));
  const offers = [...own.slice(0, 24), ...shown.slice(0, 4)];
  const recommended = offers.find((o) => o.available)?.id ?? null;
  return { classification: { taskType: classification.taskType, kind: classification.kind, external: classification.external }, lane: card.lane, laneName: card.name, offers, recommended };
}
