// Step 61 — the one shared redactor. Every surface that persists or
// publishes text it did not author (share payloads, telemetry journal,
// approvals, relay snapshots, autonomous snapshot/journal, timeline
// export) redacts through here, so a new credential shape is added in
// exactly one place instead of drifting across per-surface copies
// (the #445 drift: share lagged telemetry; autonomous/timeline lagged
// both and leaked Stripe/Slack/Winkit tokens, cookies and home paths
// into persisted journals).
//
// Contract: redactString removes credential shapes and host home paths
// from free text; redactValue deep-redacts JSON-shaped values (secret
// key names wholesale, host-internal keys dropped). Benign prose,
// accounting keys (maxTokens, tokenCount) and git hashes survive —
// the corpus test pins both directions. Mirrored byte-identical in
// apps/winkit/shared/redact.mjs.

export const REDACTED = "[redacted]";

/**
 * Credential shapes in free text. Capture group 1, when present, is a
 * prefix kept verbatim (header name, query key, URL scheme); group 2
 * is "@" for URL userinfo so the host stays readable.
 */
export const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  // Provider keys whose shapes only the timeline copy knew (step 61
  // union): NVIDIA, Fireworks, Vercel AI, Cerebras, Perplexity, and
  // Google OAuth access tokens.
  /\bnvapi-[A-Za-z0-9_-]{16,}/g,
  /\bfw_[A-Za-z0-9]{20,}/g,
  /\bvck_[A-Za-z0-9]{20,}/g,
  /\bcsk-[A-Za-z0-9_-]{16,}/g,
  /\bpplx-[A-Za-z0-9_-]{16,}/g,
  /\bya29\.[A-Za-z0-9_-]{10,}/g,
  // Winkit's own live credentials: session, relay bearer, share token.
  /\bwks_[A-Za-z0-9_-]{16,}/g,
  /\bwkr_[A-Za-z0-9_-]{16,}/g,
  /\bwkt_[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  // Telegram bot tokens: <bot-id>:<35-char secret>.
  /(?:\b|bot)\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  // Webhook URLs are bearer credentials in URL form.
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
  /https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[A-Za-z0-9/_-]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  // Bare Basic credentials (no Authorization: prefix). The lookahead
  // requires a digit/+// so prose like "Basic authentication" survives.
  /\bBasic\s+(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{8,}={0,2}\b/g,
  /(\bAuthorization\s*:\s*(?:Basic|Bearer|Token|Digest|ApiKey)\s+)[^\s"']+/gi,
  // Cookie / Set-Cookie headers: the whole value is session material.
  /(\b(?:Set-)?Cookie\s*:\s*)[^\r\n"']+/gi,
  // URL userinfo (clone URLs, DATABASE_URL): scheme://[redacted]@host
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?(@)/gi,
  // Query-string secrets, incl. signed-URL signatures.
  /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|pwd|passphrase|passcode|otp|totp|code|mnemonic|seed[_-]?phrase|dsn|connection[_-]?string|database[_-]?url|webhook[_-]?url|service[_-]?role[_-]?key|(?:signing|encryption|master|vault|ssh|gpg|hmac|license|activation|product|subscription|account|storage|client|consumer|shared|recovery|auth|anon)[_-]?key|(?:verification|recovery|backup|pairing|auth|mfa|pin|reset|invite)[_-]?code|key|token|secret|password|auth|sig|signature|x-amz-signature|x-goog-signature)=)[^&\s"']+/gi,
  // Multi-word credential values (passphrase, seed phrase, connection
  // string) eat to end of line/quote: a single-token assignment would
  // redact the first word and leak the rest.
  /((?:^|[\s{,;"'])(?:[A-Za-z0-9_-]*?(?:passphrase|seed[_-]?phrase|mnemonic|connection[_-]?string|dsn))["']?\s*[:=]\s*["']?)[^"'\r\n]+/gi,
  // Assignments in env dumps / JSON-ish text: KEY=value, "password": "value".
  /((?:^|[\s{,;"'])(?:[A-Za-z0-9_-]*?(?:api[_-]?key|secret[_-]?access[_-]?key|access[_-]?key|private[_-]?key|secret|password|passwd|pwd|passcode|otp|totp|database[_-]?url|webhook[_-]?url|service[_-]?role[_-]?key|(?:signing|encryption|master|vault|ssh|gpg|hmac|license|activation|product|subscription|account|storage|client|consumer|shared|recovery|auth|anon)[_-]?key|(?:verification|recovery|backup|pairing|auth|mfa|pin|reset|invite)[_-]?code|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|token|auth|cookie|session[_-]?id|bearer))["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

/** Redact credential shapes and host home paths from free text. */
export function redactString(value) {
  let out = String(value ?? "");
  for (const re of SECRET_PATTERNS) {
    // typeof guard: for capture-less patterns the callback's second arg is
    // the match OFFSET (a number), not a prefix — without it every bare
    // secret redacted to "<offset>[redacted]" (chronos-timeline exact test).
    out = out.replace(re, (m, prefix, at) => (typeof prefix === "string" && prefix ? prefix + REDACTED + (at === "@" ? "@" : "") : REDACTED));
  }
  // Host home paths leak the owner's username; keep the shape, drop the name.
  out = out.replace(/\/(?:home|Users)\/[^/\s"']+/g, "~");
  out = out.replace(/\/root(?=\/|$)/g, "~");
  out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "~");
  return out;
}

const PLACEHOLDER_RE = /(\{\{(?:SECRET_\d+|REDACTED)\}\})/g;

/**
 * redactString that leaves {{SECRET_n}}/{{REDACTED}} placeholders intact.
 * Stage-B provider extraction sends placeholder text to an LLM; a naïve
 * sweep eats `api_key={{SECRET_0}}` (assignment value stops at `}`) and
 * destroys the reference the extractor must copy back.
 */
export function redactPreservingPlaceholders(value) {
  return String(value ?? "")
    .split(PLACEHOLDER_RE)
    .map((seg) => (/^\{\{(?:SECRET_\d+|REDACTED)\}\}$/.test(seg) ? seg : redactString(seg)))
    .join("");
}

/**
 * Remove exact known secret values (the owner's own vaulted keys) from text.
 * Shape-based redaction cannot catch a bare unknown-format key; when the
 * server knows the value, exact removal is the only honest scrub. Short
 * values are skipped so prose/common substrings survive.
 */
export function scrubExactSecrets(value, secrets) {
  let out = String(value ?? "");
  const sorted = [...new Set((secrets || []).filter((s) => typeof s === "string" && s.length >= 8))]
    .sort((a, b) => b.length - a.length);
  for (const secret of sorted) out = out.split(secret).join(REDACTED);
  return out;
}

const DROP_KEY_RE = /^(journalHash|journalPrev|fingerprint|pid|cwd|anthropic|openai)$/i;

/**
 * Credential-bearing key names, camelCase included (accessToken,
 * clientSecret, dbPassword, sessionId): split the key into words first
 * so "monkey"/"keyboard" stay innocuous and accounting keys
 * (maxTokens, tokenCount, tokensUsed) survive.
 */
export function isSecretKey(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return false;
  if (words.length === 1 && ["token", "auth", "vault", "apikey"].includes(words[0])) return true;
  const nouns = new Set(["secret", "secrets", "password", "passwd", "pwd", "passphrase", "passcode", "otp", "totp", "mnemonic", "dsn", "authorization", "cookie", "credential", "credentials", "bearer"]);
  if (words.some((w) => nouns.has(w))) return true;
  if (words[words.length - 1] === "token") return true;
  const keyHeads = new Set(["api", "private", "access", "secret", "signing", "encryption", "master", "vault", "ssh", "gpg", "hmac", "license", "activation", "product", "subscription", "account", "storage", "client", "consumer", "shared", "recovery", "auth", "role", "anon", "session", "backup", "jwt"]);
  const codeHeads = new Set(["verification", "recovery", "backup", "pairing", "pair", "auth", "mfa", "pin", "reset", "invite"]);
  for (let i = 0; i + 1 < words.length; i++) {
    // publicKey/publishableKey/cacheKey/sortKey stay benign: only
    // credential-bearing heads make a *Key name secret.
    if (words[i + 1] === "key" && keyHeads.has(words[i])) return true;
    // statusCode/errorCode/countryCode stay benign likewise.
    if (words[i + 1] === "code" && codeHeads.has(words[i])) return true;
    if (words[i] === "session" && ["id", "token", "key"].includes(words[i + 1])) return true;
    if (words[i] === "seed" && words[i + 1] === "phrase") return true;
    if (words[i] === "pass" && ["phrase", "code", "word"].includes(words[i + 1])) return true;
    if (words[i + 1] === "seed" && ["private", "master"].includes(words[i])) return true;
    if (words[i + 1] === "url" && ["webhook", "database", "connection"].includes(words[i])) return true;
    if (words[i] === "connection" && words[i + 1] === "string") return true;
    if (words[i] === "one" && words[i + 1] === "time" && words[i + 2] === "code") return true;
  }
  return false;
}

/** Deep-redact any JSON-shaped value (fresh structure; never mutates input). */
export function redactValue(value, depth = 0) {
  if (typeof value === "string") return redactString(value);
  if (!value || typeof value !== "object") return value;
  // Past the depth cap, drop the subtree rather than returning it raw:
  // an unredacted nested object would leak whatever it contains.
  if (depth > 12) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP_KEY_RE.test(k)) continue;
    out[k] = isSecretKey(k) ? REDACTED : redactValue(v, depth + 1);
  }
  return out;
}
