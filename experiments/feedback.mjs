// Opt-in reviews. Consent defaults off. Free text never enters the funnel.
// Key-shaped strings are redacted before local persistence.

export const FEEDBACK_CONSENT_KEY = "winkit.feedback.consent.v1";
export const FEEDBACK_STORE_KEY = "winkit.feedback.reviews.v1";

const KEYISH = /\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;

export function redactSecrets(text) {
  return String(text || "").replace(KEYISH, "[redacted]");
}

export function consentGranted(storage) {
  if (!storage || typeof storage.getItem !== "function") return false;
  try {
    return storage.getItem(FEEDBACK_CONSENT_KEY) === "1";
  } catch (e) {
    console.warn("winkit: feedback consent not read (storage unavailable)", e);
    return false;
  }
}

export function setConsent(storage, on) {
  if (!storage || typeof storage.setItem !== "function") {
    throw new Error("feedback-storage-required");
  }
  storage.setItem(FEEDBACK_CONSENT_KEY, on ? "1" : "0");
  return !!on;
}

/**
 * Record an opt-in review. Returns { ok, error }.
 * Rating is required (1–5). Text is stored only with consent, redacted, capped.
 */
export function recordReview(storage, { rating, category, text } = {}) {
  if (!consentGranted(storage)) return { ok: false, error: "consent-required" };
  const n = Math.round(Number(rating));
  if (!Number.isFinite(n) || n < 1 || n > 5) return { ok: false, error: "rating-required" };
  const review = {
    rating: n,
    category: typeof category === "string" ? category.slice(0, 32) : "",
    text: redactSecrets(String(text || "")).slice(0, 500),
    at: Date.now(),
  };
  let list = [];
  try {
    const raw = JSON.parse(storage.getItem(FEEDBACK_STORE_KEY) || "[]");
    if (Array.isArray(raw)) list = raw;
  } catch (e) {
    console.warn("winkit: feedback store unreadable, starting fresh", e);
  }
  list.push(review);
  storage.setItem(FEEDBACK_STORE_KEY, JSON.stringify(list.slice(-50)));
  return { ok: true, review: { rating: review.rating, category: review.category } };
}
