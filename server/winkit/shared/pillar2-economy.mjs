/*
 * Pillar 2 — fewer tokens, more valued output.
 *
 * This is the one isomorphic economy contract used by the daemon gateway,
 * browser routing helpers and the paired frontier harness. It is deliberately
 * dependency-free: no provider calls, no filesystem, no prompt persistence and
 * no secrets. Every token count carries `provider-reported` or `estimated`
 * provenance; an unknown count is never silently treated as zero.
 */

export const PILLAR2_VERSION = "pillar2-v1";
export const TOKEN_SOURCES = Object.freeze(["provider-reported", "estimated"]);
export const PILLAR2_TECHNIQUES = Object.freeze([
  "tool-result-economy",
  "cache-aware-trajectory",
  "verification-early-stop",
  "token-ledger-shadow-price",
  "context-compiler",
  "speculation-planning-cache",
]);

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const nonNegative = (value) => finite(value) && value >= 0 ? value : 0;
const integer = (value) => Math.max(0, Math.round(nonNegative(Number(value))));

/** A count with mandatory provenance. */
export function tokenCount(tokens, source = "estimated") {
  const normalized = TOKEN_SOURCES.includes(source) ? source : "estimated";
  return { tokens: integer(tokens), source: normalized };
}

/** Cheap, deterministic estimate used only when a provider did not report usage. */
export function estimateTextTokens(value) {
  return tokenCount(Math.ceil(String(value ?? "").length / 4), "estimated");
}

export function normalizeTokenUsage(usage = {}, defaults = {}) {
  const defaultSource = TOKEN_SOURCES.includes(defaults.source) ? defaults.source : "estimated";
  const sourceFor = (specific) => TOKEN_SOURCES.includes(specific) ? specific : defaultSource;
  const input = usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens;
  const output = usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens;
  const cacheRead = usage.cacheReadTokens ?? usage.cache_read_input_tokens ?? usage.cached_tokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? usage.cache_creation_input_tokens ?? 0;
  return {
    input: tokenCount(input, sourceFor(usage.inputTokenSource ?? usage.input_token_source)),
    output: tokenCount(output, sourceFor(usage.outputTokenSource ?? usage.output_token_source)),
    cacheRead: tokenCount(cacheRead, sourceFor(usage.cacheReadTokenSource ?? usage.cache_read_token_source)),
    cacheWrite: tokenCount(cacheWrite, sourceFor(usage.cacheWriteTokenSource ?? usage.cache_write_token_source)),
  };
}

export function totalTokenUsage(usage = {}) {
  const normalized = normalizeTokenUsage(usage);
  const source = [normalized.input.source, normalized.output.source, normalized.cacheRead.source, normalized.cacheWrite.source].includes("estimated")
    ? "estimated"
    : "provider-reported";
  return tokenCount(normalized.input.tokens + normalized.output.tokens, source);
}

/** Stable non-cryptographic digest for cache keys and fidelity evidence. */
export function digestText(value) {
  const text = String(value ?? "");
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0") + ":" + text.length.toString(16);
}

const ERROR_LINE = /\b(error|errors|failed|failure|exception|traceback|panic|fatal|errno|stderr|exit[_ -]?code|status\s*[45]\d\d|assert(?:ion)?error)\b/i;
const IMPORTANT_LINE = /\b(warn(?:ing)?|todo|fixme|changed|created|deleted|updated|passed|success|result|summary|command|path|file)\b/i;
const STRUCTURED_MARKER = /\b(?:exit[_ -]?code|status|code|error|message|path|file|reason|result|ok|passed|failed)\s*[:=]/i;
const PATH_MARKER = /(?:^|[\s"'`])(?:\.?\.?\/|[A-Za-z]:\\)[^\s"'`]+|\b[\w.-]+\/(?:[\w./-]+)\b/;

function linesOf(text) {
  return String(text ?? "").replace(/\r\n/g, "\n").split("\n");
}

/** Markers that a truncator must retain to avoid destroying error fidelity. */
export function fidelityMarkers(text) {
  const lines = linesOf(text);
  const markers = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (ERROR_LINE.test(trimmed) || STRUCTURED_MARKER.test(trimmed) || PATH_MARKER.test(trimmed)) {
      markers.push(trimmed.slice(0, 600));
    }
  }
  return [...new Set(markers)].slice(0, 80);
}

export function extractErrorLines(text) {
  return linesOf(text).filter((line) => ERROR_LINE.test(line)).map((line) => line.trim()).filter(Boolean);
}

function parseStructured(text) {
  const raw = String(text ?? "").trim();
  if (!raw || (raw[0] !== "{" && raw[0] !== "[")) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function structuredDigest(value, depth = 0) {
  if (depth > 3) return "…";
  if (Array.isArray(value)) return `[${value.slice(0, 12).map((x) => structuredDigest(x, depth + 1)).join(",")}${value.length > 12 ? ",…" : ""}]`;
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).slice(0, 24).map(([k, v]) => `${k}=${structuredDigest(v, depth + 1)}`).join(",") + (Object.keys(value).length > 24 ? ",…" : "") + "}";
  }
  return String(value ?? "null").slice(0, 160);
}

/** Cheap local distillation: keys, statuses, errors and a bounded evidence tail. */
export function distillToolResult(text, { isError = false, maxChars = 2400 } = {}) {
  const raw = String(text ?? "");
  const structured = parseStructured(raw);
  const errors = extractErrorLines(raw).slice(0, 12);
  const lines = linesOf(raw).map((line) => line.trim()).filter(Boolean);
  const important = lines.filter((line) => IMPORTANT_LINE.test(line) || STRUCTURED_MARKER.test(line)).slice(0, 24);
  const body = structured
    ? ["structured result:", structuredDigest(structured)]
    : important.length ? important : lines.slice(0, 18);
  const parts = [
    isError ? "tool error:" : "tool result:",
    ...errors.map((line) => `ERROR: ${line}`),
    ...body,
  ];
  const out = [...new Set(parts)].join("\n");
  return out.length > maxChars ? out.slice(0, Math.max(0, maxChars - 24)).trimEnd() + "\n…[distilled]" : out;
}

function fitChars(text, maxChars) {
  if (text.length <= maxChars) return text;
  if (maxChars <= 32) return text.slice(0, maxChars);
  return text.slice(0, maxChars - 24).trimEnd() + "\n…[sliced]";
}

/**
 * Error-first structural slicing. Errors and structured markers are admitted
 * before ordinary output; the tail is retained because exit summaries often
 * live there. The returned fidelity record makes a bad slice observable.
 */
export function structuralSliceToolResult(text, { maxTokens = 1200, isError = false } = {}) {
  const raw = String(text ?? "");
  const original = estimateTextTokens(raw);
  const maxChars = Math.max(0, integer(maxTokens) * 4);
  if (!raw || maxChars <= 0) {
    return { text: "", originalTokens: original, returnedTokens: tokenCount(0), truncated: !!raw, fidelity: { preserved: [], missing: fidelityMarkers(raw), safe: !raw } };
  }
  if (original.tokens <= integer(maxTokens)) {
    return { text: raw, originalTokens: original, returnedTokens: original, truncated: false, fidelity: { preserved: fidelityMarkers(raw), missing: [], safe: true } };
  }
  const lines = linesOf(raw);
  const errors = lines.filter((line) => ERROR_LINE.test(line) || STRUCTURED_MARKER.test(line)).map((line) => line.trim()).filter(Boolean);
  const head = lines.slice(0, 8).map((line) => line.trim()).filter(Boolean);
  const tail = lines.slice(-12).map((line) => line.trim()).filter(Boolean);
  const ordered = [...new Set([...errors, ...head, ...tail])];
  let result = "";
  for (const line of ordered) {
    const candidate = result ? result + "\n" + line : line;
    if (candidate.length > maxChars - 72) break;
    result = candidate;
  }
  if (!result) result = raw.slice(0, Math.max(0, maxChars - 72));
  const omitted = Math.max(0, lines.length - result.split("\n").length);
  result = fitChars(result + `\n…[${omitted} lines elided; structural slice]`, maxChars);
  const required = fidelityMarkers(raw);
  const present = required.filter((marker) => result.includes(marker));
  const missing = required.filter((marker) => !result.includes(marker));
  return {
    text: result,
    originalTokens: original,
    returnedTokens: estimateTextTokens(result),
    truncated: true,
    fidelity: { preserved: present, missing, safe: missing.length === 0 },
  };
}

/**
 * Full tool-result economy operation. Distillation is attempted only when it
 * can fit; the fidelity guard rejects it when a required marker disappears.
 * If the guard rejects a distillation, structural slicing is used instead.
 */
export function economizeToolResult({ text = "", isError = false, maxTokens = 1200, mode = "apply" } = {}) {
  const raw = String(text ?? "");
  const originalTokens = estimateTextTokens(raw);
  const shadow = mode !== "apply";
  if (originalTokens.tokens <= integer(maxTokens)) {
    return { text: raw, originalTokens, returnedTokens: originalTokens, tokenSource: "estimated", technique: "none", truncated: false, fidelity: { preserved: fidelityMarkers(raw), missing: [], safe: true }, applied: false };
  }
  const distilled = distillToolResult(raw, { isError, maxChars: integer(maxTokens) * 4 });
  const required = fidelityMarkers(raw);
  const distilledMissing = required.filter((marker) => !distilled.includes(marker));
  const candidate = distilledMissing.length ? structuralSliceToolResult(raw, { maxTokens, isError }) : {
    text: distilled,
    originalTokens,
    returnedTokens: estimateTextTokens(distilled),
    truncated: true,
    fidelity: { preserved: required.filter((marker) => distilled.includes(marker)), missing: distilledMissing, safe: distilledMissing.length === 0 },
  };
  const safe = candidate.fidelity.safe;
  return {
    ...candidate,
    technique: distilledMissing.length ? "structural-slice" : "cheap-distill",
    tokenSource: "estimated",
    applied: !shadow && safe,
    shadow,
    // A caller in shadow mode receives the original text but still gets the
    // counterfactual and a fidelity verdict.
    text: !shadow && safe ? candidate.text : raw,
    returnedTokens: !shadow && safe ? candidate.returnedTokens : originalTokens,
    counterfactual: { text: candidate.text, returnedTokens: candidate.returnedTokens, tokenSource: "estimated", safe },
  };
}

/* ───────────── cache-aware trajectories ───────────── */

export function cacheProviderKey(candidate = {}) {
  return [candidate.profileId || candidate.providerId || "", candidate.model || "", candidate.protocol || ""].join("::");
}

export function cachePrefixLayout({ system = "", tools = [], messages = [] } = {}) {
  const staticText = [String(system || ""), ...(tools || []).map((tool) => `${tool.name || ""}:${tool.description || ""}:${JSON.stringify(tool.inputSchema || {})}`)].join("\n\n");
  const branchBoundary = Math.max(0, (messages || []).length - 2);
  const branchText = (messages || []).slice(0, branchBoundary).map((message) => JSON.stringify(message)).join("\n");
  return {
    staticPrefixDigest: digestText(staticText),
    branchPrefixDigest: digestText(staticText + "\n" + branchText),
    staticPrefixTokens: estimateTextTokens(staticText),
    branchPrefixTokens: estimateTextTokens(staticText + "\n" + branchText),
    staticBlocks: 1 + (tools || []).length,
    branchBoundary,
  };
}

export function emptyCacheTrajectory() {
  return { version: PILLAR2_VERSION, branches: {}, routes: {}, lastPrefix: null, lastProvider: null };
}

export function recordCacheTrajectory(state = emptyCacheTrajectory(), event = {}) {
  const next = {
    version: PILLAR2_VERSION,
    branches: { ...(state.branches || {}) },
    routes: { ...(state.routes || {}) },
    lastPrefix: event.branchPrefixDigest || event.prefixDigest || state.lastPrefix || null,
    lastProvider: event.providerKey || state.lastProvider || null,
  };
  const providerKey = event.providerKey || "unknown";
  const route = next.routes[providerKey] || { requests: 0, cacheReadTokens: 0, cacheWriteTokens: 0, prefixes: {} };
  const read = integer(event.cacheReadTokens);
  const write = integer(event.cacheWriteTokens);
  route.requests += 1;
  route.cacheReadTokens += read;
  route.cacheWriteTokens += write;
  if (event.prefixDigest) route.prefixes[event.prefixDigest] = (route.prefixes[event.prefixDigest] || 0) + 1;
  const prefixKeys = Object.keys(route.prefixes);
  if (prefixKeys.length > 128) for (const key of prefixKeys.slice(0, prefixKeys.length - 128)) delete route.prefixes[key];
  next.routes[providerKey] = route;
  if (event.branchId) {
    const existing = next.branches[event.branchId];
    const branch = existing || { prefixDigest: event.branchPrefixDigest || null, sharedRequests: 0 };
    if (existing && event.branchPrefixDigest && branch.prefixDigest === event.branchPrefixDigest) branch.sharedRequests += 1;
    next.branches[event.branchId] = branch;
  }
  return next;
}

export function cacheAffinityScore(candidate, trajectory = {}, prefixDigest = null) {
  const key = cacheProviderKey(candidate);
  const route = trajectory.routes?.[key];
  if (!route) return 0;
  const prefixHits = prefixDigest ? route.prefixes?.[prefixDigest] || 0 : 0;
  const cacheReads = integer(route.cacheReadTokens);
  const requests = Math.max(1, integer(route.requests));
  return Math.min(100, (prefixHits ? 60 : 0) + Math.min(30, cacheReads / requests / 100) + (trajectory.lastProvider === key ? 10 : 0));
}

/** Stable ordering: affinity is a tie-breaker after explicit user order. */
export function orderCacheAwareCandidates(candidates = [], trajectory = {}, prefixDigest = null) {
  return candidates.map((candidate, index) => ({ candidate, index, affinity: cacheAffinityScore(candidate, trajectory, prefixDigest) }))
    .sort((a, b) => b.affinity - a.affinity || a.index - b.index)
    .map((row) => row.candidate);
}

/* ───────────── quota-normalized token ledger ───────────── */

const DEFAULT_QUOTA_LIMITS = Object.freeze({
  "openrouter.ai": { rpm: 20, rpd: 50 },
  "api.groq.com": { rpm: 30, rpd: 1000 },
  "generativelanguage.googleapis.com": { rpm: 15, rpd: 1500 },
});

export function quotaLimitFor(candidate = {}, overrides = {}) {
  const host = String(candidate.host || candidate.baseUrl || "").replace(/^https?:\/\//, "").split("/")[0];
  return overrides[host] || DEFAULT_QUOTA_LIMITS[host] || null;
}

export function quotaNormalizedShadowPrice({ unitPriceUsd = null, quota = {}, candidate = {}, limits = {}, now = Date.now } = {}) {
  const limit = quotaLimitFor(candidate, limits);
  const requests = Math.max(0, integer(quota.requests));
  const tokens = Math.max(0, integer(quota.tokens));
  const rpm = limit?.rpm || Number(quota.rpmLimit) || 0;
  const rpd = limit?.rpd || Number(quota.rpdLimit) || 0;
  const minuteFraction = rpm ? Math.min(1, requests / rpm) : 0;
  const dayFraction = rpd ? Math.min(1, Number(quota.dayRequests || 0) / rpd) : 0;
  const resetPenalty = quota.resetAt && Number(quota.resetAt) > now() && Number(quota.resetAt) - now() < 60_000 ? 0.25 : 0;
  const scarcity = Math.min(20, 1 + minuteFraction * 4 + dayFraction * 8 + resetPenalty);
  // A missing price is unknown, not free. The scarcity multiplier is still
  // exposed so quota-aware routing can make a safe shadow decision without
  // inventing economics for a provider that did not publish a price.
  const priceKnown = finite(unitPriceUsd);
  const basePrice = priceKnown ? nonNegative(unitPriceUsd) : null;
  const shadowUsdPerMillion = priceKnown ? basePrice * scarcity : null;
  return {
    unitPriceUsd: basePrice,
    priceKnown,
    shadowUsdPerMillion,
    scarcity,
    quotaFraction: Math.max(minuteFraction, dayFraction),
    quotaTokens: tokens,
    tokenSource: quota.tokenSource === "provider-reported" ? "provider-reported" : "estimated",
  };
}

export function emptyTokenLedger() {
  return {
    version: PILLAR2_VERSION,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    providerReportedTokens: 0,
    estimatedTokens: 0,
    unknownCostTurns: 0,
    verifiedValue: 0,
    byRoute: {},
    lastAt: 0,
  };
}

export function recordTokenLedger(state = emptyTokenLedger(), usage = {}, meta = {}) {
  const next = { ...emptyTokenLedger(), ...state, byRoute: { ...(state.byRoute || {}) } };
  const normalized = normalizeTokenUsage(usage, { source: meta.tokenSource });
  const all = [normalized.input, normalized.output, normalized.cacheRead, normalized.cacheWrite];
  const total = all.reduce((sum, part) => sum + part.tokens, 0);
  next.inputTokens += normalized.input.tokens;
  next.outputTokens += normalized.output.tokens;
  next.cacheReadTokens += normalized.cacheRead.tokens;
  next.cacheWriteTokens += normalized.cacheWrite.tokens;
  next.providerReportedTokens += all.filter((part) => part.source === "provider-reported").reduce((sum, part) => sum + part.tokens, 0);
  next.estimatedTokens += all.filter((part) => part.source === "estimated").reduce((sum, part) => sum + part.tokens, 0);
  if (meta.costUsd == null) next.unknownCostTurns += 1;
  if (finite(meta.verifiedValue) && meta.verifiedValue > 0) next.verifiedValue += meta.verifiedValue;
  const routeKey = String(meta.routeKey || "unknown");
  const route = next.byRoute[routeKey] || { tokens: 0, providerReportedTokens: 0, estimatedTokens: 0, requests: 0, shadowPrice: null, shadowPriceKnown: false, scarcity: null, value: 0 };
  route.tokens += total;
  route.providerReportedTokens += all.filter((part) => part.source === "provider-reported").reduce((sum, part) => sum + part.tokens, 0);
  route.estimatedTokens += all.filter((part) => part.source === "estimated").reduce((sum, part) => sum + part.tokens, 0);
  route.requests += 1;
  if (meta.priceKnown !== false && finite(meta.shadowPrice)) {
    route.shadowPrice = meta.shadowPrice;
    route.shadowPriceKnown = true;
  }
  if (finite(meta.scarcity)) route.scarcity = meta.scarcity;
  route.value += finite(meta.verifiedValue) ? Math.max(0, meta.verifiedValue) : 0;
  next.byRoute[routeKey] = route;
  next.lastAt = finite(meta.at) ? meta.at : Date.now();
  return next;
}

export function ledgerValuePerQuotaToken({ verifiedValue = 0, tokens = 0, shadowPrice = 1 } = {}) {
  const t = Math.max(1, nonNegative(tokens));
  const p = Math.max(0.000001, nonNegative(shadowPrice) || 1);
  return Math.max(0, nonNegative(verifiedValue)) / (t * p);
}

export function valueFloorGate({ baselineValuePerToken = 0, treatmentValuePerToken = 0, treatmentPassRate = 1, baselinePassRate = 1, floorRegression = 0.02, minimumGain = 0 } = {}) {
  const gain = baselineValuePerToken ? treatmentValuePerToken / baselineValuePerToken - 1 : treatmentValuePerToken > 0 ? 1 : 0;
  const pass = treatmentPassRate >= baselinePassRate - Math.max(0, floorRegression);
  return { gain, passRatePass: pass, frontierGain: gain >= minimumGain, pass, eligible: pass && gain >= minimumGain };
}

export function orderByShadowPrice(candidates = [], { ledger = emptyTokenLedger(), quota = {}, valueFloor = 0, estimateTokens = 1000 } = {}) {
  return candidates.map((candidate, index) => {
    const routeKey = cacheProviderKey(candidate);
    const route = ledger.byRoute?.[routeKey] || {};
    const unitPrice = candidate.unitPriceUsd ?? candidate.priceUsd ?? null;
    const price = quotaNormalizedShadowPrice({ candidate, unitPriceUsd: unitPrice, quota: { ...quota, ...candidate.quota } });
    const observedValue = route.value || candidate.verifiedValue || 0;
    const valuePerToken = ledgerValuePerQuotaToken({ verifiedValue: observedValue, tokens: route.tokens || estimateTokens, shadowPrice: price.shadowUsdPerMillion || 1 });
    return { candidate, index, price, valuePerToken, eligible: valuePerToken >= valueFloor || valueFloor <= 0 };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible)
    || Number(b.price.priceKnown) - Number(a.price.priceKnown)
    || (a.price.priceKnown && b.price.priceKnown ? a.price.shadowUsdPerMillion - b.price.shadowUsdPerMillion : 0)
    || b.valuePerToken - a.valuePerToken || a.index - b.index).map((row) => row.candidate);
}

/* ───────────── verification economy / early stopping ───────────── */

export function normalizeVerificationEconomy(input = {}) {
  const value = input && typeof input === "object" ? input : {};
  const tau = Number(value.tauStop);
  return {
    enabled: value.enabled === true,
    earlyStop: value.earlyStop === true,
    tauStop: finite(tau) ? Math.min(0.999, Math.max(0.5, tau)) : 0.9,
    maxRepairs: Math.min(5, Math.max(0, integer(value.maxRepairs ?? 2))),
    valueFloor: finite(Number(value.valueFloor)) ? Math.max(0, Number(value.valueFloor)) : 0,
  };
}

export function verificationLadder({ task = "", checks = [] } = {}) {
  const text = String(task);
  const highRisk = /\b(security|auth|payment|billing|production|delete|drop|migrat|irreversible|data loss)\b/i.test(text);
  const deterministic = (checks || []).filter((check) => check && (check.exitCode !== undefined || check.status === "passed" || check.status === "failed"));
  return {
    highRisk,
    levels: ["deterministic", "grunt", "pro"],
    deterministicChecks: deterministic.length,
    start: deterministic.length ? "deterministic" : "grunt",
    requiresPro: highRisk,
  };
}

export function verificationObservation({ level = "deterministic", command = "", exitCode = null, passed = null, tokenSource = "estimated", tokens = 0 } = {}) {
  const ok = passed === true || (passed == null && Number(exitCode) === 0);
  const confidence = level === "pro" ? 0.98 : level === "grunt" ? 0.88 : 0.78;
  return { level: ["deterministic", "grunt", "pro"].includes(level) ? level : "deterministic", command: String(command).slice(0, 160), exitCode: finite(Number(exitCode)) ? Number(exitCode) : null, passed: ok, confidence: ok ? confidence : 0, tokens: tokenCount(tokens, tokenSource), at: Date.now() };
}

export function earlyStopDecision({ observations = [], tauStop = 0.9, highRisk = false, pendingTools = 0, valuePerToken = 0, valueFloor = 0 } = {}) {
  const passed = observations.filter((observation) => observation && observation.passed);
  const best = passed.reduce((current, observation) => observation.confidence > current.confidence ? observation : current, { confidence: 0, level: "none" });
  const confidence = Math.min(0.999, best.confidence || 0);
  const threshold = finite(Number(tauStop)) ? Math.min(0.999, Math.max(0.5, Number(tauStop))) : 0.9;
  const verified = confidence >= threshold && (!highRisk || best.level === "pro") && pendingTools <= 0;
  const floorPass = valuePerToken >= Math.max(0, valueFloor);
  return { stop: verified && floorPass, verified, confidence, threshold, level: best.level, floorPass, reason: verified ? (floorPass ? "verification confidence crossed tau_stop" : "value floor not met") : "verification confidence below tau_stop" };
}

/* ───────────── speculation gate, k* planning and plan cache ───────────── */

export function planningDepthStar({ complexity = 50, contextTokens = 0, timeBudgetMs = 0, cacheHit = false, maxDepth = 5 } = {}) {
  const c = Math.min(100, Math.max(0, Number(complexity) || 0));
  const contextPressure = Math.min(1, Math.max(0, (Number(contextTokens) || 0) / 100_000));
  const timePressure = timeBudgetMs > 0 ? Math.min(1, 30_000 / timeBudgetMs) : 0;
  const reuse = cacheHit ? -0.75 : 0;
  const raw = 1 + c / 35 + contextPressure * 1.25 + timePressure + reuse;
  return Math.min(Math.max(1, Math.round(maxDepth || 5)), Math.max(1, Math.min(Math.max(1, Math.round(maxDepth || 5)), Math.round(raw))));
}

export function planCacheKey({ task = "", contextDigest = "", routeKey = "", depth = 1, policy = PILLAR2_VERSION } = {}) {
  return digestText([policy, routeKey, depth, contextDigest, String(task).trim().toLowerCase()].join("\u0000"));
}

export function emptyPlanCache(maxEntries = 128) {
  return { maxEntries: Math.max(1, integer(maxEntries) || 128), entries: {} };
}

export function readPlanCache(cache = emptyPlanCache(), key) {
  const row = cache.entries?.[key];
  if (!row) return null;
  return { ...row, hit: true };
}

export function writePlanCache(cache = emptyPlanCache(), key, value, at = Date.now()) {
  const entries = { ...(cache.entries || {}) };
  entries[key] = { ...value, key, at };
  const keys = Object.keys(entries).sort((a, b) => (entries[a].at || 0) - (entries[b].at || 0));
  while (keys.length > Math.max(1, integer(cache.maxEntries) || 128)) delete entries[keys.shift()];
  return { maxEntries: Math.max(1, integer(cache.maxEntries) || 128), entries };
}

export function speculationGate({ expectedValue = 0, expectedTokens = 1, shadowPrice = 1, valueFloor = 0, lowerConfidenceValue = null, quotaFraction = 0, maxQuotaFraction = 1 } = {}) {
  const denominator = Math.max(1, nonNegative(expectedTokens) * Math.max(0.000001, nonNegative(shadowPrice) || 1));
  const valuePerToken = nonNegative(expectedValue) / denominator;
  const lower = lowerConfidenceValue == null ? valuePerToken : nonNegative(lowerConfidenceValue) / denominator;
  const quotaOk = quotaFraction <= maxQuotaFraction;
  return { allow: lower >= Math.max(0, valueFloor) && quotaOk, valuePerToken, lowerConfidenceValue: lower, quotaOk, reason: lower < valueFloor ? "lower confidence value is below the floor" : !quotaOk ? "quota scarcity blocks speculation" : "speculation clears value floor" };
}

/* ───────────── feature policy and paired frontier statistics ───────────── */

export function normalizePillar2Policy(input = {}, env = {}) {
  const source = input && typeof input === "object" ? input : {};
  const serverApply = String(env.WINKIT_PILLAR2 || "").toLowerCase() === "apply" || env.WINKIT_PILLAR2_ENABLED === "1";
  // Untrusted request metadata cannot enable apply mode. The explicit input
  // escape is reserved for already-authorized server callers that provide the
  // private `serverControlled` marker; normal browser calls remain shadow/off.
  const apply = serverApply || (source.apply === true && source.serverControlled === true);
  const off = source.mode === "off" || source.shadow === false;
  const shadow = !off && !apply;
  const techniques = {};
  // Technique-level requests cannot bypass the server-wide apply gate. A
  // browser may ask for shadow/off metadata, but behavior-changing apply mode
  // is enabled only by the server-controlled `apply` decision above.
  for (const name of PILLAR2_TECHNIQUES) techniques[name] = apply ? "apply" : shadow ? "shadow" : "off";
  return {
    version: PILLAR2_VERSION,
    mode: apply ? "apply" : shadow ? "shadow" : "off",
    enabled: apply,
    valueFloor: finite(Number(source.valueFloor)) ? Math.max(0, Number(source.valueFloor)) : 0,
    tauStop: finite(Number(source.tauStop)) ? Math.min(0.999, Math.max(0.5, Number(source.tauStop))) : 0.9,
    earlyStop: apply && source.earlyStop === true,
    techniques,
  };
}

export function pairedMean(values) {
  const list = (values || []).filter(finite);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}

export function pairedFrontierStats(baseline = [], treatment = [], { floorRegression = 0.02, minimumGain = 0 } = {}) {
  const n = Math.min(baseline.length, treatment.length);
  const differences = [];
  for (let i = 0; i < n; i++) if (finite(baseline[i]) && finite(treatment[i])) differences.push(treatment[i] - baseline[i]);
  const mean = pairedMean(differences);
  const variance = differences.length > 1 ? differences.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (differences.length - 1) : 0;
  const sd = Math.sqrt(variance);
  const se = differences.length ? sd / Math.sqrt(differences.length) : 0;
  const ci = { low: mean - 1.96 * se, high: mean + 1.96 * se };
  const effectSize = sd > 0 ? mean / sd : mean > 0 ? Infinity : 0;
  const baselineMean = pairedMean(baseline.slice(0, n));
  const treatmentMean = pairedMean(treatment.slice(0, n));
  const gain = baselineMean ? treatmentMean / baselineMean - 1 : treatmentMean > 0 ? 1 : 0;
  const baselinePass = baseline.map((value) => value > 0);
  const treatmentPass = treatment.map((value) => value > 0);
  const baselineRate = pairedMean(baselinePass.map((value) => value ? 1 : 0));
  const treatmentRate = pairedMean(treatmentPass.map((value) => value ? 1 : 0));
  const gate = valueFloorGate({ baselineValuePerToken: baselineMean, treatmentValuePerToken: treatmentMean, baselinePassRate: baselineRate, treatmentPassRate: treatmentRate, floorRegression, minimumGain });
  return { n: differences.length, baselineMean, treatmentMean, meanDifference: mean, ci95: ci, effectSize, gain, baselinePassRate: baselineRate, treatmentPassRate: treatmentRate, gate };
}
