/**
 * Web tools: SSRF-safe fetch decisions + optional Brave web search.
 *
 * Pure, dependency-free helpers (plus two orchestration functions that take an
 * injected fetchImpl). Nothing here reads the environment or holds state, so the
 * daemon and tests share exactly the same policy:
 *
 *   - only http(s); http is allowed for public hosts, https always
 *   - no credentials in the URL
 *   - private / loopback / link-local / metadata / multicast / reserved hosts are refused
 *   - every redirect is re-validated (and an https -> http downgrade is refused)
 *   - text content types only, with byte and character caps
 *   - HTML is reduced to readable text
 *   - web search needs an explicit Brave Search API key; absent means "not configured"
 *     (never a default key, never scraping)
 *
 * Residual risk: hostname checks cannot see DNS answers. Callers doing real
 * network I/O must not check-then-re-resolve (TOCTOU): the daemon passes
 * daemon/tools/pinned-fetch.mjs as fetchImpl, which resolves once, validates
 * every answer, and pins the socket to a validated address. The resolveHost
 * veto below remains for injected-fetch callers.
 */

export const BRAVE_SEARCH_KEY_ENV = "BRAVE_SEARCH_API_KEY";
export const BRAVE_SEARCH_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

export const WEB_FETCH_LIMITS = Object.freeze({
  maxUrlLength: 4096,
  maxRedirects: 5,
  maxBytes: 2 * 1024 * 1024,
  maxTextChars: 200_000,
  timeoutMs: 20_000,
});

/* ───────────────────────────── host classification ───────────────────────────── */

const METADATA_HOSTS = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata.azure.internal",
]);

const LOCAL_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".arpa", ".lan"];

/** inet_aton-style number: decimal, 0x hex or leading-zero octal. */
function parseIPv4Number(part) {
  const p = String(part);
  if (/^0x[0-9a-f]+$/i.test(p)) return parseInt(p.slice(2), 16);
  if (/^0[0-7]+$/.test(p)) return parseInt(p, 8);
  if (/^\d+$/.test(p)) return parseInt(p, 10);
  return NaN;
}

/** Loose dotted/numeric IPv4 (1-4 parts) -> [a,b,c,d] or null. Mirrors what URL does for http. */
export function parseIPv4(host) {
  const raw = String(host ?? "").replace(/\.$/, "");
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length > 4 || parts.some((p) => p === "")) return null;
  const nums = parts.map(parseIPv4Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 255) return null;
  const last = nums[nums.length - 1];
  if (last > 256 ** (5 - nums.length) - 1) return null;
  let value = last;
  for (let i = 0; i < nums.length - 1; i++) value += nums[i] * 256 ** (3 - i);
  if (value > 0xffffffff) return null;
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

/** Full IPv6 -> eight 16-bit groups, or null. Handles "::", brackets, zone ids, embedded IPv4. */
export function parseIPv6(host) {
  let s = String(host ?? "").trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;
  const dot = s.lastIndexOf(".");
  if (dot >= 0) {
    const colon = s.lastIndexOf(":", dot);
    if (colon < 0) return null;
    const v4 = parseIPv4(s.slice(colon + 1));
    if (!v4) return null;
    s = s.slice(0, colon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (part) => (part ? part.split(":") : []);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 && fill < 0) return null;
  const all = halves.length === 2 ? [...head, ...Array(fill).fill("0"), ...tail] : head;
  if (all.length !== 8) return null;
  const nums = all.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some((n) => Number.isNaN(n)) ? null : nums;
}

const v4FromGroups = (g, hi, lo) => [(g[hi] >> 8) & 255, g[hi] & 255, (g[lo] >> 8) & 255, g[lo] & 255];

/** Reason an IPv4 address is not a public web host, or "" when it is routable public space. */
export function ipv4BlockReason(parts) {
  if (!Array.isArray(parts) || parts.length !== 4) return "invalid-ip";
  const [a, b, c] = parts;
  if (a === 0) return "unspecified";
  if (a === 10) return "private-ip";
  if (a === 127) return "loopback";
  if (a === 169 && b === 254) return "link-local";
  if (a === 172 && b >= 16 && b <= 31) return "private-ip";
  if (a === 192 && b === 168) return "private-ip";
  if (a === 100 && b >= 64 && b <= 127) return "shared-address";
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return "reserved";
  if (a === 198 && (b === 18 || b === 19)) return "reserved";
  if (a === 198 && b === 51 && c === 100) return "reserved";
  if (a === 203 && b === 0 && c === 113) return "reserved";
  if (a === 192 && b === 88 && c === 99) return "reserved";
  if (a >= 224) return a === 255 && b === 255 && c === 255 ? "broadcast" : a < 240 ? "multicast" : "reserved";
  return "";
}

/** Reason an IPv6 address is not a public web host, or "" when it is routable public space. */
export function ipv6BlockReason(groups) {
  if (!Array.isArray(groups) || groups.length !== 8) return "invalid-ip";
  const g = groups;
  if (g.every((x) => x === 0)) return "unspecified";
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return "loopback";
  const first = g[0];
  if ((first & 0xffc0) === 0xfe80) return "link-local";
  if ((first & 0xffc0) === 0xfec0) return "site-local";
  if ((first & 0xfe00) === 0xfc00) return "private-ip";
  if ((first & 0xff00) === 0xff00) return "multicast";
  if (first === 0x2001 && g[1] === 0x0db8) return "reserved";
  if (first === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return "reserved";
  // IPv4-mapped ::ffff:0:0/96
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return ipv4BlockReason(v4FromGroups(g, 6, 7));
  // NAT64 64:ff9b::/96
  if (first === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    const reason = ipv4BlockReason(v4FromGroups(g, 6, 7));
    if (reason) return reason;
  }
  // 6to4 2002::/16 embeds the IPv4 address in groups 1-2.
  if (first === 0x2002) {
    const reason = ipv4BlockReason(v4FromGroups(g, 1, 2));
    if (reason) return reason;
  }
  // Deprecated IPv4-compatible ::/96 (::127.0.0.1).
  if (g.slice(0, 6).every((x) => x === 0)) return ipv4BlockReason(v4FromGroups(g, 6, 7));
  return "";
}

/** Classifies a raw IP literal; returns a block reason or "". */
export function ipBlockReason(ip) {
  const v4 = parseIPv4(ip);
  if (v4) return ipv4BlockReason(v4);
  const v6 = parseIPv6(ip);
  if (v6) return ipv6BlockReason(v6);
  return "invalid-ip";
}

export const isBlockedIpAddress = (ip) => ipBlockReason(ip) !== "";

/**
 * Classifies a URL hostname. Returns { ok, reason } where reason explains a refusal
 * ("localhost", "metadata-host", "private-ip", "loopback", "link-local", …).
 */
export function classifyWebHost(hostname) {
  let h = String(hostname ?? "").trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (!h) return { ok: false, reason: "empty-host" };
  if (h === "localhost" || h.endsWith(".localhost")) return { ok: false, reason: "localhost" };
  if (METADATA_HOSTS.has(h)) return { ok: false, reason: "metadata-host" };
  for (const suffix of LOCAL_HOST_SUFFIXES) if (h.endsWith(suffix)) return { ok: false, reason: "local-hostname" };

  if (h.includes(":")) {
    const groups = parseIPv6(h);
    if (!groups) return { ok: false, reason: "invalid-ip" };
    const reason = ipv6BlockReason(groups);
    return reason ? { ok: false, reason } : { ok: true, reason: "" };
  }

  const lastLabel = h.split(".").pop() || "";
  const numericTail = /^(0x[0-9a-f]+|\d+)$/i.test(lastLabel);
  if (numericTail) {
    const v4 = parseIPv4(h);
    if (!v4) return { ok: false, reason: "invalid-ip" };
    const reason = ipv4BlockReason(v4);
    return reason ? { ok: false, reason } : { ok: true, reason: "" };
  }
  // Single-label names resolve through search domains and are almost always internal.
  if (!h.includes(".")) return { ok: false, reason: "single-label" };
  return { ok: true, reason: "" };
}

export const isBlockedWebHost = (hostname) => !classifyWebHost(hostname).ok;

/** True when a hostname is an IP literal (already classified, no DNS needed). */
export function isIpLiteralHost(hostname) {
  let h = String(hostname ?? "").trim();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  return h.includes(":") ? parseIPv6(h) != null : parseIPv4(h) != null;
}

/**
 * Any private answer blocks a name: a rebinding attacker controls which answer is used,
 * so a mixed public/private set is not trusted. Returns a reason or "".
 */
export function resolvedAddressBlockReason(addresses) {
  const list = Array.isArray(addresses) ? addresses : [addresses];
  for (const addr of list) {
    if (addr == null || addr === "") continue;
    const reason = ipBlockReason(String(addr));
    if (reason) return reason;
  }
  return "";
}

/* ───────────────────────────── URL validation ───────────────────────────── */

/**
 * Validates a fetch target. Returns { ok: true, url, hostname, protocol } or
 * { ok: false, reason }. `allowHttp` defaults to true for public hosts.
 */
export function validateWebUrl(raw, { allowHttp = true, maxLength = WEB_FETCH_LIMITS.maxUrlLength } = {}) {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) return { ok: false, reason: "empty-url" };
  if (input.length > maxLength) return { ok: false, reason: "url-too-long" };
  let u;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) return { ok: false, reason: "unsupported-scheme" };
  if (u.username || u.password) return { ok: false, reason: "credentials-in-url" };
  const host = classifyWebHost(u.hostname);
  if (!host.ok) return { ok: false, reason: host.reason };
  return { ok: true, reason: "", url: u.href, hostname: u.hostname, protocol: u.protocol };
}

/**
 * Re-validates one redirect hop before following it. Resolves relative Location
 * values against the current URL, enforces the redirect budget, refuses an
 * https -> http downgrade unless explicitly allowed, and applies the same host
 * policy as the original request.
 */
export function validateWebRedirect(currentUrl, location, {
  allowHttp = true,
  allowHttpsDowngrade = false,
  redirectCount = 0,
  maxRedirects = WEB_FETCH_LIMITS.maxRedirects,
} = {}) {
  if (redirectCount >= maxRedirects) return { ok: false, reason: "too-many-redirects" };
  if (location == null || location === "") return { ok: false, reason: "missing-location" };
  let current;
  try {
    current = new URL(String(currentUrl));
  } catch {
    return { ok: false, reason: "invalid-current-url" };
  }
  let next;
  try {
    next = new URL(String(location), current);
  } catch {
    return { ok: false, reason: "invalid-redirect-url" };
  }
  const checked = validateWebUrl(next.href, { allowHttp });
  if (!checked.ok) return { ok: false, reason: "redirect-" + checked.reason };
  if (!allowHttpsDowngrade && current.protocol === "https:" && next.protocol === "http:") return { ok: false, reason: "https-downgrade" };
  return { ok: true, reason: "", url: checked.url, redirectCount: redirectCount + 1 };
}

/* ───────────────────────────── response handling ───────────────────────────── */

const TEXT_CONTENT_TYPES = [
  "text/",
  "application/json",
  "application/xml",
  "application/xhtml+xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/ld+json",
  "application/x-ndjson",
];

/** Lowercased media type without parameters ("" when absent). */
export function normalizeContentType(raw) {
  return String(raw ?? "").split(";")[0].trim().toLowerCase();
}

/** Text-ish content types only; a missing header is treated as text (still capped). */
export function isWebTextContentType(raw) {
  const ct = normalizeContentType(raw);
  if (!ct) return true;
  if (ct.endsWith("+json") || ct.endsWith("+xml")) return true;
  return TEXT_CONTENT_TYPES.some((allowed) => (allowed.endsWith("/") ? ct.startsWith(allowed) : ct === allowed));
}

/** Reads a header from a fetch Response or a plain-object mock. */
export function headerValue(res, name) {
  const headers = res && res.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value == null ? null : String(value);
  }
  const wanted = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    return Array.isArray(value) ? String(value[0]) : value == null ? null : String(value);
  }
  return null;
}

export function parseContentLength(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** UTF-8-safe truncation to a byte cap. */
export function capUtf8(text, maxBytes = WEB_FETCH_LIMITS.maxBytes) {
  const source = String(text ?? "");
  const cap = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const bytes = new TextEncoder().encode(source);
  if (bytes.length <= cap) return { text: source, bytes: bytes.length, truncated: false };
  let cut = cap;
  while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--;
  return { text: new TextDecoder().decode(bytes.subarray(0, cut)), bytes: cut, truncated: true };
}

function concatBytes(chunks) {
  const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Reads a response body with a hard byte cap. Prefers a streaming body (stops
 * early), then text(), then json(). Returns { text, bytes, truncated }.
 */
export async function readCappedBody(res, maxBytes = WEB_FETCH_LIMITS.maxBytes) {
  const cap = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const declared = parseContentLength(headerValue(res, "content-length"));
  if (declared != null && declared > cap) throw new Error("web response too large (" + declared + " bytes > " + cap + ")");
  const body = res && res.body;
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const raw of body) {
      const chunk = typeof raw === "string" ? new TextEncoder().encode(raw) : raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      if (total + chunk.length > cap) {
        const keep = cap - total;
        if (keep > 0) chunks.push(chunk.subarray(0, keep));
        return { text: new TextDecoder().decode(concatBytes(chunks)), bytes: cap, truncated: true };
      }
      chunks.push(chunk);
      total += chunk.length;
    }
    return { text: new TextDecoder().decode(concatBytes(chunks)), bytes: total, truncated: false };
  }
  let text = "";
  if (res && typeof res.text === "function") text = String(await res.text());
  else if (res && typeof res.json === "function") text = JSON.stringify(await res.json());
  return capUtf8(text, cap);
}

/* ───────────────────────────── HTML -> text ───────────────────────────── */

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "—", ndash: "–", hellip: "…", middot: "·", bull: "•",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  copy: "©", reg: "®", trade: "™", deg: "°", times: "×", divide: "÷",
  euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶",
};

/** Decodes the common named entities plus decimal/hex numeric references. */
export function decodeHtmlEntities(text) {
  return String(text ?? "").replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, body) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return match;
      try { return String.fromCodePoint(code); } catch { return match; }
    }
    const hit = NAMED_ENTITIES[body.toLowerCase()];
    return hit != null ? hit : match;
  });
}

const BLOCK_CLOSE = /<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table|ul|ol|dl|dt|dd|form|fieldset|nav|main|aside|figure|figcaption)\s*>/gi;
const BLOCK_OPEN = /<(p|div|li|tr|h[1-6]|section|article|blockquote|pre|table|ul|ol|dl|nav|main|aside|figure)\b[^>]*>/gi;

/**
 * Reduces an HTML document to readable text: scripts/styles/templates dropped,
 * title kept, block boundaries become newlines, entities decoded, whitespace
 * collapsed and the result capped.
 */
export function extractHtmlText(html, { maxChars = WEB_FETCH_LIMITS.maxTextChars } = {}) {
  let s = String(html ?? "");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(s);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim().slice(0, 300) : "";
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<(script|style|noscript|template|svg|math|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, " ");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(BLOCK_CLOSE, "\n");
  s = s.replace(BLOCK_OPEN, "\n");
  s = s.replace(/<[^>]*>/g, " ");
  s = decodeHtmlEntities(s);
  s = s
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const out = [title, s].filter(Boolean).join("\n\n");
  const cap = Math.max(0, Math.floor(Number(maxChars) || 0));
  return out.length > cap ? out.slice(0, cap) + "\n…[truncated]" : out;
}

/** Extracts display text for a response: HTML is reduced, everything else is capped as-is. */
export function extractWebText(contentType, body, { maxChars = WEB_FETCH_LIMITS.maxTextChars } = {}) {
  const ct = normalizeContentType(contentType);
  if (ct === "text/html" || ct === "application/xhtml+xml" || ct.endsWith("+html")) return extractHtmlText(body, { maxChars });
  const text = String(body ?? "");
  const cap = Math.max(0, Math.floor(Number(maxChars) || 0));
  return text.length > cap ? text.slice(0, cap) + "\n…[truncated]" : text;
}

/* ───────────────────────────── fetch ───────────────────────────── */

const clampInt = (value, fallback, min, max) => {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

function timeoutSignal(ms) {
  if (!(ms > 0) || typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") return undefined;
  return AbortSignal.timeout(ms);
}

/**
 * SSRF-safe GET: validates the URL, follows redirects manually with per-hop
 * re-validation, refuses non-text content types, caps the body and extracts text.
 * `fetchImpl` is injected so tests never touch the network. An optional
 * `resolveHost` lets the caller veto names that resolve to private addresses;
 * it is only consulted for non-literal hostnames.
 */
export async function webFetch(rawUrl, {
  fetchImpl = globalThis.fetch,
  allowHttp = true,
  maxRedirects = WEB_FETCH_LIMITS.maxRedirects,
  maxBytes = WEB_FETCH_LIMITS.maxBytes,
  maxChars = WEB_FETCH_LIMITS.maxTextChars,
  timeoutMs = WEB_FETCH_LIMITS.timeoutMs,
  signal = null,
  headers = {},
  resolveHost = null,
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("web.fetch needs a fetch implementation");
  const first = validateWebUrl(rawUrl, { allowHttp });
  if (!first.ok) throw new Error("web.fetch refused " + first.reason);
  const byteCap = clampInt(maxBytes, WEB_FETCH_LIMITS.maxBytes, 1024, WEB_FETCH_LIMITS.maxBytes);
  const charCap = clampInt(maxChars, WEB_FETCH_LIMITS.maxTextChars, 1000, WEB_FETCH_LIMITS.maxTextChars);
  const redirectCap = clampInt(maxRedirects, WEB_FETCH_LIMITS.maxRedirects, 0, WEB_FETCH_LIMITS.maxRedirects);
  const started = Date.now();
  const hops = [];
  let current = first.url;
  for (let redirects = 0; ; redirects++) {
    if (typeof resolveHost === "function") {
      const hostname = new URL(current).hostname;
      if (!isIpLiteralHost(hostname)) {
        let addresses;
        try {
          addresses = await resolveHost(hostname);
        } catch {
          throw new Error("web.fetch could not resolve host");
        }
        const list = Array.isArray(addresses) ? addresses : addresses == null ? [] : [addresses];
        if (!list.length) throw new Error("web.fetch could not resolve host");
        const reason = resolvedAddressBlockReason(list);
        if (reason) throw new Error("web.fetch refused resolved address " + reason);
      }
    }
    const res = await fetchImpl(current, {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1",
        "user-agent": "WinkitWebFetch/1.0",
        ...headers,
      },
      signal: signal || timeoutSignal(timeoutMs),
    });
    const status = Number(res && res.status) || 0;
    if (status >= 300 && status < 400) {
      const next = validateWebRedirect(current, headerValue(res, "location"), {
        allowHttp,
        redirectCount: redirects,
        maxRedirects: redirectCap,
      });
      if (!next.ok) throw new Error("web.fetch refused redirect: " + next.reason);
      hops.push({ status, to: next.url });
      current = next.url;
      continue;
    }
    if (!res || res.ok === false || status < 200 || status >= 300) throw new Error("web.fetch HTTP " + (status || "error"));
    const contentType = headerValue(res, "content-type") || "";
    if (!isWebTextContentType(contentType)) throw new Error("web.fetch refused content type " + normalizeContentType(contentType).slice(0, 80));
    const capped = await readCappedBody(res, byteCap);
    const text = extractWebText(contentType, capped.text, { maxChars: charCap });
    return {
      url: current,
      status,
      contentType: normalizeContentType(contentType),
      text,
      bytes: capped.bytes,
      truncated: capped.truncated,
      redirects: hops.length,
      hops,
      ms: Date.now() - started,
    };
  }
}

/* ───────────────────────────── web search (Brave) ───────────────────────────── */

/** Vault value wins over an ambient environment value; "" when neither is set. */
export function resolveBraveSearchKey({ vault = {}, env = {} } = {}) {
  const fromVault = vault && typeof vault === "object" ? vault[BRAVE_SEARCH_KEY_ENV] : "";
  const fromEnv = env && typeof env === "object" ? env[BRAVE_SEARCH_KEY_ENV] : "";
  return String(fromVault || fromEnv || "").trim();
}

/** Normalizes the vault value for conn:web (JSON bundle or a bare key string). */
export function normalizeWebSecrets(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return { ...raw };
  const text = String(raw);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {}
  return { [BRAVE_SEARCH_KEY_ENV]: text };
}

export function buildBraveSearchUrl(query, { count = 8, country = "", freshness = "", searchLang = "" } = {}) {
  const q = String(query ?? "").trim();
  if (!q) throw new Error("web.search needs a query");
  const params = new URLSearchParams({ q, count: String(clampInt(count, 8, 1, 20)) });
  if (country) params.set("country", String(country).toUpperCase().slice(0, 2));
  if (freshness) params.set("freshness", String(freshness).slice(0, 16));
  if (searchLang) params.set("search_lang", String(searchLang).slice(0, 8));
  return BRAVE_SEARCH_ENDPOINT + "?" + params.toString();
}

/** Brave web payload -> [{ title, url, description }]. Unknown shapes yield []. */
export function parseBraveSearchResults(payload, { maxResults = 20 } = {}) {
  const rows = payload && payload.web && Array.isArray(payload.web.results) ? payload.web.results : [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const url = String(row.url || "").trim();
    if (!url) continue;
    out.push({
      title: decodeHtmlEntities(String(row.title || "")).replace(/\s+/g, " ").trim().slice(0, 300),
      url: url.slice(0, 2048),
      description: decodeHtmlEntities(String(row.description || "")).replace(/\s+/g, " ").trim().slice(0, 1000),
    });
    if (out.length >= Math.max(1, Number(maxResults) || 20)) break;
  }
  return out;
}

/**
 * Brave web search with an explicit key. Fails closed with "not configured"
 * when no key is available; the key never appears in errors or results.
 */
export async function webSearch(query, {
  fetchImpl = globalThis.fetch,
  apiKey = "",
  vault = {},
  env = {},
  count = 8,
  signal = null,
  timeoutMs = WEB_FETCH_LIMITS.timeoutMs,
} = {}) {
  const q = String(query ?? "").trim();
  if (!q) throw new Error("web.search needs a query");
  const key = String(apiKey || resolveBraveSearchKey({ vault, env })).trim();
  if (!key) throw new Error("web search is not configured: save " + BRAVE_SEARCH_KEY_ENV + " in the Web connector");
  if (typeof fetchImpl !== "function") throw new Error("web.search needs a fetch implementation");
  const url = buildBraveSearchUrl(q, { count });
  const res = await fetchImpl(url, {
    method: "GET",
    redirect: "manual",
    headers: { accept: "application/json", "x-subscription-token": key, "user-agent": "WinkitWebSearch/1.0" },
    signal: signal || timeoutSignal(timeoutMs),
  });
  const status = Number(res && res.status) || 0;
  if (!res || res.ok === false || status < 200 || status >= 300) {
    if (res && res.body && typeof res.body.cancel === "function") {
      await res.body.cancel().then(() => true, () => false);
    }
    if (status === 401 || status === 403) throw new Error("web.search rejected the Brave Search API key (HTTP " + status + ")");
    if (status === 429) throw new Error("web.search rate limited by Brave Search (HTTP 429)");
    throw new Error("web.search HTTP " + (status || "error"));
  }
  let payload = null;
  try {
    // Same hard cap as web.fetch: a search payload is small, never buffer whole.
    const capped = await readCappedBody(res, WEB_FETCH_LIMITS.maxBytes);
    if (capped.truncated) throw new Error("web.search response too large");
    if (!capped.text.trim() && typeof res.json === "function") {
      // Injected-fetch contract: json-only fakes carry no body stream to cap;
      // real fetch responses always take the capped path above.
      payload = await res.json();
      if (JSON.stringify(payload ?? null).length > WEB_FETCH_LIMITS.maxBytes) throw new Error("web.search response too large");
    } else {
      payload = JSON.parse(capped.text);
    }
  } catch (err) {
    if (err && /too large/.test(err.message)) throw new Error("web.search response too large");
    throw new Error("web.search returned an unreadable response");
  }
  const results = parseBraveSearchResults(payload, { maxResults: clampInt(count, 8, 1, 20) });
  return { query: q, count: results.length, results };
}
