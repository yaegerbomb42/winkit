// Minimal, dependency-free HTML inspection helpers for the smoke suite:
// sane-document checks, sequential <script> balancing, bridge markers, and
// local-reference extraction/resolution. Deliberately NOT a full parser:
// it handles quoted attribute values (a ">" inside quotes must not end a
// tag) and ignores markup inside HTML comments / later script strings.
import { dirname, join, resolve } from "node:path";

// Quote-aware tag scanner: consumes "..." and '...' spans so a ">" inside an
// attribute value (e.g. a data: SVG favicon) does not terminate the tag early.
const TAG_RE = /<(script|img|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTR_RE = /([a-zA-Z][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g;

// <link> rel values whose href must resolve locally. A missing rel is also
// checked; other rels (canonical, preconnect, dns-prefetch, alternate) are
// not file references and are skipped.
const CHECKED_LINK_RELS = new Set([
  "stylesheet",
  "icon",
  "apple-touch-icon",
  "mask-icon",
  "manifest",
  "modulepreload",
  "preload",
]);

export const BRIDGE_OPEN_MARK = "<!-- YAEGER_API_BRIDGE -->";
export const BRIDGE_CLOSE_MARK = "<!-- /YAEGER_API_BRIDGE -->";

/** Parse one tag's attributes into a lowercase-name -> value map (first wins). */
export function parseAttrs(tagText) {
  const attrs = new Map();
  for (const m of tagText.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

/**
 * Extract checkable references from a document:
 *   <script src>, <img src>, and <link href> for the rel values above.
 * Returns [{ tag, attr, value, rel, index }] in document order.
 */
export function extractRefs(html) {
  const refs = [];
  for (const m of html.matchAll(TAG_RE)) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttrs(m[0]);
    if (tag === "link") {
      const rel = (attrs.get("rel") ?? "").toLowerCase();
      const tokens = rel.split(/\s+/).filter(Boolean);
      const checkable =
        tokens.length === 0 || tokens.some((t) => CHECKED_LINK_RELS.has(t));
      if (!checkable || !attrs.has("href")) continue;
      refs.push({ tag, attr: "href", value: attrs.get("href"), rel, index: m.index });
    } else {
      if (!attrs.has("src")) continue;
      refs.push({ tag, attr: "src", value: attrs.get("src"), rel: "", index: m.index });
    }
  }
  return refs;
}

const SKIP_SCHEME_RE = /^(?:data:|blob:|mailto:|javascript:|tel:)/i;

/**
 * True if a reference should be resolved against the local tree.
 * Skips external (http(s):, protocol-relative //), data:/blob:/mailto:/
 * javascript:, and pure fragment/query refs ("#x", "?y").
 */
export function isLocalRef(value) {
  const ref = String(value ?? "").trim();
  if (ref === "") return false;
  if (ref.startsWith("#") || ref.startsWith("?")) return false;
  if (ref.startsWith("//")) return false;
  if (/^https?:/i.test(ref)) return false;
  if (SKIP_SCHEME_RE.test(ref)) return false;
  // Strip query/hash: nothing left means it pointed at the page itself.
  const clean = ref.split(/[?#]/, 1)[0];
  return clean !== "";
}

/**
 * Resolve a local reference to an absolute filesystem path.
 * Root-absolute refs ("/x/y") resolve against the repo root (GitHub Pages
 * serves the repo root); relative refs resolve against the HTML file's
 * directory. Query/hash are stripped and %-escapes decoded best-effort.
 */
export function resolveRef(repoRoot, htmlAbsPath, rawRef) {
  const ref = String(rawRef).trim();
  let clean = ref.split(/[?#]/, 1)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Malformed %-escape: keep the raw text; the existence check will fail
    // with the literal name, which is the actionable signal.
  }
  if (clean.startsWith("/")) {
    return resolve(join(repoRoot, "." + clean));
  }
  return resolve(join(dirname(htmlAbsPath), clean));
}

// Sequential script scan. A "<script>" appearing inside an earlier script's
// string content (e.g. "<script><\/script>" in bundled JS) must NOT count as
// a new open tag, and HTML comments must not count either. State machine:
// outside a script, comments are skipped and opens/closes are counted;
// inside a script, only the next real "</script>" closes it.
const SCRIPT_TOKEN_RE =
  /<!--[\s\S]*?-->|<script\b(?:[^>"']|"[^"]*"|'[^']*')*>|<\/script\s*>/gi;

/** Check that top-level <script>…</script> pairs balance. */
export function checkScriptBalance(html) {
  let inScript = false;
  let opens = 0;
  for (const m of html.matchAll(SCRIPT_TOKEN_RE)) {
    const tok = m[0];
    const isComment = tok.startsWith("<!--");
    const isClose = /^<\/script/i.test(tok);
    if (inScript) {
      if (isClose) inScript = false;
      // Nested "<script>" tokens inside script content are strings, ignore.
      continue;
    }
    if (isComment) continue;
    if (isClose) {
      return { balanced: false, opens, reason: "stray </script> with no matching <script>" };
    }
    opens++;
    inScript = true;
  }
  if (inScript) {
    return { balanced: false, opens, reason: `unclosed <script> (${opens} open tag(s), missing </script>)` };
  }
  return { balanced: true, opens, reason: "" };
}

/** Count occurrences of an exact marker string. */
export function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

/**
 * Sane-document checks for an app index.html. Returns a list of problems
 * (empty = sane): doctype, <html>, <head>, non-empty <title>, viewport meta,
 * and balanced <script> tags.
 */
export function checkDocumentSanity(html) {
  const problems = [];
  if (!/<!doctype\s+html(?=[\s>])/i.test(html)) problems.push("missing <!doctype html>");
  if (!/<html\b/i.test(html)) problems.push("missing <html> tag");
  if (!/<head\b/i.test(html)) problems.push("missing <head> tag");

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, "").trim() : "";
  if (!titleText) problems.push("missing or empty <title>");

  let hasViewport = false;
  for (const m of html.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = parseAttrs(m[0]);
    if ((attrs.get("name") ?? "").toLowerCase() === "viewport") {
      hasViewport = true;
      break;
    }
  }
  if (!hasViewport) problems.push('missing <meta name="viewport">');

  const balance = checkScriptBalance(html);
  if (!balance.balanced) problems.push(`unbalanced <script> tags: ${balance.reason}`);

  return problems;
}
