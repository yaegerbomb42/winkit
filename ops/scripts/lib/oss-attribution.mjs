/* Step 98 — OSS adoption and attribution core.
   The lockfiles are the pinned source of truth (exact version + integrity
   hash per package). This module turns them into (a) a deterministic
   THIRD_PARTY_NOTICES.md and (b) a license-policy verdict that fails
   closed: strong copyleft and unknown licenses are violations, weak
   copyleft (LGPL/MPL/EPL/CC-BY) ships only under a recorded, exact
   name@version exception, so a version bump forces re-review. */
import { createHash } from "node:crypto";

const ALLOW = new Set([
  "0BSD", "Apache-2.0", "BlueOak-1.0.0", "BSD-2-Clause", "BSD-3-Clause",
  "CC0-1.0", "ISC", "MIT", "MIT-0", "Python-2.0", "Unlicense", "Zlib",
]);
const REVIEW = new Set([
  "CC-BY-3.0", "CC-BY-4.0", "CDDL-1.0", "EPL-1.0", "EPL-2.0",
  "LGPL-2.0-only", "LGPL-2.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later",
  "LGPL-3.0-only", "LGPL-3.0-or-later", "MPL-1.1", "MPL-2.0",
]);
const DENY_PREFIX = ["AGPL-", "BUSL-", "Commons-Clause", "Elastic-", "GPL-", "SSPL-"];

/* Recorded weak-copyleft reviews, exact name@version. A bump expires the
   entry and oss-notices --check fails until a human re-reviews. */
const sharpReason = "sharp/libvips unmodified upstream platform binary; LGPL relink via replaceable shared library, attribution in THIRD_PARTY_NOTICES.md";
const lightningReason = "lightningcss unmodified upstream; MPL-2.0 file-level copyleft, no Winkit source in covered files, attribution in THIRD_PARTY_NOTICES.md";
export const REVIEWED_EXCEPTIONS = Object.freeze(Object.fromEntries([
  ...[
    "@img/sharp-libvips-darwin-arm64@1.3.5", "@img/sharp-libvips-darwin-x64@1.3.5",
    "@img/sharp-libvips-linux-arm64@1.3.5", "@img/sharp-libvips-linux-arm@1.3.5",
    "@img/sharp-libvips-linux-ppc64@1.3.5", "@img/sharp-libvips-linux-riscv64@1.3.5",
    "@img/sharp-libvips-linux-s390x@1.3.5", "@img/sharp-libvips-linux-x64@1.3.5",
    "@img/sharp-libvips-linuxmusl-arm64@1.3.5", "@img/sharp-libvips-linuxmusl-x64@1.3.5",
    "@img/sharp-wasm32@0.35.6", "@img/sharp-win32-arm64@0.35.6",
    "@img/sharp-win32-ia32@0.35.6", "@img/sharp-win32-x64@0.35.6",
  ].map((k) => [k, sharpReason]),
  ...[
    "lightningcss@1.30.2", "lightningcss-android-arm64@1.30.2",
    "lightningcss-darwin-arm64@1.30.2", "lightningcss-darwin-x64@1.30.2",
    "lightningcss-freebsd-x64@1.30.2", "lightningcss-linux-arm-gnueabihf@1.30.2",
    "lightningcss-linux-arm64-gnu@1.30.2", "lightningcss-linux-arm64-musl@1.30.2",
    "lightningcss-linux-x64-gnu@1.30.2", "lightningcss-linux-x64-musl@1.30.2",
    "lightningcss-win32-arm64-msvc@1.30.2", "lightningcss-win32-x64-msvc@1.30.2",
  ].map((k) => [k, lightningReason]),
  ["axe-core@4.14.1", "dev-only accessibility test engine; MPL-2.0 file-level copyleft, unmodified, not shipped to users"],
  ["caniuse-lite@1.0.30001832", "browser-support dataset; CC-BY-4.0 attribution in THIRD_PARTY_NOTICES.md"],
]));

export function collectPackages(lock, tree) {
  const out = [];
  for (const [path, entry] of Object.entries(lock?.packages ?? {})) {
    if (!path || !entry?.version || entry.link) continue;
    const name = path.split("node_modules/").pop();
    if (!name) continue;
    out.push({
      name, version: entry.version, license: entry.license ?? "",
      integrity: entry.integrity ?? "", resolved: entry.resolved ?? "",
      dev: entry.dev === true, optional: entry.optional === true, tree,
    });
  }
  return out.sort(byNameVersion);
}

const byNameVersion = (a, b) =>
  a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true });

export function mergePackages(lists) {
  const byKey = new Map();
  for (const pkg of lists.flat()) {
    const key = `${pkg.name}@${pkg.version}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...pkg, trees: [pkg.tree] });
    } else {
      prev.dev = prev.dev && pkg.dev; // prod in any tree is prod
      prev.optional = prev.optional && pkg.optional;
      if (!prev.license && pkg.license) prev.license = pkg.license;
      if (!prev.integrity && pkg.integrity) prev.integrity = pkg.integrity;
      if (!prev.trees.includes(pkg.tree)) prev.trees.push(pkg.tree);
    }
  }
  for (const pkg of byKey.values()) pkg.trees.sort();
  return [...byKey.values()].sort(byNameVersion);
}

function classifyId(id) {
  if (ALLOW.has(id)) return "allow";
  if (REVIEW.has(id)) return "review";
  if (DENY_PREFIX.some((p) => id.startsWith(p))) return "deny";
  return "unknown";
}

/* SPDX expression verdict. OR = recipient chooses the best branch;
   AND = every obligation applies, worst branch wins. WITH exception
   keeps the base license verdict. Anything unparsable is unknown. */
export function classifyLicense(expr) {
  const text = typeof expr === "string" ? expr.trim() : "";
  if (!text) return { verdict: "unknown", ids: [] };
  const tokens = text.replace(/([()])/g, " $1 ").split(/\s+/).filter(Boolean);
  const ids = [];
  let pos = 0;
  const rankOr = { allow: 0, review: 1, unknown: 2, deny: 3 };
  const rankAnd = { allow: 0, review: 1, unknown: 2, deny: 3 };
  function parseOr() {
    let verdict = parseAnd();
    while (tokens[pos] === "OR") { pos++; const next = parseAnd(); if (rankOr[next] < rankOr[verdict]) verdict = next; }
    return verdict;
  }
  function parseAnd() {
    let verdict = parseAtom();
    while (tokens[pos] === "AND") { pos++; const next = parseAtom(); if (rankAnd[next] > rankAnd[verdict]) verdict = next; }
    return verdict;
  }
  function parseAtom() {
    const tok = tokens[pos++];
    if (tok === "(") {
      const verdict = parseOr();
      if (tokens[pos] !== ")") return "unknown";
      pos++;
      return verdict;
    }
    if (!tok || tok === ")" || tok === "AND" || tok === "OR") return "unknown";
    ids.push(tok);
    if (tokens[pos] === "WITH") { pos += 2; } // skip exception id
    return classifyId(tok);
  }
  const verdict = parseOr();
  if (pos !== tokens.length) return { verdict: "unknown", ids };
  return { verdict, ids };
}

export function evaluatePolicy(packages, exceptions = REVIEWED_EXCEPTIONS) {
  const counts = { allow: 0, review: 0, deny: 0, unknown: 0 };
  const violations = [];
  const reviewed = [];
  for (const pkg of packages) {
    const { verdict } = classifyLicense(pkg.license);
    counts[verdict]++;
    const key = `${pkg.name}@${pkg.version}`;
    if (verdict === "review" && exceptions[key]) { reviewed.push(key); continue; }
    if (verdict !== "allow") {
      violations.push({ name: pkg.name, version: pkg.version, license: pkg.license || "(missing)", verdict });
    }
  }
  return { ok: violations.length === 0, counts, violations, reviewed };
}

export function renderNotices(packages) {
  const sorted = [...packages].sort(byNameVersion);
  const canonical = sorted.map((p) =>
    [p.name, p.version, p.license, p.dev ? "dev" : "prod", p.trees.join("+"), p.integrity].join("|")).join("\n");
  const hash = createHash("sha256").update(canonical).digest("hex");
  const prod = sorted.filter((p) => !p.dev).length;
  const lines = [
    "# Third-Party Notices",
    "",
    "Winkit is MIT-licensed (see LICENSE). It bundles the open-source packages",
    "below, pinned by exact version and integrity hash in",
    "`apps/winkit/package-lock.json` and `server/winkit/package-lock.json`.",
    "Each package remains under its own license; weak-copyleft (LGPL/MPL/CC-BY)",
    "packages ship unmodified under recorded reviews in",
    "`ops/scripts/lib/oss-attribution.mjs`. Regenerate with",
    "`node ops/scripts/oss-notices.mjs --write`; CI freshness + license policy",
    "via `node ops/scripts/oss-notices.mjs --check`.",
    "",
    `${sorted.length} packages (${prod} prod, ${sorted.length - prod} dev-only).`,
    "",
    `manifest-sha256: ${hash}`,
    "",
    "| Package | Version | License | Scope | Trees |",
    "|---|---|---|---|---|",
    ...sorted.map((p) =>
      `| ${p.name} | ${p.version} | ${p.license || "UNKNOWN"} | ${p.dev ? "dev" : "prod"} | ${p.trees.join(", ")} |`),
    "",
  ];
  return lines.join("\n");
}
