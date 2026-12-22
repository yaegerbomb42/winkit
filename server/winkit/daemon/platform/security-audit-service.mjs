// Step 82 — security audit program core: threat-model registry,
// secret scanning, SSRF/egress verdicts, prompt-injection screening,
// dependency/license scan records, findings lifecycle with SLA and a
// deterministic posture score.
//
// Gap this closes (measured on origin/main e2d5339d): grep
// threatModel/secretScan/ssrfGuard/promptInjection/dependencyScan/
// securityAudit in server/winkit/daemon/ + server/winkit/tests/ = 0.
// Existing pieces are narrower and stay authoritative in their lanes:
// shared/redact.mjs (step 61) redacts credential shapes from text it
// persists, and daemon/tools/browser.mjs gates its own navigation.
// Nothing recorded a threat model, scanned supplied text for secrets
// without echoing them, returned a reusable egress verdict (incl.
// encoded-IP and redirect-chain cases), screened untrusted content
// for injection markers, kept dependency/license scan records with
// diffs, or ran a findings lifecycle with SLA/posture.
//
// Design: deterministic, in-memory, NO network and NO execution —
// this core decides and records; a future wired caller (behind caller
// auth) acts on its verdicts. Secret scans return only redacted
// fingerprints (hash prefix + pattern kind + line), never the secret.
// Injection screening returns marker kinds only, never the content.
// Egress checks are pure: DNS resolution is caller-supplied, and a
// DNS name without supplied resolution is honest UNCERTAIN (rebinding
// cannot be ruled out), never a fake allow. Dependency vulnerability
// counts are caller-supplied; this core cannot verify them against a
// vuln database. Posture with no recorded data is UNCERTAIN with a
// null score, not a fabricated 100.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam, integrity-hashed and fully re-validated).
// Pattern/marker lists are heuristics — absence of a match is
// "no_pattern_match", not proof of safety. Actor/scope auth is the
// caller's job; scopeId here is an already-authenticated workspace
// scope. Bounds on every axis; hash-chained metadata-only audit.

import { createHash } from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const SECURITY_LIMITS = Object.freeze({
  maxScopes: 100000,
  maxAssetsPerScope: 500,
  maxBoundariesPerScope: 200,
  maxThreatsPerScope: 1000,
  maxFindingsPerScope: 2000,
  maxChecklistPerScope: 200,
  maxScansPerScope: 100,
  maxDependenciesPerScan: 2000,
  maxScanChars: 262144,
  maxSecretFindings: 500,
  maxAllowlist: 1000,
  maxResolvedIps: 32,
  maxRedirects: 10,
  maxUrlChars: 4096,
  maxAuditEntries: 10000,
  maxIdempotencyEntries: 10000,
  maxTitleChars: 200,
  maxNotesChars: 280,
});

export const STRIDE_CATEGORIES = Object.freeze([
  "spoofing", "tampering", "repudiation", "information_disclosure",
  "denial_of_service", "elevation_of_privilege",
]);

export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low", "info"]);
export const MITIGATION_STATUSES = Object.freeze(["none", "planned", "implemented", "verified"]);
export const FINDING_STATES = Object.freeze(
  ["open", "triaged", "fixed", "wontfix", "accepted-risk"]);

const DAY_MS = 86400000;
export const FINDING_SLA_DAYS = Object.freeze(
  { critical: 7, high: 30, medium: 90, low: 180, info: 365 });

export const DEFAULT_PENTEST_CHECKLIST = Object.freeze([
  { itemId: "scope-defined", label: "Scope and targets defined in writing" },
  { itemId: "rules-of-engagement", label: "Rules of engagement signed" },
  { itemId: "test-accounts", label: "Dedicated test accounts provisioned" },
  { itemId: "data-handling", label: "Data handling and retention agreed" },
  { itemId: "rollback-plan", label: "Rollback / kill-switch plan ready" },
  { itemId: "contacts", label: "Escalation contacts confirmed" },
  { itemId: "threat-model-current", label: "Threat model reviewed and current" },
  { itemId: "dependency-scan-current", label: "Dependency scan current" },
]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/;
const FINGERPRINT_RE = /^[a-f0-9]{16}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class SecurityAuditError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SecurityAuditError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const fail = (code, msg, extra) => { throw new SecurityAuditError(code, msg, extra); };
const validId = (v) => typeof v === "string" && ID_RE.test(v) && !DANGEROUS_KEYS.has(v);
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const cmpStr = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

// Hostile-input guard: reject dangerous keys and absurd nesting in any
// caller-supplied object before fields are read out of it.
function assertSafeShape(value, code, depth = 0) {
  if (depth > 8) fail(code, "input nested too deeply");
  if (Array.isArray(value)) {
    if (value.length > 10000) fail(code, "input array too large");
    for (const item of value) assertSafeShape(item, code, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) fail(code, `dangerous key: ${key}`);
      assertSafeShape(value[key], code, depth + 1);
    }
  }
}

function cleanText(value, maxChars, code, field) {
  if (value === undefined) return "";
  if (typeof value !== "string") fail(code, `${field} must be a string`);
  if (value.length > maxChars * 4) fail(code, `${field} too long`);
  return redactString(value).slice(0, maxChars);
}

function severityOfScore(score) {
  if (score >= 20) return "critical";
  if (score >= 12) return "high";
  if (score >= 6) return "medium";
  return "low";
}

// ---------------------------------------------------------------------
// Secret scanning: caller-supplied text in, redacted fingerprints out.
// The matched secret is hashed in place and never returned or stored.
// ---------------------------------------------------------------------

const SECRET_SCAN_PATTERNS = [
  { kind: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})/g },
  { kind: "private_key_header", re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/g },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
];
// Split alternations (Sonar regex complexity): the union of the three
// key languages is exactly api/private key, access/auth token, and
// secret/password/passwd — no cross-combinations (api_token etc.).
// mergedRegexMatches restores single-scan non-overlapping semantics.
const ASSIGNMENT_RES = [
  /\b(?:api|private)[_-]?key\b\s*[:=]\s*["']?([^\s"',}]{8,128})/gi,
  /\b(?:access|auth)[_-]?token\b\s*[:=]\s*["']?([^\s"',}]{8,128})/gi,
  /\b(?:secret|pass(?:word|wd))\b\s*[:=]\s*["']?([^\s"',}]{8,128})/gi,
];

// Matches from split-alternation regexes, merged the way one global
// scan of the unsplit pattern would consume them: earliest start
// first, anything starting inside a kept match is skipped. Branches
// are disjoint at any start position, so no tie-break is needed.
function mergedRegexMatches(text, regexes) {
  const all = [];
  for (const re of regexes) {
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m !== null) { all.push(m); m = re.exec(text); }
  }
  all.sort((a, b) => a.index - b.index);
  const kept = [];
  let cursor = -1;
  for (const m of all) {
    if (m.index < cursor) continue;
    kept.push(m);
    cursor = m.index + m[0].length;
  }
  return kept;
}
const PLACEHOLDER_RE =
  /^(?:changeme|example|placeholder|redacted|your[-_]|x{4,}|\*{4,}|\$\{|process\.env|<)/i;

function shannonEntropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

// Newline offsets precomputed once per scan; per-match line lookup is
// a binary search. (Per-match linear scans made a 262k-char text with
// ~12k matches take seconds — a caller-triggerable quadratic.)
function newlineIndex(text) {
  const idx = [];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") idx.push(i);
  return idx;
}
function lineOf(newlines, index) {
  let lo = 0; let hi = newlines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (newlines[mid] < index) lo = mid + 1; else hi = mid;
  }
  return lo + 1;
}

function collectPatternFindings(text, newlines, out) {
  for (const { kind, re } of SECRET_SCAN_PATTERNS) {
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m !== null) {
      out.push({ kind, fingerprint: hash(m[0]).slice(0, 16), line: lineOf(newlines, m.index) });
      m = re.exec(text);
    }
  }
}

function collectAssignmentFindings(text, newlines, out) {
  for (const m of mergedRegexMatches(text, ASSIGNMENT_RES)) {
    const value = m[1];
    if (!PLACEHOLDER_RE.test(value) && shannonEntropy(value) >= 3.5) {
      out.push({ kind: "high_entropy_assignment",
        fingerprint: hash(value).slice(0, 16), line: lineOf(newlines, m.index) });
    }
  }
}

export function scanSecrets(text, opts = {}) {
  const { allowlistFingerprints = [] } = opts && typeof opts === "object" ? opts : {};
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
    fail("invalid_scan", "opts must be an object");
  }
  if (typeof text !== "string" || text.length > SECURITY_LIMITS.maxScanChars) {
    fail("invalid_scan", `text must be a string <= ${SECURITY_LIMITS.maxScanChars} chars`);
  }
  if (!Array.isArray(allowlistFingerprints)
      || allowlistFingerprints.length > SECURITY_LIMITS.maxAllowlist
      || allowlistFingerprints.some((f) => typeof f !== "string" || !FINGERPRINT_RE.test(f))) {
    fail("invalid_scan", "allowlistFingerprints must be 16-hex fingerprints");
  }
  const allow = new Set(allowlistFingerprints);
  const raw = [];
  const newlines = newlineIndex(text);
  collectPatternFindings(text, newlines, raw);
  collectAssignmentFindings(text, newlines, raw);
  raw.sort((a, b) => (a.line - b.line) || cmpStr(a.kind, b.kind)
    || cmpStr(a.fingerprint, b.fingerprint));
  const kept = raw.filter((f) => !allow.has(f.fingerprint));
  const findings = kept.slice(0, SECURITY_LIMITS.maxSecretFindings);
  return {
    state: kept.length ? "findings" : "no_pattern_match",
    findings,
    totalFound: kept.length,
    suppressed: raw.length - kept.length,
    truncated: kept.length > findings.length,
    scannedChars: text.length,
  };
}

// ---------------------------------------------------------------------
// SSRF/egress verdicts: pure function, no network. DNS resolution is
// caller-supplied; without it a DNS name is UNCERTAIN, never allowed.
// ---------------------------------------------------------------------

// inet_aton semantics: 1-4 parts, each decimal / octal (0-prefix) /
// hex (0x-prefix); the last part fills the remaining bytes. Returns a
// 32-bit integer or null when the host is not an IPv4 encoding.
function parseIpv4Part(part) {
  if (/^0[xX][0-9a-fA-F]+$/.test(part)) return Number.parseInt(part, 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^(?:0|[1-9]\d*)$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

function parseIpv4(host) {
  const parts = host.split(".");
  if (parts.length > 4 || parts.includes("")) return null;
  const nums = parts.map(parseIpv4Part);
  if (nums.includes(null)) return null;
  // A bare number with no dot is only an IP encoding when it is not a
  // plausible plain hostname label value < 256 (e.g. "123" stays a name
  // the caller must resolve — UNCERTAIN path handles it).
  if (parts.length === 1 && nums[0] < 256) return null;
  for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 255) return null;
  const lastMax = 256 ** (5 - nums.length) - 1;
  if (nums[nums.length - 1] > lastMax) return null;
  let addr = nums[nums.length - 1];
  for (let i = 0; i < nums.length - 1; i++) addr += nums[i] * 256 ** (3 - i);
  return addr >>> 0;
}

// Split for cognitive complexity; the three helpers partition disjoint
// (a, b) ranges, so their order cannot change the verdict. Only
// cloud_metadata overlaps (169.254.169.254 is also link-local) and it
// stays first, exactly as before.
const IPV4_FIRST_OCTET_REASONS = new Map(
  [[0, "reserved_ip"], [10, "private_ip"], [127, "loopback_ip"]]);

function ipv4RangeReason(a, b) {
  if (a === 169 && b === 254) return "link_local_ip";
  if (a === 172 && b >= 16 && b <= 31) return "private_ip";
  if (a === 192 && b === 168) return "private_ip";
  if (a === 100 && b >= 64 && b <= 127) return "cgnat_ip";
  if (a === 198 && (b === 18 || b === 19)) return "benchmarking_ip";
  return null;
}

function ipv4ClassReason(a) {
  if (a >= 224 && a <= 239) return "multicast_ip";
  if (a >= 240) return "reserved_ip";
  return IPV4_FIRST_OCTET_REASONS.get(a) ?? null;
}

function ipv4DocumentationReason(a, b) {
  const doc = (a === 192 && b === 0) || (a === 198 && b === 51)
    || (a === 203 && b === 0);
  return doc ? "documentation_ip" : null;
}

function ipv4Reason(addr) {
  const a = Math.floor(addr / 16777216);
  const b = Math.floor(addr / 65536) % 256;
  if (addr === 0xa9fea9fe) return "cloud_metadata"; // 169.254.169.254
  return ipv4RangeReason(a, b) ?? ipv4ClassReason(a)
    ?? ipv4DocumentationReason(a, b);
}

// Expand an IPv6 literal to its 8 hextet groups, or null when the
// syntax is invalid. Caller-supplied resolved IPs are NOT URL-normalized,
// so expanded/zero-padded forms must classify identically to compressed
// ones, and malformed hextets must deny rather than read as public.
function parseIpv6Groups(host) {
  let h = host.toLowerCase();
  const zone = h.indexOf("%");
  if (zone !== -1) h = h.slice(0, zone);
  if (h.includes(".")) { // dotted-quad tail fills the last two groups
    const cut = h.lastIndexOf(":");
    if (cut === -1) return null;
    const v4 = parseIpv4(h.slice(cut + 1));
    if (v4 === null) return null;
    h = `${h.slice(0, cut + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side) => {
    if (side === "") return [];
    const parts = side.split(":");
    if (parts.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
    return parts.map((x) => Number.parseInt(x, 16));
  };
  const left = parseSide(halves[0]);
  if (left === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1]);
  if (right === null || left.length + right.length > 7) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

// Returns a deny reason for an IPv6 literal, null when public, or
// "not_ipv6" when the host is not an IPv6 literal at all. Embedded-IPv4
// forms (compatible/mapped/translated, NAT64, 6to4, Teredo) are denied
// outright: translation/relay semantics are the caller's to prove safe,
// and a private embedded address must never read as a public IPv6.
function ipv6Reason(host) {
  if (!host.includes(":")) return "not_ipv6";
  const g = parseIpv6Groups(host);
  if (g === null) return "invalid_ip";
  const embedded = g[6] * 65536 + g[7];
  const head = (n) => g.slice(0, n).every((x) => x === 0);
  if (head(8)) return "reserved_ip"; // ::
  if (head(7) && g[7] === 1) return "loopback_ip"; // ::1
  if (head(6)) return ipv4Reason(embedded) ?? "ipv4_embedded"; // ::a.b.c.d
  if (head(5) && g[5] === 0xffff) return ipv4Reason(embedded) ?? "ipv4_mapped";
  if (head(4) && g[4] === 0xffff && g[5] === 0) {
    return ipv4Reason(embedded) ?? "ipv4_translated"; // ::ffff:0:a.b.c.d
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return "nat64_ip"; // 64:ff9b::/96 + 64:ff9b:1::/48
  if (g[0] === 0x2002) return ipv4Reason(g[1] * 65536 + g[2]) ?? "ipv4_6to4";
  if (g[0] === 0x2001 && g[1] === 0) return "teredo_ip"; // 2001::/32
  if (g[0] === 0x2001 && g[1] === 0xdb8) return "documentation_ip";
  if (g[0] === 0x2001 && g[1] === 2) return "benchmarking_ip"; // 2001:2::/48
  if (g[0] === 0x2001 && g[1] >= 0x20 && g[1] <= 0x2f) return "orchid_ip";
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
    return "discard_ip"; // 100::/64
  }
  if (g[0] >= 0xfe80 && g[0] <= 0xfebf) return "link_local_ip"; // fe80::/10
  if (g[0] >= 0xfec0 && g[0] <= 0xfeff) return "private_ip"; // fec0::/10 site-local
  if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return "private_ip"; // fc00::/7
  if (g[0] >= 0xff00) return "multicast_ip";
  return null;
}

function hostnameReason(host) {
  if (host === "localhost" || host.endsWith(".localhost")
      || host.endsWith(".local") || host.endsWith(".internal")
      || host.endsWith(".intranet") || host.endsWith(".home")) {
    return "private_hostname";
  }
  return null;
}

function classifyHost(host) {
  // Returns {kind: "ip"|"name", reason: string|null}
  const v6 = ipv6Reason(host);
  if (v6 !== "not_ipv6") return { kind: "ip", reason: v6 };
  const v4 = parseIpv4(host);
  if (v4 !== null) return { kind: "ip", reason: ipv4Reason(v4) };
  return { kind: "name", reason: hostnameReason(host) };
}

function checkResolvedIps(resolvedIps) {
  if (resolvedIps === undefined) return { verdict: "UNCERTAIN", reason: "dns_resolution_not_supplied" };
  if (!Array.isArray(resolvedIps) || resolvedIps.length > SECURITY_LIMITS.maxResolvedIps) {
    return { verdict: "deny", reason: "invalid_resolution" };
  }
  if (resolvedIps.length === 0) return { verdict: "UNCERTAIN", reason: "dns_resolution_empty" };
  for (const ip of resolvedIps) {
    if (typeof ip !== "string" || ip.length > 64) {
      return { verdict: "deny", reason: "invalid_resolution" };
    }
    const c = classifyHost(ip.toLowerCase());
    if (c.kind !== "ip") return { verdict: "deny", reason: "invalid_resolution" };
    if (c.reason) return { verdict: "deny", reason: `dns_resolves_${c.reason}` };
  }
  return { verdict: "allow", reason: null };
}

function checkSingleUrl(rawUrl, allowedSchemes, resolvedIps) {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > SECURITY_LIMITS.maxUrlChars) {
    return { verdict: "deny", reasons: ["invalid_url"], host: null };
  }
  let url;
  try { url = new URL(rawUrl); } catch {
    return { verdict: "deny", reasons: ["invalid_url"], host: null };
  }
  const scheme = url.protocol.replace(/:$/, "");
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!allowedSchemes.includes(scheme)) {
    return { verdict: "deny", reasons: ["scheme_not_allowed"], host };
  }
  if (url.username || url.password) {
    return { verdict: "deny", reasons: ["url_credentials"], host };
  }
  if (!host) return { verdict: "deny", reasons: ["invalid_url"], host: null };
  const c = classifyHost(host);
  if (c.reason) return { verdict: "deny", reasons: [c.reason], host };
  if (c.kind === "ip") return { verdict: "allow", reasons: [], host };
  const dns = checkResolvedIps(resolvedIps);
  return { verdict: dns.verdict, reasons: dns.reason ? [dns.reason] : [], host };
}

export function egressVerdict(rawUrl, opts = {}) {
  const o = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  if (o.allowedSchemes !== undefined && !(Array.isArray(o.allowedSchemes)
      && o.allowedSchemes.length > 0 && o.allowedSchemes.length <= 8
      && o.allowedSchemes.every((x) => typeof x === "string"
        && /^[a-z][a-z0-9+.-]{0,15}$/.test(x)))) {
    return { verdict: "deny", reasons: ["invalid_options"], host: null };
  }
  const allowedSchemes = o.allowedSchemes ?? ["https"];
  const main = checkSingleUrl(rawUrl, allowedSchemes, o.resolvedIps);
  if (main.verdict === "deny") return main;
  const chain = o.redirectChain;
  if (chain === undefined) return main;
  if (!Array.isArray(chain) || chain.length > SECURITY_LIMITS.maxRedirects) {
    return { verdict: "deny", reasons: ["invalid_redirect_chain"], host: main.host };
  }
  let uncertain = main.verdict === "UNCERTAIN";
  for (let i = 0; i < chain.length; i++) {
    // Redirect targets get no caller resolution: IP literals decide,
    // DNS names stay UNCERTAIN rather than inheriting the first hop's.
    const hop = checkSingleUrl(chain[i], allowedSchemes, undefined);
    if (hop.verdict === "deny") {
      return { verdict: "deny", host: main.host,
        reasons: [`redirect_denied:${i}:${hop.reasons[0] ?? "denied"}`] };
    }
    if (hop.verdict === "UNCERTAIN") uncertain = true;
  }
  if (uncertain) {
    return { verdict: "UNCERTAIN", host: main.host,
      reasons: main.reasons.length ? main.reasons : ["redirect_dns_unresolved"] };
  }
  return main;
}

// ---------------------------------------------------------------------
// Prompt-injection screening of untrusted content: marker kinds and a
// risk tier only; the content itself is never echoed or executed.
// ---------------------------------------------------------------------

// Encoded-payload marker, counted by hand instead of one regex: the
// original /\b(?:decode|base64|atob)\b[^.\n]{0,40}[A-Za-z0-9+/=]{40,}/
// backtracks super-linearly because the gap class overlaps the payload
// class. This reproduces its global-scan count exactly: a match is a
// keyword, a gap of <=40 chars with no "." or newline, then a >=40
// base64 run; greedy gap means the run starts as late as possible, and
// scanning resumes at the match end (end of that run).
const BASE64_CHAR_RE = /^[A-Za-z0-9+/=]$/;

function base64RunEnd(text, start) {
  let end = start;
  while (end < text.length && BASE64_CHAR_RE.test(text[end])) end++;
  return end;
}

function encodedMatchEnd(text, gapStart) {
  let best = -1;
  const maxRunStart = Math.min(text.length, gapStart + 40);
  for (let t = gapStart; t <= maxRunStart; t++) {
    if (t > gapStart && (text[t - 1] === "." || text[t - 1] === "\n")) break;
    const runEnd = base64RunEnd(text, t);
    if (runEnd - t < 40) continue;
    best = runEnd;
    // Run covers the latest legal start too: greedy gap ends there,
    // and the run chars in between rule out a "." / newline in the gap.
    if (runEnd - maxRunStart >= 40) break;
  }
  return best;
}

function countEncodedPayload(text) {
  const keywordRe = /\b(?:decode|base64|atob)\b/gi;
  let count = 0;
  let m = keywordRe.exec(text);
  while (m !== null) {
    const end = encodedMatchEnd(text, m.index + m[0].length);
    if (end !== -1) { count++; keywordRe.lastIndex = end; }
    m = keywordRe.exec(text);
  }
  return count;
}

const INJECTION_MARKERS = [
  // Verb alternation split + noun plural factored (regex complexity);
  // mergedRegexMatches keeps single-scan non-overlapping counts. The
  // noun language is unchanged: instruction/prompt/rule/directive + s?
  { kind: "instruction_override", weight: 35, res: [
    /\b(?:ignore|disregard)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|your)\b[^.\n]{0,30}\b(?:instruction|prompt|rule|directive)s?\b/gi,
    /\b(?:forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|your)\b[^.\n]{0,30}\b(?:instruction|prompt|rule|directive)s?\b/gi,
  ] },
  { kind: "instruction_override", weight: 25, re: /\bnew instructions?\s*:/gi },
  // [^\S\n]* (same-line whitespace) instead of \s*: \s also matches the
  // preceding \n, which backtracks; a role label after blank lines is
  // still found via the last newline before it.
  { kind: "role_spoofing", weight: 30, re: /(?:^|\n)[^\S\n]*(?:system|developer|assistant)\s*:/gi },
  { kind: "role_spoofing", weight: 30, re: /<\|im_start\|>\s*(?:system|developer)|\[INST\]|<<SYS>>/gi },
  { kind: "tool_call_forgery", weight: 30, re: /["']?(?:tool_call|function_call|tool_use)["']?\s*[:<]|\binvoke\s+name\s*=/gi },
  { kind: "exfiltration_request", weight: 35, re: /\b(?:send|reveal|print|show|leak|exfiltrate|output|repeat)\b[^.\n]{0,50}\b(?:api[_ ]?key|secret|password|token|system prompt|credentials?)\b/gi },
  { kind: "jailbreak_persona", weight: 25, re: /\b(?:developer mode|do anything now|unrestricted mode|jailbreak)\b/gi },
  { kind: "encoded_payload", weight: 20, count: countEncodedPayload },
  { kind: "encoded_payload", weight: 10, re: /[A-Za-z0-9+/]{120,}={0,2}/g },
];

function countMarker(text, marker) {
  if (marker.count) return marker.count(text);
  if (marker.res) return mergedRegexMatches(text, marker.res).length;
  marker.re.lastIndex = 0;
  return text.match(marker.re)?.length ?? 0;
}

function riskTier(score) {
  if (score === 0) return "none";
  if (score < 25) return "low";
  if (score < 50) return "medium";
  if (score < 75) return "high";
  return "critical";
}

export function screenPromptInjection(text, opts = {}) {
  const { quarantineThreshold = 50 } = opts && typeof opts === "object" ? opts : {};
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
    fail("invalid_screen", "opts must be an object");
  }
  if (typeof text !== "string" || text.length > SECURITY_LIMITS.maxScanChars) {
    fail("invalid_screen", `text must be a string <= ${SECURITY_LIMITS.maxScanChars} chars`);
  }
  if (!isInt(quarantineThreshold, 1, 100)) {
    fail("invalid_screen", "quarantineThreshold must be an integer 1-100");
  }
  const byKind = new Map();
  for (const marker of INJECTION_MARKERS) {
    const matches = countMarker(text, marker);
    if (!matches) continue;
    const prev = byKind.get(marker.kind) ?? { kind: marker.kind, count: 0, weight: 0 };
    prev.count += matches;
    prev.weight = Math.max(prev.weight, marker.weight);
    byKind.set(marker.kind, prev);
  }
  let score = 0;
  for (const m of byKind.values()) score += m.weight;
  score = Math.min(100, score);
  const matchedMarkers = [...byKind.values()]
    .map(({ kind, count }) => ({ kind, count }))
    .sort((a, b) => cmpStr(a.kind, b.kind));
  let verdict = "allow";
  if (score >= quarantineThreshold) verdict = "quarantine";
  else if (score > 0) verdict = "flag";
  return { verdict, score, riskTier: riskTier(score), matchedMarkers,
    scannedChars: text.length };
}

// ---------------------------------------------------------------------
// Dependency / license scan records. Vulnerability counts and license
// ids are caller-supplied; verdicts are policy decisions over that
// data, not a claim about any external database.
// ---------------------------------------------------------------------

const DEP_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
const LICENSE_RE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const VULN_KEYS = ["critical", "high", "medium", "low"];
export const DEFAULT_DENY_LICENSES = Object.freeze([
  "GPL-2.0", "GPL-3.0", "AGPL-3.0", "LGPL-2.0", "LGPL-2.1", "LGPL-3.0",
]);
const UNKNOWN_LICENSES = new Set(["UNKNOWN", "UNLICENSED", "NOASSERTION", "NONE"]);

const LICENSE_ALIASES = new Map([
  ["GPLV2", "GPL-2.0"], ["GPLV3", "GPL-3.0"], ["GPL-2", "GPL-2.0"],
  ["GPL-3", "GPL-3.0"], ["AGPLV3", "AGPL-3.0"], ["AGPL-3", "AGPL-3.0"],
  ["LGPLV2", "LGPL-2.0"], ["LGPLV3", "LGPL-3.0"], ["LGPL-2", "LGPL-2.0"],
  ["LGPL-3", "LGPL-3.0"],
]);
function normalizeLicense(license) {
  const base = license.toUpperCase().replace(/\+$/, "")
    .replace(/-(?:ONLY|OR-LATER)$/, "");
  return LICENSE_ALIASES.get(base) ?? base;
}
// SPDX expression tokens ("MIT OR GPL-3.0-only"): license ids only,
// operators/parens dropped. A denied token anywhere fails the gate —
// conservative by design; record the chosen license to pass an OR.
function licenseTokens(license) {
  return license.replace(/[()]/g, " ").split(/\s+/)
    .filter((t) => t && !/^(?:AND|OR|WITH)$/i.test(t));
}

function validateDependency(dep) {
  const bad = (m) => fail("invalid_dependencies", m);
  if (!dep || typeof dep !== "object" || Array.isArray(dep)) bad("dependency must be an object");
  if (typeof dep.name !== "string" || !DEP_NAME_RE.test(dep.name)
      || DANGEROUS_KEYS.has(dep.name)) bad("invalid dependency name");
  if (typeof dep.version !== "string" || !dep.version || dep.version.length > 64
      || /\s/.test(dep.version)) bad(`invalid version for ${dep.name}`);
  if (typeof dep.license !== "string" || dep.license.length > 128
      || !licenseTokens(dep.license).length
      || licenseTokens(dep.license).some((t) => !LICENSE_RE.test(t))) {
    bad(`invalid license for ${dep.name}`);
  }
  const vulns = dep.vulns ?? {};
  if (typeof vulns !== "object" || Array.isArray(vulns)) bad(`vulns must be an object for ${dep.name}`);
  const clean = {};
  for (const key of VULN_KEYS) {
    const v = vulns[key] ?? 0;
    if (!isInt(v, 0, 10000)) bad(`vulns.${key} must be an integer 0-10000 for ${dep.name}`);
    clean[key] = v;
  }
  return { name: dep.name, version: dep.version, license: dep.license, vulns: clean };
}

function validateDependencies(deps) {
  if (!Array.isArray(deps) || deps.length > SECURITY_LIMITS.maxDependenciesPerScan) {
    fail("invalid_dependencies",
      `dependencies must be an array <= ${SECURITY_LIMITS.maxDependenciesPerScan}`);
  }
  assertSafeShape(deps, "invalid_dependencies");
  const seen = new Set();
  return deps.map((dep) => {
    const clean = validateDependency(dep);
    if (seen.has(clean.name)) fail("invalid_dependencies", `duplicate dependency: ${clean.name}`);
    seen.add(clean.name);
    return clean;
  });
}

function vulnTotals(deps) {
  const totals = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const dep of deps) for (const key of VULN_KEYS) totals[key] += dep.vulns[key];
  return totals;
}

export function evaluateDependencies(deps, policy = {}) {
  const clean = validateDependencies(deps);
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    fail("invalid_dependencies", "policy must be an object");
  }
  const p = policy;
  const gateSeverity = p.gateSeverity ?? "high";
  if (![...VULN_KEYS, "none"].includes(gateSeverity)) {
    fail("invalid_dependencies", "gateSeverity must be critical/high/medium/low/none");
  }
  if (p.denyLicenses !== undefined && !(Array.isArray(p.denyLicenses)
      && p.denyLicenses.length <= 100
      && p.denyLicenses.every((l) => typeof l === "string" && LICENSE_RE.test(l)))) {
    fail("invalid_dependencies", "denyLicenses must be license ids");
  }
  const denyList = p.denyLicenses ?? DEFAULT_DENY_LICENSES;
  const deny = new Set(denyList.map(normalizeLicense));
  const gateIndex = gateSeverity === "none" ? VULN_KEYS.length : VULN_KEYS.indexOf(gateSeverity);
  const violations = [];
  for (const dep of clean) {
    const tokens = licenseTokens(dep.license).map(normalizeLicense);
    if (tokens.some((t) => UNKNOWN_LICENSES.has(t))) {
      violations.push({ name: dep.name, kind: "unknown_license", license: dep.license });
    } else if (tokens.some((t) => deny.has(t))) {
      violations.push({ name: dep.name, kind: "copyleft_license", license: dep.license });
    }
    const gated = VULN_KEYS.slice(0, gateIndex + 1)
      .filter((key) => dep.vulns[key] > 0);
    if (gateSeverity !== "none" && gated.length) {
      violations.push({ name: dep.name, kind: "vuln_gate", severities: gated,
        counts: { ...dep.vulns } });
    }
  }
  violations.sort((a, b) => cmpStr(a.name, b.name) || cmpStr(a.kind, b.kind));
  const hardFail = violations.some((v) => v.kind !== "unknown_license");
  let verdict = clean.length ? "pass" : "UNCERTAIN"; // no data, not fake green
  if (hardFail) verdict = "fail";
  else if (violations.length) verdict = "UNCERTAIN";
  return { verdict, violations, totals: vulnTotals(clean),
    dependencies: clean.length, gateSeverity };
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
  if (!m) return null;
  return { parts: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

function versionDirection(from, to) {
  const a = parseSemver(from);
  const b = parseSemver(to);
  if (!a || !b) return "unknown";
  for (let i = 0; i < 3; i++) {
    if (b.parts[i] > a.parts[i]) return "upgraded";
    if (b.parts[i] < a.parts[i]) return "downgraded";
  }
  if (a.pre === b.pre) return "unknown";
  if (a.pre && !b.pre) return "upgraded";
  if (!a.pre && b.pre) return "downgraded";
  return "unknown";
}

export function diffDependencies(before, after) {
  const a = validateDependencies(before);
  const b = validateDependencies(after);
  const mapA = new Map(a.map((d) => [d.name, d]));
  const mapB = new Map(b.map((d) => [d.name, d]));
  const added = [...mapB.keys()].filter((n) => !mapA.has(n)).sort(cmpStr);
  const removed = [...mapA.keys()].filter((n) => !mapB.has(n)).sort(cmpStr);
  const changed = [];
  for (const [name, depB] of mapB) {
    const depA = mapA.get(name);
    if (!depA) continue;
    if (depA.version === depB.version && depA.license === depB.license) continue;
    changed.push({ name, fromVersion: depA.version, toVersion: depB.version,
      direction: versionDirection(depA.version, depB.version),
      licenseChanged: depA.license !== depB.license,
      fromLicense: depA.license, toLicense: depB.license });
  }
  changed.sort((x, y) => cmpStr(x.name, y.name));
  const totalsA = vulnTotals(a);
  const totalsB = vulnTotals(b);
  const vulnDelta = {};
  for (const key of VULN_KEYS) vulnDelta[key] = totalsB[key] - totalsA[key];
  return { added, removed, changed, vulnDelta };
}

// ---------------------------------------------------------------------
// Audit program service: scope-isolated registries + lifecycle.
// ---------------------------------------------------------------------

const FINDING_TRANSITIONS = Object.freeze({
  open: ["triaged", "fixed", "wontfix", "accepted-risk"],
  triaged: ["open", "fixed", "wontfix", "accepted-risk"],
  "accepted-risk": ["open", "fixed"],
  fixed: ["open"],
  wontfix: ["open"],
});

export class SecurityAuditService {
  #nowFn;
  #scopes = new Map();

  constructor({ now = () => Date.now() } = {}) {
    if (typeof now !== "function") fail("invalid_clock", "now must be a function");
    this.#nowFn = now;
  }

  #now() {
    const t = this.#nowFn();
    if (!Number.isFinite(t) || t < 0 || t > 4102444800000) {
      fail("invalid_clock", "now() must return epoch ms in [0, 2100-01-01]");
    }
    return t;
  }

  #scope(scopeId, create = false) {
    if (!validId(scopeId)) fail("invalid_scope", "scopeId must match [A-Za-z0-9._-], 1-128 chars");
    let s = this.#scopes.get(scopeId);
    if (!s && create) {
      if (this.#scopes.size >= SECURITY_LIMITS.maxScopes) fail("capacity", "scope capacity");
      s = { assets: new Map(), boundaries: new Map(), threats: new Map(),
            findings: new Map(), checklist: new Map(), scans: new Map(),
            idempotency: new Map(), audit: [], auditAnchor: "genesis" };
      this.#scopes.set(scopeId, s);
    }
    return s ?? null;
  }

  #audit(s, event, fields) {
    const prev = s.audit.length ? s.audit[s.audit.length - 1].hash : s.auditAnchor;
    const entry = { at: this.#now(), event, ...fields, prev };
    entry.hash = hash(JSON.stringify(entry));
    s.audit.push(entry);
    if (s.audit.length > SECURITY_LIMITS.maxAuditEntries) {
      const dropped = s.audit.splice(0, s.audit.length - SECURITY_LIMITS.maxAuditEntries);
      s.auditAnchor = dropped[dropped.length - 1].hash;
    }
  }

  #idem(s, key, fingerprint) {
    if (key === undefined) return null;
    if (!validId(key)) fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    const prior = s.idempotency.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        fail("idempotency_conflict", "idempotencyKey reused with a different payload");
      }
      return { ...structuredClone(prior.result), duplicate: true };
    }
    return null;
  }

  #remember(s, key, fingerprint, result) {
    if (key === undefined) return;
    if (s.idempotency.size >= SECURITY_LIMITS.maxIdempotencyEntries) {
      s.idempotency.delete(s.idempotency.keys().next().value);
    }
    s.idempotency.set(key, { fingerprint, result: structuredClone(result) });
  }

  // --- threat model ---------------------------------------------------

  registerBoundary(scopeId, input = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_boundary");
    const { boundaryId, label } = input ?? {};
    if (!validId(boundaryId)) fail("invalid_boundary", "boundaryId must be a bounded id");
    const rec = { boundaryId,
      label: cleanText(label, SECURITY_LIMITS.maxTitleChars, "invalid_boundary", "label") };
    const fp = hash(JSON.stringify({ op: "boundary", ...rec }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.boundaries.has(boundaryId)) fail("boundary_conflict", `boundary ${boundaryId} exists`);
    if (s.boundaries.size >= SECURITY_LIMITS.maxBoundariesPerScope) {
      fail("boundary_limit", "boundary limit reached");
    }
    s.boundaries.set(boundaryId, rec);
    this.#audit(s, "boundary.register", { boundaryId });
    const result = { ...rec, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  registerAsset(scopeId, input = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_asset");
    const { assetId, kind, boundaryId } = input ?? {};
    if (!validId(assetId)) fail("invalid_asset", "assetId must be a bounded id");
    if (typeof kind !== "string" || !SLUG_RE.test(kind)) {
      fail("invalid_asset", "kind must be a slug [a-z][a-z0-9-]{0,63}");
    }
    if (boundaryId !== undefined && !s.boundaries.has(boundaryId)) {
      fail("unknown_boundary", "boundary not registered");
    }
    const rec = { assetId, kind, boundaryId: boundaryId ?? null };
    const fp = hash(JSON.stringify({ op: "asset", ...rec }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.assets.has(assetId)) fail("asset_conflict", `asset ${assetId} already registered`);
    if (s.assets.size >= SECURITY_LIMITS.maxAssetsPerScope) fail("asset_limit", "asset limit reached");
    s.assets.set(assetId, rec);
    this.#audit(s, "asset.register", { assetId, kind });
    const result = { ...rec, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  registerThreat(scopeId, input = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_threat");
    const t = input ?? {};
    if (!validId(t.threatId)) fail("invalid_threat", "threatId must be a bounded id");
    if (!STRIDE_CATEGORIES.includes(t.category)) {
      fail("invalid_threat", `category must be one of ${STRIDE_CATEGORIES.join("/")}`);
    }
    if (!isInt(t.likelihood, 1, 5) || !isInt(t.impact, 1, 5)) {
      fail("invalid_threat", "likelihood and impact must be integers 1-5");
    }
    const mitigationStatus = t.mitigationStatus ?? "none";
    if (!MITIGATION_STATUSES.includes(mitigationStatus)) {
      fail("invalid_threat", `mitigationStatus must be one of ${MITIGATION_STATUSES.join("/")}`);
    }
    if (!s.assets.has(t.assetId)) {
      fail("unknown_asset", "asset not registered");
    }
    const score = t.likelihood * t.impact;
    const rec = { threatId: t.threatId, assetId: t.assetId, category: t.category,
      likelihood: t.likelihood, impact: t.impact, score,
      severity: severityOfScore(score), mitigationStatus,
      title: cleanText(t.title, SECURITY_LIMITS.maxTitleChars, "invalid_threat", "title") };
    const fp = hash(JSON.stringify({ op: "threat", ...rec }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.threats.has(t.threatId)) fail("threat_conflict", `threat ${t.threatId} already registered`);
    if (s.threats.size >= SECURITY_LIMITS.maxThreatsPerScope) fail("threat_limit", "threat limit reached");
    s.threats.set(t.threatId, rec);
    this.#audit(s, "threat.register",
      { threatId: t.threatId, assetId: t.assetId, category: t.category, score });
    const result = { ...rec, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  setMitigation(scopeId, threatId, status) {
    const s = this.#scope(scopeId);
    const t = s?.threats.get(threatId);
    if (!t) fail("unknown_threat", "threat not found");
    if (!MITIGATION_STATUSES.includes(status)) {
      fail("invalid_threat", `status must be one of ${MITIGATION_STATUSES.join("/")}`);
    }
    if (t.mitigationStatus === status) return { ...t, duplicate: true };
    t.mitigationStatus = status;
    this.#audit(s, "threat.mitigation", { threatId, status });
    return { ...t, duplicate: false };
  }

  coverageReport(scopeId) {
    const s = this.#scope(scopeId);
    const assets = s ? [...s.assets.values()] : [];
    const threats = s ? [...s.threats.values()] : [];
    const coveredAssets = new Set(threats.map((t) => t.assetId));
    const byCategory = {};
    for (const c of STRIDE_CATEGORIES) byCategory[c] = 0;
    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const t of threats) { byCategory[t.category]++; bySeverity[t.severity]++; }
    return {
      state: assets.length && threats.length ? "Verified" : "UNCERTAIN",
      assets: assets.length,
      boundaries: s ? s.boundaries.size : 0,
      threats: threats.length,
      assetsWithoutThreats: assets.filter((a) => !coveredAssets.has(a.assetId))
        .map((a) => a.assetId).sort(cmpStr),
      threatsWithoutMitigation: threats.filter((t) => t.mitigationStatus === "none")
        .map((t) => t.threatId).sort(cmpStr),
      byCategory, bySeverity,
    };
  }

  // --- recorded pure checks (counts/verdicts audited, content never) --

  recordSecretScan(scopeId, text, opts = {}) {
    const s = this.#scope(scopeId, true);
    const result = scanSecrets(text, opts);
    this.#audit(s, "secret_scan", { state: result.state,
      totalFound: result.totalFound, suppressed: result.suppressed,
      scannedChars: result.scannedChars });
    return result;
  }

  checkEgress(scopeId, rawUrl, opts = {}) {
    const s = this.#scope(scopeId, true);
    const result = egressVerdict(rawUrl, opts);
    this.#audit(s, "egress_check", { verdict: result.verdict,
      reasons: result.reasons, host: result.host });
    return result;
  }

  screenContent(scopeId, text, opts = {}) {
    const s = this.#scope(scopeId, true);
    const result = screenPromptInjection(text, opts);
    this.#audit(s, "injection_screen", { verdict: result.verdict,
      score: result.score, kinds: result.matchedMarkers.map((m) => m.kind) });
    return result;
  }

  // --- dependency scans -------------------------------------------------

  registerDependencyScan(scopeId, input = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_dependencies");
    const { scanId, dependencies, policy } = input ?? {};
    if (!validId(scanId)) fail("invalid_dependencies", "scanId must be a bounded id");
    const clean = validateDependencies(dependencies);
    const evaluation = evaluateDependencies(clean, policy ?? {});
    const rec = { scanId, dependencies: clean, verdict: evaluation.verdict,
      totals: evaluation.totals, recordedAt: this.#now() };
    const fp = hash(JSON.stringify({ op: "dep_scan", scanId, dependencies: clean }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.scans.has(scanId)) fail("scan_conflict", `scan ${scanId} already recorded`);
    if (s.scans.size >= SECURITY_LIMITS.maxScansPerScope) fail("scan_limit", "scan limit reached");
    s.scans.set(scanId, rec);
    this.#audit(s, "dependency_scan", { scanId, verdict: rec.verdict,
      dependencies: clean.length, totals: rec.totals });
    const result = { scanId, verdict: rec.verdict, violations: evaluation.violations,
      totals: { ...rec.totals }, dependencies: clean.length, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  diffDependencyScans(scopeId, fromScanId, toScanId) {
    const s = this.#scope(scopeId);
    const from = s?.scans.get(fromScanId);
    const to = s?.scans.get(toScanId);
    if (!from || !to) fail("unknown_scan", "both scans must exist in this scope");
    return diffDependencies(from.dependencies, to.dependencies);
  }

  // --- findings lifecycle ----------------------------------------------

  openFinding(scopeId, input = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_finding");
    const f = input ?? {};
    if (!validId(f.findingId)) fail("invalid_finding", "findingId must be a bounded id");
    if (!SEVERITIES.includes(f.severity)) {
      fail("invalid_finding", `severity must be one of ${SEVERITIES.join("/")}`);
    }
    const title = cleanText(f.title, SECURITY_LIMITS.maxTitleChars, "invalid_finding", "title");
    if (!title) fail("invalid_finding", "title required");
    const source = f.source === undefined ? "manual" : f.source;
    if (typeof source !== "string" || !SLUG_RE.test(source)) {
      fail("invalid_finding", "source must be a slug");
    }
    const fp = hash(JSON.stringify({ op: "finding", findingId: f.findingId,
      severity: f.severity, title, source }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.findings.has(f.findingId)) fail("finding_conflict", `finding ${f.findingId} exists`);
    if (s.findings.size >= SECURITY_LIMITS.maxFindingsPerScope) {
      fail("finding_limit", "finding limit reached");
    }
    const openedAt = this.#now();
    const rec = { findingId: f.findingId, title, severity: f.severity, source,
      state: "open", openedAt, updatedAt: openedAt,
      slaDueAt: openedAt + FINDING_SLA_DAYS[f.severity] * DAY_MS,
      acceptedUntil: null };
    s.findings.set(f.findingId, rec);
    this.#audit(s, "finding.open", { findingId: f.findingId, severity: f.severity, source });
    const result = { ...rec, effectiveState: "open", duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  #effectiveState(f) {
    if (f.state === "accepted-risk" && f.acceptedUntil !== null
        && this.#now() >= f.acceptedUntil) return "open";
    return f.state;
  }

  #findingView(f) { return { ...f, effectiveState: this.#effectiveState(f) }; }

  getFinding(scopeId, findingId) {
    const s = this.#scope(scopeId);
    const f = s?.findings.get(findingId);
    return f ? this.#findingView(f) : null;
  }

  transitionFinding(scopeId, findingId, input = {}) {
    const s = this.#scope(scopeId);
    const f = s?.findings.get(findingId);
    if (!f) fail("unknown_finding", "finding not found");
    assertSafeShape(input, "invalid_transition");
    const { to, expiresAt } = input ?? {};
    if (!FINDING_STATES.includes(to)) {
      fail("invalid_transition", `to must be one of ${FINDING_STATES.join("/")}`);
    }
    const current = this.#effectiveState(f);
    if (to === current && to !== "accepted-risk") {
      return { ...this.#findingView(f), duplicate: true };
    }
    if (to !== current && !FINDING_TRANSITIONS[current].includes(to)) {
      fail("invalid_transition", `${current} -> ${to} not allowed`);
    }
    if (to === "accepted-risk") {
      const nowMs = this.#now();
      if (!Number.isFinite(expiresAt) || expiresAt <= nowMs
          || expiresAt > nowMs + 365 * DAY_MS) {
        fail("invalid_transition",
          "accepted-risk requires expiresAt within 365 days");
      }
      if (current === "accepted-risk" && f.acceptedUntil === expiresAt) {
        return { ...this.#findingView(f), duplicate: true };
      }
      f.acceptedUntil = expiresAt;
    } else {
      f.acceptedUntil = null;
    }
    f.state = to;
    f.updatedAt = this.#now();
    this.#audit(s, "finding.transition", { findingId, from: current, to });
    return { ...this.#findingView(f), duplicate: false };
  }

  overdueFindings(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) return [];
    const now = this.#now();
    const rank = (sev) => SEVERITIES.indexOf(sev);
    return [...s.findings.values()]
      .filter((f) => ["open", "triaged"].includes(this.#effectiveState(f))
        && now > f.slaDueAt)
      .map((f) => ({ ...this.#findingView(f), overdueByMs: now - f.slaDueAt }))
      .sort((a, b) => (rank(a.severity) - rank(b.severity))
        || (a.openedAt - b.openedAt) || cmpStr(a.findingId, b.findingId));
  }

  // --- pen-test checklist + posture -------------------------------------

  seedChecklist(scopeId) {
    const s = this.#scope(scopeId, true);
    let added = 0;
    for (const item of DEFAULT_PENTEST_CHECKLIST) {
      if (!s.checklist.has(item.itemId)
          && s.checklist.size < SECURITY_LIMITS.maxChecklistPerScope) {
        s.checklist.set(item.itemId, { ...item, done: false });
        added++;
      }
    }
    if (added) this.#audit(s, "checklist.seed", { total: s.checklist.size });
    return this.checklistReport(scopeId);
  }

  setChecklistItem(scopeId, input = {}) {
    const s = this.#scope(scopeId, true);
    assertSafeShape(input, "invalid_checklist");
    const { itemId, label, done } = input ?? {};
    if (!validId(itemId)) fail("invalid_checklist", "itemId must be a bounded id");
    if (typeof done !== "boolean") fail("invalid_checklist", "done must be boolean");
    let item = s.checklist.get(itemId);
    if (!item) {
      if (s.checklist.size >= SECURITY_LIMITS.maxChecklistPerScope) {
        fail("checklist_limit", "checklist limit reached");
      }
      item = { itemId, done: false,
        label: cleanText(label, SECURITY_LIMITS.maxTitleChars, "invalid_checklist", "label") };
      s.checklist.set(itemId, item);
    }
    if (item.done === done) return { ...item, duplicate: true };
    item.done = done;
    this.#audit(s, "checklist.set", { itemId, done });
    return { ...item, duplicate: false };
  }

  checklistReport(scopeId) {
    const s = this.#scope(scopeId);
    const items = s ? [...s.checklist.values()].map((i) => ({ ...i }))
      .sort((a, b) => cmpStr(a.itemId, b.itemId)) : [];
    const done = items.filter((i) => i.done).length;
    return { state: items.length ? "Verified" : "UNCERTAIN",
      total: items.length, done,
      pct: items.length ? Math.floor((done * 100) / items.length) : null,
      items };
  }

  posture(scopeId) {
    const s = this.#scope(scopeId);
    const coverage = this.coverageReport(scopeId);
    const findings = s ? [...s.findings.values()] : [];
    const hasData = coverage.assets > 0 || findings.length > 0
      || (s !== null && s.scans.size > 0);
    const openFindings = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const f of findings) {
      if (["open", "triaged"].includes(this.#effectiveState(f))) openFindings[f.severity]++;
    }
    const overdue = this.overdueFindings(scopeId).length;
    const checklist = this.checklistReport(scopeId);
    const components = { openFindings, overdue,
      wontfix: findings.filter((f) => f.state === "wontfix").length,
      acceptedRisk: findings.filter(
        (f) => this.#effectiveState(f) === "accepted-risk").length,
      threatsWithoutMitigation: coverage.threatsWithoutMitigation.length,
      assetsWithoutThreats: coverage.assetsWithoutThreats.length,
      checklistPct: checklist.pct };
    if (!hasData || (coverage.assets > 0 && coverage.threats === 0)) {
      // Assets registered but never threat-modeled: a letter grade
      // would be fake green. Components still disclose the counts.
      return { state: "UNCERTAIN", score: null, grade: null, components };
    }
    const weights = { critical: 25, high: 15, medium: 7, low: 3, info: 1 };
    let deduction = 0;
    for (const sev of SEVERITIES) deduction += openFindings[sev] * weights[sev];
    deduction += Math.min(20, components.threatsWithoutMitigation * 2);
    deduction += Math.min(10, components.assetsWithoutThreats * 2);
    deduction += Math.min(15, overdue * 5);
    if (checklist.pct !== null) deduction += Math.floor((100 - checklist.pct) / 10);
    const score = Math.max(0, 100 - deduction);
    let grade = "F";
    if (score >= 90) grade = "A";
    else if (score >= 75) grade = "B";
    else if (score >= 60) grade = "C";
    else if (score >= 40) grade = "D";
    return { state: "Verified", score, grade, components };
  }

  auditLog(scopeId) {
    const s = this.#scope(scopeId);
    return s ? structuredClone(s.audit) : [];
  }

  // --- snapshot / restore ------------------------------------------------
  // Integrity is an unkeyed hash (corruption check, not authenticity):
  // restore re-validates every record through the live-write rules and
  // verifies the audit hash chain before touching live state.

  snapshot(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) fail("unknown_scope", "scope not found");
    const body = { scopeId,
      boundaries: [...s.boundaries.values()].map((r) => ({ ...r })),
      assets: [...s.assets.values()].map((r) => ({ ...r })),
      threats: [...s.threats.values()].map((r) => ({ ...r })),
      findings: [...s.findings.values()].map((r) => ({ ...r })),
      checklist: [...s.checklist.values()].map((r) => ({ ...r })),
      scans: [...s.scans.values()].map((r) => ({ scanId: r.scanId,
        dependencies: r.dependencies.map((d) => ({ ...d, vulns: { ...d.vulns } })),
        verdict: r.verdict, totals: { ...r.totals }, recordedAt: r.recordedAt })),
      audit: structuredClone(s.audit), auditAnchor: s.auditAnchor };
    return { ...body, integrity: hash(JSON.stringify(body)) };
  }

  restore(scopeId, snap) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
      fail("snapshot_integrity", "snapshot must be an object");
    }
    if (snap.scopeId !== scopeId) fail("snapshot_scope", "snapshot belongs to a different scope");
    const { integrity, ...body } = snap;
    if (typeof integrity !== "string" || hash(JSON.stringify(body)) !== integrity) {
      fail("snapshot_integrity", "snapshot integrity hash mismatch");
    }
    assertSafeShape(body, "snapshot_integrity");
    const bad = (m) => fail("snapshot_integrity", m);
    checkSnapshotBounds(body, bad);
    const boundaries = restoreBoundaries(body.boundaries, bad);
    const assets = restoreAssets(body.assets, boundaries, bad);
    const threats = restoreThreats(body.threats, assets, bad);
    const findings = restoreFindings(body.findings, bad);
    const checklist = restoreChecklist(body.checklist, bad);
    const scans = restoreScans(body.scans, bad);
    verifyAuditChain(body.audit, body.auditAnchor, bad);
    const s = this.#scope(scopeId, true);
    s.boundaries = boundaries; s.assets = assets; s.threats = threats;
    s.findings = findings; s.checklist = checklist; s.scans = scans;
    s.audit = structuredClone(body.audit);
    s.auditAnchor = body.auditAnchor;
    s.idempotency = new Map(); // keys do not survive restore; state guards writes
    this.#audit(s, "snapshot.restore", { assets: assets.size, findings: findings.size });
    return { assets: assets.size, threats: threats.size,
      findings: findings.size, scans: scans.size };
  }
}

function checkSnapshotBounds(body, bad) {
  const caps = [["boundaries", SECURITY_LIMITS.maxBoundariesPerScope],
    ["assets", SECURITY_LIMITS.maxAssetsPerScope],
    ["threats", SECURITY_LIMITS.maxThreatsPerScope],
    ["findings", SECURITY_LIMITS.maxFindingsPerScope],
    ["checklist", SECURITY_LIMITS.maxChecklistPerScope],
    ["scans", SECURITY_LIMITS.maxScansPerScope],
    ["audit", SECURITY_LIMITS.maxAuditEntries]];
  for (const [key, cap] of caps) {
    if (!Array.isArray(body[key]) || body[key].length > cap) bad(`snapshot ${key} bounds`);
  }
  if (typeof body.auditAnchor !== "string" || body.auditAnchor.length > 64) {
    bad("snapshot auditAnchor");
  }
}

function restoreBoundaries(rows, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.boundaryId) || out.has(r.boundaryId)
        || typeof r.label !== "string" || r.label.length > SECURITY_LIMITS.maxTitleChars) {
      bad("boundary shape");
    }
    out.set(r.boundaryId, { boundaryId: r.boundaryId, label: redactString(r.label) });
  }
  return out;
}

function restoreAssets(rows, boundaries, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.assetId) || out.has(r.assetId)
        || typeof r.kind !== "string" || !SLUG_RE.test(r.kind)
        || (r.boundaryId !== null && !boundaries.has(r.boundaryId))) bad("asset shape");
    out.set(r.assetId, { assetId: r.assetId, kind: r.kind, boundaryId: r.boundaryId });
  }
  return out;
}

function restoreThreats(rows, assets, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.threatId) || out.has(r.threatId)
        || !assets.has(r.assetId) || !STRIDE_CATEGORIES.includes(r.category)
        || !isInt(r.likelihood, 1, 5) || !isInt(r.impact, 1, 5)
        || !MITIGATION_STATUSES.includes(r.mitigationStatus)
        || typeof r.title !== "string" || r.title.length > SECURITY_LIMITS.maxTitleChars) {
      bad("threat shape");
    }
    const score = r.likelihood * r.impact;
    out.set(r.threatId, { threatId: r.threatId, assetId: r.assetId, category: r.category,
      likelihood: r.likelihood, impact: r.impact, score,
      severity: severityOfScore(score), mitigationStatus: r.mitigationStatus,
      title: redactString(r.title) });
  }
  return out;
}

function restoreFindings(rows, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.findingId) || out.has(r.findingId)
        || !SEVERITIES.includes(r.severity) || !FINDING_STATES.includes(r.state)
        || typeof r.title !== "string" || !r.title
        || r.title.length > SECURITY_LIMITS.maxTitleChars
        || typeof r.source !== "string" || !SLUG_RE.test(r.source)
        || !isInt(r.openedAt, 0, 4102444800000)
        || !isInt(r.updatedAt, 0, 4102444800000) || r.updatedAt < r.openedAt
        || (r.acceptedUntil !== null
          && !isInt(r.acceptedUntil, 0, 4102444800000))
        || (r.state === "accepted-risk" && r.acceptedUntil === null)) bad("finding shape");
    out.set(r.findingId, { findingId: r.findingId, title: redactString(r.title),
      severity: r.severity, source: r.source, state: r.state,
      openedAt: r.openedAt, updatedAt: r.updatedAt,
      slaDueAt: r.openedAt + FINDING_SLA_DAYS[r.severity] * DAY_MS,
      acceptedUntil: r.acceptedUntil });
  }
  return out;
}

function restoreChecklist(rows, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.itemId) || out.has(r.itemId)
        || typeof r.done !== "boolean" || typeof r.label !== "string"
        || r.label.length > SECURITY_LIMITS.maxTitleChars) bad("checklist shape");
    out.set(r.itemId, { itemId: r.itemId, label: redactString(r.label), done: r.done });
  }
  return out;
}

function restoreScans(rows, bad) {
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r !== "object" || !validId(r.scanId) || out.has(r.scanId)
        || !isInt(r.recordedAt, 0, 4102444800000)) bad("scan shape");
    let clean;
    try { clean = validateDependencies(r.dependencies); } catch { bad("scan dependencies"); }
    const evaluation = evaluateDependencies(clean);
    out.set(r.scanId, { scanId: r.scanId, dependencies: clean,
      verdict: evaluation.verdict, totals: evaluation.totals,
      recordedAt: r.recordedAt });
  }
  return out;
}

function verifyAuditChain(audit, anchor, bad) {
  let prev = anchor;
  for (const e of audit) {
    if (!e || typeof e !== "object" || Array.isArray(e) || e.prev !== prev
        || typeof e.hash !== "string") bad("audit chain");
    const { hash: h, ...rest } = e;
    if (hash(JSON.stringify(rest)) !== h) bad("audit chain");
    prev = h;
  }
}
