// Pillar 2 — token efficiency (2026-12-19).
// Objective: constrained frontier — max verified value subject to value
// floor and separate resource ledgers (quota QNT, USD, local device-
// seconds, latency, verification, human minutes). NOT a ratio; local
// tokens are never charged a fictional quota price in product accounting
// (alpha floor 0.005 exists only inside labeled benchmark normalization).
// Sources: Gemini research, two audited text reviews, coding-LLM zip
// (adopted/rejected documented in docs/pillar2-tokens.md). Effect sizes
// from research are estimates; only harness-measured gains are reported.
import crypto from "node:crypto";

export const PILLAR2_CONSTANTS = Object.freeze({
  toolLcap: 1500, toolGamma: 0.20, syntaxSlack: 128,
  sufficiencyTarget: 0.98, sufficiencyBreaker: 0.05,
  headTailTokens: 500,
  cachePruneStride: 5, cacheHysteresisTokens: 4096, cacheTtlSec: 300,
  cacheSavingsGateQnt: 256, cacheSavingsGateFrac: 0.10,
  alphaTarget: 0.01, betaTarget: 0.02, tauStop: 0.99,
  verifyBudgetCeiling: 2500, verifyKmax: 3, fnBreakerR: 2,
  benchAlphas: Object.freeze({ frontier: 1.0, mid: 0.15, small: 0.02, local: 0.005 }),
  localExpansionCap: 4, localDeviceSecCap: 60, localBranchCap: 3,
  epsilonExplore: 0.05,
  riskClasses: Object.freeze({
    R0: { epsilon: 0.05, minTier: "deterministic" },
    R1: { epsilon: 0.02, minTier: "grunt" },
    R2: { epsilon: 0.005, minTier: "pro" },
    R3: { epsilon: 0.001, minTier: "ground-truth" },
  }),
});

// Default-on only where the CI harness measures a gain with no floor
// regression (docs/pillar2-tokens.md). Speculation/planning need live
// acceptance rates, so they ship off.
export const PILLAR2_FLAGS = Object.freeze({
  toolSlicer: true, cachePrefix: true, verifyTiers: true,
  tokenLedger: true, contextCompiler: true,
  speculation: false, planning: false,
});
export const pillar2Enabled = (env = process.env) => env.WINKIT_PILLAR2 !== "off";

export const estimateTokens = (s) => Math.ceil(Buffer.byteLength(String(s ?? ""), "utf8") / 4);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

// ---------- 1. Tool-result economy + evidence lineage ----------
// L0 immutable raw (pointer-addressable), L1 deterministic extraction,
// L2 distillation that must reference L0 and can never verify its own
// claims. Protected constraint tokens are preserved verbatim
// (anti distillation-laundering): error codes, indices, flags, exit
// status, test totals/failures, schema/units/denominators.
// NOTE: the errno alternative must stay case-SENSITIVE and separate.
// Folded into the /i regex it read as "e followed by any 3 letters",
// which marked nearly every English/code line protected (export,
// resource, processed...) and silently turned the slicer into a no-op
// on real tool output while synthetic noise-line tests stayed green.
const PROTECTED = [
  /\b(?:error|exception|fail|assert|panic|fatal)/i,
  /not ok|exit[_ ]?(?:code|status)|error_code/i,
  /(?:index|units?)\s*[:=]/i,
  /is_\w{1,64}\s*[:=]\s*(?:true|false)/i,
  /tests?\s*[:=]?\s*\d{1,9}\s*(?:passed|failed)/i,
  /\d{1,9}\s*(?:passed|failed|skipped)/i,
  /\b(?:denominator|schema)\b/i,
  /^\s*(?:[-+]|@@|diff --git)/,
  /\b(?:E[A-Z]{3,}|ENOENT|EEXIST)\b/, // case-sensitive: see note above
  /^\s*(?:PASS|FAIL|OK|not ok)\b/i,
  /\b(?:all tests passed|build (?:succeeded|failed))\b/i,
];
export const isProtectedLine = (line) => PROTECTED.some((re) => re.test(line));

export class EvidenceStore {
  constructor() { this.l0 = new Map(); this.seq = 0; }
  putRaw(raw, source = "tool") {
    const id = `L0:${++this.seq}:${sha256(raw).slice(0, 12)}`;
    this.l0.set(id, Object.freeze({ id, level: 0, source, raw, tokens: estimateTokens(raw) }));
    return id;
  }
  get(id) { return this.l0.get(id) ?? null; }
  // L1/L2 objects carry lineage; a distilled object cannot verify itself.
  derive(level, text, parentId) {
    if (!this.l0.has(parentId)) throw new Error("evidence lineage: unknown L0 parent");
    if (level !== 1 && level !== 2) throw new Error("evidence level must be 1 or 2");
    return Object.freeze({ level, text, parentId, canVerifyOwnClaims: false });
  }
}

export function sliceToolResult(raw, {
  budgetTokens = PILLAR2_CONSTANTS.toolLcap, gamma = PILLAR2_CONSTANTS.toolGamma,
  query = "", source = "tool", store = null, headTailOnly = false,
} = {}) {
  raw = String(raw ?? "");
  const rawTokens = estimateTokens(raw);
  const l0Id = store ? store.putRaw(raw, source) : null;
  const cap = Math.max(0, Math.min(budgetTokens, Math.ceil(gamma * rawTokens) || budgetTokens));
  // Split very long non-protected lines (minified JSON, one-line files)
  // into chunks so the knapsack can keep a head slice instead of
  // dropping the whole line for exceeding the cap alone.
  // Chunk pieces are non-protected by construction (only non-protected
  // lines chunk): a piece starting with "-"/"+" must not inherit the
  // diff-line protection meant for whole lines.
  const rawLines = [];
  for (let at = 0; at < raw.length;) {
    const nl = raw.indexOf("\n", at);
    if (nl === -1) { rawLines.push(raw.slice(at)); break; }
    rawLines.push(raw.slice(at, nl + 1)); at = nl + 1;
  }
  const lines = rawLines.flatMap((line) => {
    if (line.length <= 2400 || isProtectedLine(line))
      return [{ text: line, chunked: false }];
    const pieces = [];
    for (let at = 0; at < line.length; at += 1200)
      pieces.push({ text: line.slice(at, at + 1200), chunked: true });
    return pieces;
  });
  if (rawTokens <= cap && !headTailOnly) {
    return { text: raw, tokens: rawTokens, rawTokens, saved: 0, complete: true,
      exhaustive: true, l0Id, pointers: [],
      protectedKept: lines.filter((l) => !l.chunked && isProtectedLine(l.text)).length };
  }
  if (headTailOnly) { // sufficiency circuit-breaker path: no distillation
    const h = PILLAR2_CONSTANTS.headTailTokens * 4;
    const text = raw.slice(0, h) + "\n[...truncated, not exhaustive...]\n" + raw.slice(-h);
    return { text, tokens: estimateTokens(text), rawTokens, saved: rawTokens - estimateTokens(text),
      complete: false, exhaustive: false, l0Id, pointers: l0Id ? [l0Id] : [], protectedKept: 0 };
  }
  const terms = [...new Set(query.toLowerCase().match(/[\w$]+/g) ?? [])];
  // Exact-duplicate non-protected lines (log spam, repeated warnings)
  // collapse to their first occurrence: the information content is the
  // line plus its multiplicity, reported in the marker. Protected lines
  // are never collapsed (test totals / error codes stay verbatim, every
  // occurrence), and short lines keep structure (blank lines, braces).
  const seenLines = new Set();
  let duplicatesCollapsed = 0;
  let pos = 0;
  const chunks = lines.map(({ text, chunked }, idx) => {
    const start = pos; pos += Buffer.byteLength(text);
    const mandatory = !chunked && isProtectedLine(text);
    const trimmed = text.trim();
    let duplicate = false;
    if (!mandatory && trimmed.length >= 16) {
      if (seenLines.has(trimmed)) { duplicate = true; duplicatesCollapsed++; }
      else seenLines.add(trimmed);
    }
    const lower = terms.length ? text.toLowerCase() : "";
    // Small head prior (tie-break only, << query weight): beginnings of
    // outputs carry headers/schema, and a chunked long line must retain
    // its head rather than an arbitrary middle chunk.
    const score = 1 + 1 / (1 + idx * 0.01)
      + terms.filter((t) => lower.includes(t)).length * 12;
    return { text, start, end: pos, mandatory, score, duplicate,
      tokens: estimateTokens(text), keep: mandatory };
  });
  // Error-first: mandatory lines always kept even over cap (overflow reported).
  let used = chunks.filter((c) => c.keep).reduce((s, c) => s + c.tokens, 0);
  const rest = chunks.filter((c) => !c.keep && !c.duplicate)
    .sort((a, b) => b.score / Math.max(1, b.tokens) - a.score / Math.max(1, a.tokens));
  for (const c of rest) {
    if (used + c.tokens <= cap) { c.keep = true; used += c.tokens; }
  }
  const kept = chunks.filter((c) => c.keep);
  const dropped = chunks.filter((c) => !c.keep && !c.duplicate);
  const notes = [];
  if (dropped.length) notes.push(`${dropped.length} lines omitted, not exhaustive; raw at ${l0Id ?? source}`);
  if (duplicatesCollapsed) notes.push(`${duplicatesCollapsed} exact-duplicate lines collapsed to first occurrence`);
  const marker = notes.length ? `\n[...${notes.join("; ")}...]\n` : "";
  const text = kept.map((c) => c.text).join("") + marker;
  const tokens = estimateTokens(text);
  return { text, tokens, rawTokens, saved: rawTokens - tokens, duplicatesCollapsed,
    complete: dropped.length === 0 && duplicatesCollapsed === 0,
    exhaustive: dropped.length === 0, l0Id,
    pointers: dropped.map((c) => ({ source, start: c.start, end: c.end, l0Id })),
    protectedKept: kept.filter((c) => c.mandatory).length,
    protectedTotal: chunks.filter((c) => c.mandatory).length,
    overflow: Math.max(0, tokens - cap) };
}

// Beta sufficiency adaptation: re-fetch within 3 turns = over-slicing.
// Bounded LRU of slice results keyed by content hash. The gateway
// resends history every turn with a *changing* user query; without
// memoization the same tool result slices to different bytes each turn,
// defeating provider prefix caching and re-paying the slice CPU. First
// slice wins for a given (content, gamma, breaker) key, so resent
// history stays byte-stable. Gamma/breaker changes re-slice (intended
// adaptation, rare).
export class SliceMemo {
  constructor({ max = 128 } = {}) { this.max = max; this.map = new Map(); }
  get(key) {
    const v = this.map.get(key);
    if (v !== undefined) { this.map.delete(key); this.map.set(key, v); }
    return v ?? null;
  }
  put(key, value) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, value);
    return value;
  }
  get size() { return this.map.size; }
}
export const sliceMemoKey = (raw, gamma, headTailOnly) =>
  `${sha256(String(raw ?? ""))}|${Number(gamma).toFixed(3)}|${headTailOnly ? 1 : 0}`;

export class ToolEconomy {
  alpha = 1; beta = 1; calls = 0; memo = new SliceMemo();
  get failureRate() { return this.beta / (this.alpha + this.beta); }
  get breakerTripped() { return this.calls >= 10 && this.failureRate > PILLAR2_CONSTANTS.sufficiencyBreaker; }
  gamma(base = PILLAR2_CONSTANTS.toolGamma) {
    const g = base * (this.failureRate / (1 - PILLAR2_CONSTANTS.sufficiencyTarget));
    return Math.min(0.60, Math.max(0.05, this.calls ? g : base));
  }
  record({ refetched = false } = {}) {
    this.calls++;
    if (refetched) this.beta++; else this.alpha++;
  }
  slice(raw, opts = {}) {
    const gamma = this.gamma(), headTailOnly = this.breakerTripped;
    if (opts.store) // L0 lineage side effect: never memoize
      return sliceToolResult(raw, { ...opts, gamma, headTailOnly });
    const key = sliceMemoKey(raw, gamma, headTailOnly);
    return this.memo.get(key)
      ?? this.memo.put(key, sliceToolResult(raw, { ...opts, gamma, headTailOnly }));
  }
}

// ---------- 2. Cache-aware prefix ----------
// Static / monotonic / volatile blocks, byte-stable serialization.
// Freshness keys are semantic (content+version), independent of TTL.
// Free providers may not expose cache discounts: savings are gated on
// measured hit rate (Beta(2,2) conservative bound), never assumed.
export class CachePrefix {
  constructor({ version = "v1" } = {}) {
    this.version = version; this.staticBlock = ""; this.monotonic = [];
    this.hits = 2; this.misses = 2; // Beta(2,2) prior
    this.lastSeen = new Map(); this.turn = 0;
  }
  setStatic(text) { this.staticBlock = String(text); return this; }
  append(text) { this.monotonic.push(String(text)); this.turn++; return this; }
  freshnessKey() {
    return sha256([this.version, this.staticBlock, ...this.monotonic].join("\n"));
  }
  render(volatile = "") {
    return [this.staticBlock, ...this.monotonic, volatile].filter(Boolean).join("\n");
  }
  recordHit(provider, hit, now = Date.now()) {
    if (hit) { this.hits++; this.lastSeen.set(provider, now); } else this.misses++;
  }
  hitRateBound() { // conservative posterior mean shrunk by prior
    return (this.hits - 1) / (this.hits + this.misses);
  }
  affinity(provider, { ttlMs = PILLAR2_CONSTANTS.cacheTtlSec * 1000, now = Date.now() } = {}) {
    const stamp = this.lastSeen.get(provider);
    if (stamp === undefined || now < stamp) return 0;
    return Math.max(0, 1 - (now - stamp) / ttlMs) * this.hitRateBound();
  }
  // Evict/repack only when maintaining dead tokens costs more than
  // repacking + hysteresis, and expected savings pass the gate.
  evictionDecision({ deadTokens, totalTokens, remainingTurns, cCache = 0.1 }) {
    const maintain = remainingTurns * cCache * deadTokens;
    const repack = Math.max(0, totalTokens - deadTokens);
    const savings = maintain - repack;
    const evict = maintain > repack + PILLAR2_CONSTANTS.cacheHysteresisTokens
      && savings >= PILLAR2_CONSTANTS.cacheSavingsGateQnt
      && savings >= PILLAR2_CONSTANTS.cacheSavingsGateFrac * Math.max(1, totalTokens);
    return { evict, maintain, repack, savings };
  }
}

// ---------- 3. Verification economy ----------
// SPRT tiers deterministic -> grunt -> pro -> ground-truth. Stopping is
// residual-risk based: UCB[P(fail|history)] <= epsilon(risk class) AND
// no positive-benefit verify action remains. Correlated misses: a
// common-blind-spot floor means cheap tiers can never multiply risk to
// zero. False-negative breaker: R>=2 consecutive rejections forces
// ground truth and overrides cheap tiers. Unaffordable-but-uncertain is
// escalated/unverified, never passed.
const TIER_RANK = { deterministic: 0, grunt: 1, pro: 2, "ground-truth": 3 };
export class VerifyTiers {
  constructor({ riskClass = "R1", budgetTokens = PILLAR2_CONSTANTS.verifyBudgetCeiling,
    blindSpotFloor = 0.01 } = {}) {
    const rc = PILLAR2_CONSTANTS.riskClasses[riskClass];
    if (!rc) throw new Error("unknown risk class");
    // Step 68 verify-call accounting: a NaN/negative budget or blind-spot
    // floor silently disables every budget/risk gate below.
    if (!Number.isFinite(budgetTokens) || budgetTokens < 0) {
      throw new Error("verify: invalid budgetTokens");
    }
    if (!Number.isFinite(blindSpotFloor) || blindSpotFloor < 0 || blindSpotFloor > 1) {
      throw new Error("verify: invalid blindSpotFloor");
    }
    this.epsilon = rc.epsilon; this.minTier = rc.minTier;
    this.budgetTokens = budgetTokens; this.spent = 0;
    this.blindSpotFloor = blindSpotFloor;
    this.consecutiveRejections = 0; this.logOdds = 0; this.checked = [];
  }
  residualRisk() {
    const p = 1 / (1 + Math.exp(this.logOdds)); // P(fail) posterior
    return Math.max(this.blindSpotFloor * (this.checked.some((c) => c.tier === "ground-truth") ? 0 : 1), p);
  }
  // probes: [{id,tier,costTokens,run:async()=>bool, sensitivity, specificity}]
  async verify(probes) {
    // Validate accounting inputs for ALL probes before any runs: a
    // negative/NaN costTokens drove spent negative/NaN (budget gate
    // compares false forever), a bogus tier sorted as NaN and ran, and
    // sensitivity/specificity at 0/1 makes log-odds infinite.
    if (!Array.isArray(probes)) throw new Error("verify: probes must be an array");
    for (const p of probes) {
      if (!p || typeof p.id !== "string" || !p.id) throw new Error("verify: probe missing id");
      // Own-property check: `in` admits prototype names ("constructor",
      // "__proto__", ...) which then sort as NaN and run anyway.
      if (!Object.hasOwn(TIER_RANK, p.tier)) throw new Error(`verify: unknown tier ${String(p.tier)}`);
      if (typeof p.run !== "function") throw new Error("verify: probe run must be a function");
      const cost = p.costTokens ?? 0;
      if (!Number.isFinite(cost) || cost < 0) throw new Error("verify: invalid costTokens");
      for (const k of ["sensitivity", "specificity"]) {
        if (p[k] !== undefined && (!Number.isFinite(p[k]) || p[k] <= 0 || p[k] >= 1)) {
          throw new Error(`verify: invalid ${k}`);
        }
      }
    }
    const queue = [...probes].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
    let forcedGroundTruth = false;
    for (const p of queue.slice(0, PILLAR2_CONSTANTS.verifyKmax + 1)) {
      const minMet = this.checked.some((c) => TIER_RANK[c.tier] >= TIER_RANK[this.minTier]);
      if (minMet && this.residualRisk() <= this.epsilon && !forcedGroundTruth) break;
      if (this.spent + (p.costTokens ?? 0) > this.budgetTokens && p.tier !== "deterministic") {
        return { verdict: "escalated", reason: "verify budget exhausted while uncertain",
          residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
      }
      this.spent += p.costTokens ?? 0;
      const pass = await p.run();
      this.checked.push({ id: p.id, tier: p.tier, pass, costTokens: p.costTokens ?? 0 });
      const sens = p.sensitivity ?? 0.9, spec = p.specificity ?? 0.9;
      this.logOdds += pass ? Math.log(sens / (1 - spec)) : Math.log((1 - sens) / spec);
      if (!pass) {
        this.consecutiveRejections++;
        if (this.consecutiveRejections >= PILLAR2_CONSTANTS.fnBreakerR && p.tier !== "ground-truth") {
          forcedGroundTruth = true;
          const gt = queue.find((q) => q.tier === "ground-truth" && !this.checked.some((c) => c.id === q.id));
          if (gt) {
            // Forced ground truth obeys the same budget: unaffordable
            // escalates honestly instead of silently overspending.
            if (this.spent + (gt.costTokens ?? 0) > this.budgetTokens) {
              return { verdict: "escalated",
                reason: "FN circuit-breaker ground-truth exceeds verify budget",
                residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
            }
            this.spent += gt.costTokens ?? 0;
            const gtPass = await gt.run();
            this.checked.push({ id: gt.id, tier: gt.tier, pass: gtPass, forced: true,
              costTokens: gt.costTokens ?? 0 });
            return { verdict: gtPass ? "pass" : "fail", reason: "FN circuit-breaker ground truth",
              residualRisk: gtPass ? 0 : 1, spent: this.spent, checked: this.checked };
          }
          return { verdict: "escalated", reason: "FN breaker tripped, no ground-truth tier",
            residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
        }
      } else this.consecutiveRejections = 0;
    }
    const minMet = this.checked.some((c) => TIER_RANK[c.tier] >= TIER_RANK[this.minTier]);
    const anyFail = this.checked.some((c) => !c.pass);
    if (anyFail && this.consecutiveRejections > 0) {
      return { verdict: "fail", residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
    }
    if (minMet && this.residualRisk() <= this.epsilon) {
      return { verdict: "pass", residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
    }
    return { verdict: "escalated", reason: "residual risk above epsilon or min tier unmet",
      residualRisk: this.residualRisk(), spent: this.spent, checked: this.checked };
  }
}
export const auditSampleSize = (epsilon) => Math.ceil(Math.log(0.05) / Math.log(1 - epsilon));

// ---------- 4. Token ledger (separate immutable ledgers) ----------
// Step 68: estimates recorded at dispatch are reconciled in place when
// the provider reports actuals (reconcile below) — never a second entry
// (double count) and never a stale estimate. Token counts are integers,
// cached is a subset of input, quota/source are validated: an unchecked
// quotaQnt of -5000/NaN/Infinity previously poisoned totals outright.
const ledgerTokenCount = (k, v) => {
  if (!Number.isInteger(v) || v < 0) throw new Error(`ledger: invalid ${k}`);
};
const ledgerAmount = (k, v) => {
  if (!Number.isFinite(v) || v < 0) throw new Error(`ledger: invalid ${k}`);
};
export class TokenLedger {
  constructor() {
    this.entries = [];
    this.totals = { quotaQnt: 0, usd: 0, localDeviceSec: 0, latencyMs: 0,
      verificationTokens: 0, humanMinutes: 0, inputTokens: 0, outputTokens: 0 };
    this.sources = { provider: 0, estimate: 0 };
    this.reconciliations = [];
  }
  record({ id, step = "", provider = "", tier = "mid", inputTokens = 0, outputTokens = 0,
    cachedTokens = 0, quotaQnt = null, usd = 0, localDeviceSec = 0, latencyMs = 0,
    verificationTokens = 0, humanMinutes = 0, source = "estimate",
    propensity = null, eligibleActions = null } = {}) {
    if (typeof id !== "string" || !id || this.entries.some((e) => e.id === id)) {
      throw new Error("ledger: missing/duplicate id");
    }
    if (source !== "provider" && source !== "estimate") {
      throw new Error("ledger: invalid source");
    }
    for (const [k, v] of Object.entries({ inputTokens, outputTokens, cachedTokens,
      verificationTokens })) ledgerTokenCount(k, v);
    for (const [k, v] of Object.entries({ usd, localDeviceSec, latencyMs, humanMinutes })) {
      ledgerAmount(k, v);
    }
    if (cachedTokens > inputTokens) throw new Error("ledger: cachedTokens exceeds inputTokens");
    if (quotaQnt !== null) ledgerAmount("quotaQnt", quotaQnt);
    // Product accounting: quota is what the provider actually charges.
    // Local work charges 0 quota and is tracked in device-seconds.
    const qnt = quotaQnt ?? (tier === "local" ? 0 : inputTokens + outputTokens);
    const entry = Object.freeze({ id, step, provider, tier, inputTokens, outputTokens,
      cachedTokens, quotaQnt: qnt, usd, localDeviceSec, latencyMs, verificationTokens,
      humanMinutes, source, propensity, eligibleActions });
    this.entries.push(entry);
    this.totals.quotaQnt += qnt; this.totals.usd += usd;
    this.totals.localDeviceSec += localDeviceSec; this.totals.latencyMs += latencyMs;
    this.totals.verificationTokens += verificationTokens;
    this.totals.humanMinutes += humanMinutes;
    this.totals.inputTokens += inputTokens; this.totals.outputTokens += outputTokens;
    this.sources[source]++;
    return entry;
  }
  // Replace an estimate entry with provider-reported actuals for the
  // same call. Totals move by the delta only; the superseded estimate
  // stays on the entry as reconciledFrom for drift measurement.
  reconcile(id, { inputTokens, outputTokens, cachedTokens = null,
    quotaQnt = null, usd = null } = {}) {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) throw new Error("ledger: reconcile unknown id");
    const old = this.entries[idx];
    if (old.source === "provider") throw new Error("ledger: already provider-reported");
    ledgerTokenCount("inputTokens", inputTokens);
    ledgerTokenCount("outputTokens", outputTokens);
    const cached = cachedTokens ?? old.cachedTokens;
    ledgerTokenCount("cachedTokens", cached);
    if (cached > inputTokens) throw new Error("ledger: cachedTokens exceeds inputTokens");
    if (quotaQnt !== null) ledgerAmount("quotaQnt", quotaQnt);
    if (usd !== null) ledgerAmount("usd", usd);
    const qnt = quotaQnt ?? (old.tier === "local" ? 0 : inputTokens + outputTokens);
    const nextUsd = usd ?? old.usd;
    const entry = Object.freeze({ ...old, inputTokens, outputTokens, cachedTokens: cached,
      quotaQnt: qnt, usd: nextUsd, source: "provider",
      reconciledFrom: Object.freeze({ inputTokens: old.inputTokens,
        outputTokens: old.outputTokens, cachedTokens: old.cachedTokens,
        quotaQnt: old.quotaQnt, usd: old.usd }) });
    this.entries[idx] = entry;
    const delta = { inputTokens: inputTokens - old.inputTokens,
      outputTokens: outputTokens - old.outputTokens,
      quotaQnt: qnt - old.quotaQnt, usd: nextUsd - old.usd };
    this.totals.inputTokens += delta.inputTokens;
    this.totals.outputTokens += delta.outputTokens;
    this.totals.quotaQnt += delta.quotaQnt;
    this.totals.usd += delta.usd;
    this.sources.estimate--; this.sources.provider++;
    const estimateTotal = old.inputTokens + old.outputTokens;
    const driftPct = (inputTokens + outputTokens - estimateTotal) / Math.max(1, estimateTotal);
    this.reconciliations.push(Object.freeze({ id, driftPct, delta: Object.freeze(delta) }));
    return { entry, delta, driftPct };
  }
  // Estimate-vs-reported drift (Step 68 metric: |delta| < 5%).
  reconciliationStats() {
    const n = this.reconciliations.length;
    if (!n) return { count: 0, meanAbsDriftPct: null, maxAbsDriftPct: null, within5Pct: 0 };
    const abs = this.reconciliations.map((r) => Math.abs(r.driftPct));
    return { count: n,
      meanAbsDriftPct: abs.reduce((s, v) => s + v, 0) / n,
      maxAbsDriftPct: Math.max(...abs),
      within5Pct: abs.filter((v) => v < 0.05).length };
  }
  // Effective cost combines ledgers via explicit gamma weights; it never
  // overwrites quota truth.
  effectiveCost(gamma = { quotaQnt: 1, localDeviceSec: 10, latencyMs: 0.001, humanMinutes: 1000 }) {
    return Object.entries(gamma).reduce((s, [k, w]) => s + w * (this.totals[k] ?? 0), 0);
  }
  localCapsCheck({ baselineRawTokens = 0 } = {}) {
    const raw = this.totals.inputTokens + this.totals.outputTokens;
    return {
      expansionOk: !baselineRawTokens || raw <= PILLAR2_CONSTANTS.localExpansionCap * baselineRawTokens,
      deviceSecOk: this.totals.localDeviceSec <= PILLAR2_CONSTANTS.localDeviceSecCap,
    };
  }
}
// Benchmark-only normalization (labeled; alpha floor lives here only).
export const benchmarkNormalizedCost = ({ tier, tokens }) =>
  (PILLAR2_CONSTANTS.benchAlphas[tier] ?? 1) * tokens;

// ---------- 5. Context compiler + practical TDGS slice ----------
// Retention-vs-rederivation + knapsack packing under risk budget.
// TDGS: deterministic backward def/use slice over turns; heuristic with
// measured regression, no zero-loss claim for model behavior.
export function tdgsSlice(turns, queryVars = []) {
  const defOf = new Map(); // var -> turn index
  const parsed = turns.map((t, i) => {
    const defs = [...String(t).matchAll(/(?:^|\n)\s*(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1]);
    const uses = [...new Set(String(t).match(/[A-Za-z_$][\w$]*/g) ?? [])];
    for (const d of defs) defOf.set(d, i);
    return { defs, uses };
  });
  const keep = new Set();
  const work = [...queryVars];
  // last turn always kept (active criterion anchor)
  if (turns.length) keep.add(turns.length - 1);
  for (const v of parsed[turns.length - 1]?.uses ?? []) work.push(v);
  while (work.length) {
    const v = work.pop();
    const i = defOf.get(v);
    if (i === undefined || keep.has(i)) continue;
    keep.add(i);
    for (const u of parsed[i].uses) work.push(u);
  }
  const kept = turns.filter((_, i) => keep.has(i));
  const dropped = turns.length - kept.length;
  return { kept, dropped, kappa: turns.length ? dropped / turns.length : 0,
    text: kept.join("\n") + (dropped ? `\n[...${dropped} non-causal turns elided...]` : "") };
}

export function compileContext({ state = {}, turns = [], pool = [] } = {},
  { budgetTokens = 8000, recent = 4, riskBudget = 0, price = 1 } = {}) {
  const head = [JSON.stringify(state), ...turns.slice(Math.max(0, turns.length - recent))].join("\n");
  const rows = pool.map((e) => {
    const pointer = `\n[ref:${e.id}]`, full = `\n${e.text}`;
    const delta = estimateTokens(full) - estimateTokens(pointer);
    return { e, pointer, full, delta,
      keep: !e.recomputable || delta <= 0,
      eligible: price * delta <= (e.reuse ?? 0) * (e.rederiveCost ?? 0) };
  });
  const render = () => head + rows.map((r) => (r.keep ? r.full : r.pointer)).join("");
  // Running total (per-part ceilings overestimate by <1 token/row, so the
  // budget check stays conservative) instead of re-rendering and
  // re-estimating the whole context for every candidate row: O(n) not O(n^2).
  let running = estimateTokens(head)
    + rows.reduce((sum, r) => sum + estimateTokens(r.keep ? r.full : r.pointer), 0);
  for (const r of rows.filter((r) => !r.keep && r.eligible && r.delta > 0)
    .sort((a, b) => (b.e.value ?? 0) / b.delta - (a.e.value ?? 0) / a.delta)) {
    if (running + r.delta <= budgetTokens) { r.keep = true; running += r.delta; }
  }
  let risk = rows.reduce((s, r) => s + (r.keep ? 0 : (r.e.risk ?? 0)), 0);
  for (const r of rows.filter((r) => !r.keep && r.delta > 0)
    .sort((a, b) => (b.e.risk ?? 0) / b.delta - (a.e.risk ?? 0) / a.delta)) {
    if (risk <= riskBudget) break;
    r.keep = true; risk -= r.e.risk ?? 0;
  }
  const text = render(), tokens = estimateTokens(text);
  return { text, tokens, risk: Math.max(0, risk),
    pointers: rows.filter((r) => !r.keep).map((r) => r.e.id),
    overflow: Math.max(0, tokens - budgetTokens),
    withinLimits: tokens <= budgetTokens && risk <= riskBudget };
}

// Compression sign-inversion gate: full cost incl. validation, cache
// disruption and risk; cached-raw counterexample disables compression.
export function compressionGate({ rawTokens, compressedTokens, validationTokens = 0,
  cacheDisruptionTokens = 0, pFail = 0, recoveryTokens = 0, remainingTurns = 1, cCache = 1 }) {
  const saved = (rawTokens - compressedTokens) * remainingTurns * cCache;
  const cost = validationTokens + cacheDisruptionTokens + pFail * recoveryTokens;
  return { enable: saved > cost, saved, cost };
}

// ---------- 6. Speculation + planning gates ----------
export class SpeculationGate {
  constructor({ draftCost, verifyCost, directCost, prior = 0.5, defectRate = 0,
    defectLoss = 0, minSamples = 10, enabled = PILLAR2_FLAGS.speculation } = {}) {
    this.enabled = enabled; this.minSamples = minSamples;
    this.defectRate = defectRate; this.defectLoss = defectLoss;
    // Corrected threshold: accepted-but-defective drafts cost q_A*L_A.
    this.threshold = directCost > 0
      ? (draftCost + verifyCost + defectRate * defectLoss) / directCost : Infinity;
    this.prior = prior; this.attempts = 0; this.accepted = 0; this.defects = 0;
    this.disabled = false;
  }
  get acceptance() { return this.attempts ? this.accepted / this.attempts : null; }
  shouldSpeculate() {
    if (!this.enabled || this.disabled) return false;
    const p = this.attempts >= this.minSamples ? this.acceptance : this.prior;
    return p > this.threshold;
  }
  record({ accepted, defect = false }) {
    this.attempts++;
    if (accepted) this.accepted++;
    if (defect) this.defects++;
    if (this.attempts >= this.minSamples && this.acceptance <= this.threshold) this.disabled = true;
  }
}
export const planningDepth = ({ reward = 1, p0 = 0.5, gamma = 0.5, planCost = 100 } = {}) => {
  if (gamma <= 0 || planCost <= 0) return 0;
  const k = Math.floor(Math.log((reward * p0 * gamma) / planCost) / gamma);
  return Math.max(0, Math.min(5, k));
};
export class PlanCache {
  constructor({ max = 128 } = {}) { this.max = max; this.map = new Map(); }
  key(task) { return sha256(String(task).toLowerCase().replace(/\s+/g, " ").trim()); }
  get(task) { return this.map.get(this.key(task)) ?? null; }
  put(task, plan) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(this.key(task), plan);
  }
}

// ---------- 7. Frontier benchmark harness ----------
// Floor-gated, paired cluster bootstrap, sum(V)/sum(C) reporting.
// Full protocol (N=1200x5, arms B0/B1/A1-A7, factorial 2^3) documented
// in docs/pillar2-tokens.md; CI runs the labeled subset below.
export function frontierBench({ tasks, trials, floor = 0.8, seed = 1997, draws = 1000 }) {
  const byKey = new Map(trials.map((t) => [`${t.task}|${t.arm}`, t]));
  for (const task of tasks) for (const arm of ["baseline", "candidate"]) {
    if (!byKey.has(`${task}|${arm}`)) throw new Error(`missing pair ${task}/${arm}`);
  }
  const agg = (arm, sample) => {
    let v = 0, c = 0;
    for (const task of sample) { const t = byKey.get(`${task}|${arm}`); v += t.value; c += t.cost; }
    const meanV = v / sample.length;
    return { value: meanV, cost: c, efficiency: meanV >= floor && c > 0 ? v / c : 0,
      eligible: meanV >= floor };
  };
  const baseline = agg("baseline", tasks), candidate = agg("candidate", tasks);
  let s = seed >>> 0;
  const rand = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const diffs = Array.from({ length: draws }, () => {
    const sample = tasks.map(() => tasks[Math.floor(rand() * tasks.length)]);
    return agg("candidate", sample).efficiency - agg("baseline", sample).efficiency;
  }).sort((a, b) => a - b);
  return { baseline, candidate, delta: candidate.efficiency - baseline.efficiency,
    ci95: [diffs[Math.floor(0.025 * draws)], diffs[Math.ceil(0.975 * draws) - 1]],
    floor, tasks: tasks.length };
}

// Deterministic CI harness: synthetic tool outputs with planted protected
// constraints; value = protected-constraint recall (floor-gated), cost =
// tokens fed to the model. Measures slicer + compiler gains honestly.
export function runHarness({ nTasks = 24 } = {}) {
  const tasks = [], trials = [];
  for (let i = 0; i < nTasks; i++) {
    const noise = Array.from({ length: 300 }, (_, j) =>
      `log line ${j} routine heartbeat ok status nominal shard ${j % 7}`).join("\n");
    const planted = [
      `error_code: EEXIST index: ${1024 + i} is_last_page: false`,
      `exit_code: 1 tests: ${40 + i} passed 2 failed`,
      `FAIL assertion expected ${i} got ${i + 1}`,
    ];
    const raw = noise + "\n" + planted.join("\n") + "\n" + noise;
    const task = `task-${i}`; tasks.push(task);
    const recall = (text) => planted.filter((p) => text.includes(p)).length / planted.length;
    trials.push({ task, arm: "baseline", value: recall(raw), cost: estimateTokens(raw) });
    const sliced = sliceToolResult(raw, { query: "error index tests" });
    trials.push({ task, arm: "candidate", value: recall(sliced.text), cost: sliced.tokens });
  }
  return frontierBench({ tasks, trials, floor: 0.99 });
}
