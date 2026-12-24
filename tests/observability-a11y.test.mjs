/* Observability/a11y: consent-gated client-error counts (category only,
   never message/stack/PII/task text), skip link, no third-party tracker. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizePublicMetricBatch, CLIENT_ERROR_CATEGORIES } from "../server/winkit/shared/metrics.mjs";

const page = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const NOW = Date.now();
const ev = (extra) => ({ type: "client_error", anonId: "anon-aaaaaaaa", ts: NOW, ...extra });

/* Server sanitizer: allowlisted categories only, everything else stripped. */
for (const category of CLIENT_ERROR_CATEGORIES) {
  const { accepted } = sanitizePublicMetricBatch([ev({ category, message: "secret task text", stack: "at x", url: "https://x/?k=1" })], NOW);
  assert.equal(accepted.length, 1, category);
  assert.deepEqual(Object.keys(accepted[0]).sort(), ["anonId", "category", "ts", "type"], "no message/stack/url stored");
}
assert.equal(sanitizePublicMetricBatch([ev({ category: "free_text_evil" })], NOW).accepted.length, 0, "unknown category rejected");
assert.equal(sanitizePublicMetricBatch([ev({})], NOW).accepted.length, 0, "missing category rejected");

/* Client: consent + DNT + host gated, deduped, category-only payload. */
const fn = page.slice(page.indexOf("function reportClientError"), page.indexOf("function trackVisit"));
for (const marker of ["metricsConsentOn()", 'navigator.doNotTrack === "1"', '"winkit.live"', "clientErrorSeen", 'type: "client_error"'])
  assert.ok(fn.includes(marker), marker);
for (const banned of ["e.message", "error.message", "stack", "location.href", "task"])
  assert.ok(!fn.includes(banned), "payload must not read " + banned);
assert.ok(page.includes('addEventListener("unhandledrejection"'), "rejection handler");
assert.ok(page.includes("never the error message"), "consent copy names error counts honestly");
assert.ok(!/<script[^>]+src="https?:/i.test(page), "no third-party tracker script");

/* A11y: skip link targets a focusable main landmark, visible on focus. */
assert.ok(page.includes('<a class="skip-link" href="#main">Skip to main content</a>'), "skip link");
assert.ok(page.includes('<main id="main" tabindex="-1">'), "main landmark");
assert.ok(page.includes(".skip-link:focus{top:12px}"), "skip link visible on focus");
assert.ok(page.indexOf('class="skip-link"') < page.indexOf("<main"), "skip link before main");

console.log("observability-a11y ok");
