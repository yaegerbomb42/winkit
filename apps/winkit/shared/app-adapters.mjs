/**
 * Pluggable app adapters (docs/notes/12): manifest schema, fail-closed loader,
 * registry with provenance, and surface resolution.
 *
 * One pure contract shared by the host daemon (public/winkit.mjs), the browser
 * UI and tests. Execution stays where it already lives: declarative shell /
 * cdp_eval actions and full-MCP plugins run through vm/plugins-mcp.cjs, DOM
 * through the browser broker, GUI through the verified computer-use runtime.
 * This module only decides *which* adapter serves an app and *on which
 * surface*, in the established Plugin > Code > DOM > Vision order.
 *
 * Honesty / safety rules enforced here:
 * - Validation is fail-closed: unknown surfaces, risk tiers, auth scopes,
 *   malformed actions or oversized match lists reject the whole manifest.
 * - Provenance is recorded at load (source, installedBy, version, content
 *   hash, trust). A manifest can never assert its own trust level.
 * - Company adapters must carry a valid content signature
 *   (`signature: "sha256:<hash of canonical manifest without signature>"`);
 *   unsigned or tampered company manifests are rejected, never downgraded.
 *   Workspace adapters may be unsigned but are labeled trust:"unsigned".
 * - Registry precedence is explicit: pin > company > workspace > builtin.
 *   Shadowed duplicates are reported, never silently merged.
 * - Sandbox scope is declared, not assumed: a manifest may declare
 *   `sandbox: { network: { egress, hosts }, fs: { read, write } }`, validated
 *   fail-closed (unknown keys, wildcard/private hosts, escaping paths all
 *   reject). Declaring a sandbox opts into restrictive defaults (no egress,
 *   no fs access) for anything omitted. A legacy manifest without one is
 *   normalized as egress:"undeclared" — never dressed up as sandboxed — and
 *   the approval gate treats undeclared scope as needing a human look.
 * - Enforcement decisions are pure functions over the declared scope:
 *   checkAdapterEgress(adapter, url) and checkAdapterFsAccess(adapter,
 *   path, mode) decide url egress (none/allowlist/open, wildcard
 *   `*.domain` = exactly one label, private/loopback always denied,
 *   http(s) scheme + valid port) and fs access (declared read/write
 *   roots, traversal/absolute rejection, write does not imply read).
 *   Undeclared scope is never treated as sandboxed; every denial emits
 *   a redacted adapterAuditEvent (opts.audit).
 * - Every normalized adapter and every resolution carries approval-gate
 *   data (adapterApprovalGate) derived from risk tier, auth scope, trust
 *   and declared sandbox, plus a redacted audit event (adapterAuditEvent)
 *   for the trajectory / audit log. This module decides and records; the
 *   execution layer (vm/plugins-mcp.cjs, browser broker, HITL approvals)
 *   enforces.
 */

import { sha256Hex } from "./context-receipt.mjs";
import { posteriorFor, MIN_MATURE_OUTCOMES } from "./route-outcomes.mjs";

export const ADAPTER_MANIFEST_VERSION = 1;

/** Surfaces an adapter may declare, in router preference order. */
export const ADAPTER_SURFACES = ["plugin", "code", "dom", "gui"];

/** Surface -> routeTier() tier/name, so resolution speaks the router's language. */
export const SURFACE_TIERS = {
  plugin: { tier: 0, name: "plugin" },
  code: { tier: 1, name: "code" },
  dom: { tier: 2, name: "dom" },
  gui: { tier: 3, name: "vision" },
};

/** Risk tiers reuse the tool-risk vocabulary (shared/tool-risk.mjs). */
export const ADAPTER_RISK_TIERS = ["read", "write", "execute", "destructive_or_external"];

/** How much credential reach an adapter asks for. Recorded, not granted here. */
export const ADAPTER_AUTH_SCOPES = ["none", "workspace", "user", "company"];

export const ADAPTER_SOURCES = ["builtin", "workspace", "company"];

/** Declared network egress modes. "undeclared" is loader-assigned only. */
export const ADAPTER_EGRESS_MODES = ["none", "allowlist", "open"];

/** Higher wins when two sources ship the same adapter id. */
const SOURCE_PRECEDENCE = { builtin: 1, workspace: 2, company: 3 };

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const MAX_MATCH_ENTRIES = 32;
const MAX_CAPABILITIES = 32;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const strList = (v, max) =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200);

/** Canonical JSON (sorted keys, recursive) so hashes are stable across writers. */
export function canonicalManifestJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalManifestJson).join(",") + "]";
  if (isObj(value)) {
    return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalManifestJson(value[k])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * JSON parse errors must never echo manifest content into errors[] or the
 * audit log: Node's JSON.parse message can quote a snippet of the input
 * (which may contain a credential). Keep the failure, drop the payload.
 */
function jsonParseError(e) {
  const message = String(e?.message || "");
  const location = message.match(/line \d+ column \d+/i)?.[0] || message.match(/position \d+/i)?.[0];
  return "invalid JSON" + (location ? " (" + location + ")" : "");
}

/** Content hash of a manifest with any signature field removed. */
export function adapterManifestHash(manifest) {
  if (!isObj(manifest)) return "";
  const { signature, ...unsigned } = manifest;
  return sha256Hex(canonicalManifestJson(unsigned));
}

/** The signature a publisher embeds: "sha256:<adapterManifestHash>". */
export function signAdapterManifest(manifest) {
  return "sha256:" + adapterManifestHash(manifest);
}


const MAX_SANDBOX_ENTRIES = 32;
const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PRIVATE_HOST_RE = /(^|\.)(localhost|local|internal|intranet|home|lan)$/;

function validateSandboxHost(h) {
  if (typeof h !== "string" || h.length > 253 || h !== h.toLowerCase()) return "invalid sandbox host " + h;
  if (h === "*" || h.startsWith("*") && !h.startsWith("*.")) return "sandbox host wildcard must be *.domain: " + h;
  if (h.includes("://") || h.includes("/") || h.includes(":")) return "sandbox host must be a bare DNS name: " + h;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h.replace(/^\*\./, ""))) {
    return "sandbox hosts must be DNS names, not IP literals: " + h;
  }
  if (!HOST_RE.test(h)) return "invalid sandbox host " + h;
  if (PRIVATE_HOST_RE.test(h.replace(/^\*\./, ""))) return "sandbox host is private/loopback: " + h;
  return null;
}

function validateSandboxPath(p, label) {
  if (typeof p !== "string" || !p || p.length > 300) return "invalid sandbox " + label + " path";
  if (p.includes("\0") || p.includes("\\")) return "invalid sandbox " + label + " path " + p;
  if (p === "~" || p.startsWith("~/")) return "sandbox " + label + " path must not use ~: " + p;
  const rel = p.startsWith("/workspace/") ? p.slice("/workspace/".length) : p;
  if (rel.startsWith("/") || rel.split("/").includes("..")) {
    return "sandbox " + label + " path escapes the workspace: " + p;
  }
  return null;
}

function sandboxList(v, label, check) {
  if (!Array.isArray(v) || v.length > MAX_SANDBOX_ENTRIES) return "sandbox." + label + " must be an array of at most " + MAX_SANDBOX_ENTRIES;
  if (new Set(v).size !== v.length) return "duplicate sandbox." + label + " entries";
  for (const item of v) { const e = check(item); if (e) return e; }
  return null;
}

/** Validate a declared sandbox scope. Error string, or null when valid/absent. */
export function validateAdapterSandbox(m) {
  if (m.sandbox === undefined) return null;
  const sb = m.sandbox;
  if (!isObj(sb)) return "sandbox must be an object";
  for (const k of Object.keys(sb)) if (!["network", "fs"].includes(k)) return "unknown sandbox key " + k;
  if (sb.network !== undefined) {
    if (!isObj(sb.network)) return "sandbox.network must be an object";
    for (const k of Object.keys(sb.network)) if (!["egress", "hosts"].includes(k)) return "unknown sandbox.network key " + k;
    const egress = sb.network.egress ?? "none";
    if (!ADAPTER_EGRESS_MODES.includes(egress)) return "unknown sandbox egress " + egress;
    if (egress === "allowlist") {
      if (!Array.isArray(sb.network.hosts) || !sb.network.hosts.length) return "allowlist egress requires sandbox.network.hosts";
      const e = sandboxList(sb.network.hosts, "network.hosts", validateSandboxHost);
      if (e) return e;
    } else if (sb.network.hosts !== undefined) {
      return "sandbox.network.hosts only allowed with allowlist egress";
    }
  }
  if (sb.fs !== undefined) {
    if (!isObj(sb.fs)) return "sandbox.fs must be an object";
    for (const k of Object.keys(sb.fs)) if (!["read", "write"].includes(k)) return "unknown sandbox.fs key " + k;
    for (const label of ["read", "write"]) {
      if (sb.fs[label] === undefined) continue;
      const e = sandboxList(sb.fs[label], "fs." + label, (p) => validateSandboxPath(p, "fs." + label));
      if (e) return e;
    }
    // Declared scope must not contradict the declared risk tier.
    if (sb.fs.write?.length && m.riskTier === "read") return "sandbox.fs.write requires a riskTier above read";
  }
  if (sb.network?.egress === "open" && m.riskTier === "read") return "open egress requires a riskTier above read";
  return null;
}

/**
 * Normalized sandbox scope. Declared-but-omitted parts default restrictive
 * (egress none, no fs). Undeclared legacy manifests stay "undeclared" so
 * provenance/UI never claim a sandbox that was never promised.
 */
export function normalizeAdapterSandbox(m) {
  if (!isObj(m?.sandbox)) {
    return { declared: false, network: { egress: "undeclared", hosts: [] }, fs: { read: [], write: [] } };
  }
  const sb = m.sandbox;
  return {
    declared: true,
    network: {
      egress: ADAPTER_EGRESS_MODES.includes(sb.network?.egress) ? sb.network.egress : "none",
      hosts: Array.isArray(sb.network?.hosts) ? [...sb.network.hosts] : [],
    },
    fs: {
      read: Array.isArray(sb.fs?.read) ? [...sb.fs.read] : [],
      write: Array.isArray(sb.fs?.write) ? [...sb.fs.write] : [],
    },
  };
}

/**
 * Approval-gate data for one normalized adapter: whether a human approval
 * is required before first use / on scope change, at what level, and why.
 * Pure data for the HITL layer; deterministic from risk/auth/trust/sandbox.
 */
export function adapterApprovalGate(adapter) {
  const reasons = [];
  let level = "none";
  const raise = (next, reason) => {
    reasons.push(reason);
    if (next === "elevated" || level === "none") level = next;
  };
  const sandbox = adapter.sandbox || normalizeAdapterSandbox(null);
  const trust = adapter.provenance?.trust;
  if (adapter.riskTier === "destructive_or_external") raise("elevated", "riskTier destructive_or_external");
  if (sandbox.network.egress === "open") raise("elevated", "open network egress");
  if ((adapter.authScope === "company" || adapter.authScope === "user") && trust !== "signed") {
    raise("elevated", adapter.authScope + " authScope on an unsigned adapter");
  }
  if (!sandbox.declared && adapter.riskTier !== "read") raise("standard", "no declared sandbox scope");
  if (sandbox.fs.write.length && trust !== "signed") raise("standard", "filesystem write scope on an unsigned adapter");
  if (adapter.riskTier === "execute" && trust !== "signed" && sandbox.declared) {
    raise("standard", "execute riskTier on an unsigned adapter");
  }
  return { required: level !== "none", level, reasons };
}

/**
 * Redacted trajectory/audit event for an adapter load or resolution.
 * Ids, tiers, declared scope and provenance hash only — never task text,
 * action argv/expressions, or credentials (connectorAuditEntry pattern).
 * `kind`: "adapter-loaded" | "adapter-rejected" | "adapter-shadowed" |
 * "adapter-resolved" | "adapter-unresolved".
 */
export function adapterAuditEvent(kind, subject = {}, extra = {}) {
  const sandbox = subject.sandbox || null;
  return {
    t: new Date().toISOString(),
    type: "winkit",
    event: kind,
    adapterId: subject.adapterId || subject.id || undefined,
    version: subject.version || undefined,
    surface: subject.surface || undefined,
    surfaceSource: subject.surfaceSource || undefined,
    tier: typeof subject.tier === "number" ? subject.tier : undefined,
    riskTier: subject.riskTier || undefined,
    authScope: subject.authScope || undefined,
    sandbox: sandbox ? {
      declared: !!sandbox.declared,
      egress: sandbox.network?.egress,
      hosts: sandbox.network?.hosts ? [...sandbox.network.hosts] : [],
      fsRead: sandbox.fs?.read?.length ?? 0,
      fsWrite: sandbox.fs?.write?.length ?? 0,
    } : undefined,
    approval: subject.approval || undefined,
    provenance: subject.provenance ? {
      source: subject.provenance.source,
      trust: subject.provenance.trust,
      hash: subject.provenance.hash,
      file: subject.provenance.file || undefined,
    } : undefined,
    reason: subject.reason ? String(subject.reason).slice(0, 300) : undefined,
    ...extra,
  };
}

function validateActions(m) {
  if (m.mcp !== undefined) {
    if (!isObj(m.mcp) || typeof m.mcp.command !== "string" || !m.mcp.command) return "mcp.command must be a string";
    if (m.mcp.args !== undefined && !(Array.isArray(m.mcp.args) && m.mcp.args.every((x) => typeof x === "string"))) {
      return "mcp.args must be a string array";
    }
    return null;
  }
  if (!isObj(m.actions) || !Object.keys(m.actions).length) return "manifest needs actions or mcp";
  for (const [name, a] of Object.entries(m.actions)) {
    if (!ACTION_RE.test(name)) return "invalid action name " + name;
    if (!isObj(a) || (a.type !== "shell" && a.type !== "cdp_eval")) return "action " + name + " must be shell or cdp_eval";
    if (a.type === "shell") {
      if (!Array.isArray(a.argv) || !a.argv.length || !a.argv.every((x) => typeof x === "string")) {
        return "shell action " + name + " needs argv string array";
      }
      // Same binary-path rule as vm/plugins-mcp.cjs (execution layer).
      if (a.argv[0].includes("/") && !a.argv[0].startsWith("/usr/") && !a.argv[0].startsWith("/opt/") && !a.argv[0].startsWith("/workspace/")) {
        return "shell binary path not allowed for " + name;
      }
    }
    if (a.type === "cdp_eval" && typeof a.expression !== "string") return "cdp_eval action " + name + " needs expression";
  }
  return null;
}

/**
 * Validate one adapter manifest. Returns an error string, or null when valid.
 * Legacy workspace plugin manifests (id + actions/mcp only) stay valid: every
 * adapter field is optional, but when present it must be well-formed.
 *
 * opts.source: "builtin" | "workspace" | "company" (default workspace).
 * Company manifests additionally require version + valid signature.
 */
export function validateAdapterManifest(m, opts = {}) {
  const source = ADAPTER_SOURCES.includes(opts.source) ? opts.source : "workspace";
  if (!isObj(m)) return "manifest must be an object";
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) return "invalid adapter id";
  if (m.manifestVersion !== undefined && m.manifestVersion !== ADAPTER_MANIFEST_VERSION) {
    return "unsupported manifestVersion " + m.manifestVersion;
  }
  if (m.name !== undefined && (typeof m.name !== "string" || m.name.length > 120)) return "invalid name";
  if (m.description !== undefined && (typeof m.description !== "string" || m.description.length > 500)) return "invalid description";
  if (m.version !== undefined && (typeof m.version !== "string" || !VERSION_RE.test(m.version))) return "invalid version";
  if (m.surfaces !== undefined) {
    if (!Array.isArray(m.surfaces) || !m.surfaces.length) return "surfaces must be a non-empty array";
    for (const s of m.surfaces) if (!ADAPTER_SURFACES.includes(s)) return "unknown surface " + s;
    if (new Set(m.surfaces).size !== m.surfaces.length) return "duplicate surfaces";
  }
  if (m.capabilities !== undefined && !strList(m.capabilities, MAX_CAPABILITIES)) return "invalid capabilities";
  if (m.riskTier !== undefined && !ADAPTER_RISK_TIERS.includes(m.riskTier)) return "unknown riskTier " + m.riskTier;
  if (m.authScope !== undefined && !ADAPTER_AUTH_SCOPES.includes(m.authScope)) return "unknown authScope " + m.authScope;
  const sandboxProblem = validateAdapterSandbox(m);
  if (sandboxProblem) return sandboxProblem;
  if (m.match !== undefined) {
    if (!isObj(m.match)) return "match must be an object";
    for (const key of ["apps", "domains", "keywords"]) {
      if (m.match[key] !== undefined && !strList(m.match[key], MAX_MATCH_ENTRIES)) return "invalid match." + key;
    }
  }
  const actionProblem = validateActions(m);
  if (actionProblem) return actionProblem;
  // A cdp_eval action is a DOM surface; declaring surfaces without dom while
  // shipping cdp_eval would let resolution route around the declared surface.
  if (m.surfaces && !m.surfaces.includes("dom") && isObj(m.actions) &&
      Object.values(m.actions).some((a) => isObj(a) && a.type === "cdp_eval")) {
    return "cdp_eval actions require the dom surface";
  }
  if (source === "company") {
    if (!m.version) return "company adapter requires version";
    if (typeof m.signature !== "string" || !m.signature) return "company adapter requires signature";
    if (m.signature !== signAdapterManifest(m)) return "company adapter signature mismatch";
  } else if (m.signature !== undefined && m.signature !== signAdapterManifest(m)) {
    return "adapter signature mismatch";
  }
  return null;
}

/** Surfaces a manifest effectively offers (legacy plugins are plugin-surface). */
export function adapterSurfaces(m) {
  if (Array.isArray(m?.surfaces) && m.surfaces.length) {
    return ADAPTER_SURFACES.filter((s) => m.surfaces.includes(s));
  }
  return ["plugin"];
}

/**
 * Normalize a validated manifest into a registry entry with provenance.
 * Provenance comes from the loader (source/installedBy), never the manifest.
 */
export function normalizeAdapter(m, provenance = {}) {
  const source = ADAPTER_SOURCES.includes(provenance.source) ? provenance.source : "workspace";
  const signed = typeof m.signature === "string" && m.signature === signAdapterManifest(m);
  const entry = {
    id: m.id,
    name: m.name || m.id,
    version: m.version || "0.0.0",
    description: m.description || "",
    kind: m.mcp ? "mcp" : "declarative",
    surfaces: adapterSurfaces(m),
    capabilities: Array.isArray(m.capabilities) ? [...m.capabilities] : [],
    riskTier: ADAPTER_RISK_TIERS.includes(m.riskTier) ? m.riskTier : "execute",
    authScope: ADAPTER_AUTH_SCOPES.includes(m.authScope) ? m.authScope : "workspace",
    match: {
      apps: m.match?.apps ? [...m.match.apps] : [],
      domains: m.match?.domains ? [...m.match.domains] : [],
      keywords: m.match?.keywords ? [...m.match.keywords] : [],
    },
    actions: m.mcp ? [] : Object.keys(m.actions || {}),
    provenance: {
      source,
      installedBy: typeof provenance.installedBy === "string" ? provenance.installedBy.slice(0, 120) : "",
      file: typeof provenance.file === "string" ? provenance.file.slice(0, 300) : "",
      hash: adapterManifestHash(m),
      trust: signed ? "signed" : "unsigned",
    },
    sandbox: normalizeAdapterSandbox(m),
  };
  entry.approval = adapterApprovalGate(entry);
  return entry;
}

/**
 * Parse + validate one manifest document. Fail-closed: any problem returns
 * { adapter: null, error } and nothing is registered.
 */
export function parseAdapterManifest(text, provenance = {}) {
  let m;
  try {
    m = JSON.parse(String(text ?? ""));
  } catch (e) {
    return { adapter: null, error: jsonParseError(e) };
  }
  const problem = validateAdapterManifest(m, { source: provenance.source });
  if (problem) return { adapter: null, error: problem };
  return { adapter: normalizeAdapter(m, provenance), error: null };
}

/**
 * Merge adapter entries from multiple sources into one registry.
 * entries: normalized adapters (see normalizeAdapter/parseAdapterManifest).
 * Duplicate ids: highest source precedence wins (company > workspace >
 * builtin); losers are reported in `shadowed`. Same-source duplicates keep
 * the first and report the rest — deterministic, never last-write-wins.
 */
export function createAdapterRegistry(entries = []) {
  const byId = new Map();
  const shadowed = [];
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string") continue;
    const existing = byId.get(entry.id);
    if (!existing) {
      byId.set(entry.id, entry);
      continue;
    }
    const challengerWins =
      SOURCE_PRECEDENCE[entry.provenance?.source] > SOURCE_PRECEDENCE[existing.provenance?.source];
    if (challengerWins) {
      shadowed.push({ id: existing.id, source: existing.provenance?.source, shadowedBy: entry.provenance?.source });
      byId.set(entry.id, entry);
    } else {
      shadowed.push({ id: entry.id, source: entry.provenance?.source, shadowedBy: existing.provenance?.source });
    }
  }
  const adapters = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { adapters, byId, shadowed };
}

function matchScore(adapter, ctx) {
  const app = String(ctx.app || "").toLowerCase();
  const domain = String(ctx.domain || "").toLowerCase();
  const text = String(ctx.task || ctx.text || "").toLowerCase();
  let score = 0;
  const reasons = [];
  if (app && adapter.match.apps.some((a) => a.toLowerCase() === app)) { score += 4; reasons.push("app match"); }
  if (domain && adapter.match.domains.some((d) => domain === d.toLowerCase() || domain.endsWith("." + d.toLowerCase()))) {
    score += 3; reasons.push("domain match");
  }
  const keywordHits = adapter.match.keywords.filter((k) => text.includes(k.toLowerCase())).length;
  if (keywordHits) { score += Math.min(keywordHits, 2); reasons.push("keyword match"); }
  if (ctx.capability && adapter.capabilities.includes(ctx.capability)) { score += 2; reasons.push("capability match"); }
  return { score, reasons };
}

/**
 * Resolve which adapter + surface serves a task.
 * ctx: { app?, domain?, task?, capability?, pin? (adapter id), surface?,
 *        policy? (adapter policy doc), outcomes? (route-outcome records) }
 * Order: explicit pin first; then match score; ties break by source
 * precedence, then id (deterministic). Surface is the best declared surface
 * in Plugin > Code > DOM > Vision order, or ctx.surface when the adapter
 * declares it. Returns null when nothing matches — caller falls back to
 * routeTier()'s generic tiers. Provenance rides along for trajectory/audit.
 */
export function resolveAdapter(registry, ctx = {}) {
  const emitAudit = (kind, subject) => {
    if (typeof ctx.audit !== "function") return;
    try { ctx.audit(adapterAuditEvent(kind, subject)); } catch { /* audit sink must not break routing */ }
  };
  const adapters = registry?.adapters || [];
  let candidates = adapters
    .map((adapter) => ({ adapter, ...matchScore(adapter, ctx) }))
    .filter((c) => c.score > 0);
  if (ctx.pin) {
    const pinned = adapters.find((a) => a.id === ctx.pin);
    if (pinned) candidates = [{ adapter: pinned, score: Number.MAX_SAFE_INTEGER, reasons: ["pinned"] }];
  }
  if (!candidates.length) {
    emitAudit("adapter-unresolved", { reason: "no adapter matched" });
    return null;
  }
  candidates.sort((a, b) =>
    b.score - a.score ||
    SOURCE_PRECEDENCE[b.adapter.provenance?.source] - SOURCE_PRECEDENCE[a.adapter.provenance?.source] ||
    a.adapter.id.localeCompare(b.adapter.id));
  const { adapter, score, reasons } = candidates[0];
  const picked = resolveAdapterSurface(adapter, ctx);
  const { tier, name } = SURFACE_TIERS[picked.surface];
  const resolution = {
    adapterId: adapter.id,
    version: adapter.version,
    surface: picked.surface,
    surfaceSource: picked.source,
    tier,
    name,
    score: score === Number.MAX_SAFE_INTEGER ? null : score,
    reason: (reasons.join(", ") || "adapter match") + "; surface: " + picked.reason,
    provenance: { ...adapter.provenance },
    riskTier: adapter.riskTier,
    authScope: adapter.authScope,
    sandbox: adapter.sandbox || normalizeAdapterSandbox(null),
    approval: adapter.approval || adapterApprovalGate(adapter),
  };
  emitAudit("adapter-resolved", resolution);
  return resolution;
}

/* ── Surface policy as data (docs/notes/12 slice 3) ──────────────────────
 * Per-app surface preference lives in a policy document, not code:
 *   { policyVersion: 1,
 *     defaultSurfaceOrder?: ["dom","plugin",...],
 *     apps?: { "<adapterId or app name>": {
 *       surfaceOrder?: [...], pinSurface?: "dom", disabledSurfaces?: [...] } },
 *     measured?: { enabled?: true, minOutcomes?: 10 } }
 * Resolution precedence is deterministic:
 *   explicit pin (ctx.surface) > policy (pinSurface, then surfaceOrder,
 *   then defaultSurfaceOrder) > measured success (route-outcomes posterior,
 *   mature buckets only) > default Plugin>Code>DOM>Vision order.
 * Policy validation is fail-closed: unknown keys/surfaces, duplicates or
 * oversized documents reject the whole policy (caller keeps defaults).
 */


export const ADAPTER_POLICY_VERSION = 1;
const MAX_POLICY_APPS = 128;
const POLICY_KEYS = ["policyVersion", "defaultSurfaceOrder", "apps", "measured"];
const APP_POLICY_KEYS = ["surfaceOrder", "pinSurface", "disabledSurfaces"];

function surfaceList(v, label) {
  if (!Array.isArray(v) || !v.length) return label + " must be a non-empty array";
  for (const s of v) if (!ADAPTER_SURFACES.includes(s)) return "unknown surface " + s + " in " + label;
  if (new Set(v).size !== v.length) return "duplicate surfaces in " + label;
  return null;
}

/** Validate a policy document. Error string, or null when valid. */
export function validateAdapterPolicy(p) {
  if (!isObj(p)) return "policy must be an object";
  for (const k of Object.keys(p)) if (!POLICY_KEYS.includes(k)) return "unknown policy key " + k;
  if (p.policyVersion !== ADAPTER_POLICY_VERSION) return "unsupported policyVersion " + p.policyVersion;
  if (p.defaultSurfaceOrder !== undefined) {
    const e = surfaceList(p.defaultSurfaceOrder, "defaultSurfaceOrder");
    if (e) return e;
  }
  if (p.apps !== undefined) {
    if (!isObj(p.apps)) return "apps must be an object";
    const ids = Object.keys(p.apps);
    if (ids.length > MAX_POLICY_APPS) return "too many app policies";
    for (const id of ids) {
      if (!id || id.length > 120) return "invalid app policy key";
      const a = p.apps[id];
      if (!isObj(a)) return "app policy " + id + " must be an object";
      for (const k of Object.keys(a)) if (!APP_POLICY_KEYS.includes(k)) return "unknown app policy key " + k;
      if (a.surfaceOrder !== undefined) { const e = surfaceList(a.surfaceOrder, id + ".surfaceOrder"); if (e) return e; }
      if (a.disabledSurfaces !== undefined) { const e = surfaceList(a.disabledSurfaces, id + ".disabledSurfaces"); if (e) return e; }
      if (a.pinSurface !== undefined && !ADAPTER_SURFACES.includes(a.pinSurface)) return "unknown pinSurface " + a.pinSurface;
      if (a.pinSurface && a.disabledSurfaces?.includes(a.pinSurface)) return id + " pins a disabled surface";
    }
  }
  if (p.measured !== undefined) {
    if (!isObj(p.measured)) return "measured must be an object";
    for (const k of Object.keys(p.measured)) if (!["enabled", "minOutcomes"].includes(k)) return "unknown measured key " + k;
    if (p.measured.enabled !== undefined && typeof p.measured.enabled !== "boolean") return "measured.enabled must be boolean";
    if (p.measured.minOutcomes !== undefined &&
        (!Number.isInteger(p.measured.minOutcomes) || p.measured.minOutcomes < 1 || p.measured.minOutcomes > 1000)) {
      return "measured.minOutcomes must be an integer 1..1000";
    }
  }
  return null;
}

/** Parse a policy document fail-closed: { policy: null, error } on any problem. */
export function parseAdapterPolicy(text) {
  let p;
  try { p = JSON.parse(String(text ?? "")); } catch (e) { return { policy: null, error: jsonParseError(e) }; }
  const problem = validateAdapterPolicy(p);
  if (problem) return { policy: null, error: problem };
  return { policy: p, error: null };
}

/**
 * Measured per-surface stats for one adapter from route-outcome records
 * (records carry adapterId/adapterSurface; outages/cancelled/unknown carry
 * no competence evidence — posteriorFor already enforces that).
 */
export function adapterSurfaceStats(records, adapterId) {
  const bySurface = {};
  for (const surface of ADAPTER_SURFACES) {
    const mine = (records || []).filter((r) => r && r.adapterId === adapterId && r.adapterSurface === surface);
    if (mine.length) bySurface[surface] = posteriorFor(mine);
  }
  return bySurface;
}

function appPolicyFor(policy, adapter, ctx) {
  if (!policy?.apps) return null;
  if (policy.apps[adapter.id]) return policy.apps[adapter.id];
  const app = String(ctx.app || "").toLowerCase();
  if (app) {
    for (const [key, value] of Object.entries(policy.apps)) {
      if (key.toLowerCase() === app) return value;
    }
  }
  return null;
}

/**
 * Pick the surface for a resolved adapter.
 * ctx: { surface? (explicit pin), app?, policy?, outcomes? (route records) }
 * Returns { surface, source: "pin"|"policy"|"measured"|"default", reason }.
 *
 * Honesty: a pin the adapter does not declare, and a policy that disables every
 * declared surface, are reported in the reason — never silently skipped.
 */
export function resolveAdapterSurface(adapter, ctx = {}) {
  // Fail closed on an unvalidated policy: a malformed document must never
  // steer surface choice. Callers normally pass a parsed policy, but this
  // contract is also used directly by the browser and tests.
  const policy = ctx.policy && validateAdapterPolicy(ctx.policy) === null ? ctx.policy : null;
  const picked = pickAdapterSurface(adapter, { ...ctx, policy });
  const declared = Array.isArray(adapter.surfaces) ? adapter.surfaces : [];
  const notes = [];
  if (ctx.surface && !declared.includes(ctx.surface)) {
    notes.push("pin '" + ctx.surface + "' not declared by adapter — ignored");
  }
  const appPolicy = appPolicyFor(policy, adapter, ctx);
  const disabled = new Set(appPolicy?.disabledSurfaces || []);
  if (picked.source !== "pin" && declared.length && declared.every((s) => disabled.has(s))) {
    notes.push("all declared surfaces policy-disabled — declared order used as fail-safe");
  }
  return notes.length ? { ...picked, reason: picked.reason + "; " + notes.join("; ") } : picked;
}

function pickAdapterSurface(adapter, ctx = {}) {
  const declared = Array.isArray(adapter.surfaces) && adapter.surfaces.length ? adapter.surfaces : ["plugin"];
  const policy = ctx.policy ?? null;
  const appPolicy = appPolicyFor(policy, adapter, ctx);
  const disabled = new Set(appPolicy?.disabledSurfaces || []);
  const usable = declared.filter((s) => !disabled.has(s));
  // 1. Explicit pin wins over everything, even a policy-disabled surface:
  //    a human/runtime pin is an instruction, policy is a preference.
  if (ctx.surface && declared.includes(ctx.surface)) {
    return { surface: ctx.surface, source: "pin", reason: "pinned surface" };
  }
  const pool = usable.length ? usable : declared;
  // 2. Policy as data.
  if (appPolicy?.pinSurface && pool.includes(appPolicy.pinSurface)) {
    return { surface: appPolicy.pinSurface, source: "policy", reason: "policy pinSurface" };
  }
  for (const order of [appPolicy?.surfaceOrder, policy?.defaultSurfaceOrder]) {
    if (!order) continue;
    const hit = order.find((s) => pool.includes(s));
    if (hit) return { surface: hit, source: "policy", reason: "policy surfaceOrder" };
  }
  // 3. Measured success: mature buckets only, conservative posterior,
  //    ties break by default surface order (deterministic).
  const measured = policy?.measured;
  if (measured?.enabled !== false && Array.isArray(ctx.outcomes) && ctx.outcomes.length) {
    const min = measured?.minOutcomes ?? MIN_MATURE_OUTCOMES;
    const stats = adapterSurfaceStats(ctx.outcomes, adapter.id);
    const ranked = pool
      .filter((s) => stats[s] && stats[s].comparable >= min)
      .sort((a, b) =>
        stats[b].conservative - stats[a].conservative ||
        ADAPTER_SURFACES.indexOf(a) - ADAPTER_SURFACES.indexOf(b));
    if (ranked.length) {
      const s = ranked[0];
      return {
        surface: s, source: "measured",
        reason: "measured success " + stats[s].successes + "/" + stats[s].comparable +
          " (conservative " + stats[s].conservative.toFixed(2) + ")",
      };
    }
  }
  // 4. Default Plugin > Code > DOM > Vision (declared is already in that order).
  return { surface: pool[0], source: "default", reason: "default surface order" };
}

/* ── Sandbox scope enforcement + risk-tier gates + invocation audit ──────
 * Declaration (above) is not enforcement. This section decides, per
 * invocation, whether the concrete network/filesystem targets an adapter
 * action is about to touch are inside its declared scope — deny by
 * default — and what human gate applies. Pure and shared: the VM executor
 * (vm/plugins-mcp.cjs) mirrors these rules in CJS because shared/ is not
 * shipped into the VM; tests assert both agree on the escape shapes.
 *
 * Scope semantics:
 * - Declared sandbox: allowlist is exhaustive. A target outside it is a
 *   HARD deny — approval cannot override a scope escape; the manifest must
 *   be re-declared (and re-signed) to widen scope.
 * - Undeclared (legacy) sandbox: any concrete network/fs target is denied
 *   by default but approvable — a human may authorize that one invocation
 *   at the high gate. No target at all = nothing to enforce.
 * - Network: https only, no URL credentials, no IP literals, no
 *   private/loopback hosts, exact host or *.domain (subdomains only).
 *   Redirect chains are checked hop by hop; one bad hop denies the chain.
 * - Filesystem: workspace-relative only. Absolute paths must be under
 *   /workspace/, `..`/`~`/backslash/NUL reject, write needs a write entry
 *   (read may use read or write entries). Lexical here; the executor adds
 *   a realpath symlink check for paths that exist.
 */

function hostMatchesAllowlist(host, hosts) {
  return hosts.some((h) => h.startsWith("*.") ? host.endsWith(h.slice(1)) && host !== h.slice(2) : host === h);
}

function checkNetworkTarget(sandbox, rawUrl) {
  const target = String(rawUrl ?? "");
  let u;
  try { u = new URL(target); } catch { return { kind: "network", target: target.slice(0, 200), allowed: false, hard: true, reason: "unparseable URL" }; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const shown = u.protocol + "//" + host + (u.port ? ":" + u.port : "");
  const deny = (reason, hard = true) => ({ kind: "network", target: shown, allowed: false, hard, reason });
  if (u.protocol !== "https:") return deny("only https egress is allowed (" + u.protocol + ")");
  if (u.username || u.password) return deny("URL credentials are not allowed (host-spoofing shape)");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return deny("IP-literal hosts are not allowed");
  if (PRIVATE_HOST_RE.test(host) || host === "localhost") return deny("private/loopback host");
  if (!sandbox.declared) return deny("no declared sandbox scope (deny by default)", false);
  if (sandbox.network.egress === "none") return deny("sandbox declares no network egress");
  if (sandbox.network.egress === "open") return { kind: "network", target: shown, allowed: true, hard: false, reason: "open egress declared" };
  if (hostMatchesAllowlist(host, sandbox.network.hosts)) {
    return { kind: "network", target: shown, allowed: true, hard: false, reason: "host on allowlist" };
  }
  return deny("host " + host + " not on allowlist");
}

function normalizeScopePath(raw) {
  const p = String(raw ?? "");
  if (!p || p.length > 500 || p.includes("\0") || p.includes("\\")) return null;
  if (p === "~" || p.startsWith("~/")) return null;
  let rel = p;
  if (rel === "/workspace") rel = ".";
  else if (rel.startsWith("/workspace/")) rel = rel.slice("/workspace/".length);
  else if (rel.startsWith("/")) return null;
  const parts = [];
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.join("/") || ".";
}

function checkFsTarget(sandbox, rawPath, access) {
  const shown = String(rawPath ?? "").slice(0, 200);
  const rel = normalizeScopePath(rawPath);
  const deny = (reason, hard = true) => ({ kind: "fs", target: shown, access, allowed: false, hard, reason });
  if (rel === null) {
    // Declared scope: escape is a hard deny. Undeclared legacy: a human may
    // approve that one invocation at the high gate.
    return deny("path escapes the workspace or is malformed", sandbox.declared);
  }
  if (!sandbox.declared) {
    // Legacy adapter, workspace-internal target: allowed (audited, gate
    // notifies); external reach is what needs declaration or approval.
    return { kind: "fs", target: rel, access, allowed: true, hard: false, reason: "workspace-internal path, undeclared sandbox" };
  }
  const lists = access === "write" ? [sandbox.fs.write] : [sandbox.fs.read, sandbox.fs.write];
  const ok = lists.some((list) => list.some((entry) => {
    const e = normalizeScopePath(entry);
    return e !== null && (e === "." || rel === e || rel.startsWith(e + "/"));
  }));
  return ok
    ? { kind: "fs", target: rel, access, allowed: true, hard: false, reason: access + " path on allowlist" }
    : deny(access + " path " + rel + " not on allowlist");
}

/**
 * Scope decision for one invocation.
 * adapter: normalized adapter or resolution (needs .sandbox).
 * request: { urls?: string[] (include every redirect hop), paths?: [{path, access}] }
 * Returns { allowed, hardDeny, approvable, checks[], reasons[] }.
 * allowed=false + hardDeny=true  -> scope escape, never execute.
 * allowed=false + approvable     -> execute only with explicit human approval.
 */
export function adapterScopeDecision(adapter, request = {}) {
  const sandbox = adapter?.sandbox || normalizeAdapterSandbox(null);
  const checks = [];
  for (const url of Array.isArray(request.urls) ? request.urls.slice(0, 32) : []) {
    checks.push(checkNetworkTarget(sandbox, url));
  }
  for (const entry of Array.isArray(request.paths) ? request.paths.slice(0, 64) : []) {
    checks.push(checkFsTarget(sandbox, entry?.path, entry?.access === "write" ? "write" : "read"));
  }
  const denied = checks.filter((c) => !c.allowed);
  return {
    allowed: denied.length === 0,
    hardDeny: denied.some((c) => c.hard),
    approvable: denied.length > 0 && denied.every((c) => !c.hard),
    checks,
    reasons: denied.map((c) => c.reason),
  };
}

/**
 * Extract concrete network/fs targets from invocation args (string leaves).
 * URLs anywhere in a string count; path-like strings (absolute, ~/, ../,
 * or containing a slash) count as fs targets at the adapter's risk access.
 * Deliberately conservative: a missed target is a scope hole, a false
 * positive is an approval prompt.
 */
export function adapterScopeRequestFromArgs(args, access = "read") {
  const urls = [];
  const paths = [];
  const seen = new Set();
  const visit = (v, depth) => {
    if (depth > 6 || urls.length + paths.length > 96) return;
    if (typeof v === "string") {
      for (const m of v.matchAll(/https?:\/\/[^\s"'<>\\)]+/gi)) {
        if (!seen.has(m[0])) { seen.add(m[0]); urls.push(m[0]); }
      }
      const s = v.trim();
      if (!/https?:\/\//i.test(s) && (s.startsWith("/") || s.startsWith("~/") || s.startsWith("../") || /^[\w.-]+(\/[\w.-]+)+$/.test(s))) {
        if (!seen.has(s)) { seen.add(s); paths.push({ path: s, access }); }
      }
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    if (isObj(v)) return Object.values(v).forEach((x) => visit(x, depth + 1));
  };
  visit(args, 0);
  return { urls, paths };
}

/**
 * Risk-tier approval gate for one invocation:
 *   low    -> auto    (read tier, declared scope, in scope, no gate reasons)
 *   medium -> notify  (write/execute, or standard approval-gate reasons)
 *   high   -> approve (destructive_or_external, elevated gate reasons, or
 *                      approvable scope denial needing a human decision)
 * A hard scope deny is reported as tier "high" + action "deny": no gate
 * level authorizes a scope escape.
 */
export function adapterRiskGate(adapter, request = {}) {
  const scope = adapterScopeDecision(adapter, request);
  const gate = adapter?.approval || adapterApprovalGate(adapter || {});
  const reasons = [...gate.reasons];
  if (scope.hardDeny) {
    return { tier: "high", action: "deny", scope, reasons: [...scope.reasons, ...reasons] };
  }
  if (scope.approvable) {
    return { tier: "high", action: "approve", scope, reasons: [...scope.reasons, ...reasons] };
  }
  if (adapter?.riskTier === "destructive_or_external" || gate.level === "elevated") {
    return { tier: "high", action: "approve", scope, reasons };
  }
  if (adapter?.riskTier === "write" || adapter?.riskTier === "execute" || gate.level === "standard") {
    return { tier: "medium", action: "notify", scope, reasons };
  }
  return { tier: "low", action: "auto", scope, reasons };
}

/**
 * Trajectory audit event for EVERY adapter invocation, whatever the
 * outcome. Completeness contract: adapterId, action, surface,
 * surfaceSource, scope decision (allow/deny + reasons), approval tier +
 * action taken, outcome. Redacted: hosts and workspace-relative paths
 * only, never query strings, argv, expressions, or credentials.
 */
export function adapterInvocationAudit(subject = {}) {
  const scope = subject.scope || { allowed: false, hardDeny: false, checks: [], reasons: [] };
  return {
    t: new Date().toISOString(),
    type: "winkit",
    event: "adapter-invoked",
    adapterId: subject.adapterId || subject.id || undefined,
    version: subject.version || undefined,
    action: subject.action ? String(subject.action).slice(0, 64) : undefined,
    surface: subject.surface || undefined,
    surfaceSource: subject.surfaceSource || undefined,
    riskTier: subject.riskTier || undefined,
    scope: {
      decision: scope.allowed ? "allow" : "deny",
      hardDeny: !!scope.hardDeny,
      reasons: (scope.reasons || []).slice(0, 8).map((r) => String(r).slice(0, 200)),
      targets: (scope.checks || []).slice(0, 16).map((c) => ({
        kind: c.kind, target: String(c.target).slice(0, 200), allowed: !!c.allowed,
      })),
    },
    approval: {
      tier: subject.gate?.tier || undefined,
      action: subject.gate?.action || undefined,
      decidedBy: subject.decidedBy || undefined,
    },
    outcome: subject.outcome || undefined,
    durationMs: typeof subject.durationMs === "number" ? Math.round(subject.durationMs) : undefined,
    provenance: subject.provenance ? {
      source: subject.provenance.source,
      trust: subject.provenance.trust,
      hash: subject.provenance.hash,
    } : undefined,
  };
}

/**
 * UI provenance for one resolution/invocation: which adapter acted, on
 * which surface, chosen why (surfaceSource + reason). Displayable as-is
 * in the action log; never claims more than the resolver recorded.
 */
export function adapterProvenanceLabel(subject = {}) {
  const id = subject.adapterId || subject.id || "unknown adapter";
  const surface = subject.surface || "plugin";
  const source = subject.surfaceSource || "default";
  const why = subject.reason ? String(subject.reason).slice(0, 200) : "surface via " + source;
  return {
    adapterId: id,
    surface,
    surfaceSource: source,
    why,
    label: id + " · " + surface + " (" + source + ")",
  };
}

/* ── Sandbox enforcement decisions (docs/notes/12: adapter sandbox/audit) ──
 * Pure, side-effect-free decision functions over the *declared* sandbox
 * scope of an adapter. The adapter may be a normalized registry entry, a
 * raw manifest, or nothing at all.
 *
 * Documented semantics:
 * - A legacy adapter with no declared sandbox scope is NOT sandboxed:
 *   every egress and every fs access is denied with an honest reason
 *   ("not sandboxed"), never "allowed by sandbox".
 * - Egress modes: "none" allows no url; "allowlist" allows only urls
 *   whose host matches a declared allowlist entry (exact host, or
 *   `*.domain` matching exactly one extra label: `foo.acme.example`
 *   matches `*.acme.example`, but the bare `acme.example` and deeper
 *   `a.b.acme.example` do not); "open" allows any public host.
 * - Private/loopback hosts are always denied, even if allowlisted.
 * - A url must be an absolute http/https URL with a bare DNS host and a
 *   valid TCP port (1..65535) when a port is present. Any port is
 *   allowed once valid.
 * - fs: mode "read" requires the path to live under a declared read
 *   root; mode "write" requires a declared write root. Write does not
 *   imply read: a write-only path is not readable. Paths must be
 *   relative workspace paths with no `..` segments, no absolute
 *   paths, no `~`, no NUL or backslash.
 * - Every denial emits a redacted adapterAuditEvent (opts.audit), the
 *   same shape as load/resolve events: ids, tiers, declared scope and
 *   provenance only — never the url or the path.
 */

const DNS_LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const IPV4_RE = /^(\d+\.){3}\d+$/;

function isDnsHostName(host) {
  if (typeof host !== "string" || !host || host.includes(":")) return false;
  return host.split(".").every((label) => DNS_LABEL_RE.test(label));
}

function isIpHostName(host) {
  return typeof host === "string" && (IPV4_RE.test(host) || host.includes(":"));
}

function isPrivateHostName(host) {
  return typeof host === "string" && PRIVATE_HOST_RE.test(host);
}

const URL_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.\-]*):\/\//;

/** Parse a url into { ok, scheme, host }; port validity is checked too. */
function parseRequestUrl(u) {
  if (typeof u !== "string" || u.length === 0) return { ok: false, reason: "url must be a string" };
  const m = URL_PREFIX_RE.exec(u);
  if (!m) return { ok: false, reason: "url must be an absolute URL with an http(s) scheme" };
  const scheme = m[1].toLowerCase();
  if (scheme !== "http" && scheme !== "https") return { ok: false, reason: "url scheme must be http or https" };
  const rest = u.slice(m[0].length);
  const cut = rest.search(/[\/?#]/);
  let authority = cut === -1 ? rest : rest.slice(0, cut);
  if (!authority) return { ok: false, reason: "url has no host" };
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close === -1) return { ok: false, reason: "invalid url host" };
    const tail = authority.slice(close + 1);
    if (tail && !/^:\d+$/.test(tail)) return { ok: false, reason: "invalid url port" };
  } else {
    const ci = authority.indexOf(":");
    if (ci !== -1) {
      const portStr = authority.slice(ci + 1);
      if (!/^\d+$/.test(portStr) || Number(portStr) < 1 || Number(portStr) > 65535) {
        return { ok: false, reason: "invalid url port" };
      }
      authority = authority.slice(0, ci);
    }
  }
  if (!authority) return { ok: false, reason: "url has no host" };
  return { ok: true, scheme, host: authority.toLowerCase() };
}

/** Does a declared sandbox host entry match this url host? */
function hostMatchesHost(host, pattern) {
  if (typeof pattern !== "string") return false;
  if (pattern.startsWith("*.")) {
    const base = pattern.slice(2);
    if (host === base) return false; // the wildcard does not cover the bare domain
    if (!host.endsWith("." + base)) return false;
    const label = host.slice(0, host.length - base.length - 1);
    return !!label && !label.includes(".");
  }
  return host === pattern;
}

/** The sandbox scope of an adapter: normalized entry, raw manifest, or none. */
function sandboxScopeOf(adapter) {
  if (!isObj(adapter)) return normalizeAdapterSandbox(null);
  const sb = adapter.sandbox;
  if (isObj(sb) && typeof sb.declared === "boolean") return sb;
  if (sb !== undefined) return normalizeAdapterSandbox(adapter);
  return normalizeAdapterSandbox(null);
}

/** Redacted audit subject for an enforcement decision: identity + declared scope. */
function adapterEnforcementSubject(adapter, sandbox) {
  const a = isObj(adapter) ? adapter : {};
  return {
    adapterId: typeof a.id === "string" ? a.id : undefined,
    version: typeof a.version === "string" ? a.version : undefined,
    riskTier: ADAPTER_RISK_TIERS.includes(a.riskTier) ? a.riskTier : undefined,
    authScope: ADAPTER_AUTH_SCOPES.includes(a.authScope) ? a.authScope : undefined,
    sandbox,
  };
}

/** Emit one redacted audit event for a denial. Sink failures never break the decision. */
function emitEnforcementAudit(opts, kind, subject, reason) {
  if (typeof opts?.audit !== "function") return;
  try {
    opts.audit(adapterAuditEvent(kind, { ...subject, reason }));
  } catch { /* audit sink must not break the decision */ }
}

export function checkAdapterEgress(adapter, url, opts = {}) {
  const sandbox = sandboxScopeOf(adapter);
  const subject = adapterEnforcementSubject(adapter, sandbox);
  const deny = (reason) => {
    emitEnforcementAudit(opts, "adapter-egress-denied", subject, reason);
    return { allowed: false, reason };
  };
  if (!sandbox.declared) return deny("adapter is not sandboxed: sandbox scope is undeclared");
  const egress = sandbox.network?.egress;
  if (egress === "undeclared") return deny("adapter is not sandboxed: sandbox scope is undeclared");
  if (egress === "none") return deny("sandbox declares no network egress (egress: none)");
  const parsed = parseRequestUrl(url);
  if (!parsed.ok) return deny(parsed.reason);
  if (isPrivateHostName(parsed.host)) return deny("url host is private/loopback and always denied");
  if (isIpHostName(parsed.host) || !isDnsHostName(parsed.host)) return deny("url host must be a bare DNS name");
  if (egress === "allowlist") {
    const hosts = Array.isArray(sandbox.network?.hosts) ? sandbox.network.hosts : [];
    if (!hosts.some((h) => hostMatchesHost(parsed.host, h))) return deny("url host is not in the sandbox allowlist");
  }
  return { allowed: true, reason: null };
}

export function checkAdapterFsAccess(adapter, path, mode, opts = {}) {
  const sandbox = sandboxScopeOf(adapter);
  const subject = adapterEnforcementSubject(adapter, sandbox);
  const deny = (reason) => {
    emitEnforcementAudit(opts, "adapter-fs-denied", subject, reason);
    return { allowed: false, reason };
  };
  if (mode !== "read" && mode !== "write") return deny("mode must be read or write");
  if (!sandbox.declared) return deny("adapter is not sandboxed: sandbox scope is undeclared");
  if (typeof path !== "string" || !path) return deny("path must be a non-empty string");
  if (path.includes("\0") || path.includes("\\")) return deny("path must not contain NUL or backslash");
  if (path === "~" || path.startsWith("~/")) return deny("path must not use ~");
  if (path.startsWith("/")) return deny("path must be relative (absolute paths are rejected)");
  if (path.split("/").includes("..")) return deny("path must not contain '..' segments");
  const roots = mode === "read" ? (sandbox.fs?.read || []) : (sandbox.fs?.write || []);
  if (!roots.length) return deny(mode === "read" ? "no fs read access declared" : "no fs write access declared");
  const contained = roots.some((r) => {
    if (typeof r !== "string") return false;
    const rel = r.startsWith("/workspace/") ? r.slice("/workspace/".length) : r;
    if (!rel || rel.startsWith("/") || rel === "~" || rel.split("/").includes("..")) return false;
    return path === rel || path.startsWith(rel + "/");
  });
  if (!contained) return deny(mode === "read" ? "path is not under any declared fs read root" : "path is not under any declared fs write root");
  return { allowed: true, reason: null };
}
