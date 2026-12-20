import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveProviderQuota,
  limitsFromHeaders,
  quotaConfigFromResolved,
  GROQ_FREE_LIMITS,
} from "../daemon/core/provider-quota-config.mjs";

const headersFrom = (map) => ({
  get: (name) => (Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null),
});

test("limitsFromHeaders maps every documented rate-limit header name", () => {
  assert.deepEqual(
    limitsFromHeaders(headersFrom({ "x-ratelimit-limit-requests": "30" })),
    { source: "headers", rpm: 30 });
  assert.deepEqual(
    limitsFromHeaders(headersFrom({ "x-ratelimit-limit-tokens": "8000" })),
    { source: "headers", tpm: 8000 });
  assert.deepEqual(
    limitsFromHeaders(headersFrom({ "x-ratelimit-limit-requests-day": "1000" })),
    { source: "headers", rpd: 1000 });
  assert.deepEqual(
    limitsFromHeaders(headersFrom({ "anthropic-ratelimit-requests-limit": "50" })),
    { source: "headers", rpm: 50 });
  assert.deepEqual(
    limitsFromHeaders(headersFrom({ "anthropic-ratelimit-tokens-limit": "100000" })),
    { source: "headers", tpm: 100000 });
  assert.deepEqual(
    limitsFromHeaders(headersFrom({
      "x-ratelimit-limit-requests": "30",
      "x-ratelimit-limit-tokens": "8000",
      "x-ratelimit-limit-requests-day": "1000",
    })),
    { source: "headers", rpm: 30, rpd: 1000, tpm: 8000 });
});

test("limitsFromHeaders never invents a limit from remaining/zero/invalid values", () => {
  assert.equal(limitsFromHeaders(null), null);
  assert.equal(limitsFromHeaders({ get: () => null }), null);
  assert.equal(limitsFromHeaders(headersFrom({
    "x-ratelimit-remaining-requests": "3",
    "anthropic-ratelimit-requests-remaining-day": "3",
  })), null, "remaining counts are not capacity limits");
  assert.equal(limitsFromHeaders(headersFrom({
    "x-ratelimit-limit-requests": "0",
    "x-ratelimit-limit-tokens": "not-a-number",
  })), null, "zero/non-numeric limits are not positive capacities");
});

test("resolveProviderQuota invents no limits without catalog, override, or headers", () => {
  const unknown = resolveProviderQuota({
    candidate: { providerId: "openai", baseUrl: "https://api.openai.com/v1" },
    model: "gpt-4.1",
  });
  assert.deepEqual(unknown.known, []);
  assert.equal(unknown.rpm, null);
  assert.equal(unknown.rpd, null);
  assert.equal(unknown.tpm, null);
  assert.equal(quotaConfigFromResolved(unknown, { now: 1_000_000 }), null);

  const remainingOnly = resolveProviderQuota({
    candidate: { providerId: "openai", baseUrl: "https://api.openai.com/v1" },
    model: "gpt-4.1",
    headers: headersFrom({ "x-ratelimit-remaining-requests": "3" }),
  });
  assert.deepEqual(remainingOnly.known, []);
  assert.equal(quotaConfigFromResolved(remainingOnly, { now: 1_000_000 }), null);
});

test("resolveProviderQuota uses the documented groq-free catalog limits", () => {
  assert.deepEqual(GROQ_FREE_LIMITS, { rpm: 30, rpd: 1_000, tpm: 8_000 });
  const resolved = resolveProviderQuota({
    candidate: { providerId: "groq", baseUrl: "https://api.groq.com/openai/v1" },
    model: "openai/gpt-oss-120b",
  });
  assert.equal(resolved.providerId, "groq-free");
  assert.equal(resolved.rpm, 30);
  assert.equal(resolved.rpd, 1000);
  assert.equal(resolved.tpm, 8000);
  assert.deepEqual(resolved.known, ["rpm", "rpd", "tpm"]);
});

test("resolveProviderQuota reconciles headers for a provider with no catalog quota", () => {
  const resolved = resolveProviderQuota({
    candidate: { providerId: "header-only", baseUrl: "https://header-only.example/v1" },
    model: "some-model",
    headers: headersFrom({
      "x-ratelimit-limit-requests": "10",
      "x-ratelimit-limit-tokens": "5000",
    }),
  });
  assert.equal(resolved.providerId, "header-only");
  assert.equal(resolved.rpm, 10);
  assert.equal(resolved.tpm, 5000);
  assert.equal(resolved.rpd, null);
  assert.deepEqual(resolved.known, ["rpm", "tpm"]);
  const limits = quotaConfigFromResolved(resolved, { now: 1_000_000 });
  assert.equal(limits.rpm, 10);
  assert.equal(limits.tpm, 5000);
  assert.equal(limits.rpd, undefined, "unknown dimensions stay unset, never invented");
});

test("resolveProviderQuota prefers headers over catalog without inventing missing dims", () => {
  const merged = resolveProviderQuota({
    candidate: { providerId: "groq", baseUrl: "https://api.groq.com/openai/v1" },
    model: "openai/gpt-oss-120b",
    headers: headersFrom({ "x-ratelimit-limit-tokens": "6000" }),
  });
  assert.equal(merged.providerId, "groq-free");
  assert.equal(merged.tpm, 6000, "observed header limit wins over catalog");
  assert.equal(merged.rpm, 30, "catalog dimension without a header is retained");
  assert.equal(merged.rpd, 1000);
});
