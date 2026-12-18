// High-confidence secret detection: forbidden filenames plus content
// patterns for well-known token shapes. Matches are always reported
// redacted (pattern name + first 4 chars + length) — never the full value.
// Note: the regex literals below are written so their own source text does
// not match the patterns (a bracket class follows each prefix).

export const MAX_SCAN_BYTES = 2 * 1024 * 1024;

export const SECRET_PATTERNS = [
  { name: "private-key", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: "aws-access-key-id", regex: /AKIA[0-9A-Z]{16}/g },
  { name: "github-token", regex: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { name: "anthropic-key", regex: /sk-ant-[A-Za-z0-9-_]{20,}/g },
  { name: "openai-key", regex: /sk-[A-Za-z0-9]{32,}/g },
  { name: "slack-token", regex: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
  { name: "google-api-key", regex: /AIza[0-9A-Za-z_-]{35}/g },
  { name: "groq-key", regex: /gsk_[A-Za-z0-9]{40,}/g },
];

/**
 * Forbidden tracked filename check. Returns a reason string, or null when
 * the name is acceptable. `.env.example` (any depth) is the one exception.
 */
export function badFilenameReason(relPosixPath) {
  const base = relPosixPath.split("/").pop() ?? relPosixPath;
  if (base === ".env.example") return null;
  if (/^\.env(?:\.|$)/.test(base)) return "tracked .env file (only .env.example may be committed)";
  if (/\.pem$/i.test(base)) return "tracked *.pem key/certificate file";
  if (/\.key$/i.test(base)) return "tracked *.key file";
  if (base.startsWith("id_rsa")) return "tracked id_rsa* private key file";
  if (base.includes(".bak.")) return "tracked *.bak.* backup file";
  return null;
}

/** True when a buffer looks like text (no NUL byte in the first 4 KiB). */
export function looksLikeText(buf) {
  const probe = buf.subarray(0, 4096);
  return !probe.includes(0);
}

/** Redact a matched secret: prefix fragment + length only, never the value. */
export function redactMatch(match) {
  return `${match.slice(0, 4)}…[${match.length} chars]`;
}

/**
 * Scan text for secret patterns.
 * @returns hits: [{ pattern, line, redacted }] (line is 1-based).
 */
export function scanText(text) {
  const hits = [];
  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(text)) !== null) {
      hits.push({
        pattern: name,
        line: text.slice(0, m.index).split("\n").length,
        redacted: redactMatch(m[0]),
      });
      if (m.index === regex.lastIndex) regex.lastIndex++; // paranoia: empty match
    }
  }
  hits.sort((a, b) => a.line - b.line || a.pattern.localeCompare(b.pattern));
  return hits;
}
