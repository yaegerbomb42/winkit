// Per-provider quota config from documented catalog facts, operator
// overrides, and live response headers. Missing dimensions stay unset —
// never invent a limit to force admission control.
import { FREE_LIMITS } from "../../shared/provider-health.mjs";
import { FREE_TIER } from "../../shared/providers.mjs";

const GROQ_FREE_MODELS = new Set(FREE_TIER.groq?.freeModels ?? []);

/** Documented Groq free-plan chat limits (FREE_TIER.groq.note, 2026-12-20). */
export const GROQ_FREE_LIMITS = Object.freeze({ rpm: 30, rpd: 1_000, tpm: 8_000 });

const HEADER_DIMS = [
  { dim: "rpm", names: [
    "x-ratelimit-limit-requests", "x-ratelimit-limit-requests-minute",
    "anthropic-ratelimit-requests-limit", "x-ratelimit-limit",
  ] },
  { dim: "rpd", names: [
    "x-ratelimit-limit-requests-day", "x-ratelimit-limit-day",
    "anthropic-ratelimit-requests-remaining-day",
  ] },
  { dim: "tpm", names: [
    "x-ratelimit-limit-tokens", "x-ratelimit-limit-tokens-minute",
    "anthropic-ratelimit-tokens-limit",
  ] },
];

const posInt = (v) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function nextUtcMidnightMs(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function quotaProviderId(candidate = {}, model = "") {
  const host = (() => {
    try { return new URL(candidate.baseUrl).host; } catch { return ""; }
  })();
  const id = String(candidate.providerId || host || "unknown").trim().toLowerCase();
  const m = String(model || candidate.model || "");
  if ((id === "openrouter" || host === "openrouter.ai") &&
      (m === "openrouter/free" || m.endsWith(":free"))) return "openrouter-free";
  if ((id === "groq" || host === "api.groq.com") && GROQ_FREE_MODELS.has(m)) return "groq-free";
  return id || "unknown";
}

function catalogLimits(providerId) {
  if (providerId === "openrouter-free") {
    return { rpm: FREE_LIMITS.rpm, rpd: FREE_LIMITS.rpd, dailyReset: "utc-midnight",
      source: "catalog:openrouter-free" };
  }
  if (providerId === "groq-free") {
    return { ...GROQ_FREE_LIMITS, source: "catalog:groq-free" };
  }
  return null;
}

/** Host-keyed WINKIT_PROVIDER_LIMITS entries; rpm+rpd required by quotaOverrides. */
export function limitsFromOverrides(overrides, candidate = {}) {
  if (!overrides || typeof overrides.get !== "function") return null;
  let host = "";
  try { host = new URL(candidate.baseUrl).host; } catch { return null; }
  const hit = overrides.get(host);
  if (!hit) return null;
  const rpm = posInt(hit.rpm), rpd = posInt(hit.rpd), tpm = posInt(hit.tpm);
  if (rpm == null && rpd == null && tpm == null) return null;
  return { rpm, rpd, tpm, source: "override:" + host };
}

export function limitsFromHeaders(headers) {
  if (!headers || typeof headers.get !== "function") return null;
  const out = { source: "headers" };
  let any = false;
  for (const { dim, names } of HEADER_DIMS) {
    for (const name of names) {
      const n = posInt(headers.get(name));
      if (n != null) { out[dim] = n; any = true; break; }
    }
  }
  return any ? out : null;
}

/**
 * Merge catalog < override < headers. Only dimensions with a real
 * positive integer survive. dailyResetAtMs is set only when the catalog
 * documents a fixed reset and that instant is still in the future.
 */
export function resolveProviderQuota({
  candidate = {}, model = "", overrides = null, headers = null, now = Date.now(),
} = {}) {
  const providerId = quotaProviderId(candidate, model);
  const catalog = catalogLimits(providerId);
  const override = limitsFromOverrides(overrides, candidate);
  const observed = limitsFromHeaders(headers);
  const merged = { rpm: null, rpd: null, tpm: null, sources: [] };
  for (const layer of [catalog, override, observed]) {
    if (!layer) continue;
    merged.sources.push(layer.source);
    for (const dim of ["rpm", "rpd", "tpm"]) {
      const n = posInt(layer[dim]);
      if (n != null) merged[dim] = n;
    }
  }
  let dailyResetAtMs = null;
  if (catalog?.dailyReset === "utc-midnight" && merged.rpd != null) {
    const reset = nextUtcMidnightMs(now);
    if (reset > now) dailyResetAtMs = reset;
  }
  const known = ["rpm", "rpd", "tpm"].filter((d) => merged[d] != null);
  return {
    providerId, rpm: merged.rpm, rpd: merged.rpd, tpm: merged.tpm,
    dailyResetAtMs, sources: merged.sources, known,
  };
}

export function quotaConfigFromResolved(resolved, { now = Date.now() } = {}) {
  if (!resolved?.known?.length) return null;
  const limits = { now, safetyFraction: 0 };
  if (resolved.rpm != null) limits.rpm = resolved.rpm;
  if (resolved.rpd != null) limits.rpd = resolved.rpd;
  if (resolved.tpm != null) limits.tpm = resolved.tpm;
  if (resolved.dailyResetAtMs != null) limits.dailyResetAtMs = resolved.dailyResetAtMs;
  return limits;
}
