#!/usr/bin/env node
// Portable Winkit workspace bundles: export/import settings, memory, goals,
// procedures and trajectories as one checksummed JSON file.
//
//   node scripts/workspace-bundle.mjs export --out ~/winkit-backup.winkit.json
//   node scripts/workspace-bundle.mjs import ~/winkit-backup.winkit.json --dry-run
//
// Secret exclusion is layered, not absolute: collectors only read an allowlist
// of workspace files (never vault.enc, token, local-pair or .env), settings are
// exported by an allowlist of known-safe keys, trajectories are opt-in and
// redacted, and import re-scans for credential shapes. A secret pasted into
// memory/procedure/goal text in a shape none of the patterns know can still
// travel — review a bundle before sharing it.
//
// Browser-owned state (settings, memory rows, procedures) lives in localStorage
// or Postgres, so the CLI accepts the app's JSON exports as input files; the
// daemon-owned files (goals.json, WINKIT_MEMORY.md, skills, run journals) are
// read from WINKIT_HOME directly.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLE_FORMAT = "winkit-workspace-bundle";
export const BUNDLE_VERSION = 1;
export const BUNDLE_SECTIONS = ["settings", "memory", "goals", "procedures", "trajectories"];
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_FILES = 500;
export const WORKSPACE_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

/** Key-name filter: secret-shaped keys, without substring false positives (maxTokens is fine). */
export function isSecretKey(k) {
  const key = String(k);
  if (/^(apiKey|savedKeys|daemonToken|browserUseKey|connectors|mcpCustom|authorization|cookie|session|bearer|password|passwd|secret|token|credentials?)$/i.test(key)) return true;
  if (/(Token|Secret|Password|Passwd|ApiKey|PrivateKey|AccessKey|Credential)$/.test(key)) return true;
  return /(^|[_-])(pass(word|wd)?|secret|token|api[_-]?key|saved[_-]?keys?|credential|authorization|cookie|session|private[_-]?key|access[_-]?key|refresh[_-]?token|client[_-]?secret|bearer)([_-]|$)/i.test(key);
}
export const SECRET_KEY_RE = { test: (k) => isSecretKey(k) };
/** Settings keys that may leave the machine, with the primitive shape each must have. */
export const SETTINGS_ALLOWLIST = {
  provider: "string", baseUrl: "url", model: "string", maxTokens: "number",
  daemonUrl: "url", cpus: "number", memGb: "number", diskGb: "number",
  vmPreset: "string", computeAuto: "boolean", swapGb: "number", shmMb: "number|null",
  gpuMode: "string", gpuDeviceIds: "string[]", gpuStrict: "boolean",
  computeBackend: "string", sidecarMemReserveGb: "number", thermalPolicy: "string",
  allowUnsafeLimits: "boolean", workspaceId: "string", mcpEnabled: "string[]",
  uiMode: "string", vmPersistence: "string", maxContextTokens: "number|null",
};

function safeUrlValue(v) {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    if (u.username || u.password) return undefined; // userinfo is a credential
    if ([...u.searchParams.keys()].some((key) => isSecretKey(key) || /(^|[_-])(auth|key|sig|signature|jwt|code)([_-]|$)/i.test(key))) return undefined;
    // Fragments can carry implicit-flow access tokens and aren't useful for endpoint URLs.
    if (u.hash) return undefined;
    return v;
  } catch {
    return v === "" ? v : undefined;
  }
}

/**
 * Allowlist settings export: only known-safe keys with the right primitive
 * shape survive. browserUseKey, connectors, mcpCustom, daemonToken, apiKey,
 * savedKeys and anything unknown are dropped (paths recorded, never values).
 */
export function sanitizeSettings(value) {
  const stripped = [];
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return { value: out, stripped: ["<non-object settings>"] };
  for (const [k, v] of Object.entries(value)) {
    const shape = SETTINGS_ALLOWLIST[k];
    if (!shape) { stripped.push(k); continue; }
    let ok = false;
    let val = v;
    if (shape === "string") ok = typeof v === "string";
    else if (shape === "url") { val = safeUrlValue(v); ok = val !== undefined; }
    else if (shape === "number") ok = typeof v === "number" && Number.isFinite(v);
    else if (shape === "number|null") ok = v === null || (typeof v === "number" && Number.isFinite(v));
    else if (shape === "boolean") ok = typeof v === "boolean";
    else if (shape === "string[]") ok = Array.isArray(v) && v.every((x) => typeof x === "string");
    if (!ok) { stripped.push(k); continue; }
    out[k] = val;
  }
  return { value: out, stripped };
}

const SENSITIVE_PATH_RE = /(^|\/)(vault\.enc|vault\.key|local-pair|token|\.env[^/]*|id_(rsa|ed25519|ecdsa)|[^/]+\.(pem|key|p12|pfx))$/i;

export const sha256Hex = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const byteLength = (text) => Buffer.byteLength(text, "utf8");

/* ───────────────────────── paths & sizes ───────────────────────── */

export function safeRelativePath(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 300) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return false;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return false;
  const parts = raw.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return false;
  return !SENSITIVE_PATH_RE.test(raw);
}

const SECTION_PREFIX = {
  settings: "settings.json",
  memory: "memory/",
  goals: "goals",
  procedures: "procedures/",
  trajectories: "trajectories/",
};

export function sectionPathOk(section, filePath) {
  const prefix = SECTION_PREFIX[section];
  if (!prefix) return false;
  if (section === "settings") return filePath === prefix;
  if (section === "goals") return filePath === "goals.json";
  return filePath.startsWith(prefix) && filePath.length > prefix.length;
}

/* ───────────────────────── secret exclusion ───────────────────────── */

/**
 * Deep-strips secret-looking keys from JSON data before export.
 * Returns the cleaned value plus the key paths that were removed (never values).
 */
export function stripSecrets(value, { path: at = "", stripped = [], depth = 0 } = {}) {
  if (depth > 16) return { value: null, stripped };
  if (Array.isArray(value)) {
    return { value: value.map((v, i) => stripSecrets(v, { path: `${at}[${i}]`, stripped, depth: depth + 1 }).value), stripped };
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const p = at ? `${at}.${k}` : k;
      if (SECRET_KEY_RE.test(k)) {
        stripped.push(p);
        continue;
      }
      out[k] = stripSecrets(v, { path: p, stripped, depth: depth + 1 }).value;
    }
    return { value: out, stripped };
  }
  return { value, stripped };
}

const SECRET_SHAPES = [
  [/\b(?:sk|rk)-[A-Za-z0-9_-]{20,}/g, "provider-key"],
  [/\bgsk_[A-Za-z0-9]{20,}/g, "groq-key"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "google-api-key"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "github-token"],
  [/\bxox[abps]-[A-Za-z0-9-]{10,}/g, "slack-token"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "aws-key-id"],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|$)/g, "private-key"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/gi, "bearer-token"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "jwt"],
  [/#pair=[A-Za-z0-9._~-]{8,}/g, "pairing-code"],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/gi, "url-userinfo"],
  [/\b(?:password|passwd)\s*[:=]\s*(?!\[REDACTED\])[^\s"']+/gi, "password-assignment"],
  [/\bDATABASE_URL\s*[:=]\s*(?!\[REDACTED\])[^\s"']+/g, "database-url"],
];

/** Replace known credential shapes with [REDACTED] (trajectories: opt-in + redacted). */
export function redactSecrets(text) {
  let out = String(text);
  for (const [re, code] of SECRET_SHAPES) {
    out = out.replace(re, (m) => {
      if (code === "password-assignment") return m.replace(/([:=]\s*)[^\s"']+/, "$1[REDACTED]");
      if (code === "database-url") return "DATABASE_URL=[REDACTED]";
      if (code === "url-userinfo") return m.replace(/:\/\/[^@]+@/, "://[REDACTED]@");
      if (code === "pairing-code") return "#pair=[REDACTED]";
      return "[REDACTED]";
    });
  }
  return out;
}

/** High-confidence credential shapes only (never key names). */
export function scanSecretShapes(text, filePath = "") {
  const issues = [];
  for (const [re, code] of SECRET_SHAPES) {
    re.lastIndex = 0;
    if (re.test(text)) issues.push({ path: filePath, code, message: "contains what looks like a credential (value redacted)" });
    re.lastIndex = 0;
  }
  return issues;
}

/**
 * Second line of defense on import: refuses high-confidence credential shapes
 * and secret-looking JSON keys. Reports paths only, never the matched value.
 */
export function scanForSecrets(text, filePath = "") {
  const issues = scanSecretShapes(text, filePath);
  if (filePath === "settings.json") {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        issues.push({ path: filePath, code: "settings-shape", message: "settings must be a JSON object" });
      } else {
        for (const k of Object.keys(parsed)) {
          if (!(k in SETTINGS_ALLOWLIST)) issues.push({ path: filePath, code: "settings-key", message: `settings key "${k}" is not on the export allowlist; bundles never carry it` });
        }
      }
    } catch {
      issues.push({ path: filePath, code: "settings-shape", message: "settings must be valid JSON" });
    }
    return issues;
  }
  if (/\.json$/i.test(filePath)) {
    try {
      const walk = (v, at, depth) => {
        if (depth > 16) return;
        if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}[${i}]`, depth + 1));
        if (!v || typeof v !== "object") return;
        for (const [k, x] of Object.entries(v)) {
          if (SECRET_KEY_RE.test(k)) issues.push({ path: filePath, code: "secret-key", message: `JSON key "${at ? `${at}.` : ""}${k}" looks like a secret; bundles never carry secrets` });
          walk(x, at ? `${at}.${k}` : k, depth + 1);
        }
      };
      walk(JSON.parse(text), "", 0);
    } catch {
      // not JSON: shape scan above still applies
    }
  }
  // De-duplicate identical findings.
  const seen = new Set();
  return issues.filter((i) => {
    const k = i.path + "|" + i.code + "|" + i.message;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ───────────────────────── bundle build ───────────────────────── */

function asText(value) {
  if (value == null) return null;
  if (typeof value === "string") return value.endsWith("\n") ? value : value + "\n";
  return JSON.stringify(value, null, 2) + "\n";
}

function sanitizedJson(value) {
  const { value: clean, stripped } = stripSecrets(value);
  return { text: JSON.stringify(clean, null, 2) + "\n", stripped };
}

function sectionEntries(section, source) {
  if (source == null) return { entries: [], stripped: [] };
  if (section === "settings") {
    let parsed = source;
    if (typeof source === "string") {
      try { parsed = JSON.parse(source); }
      catch { throw new Error("refusing to export non-JSON settings (raw text could carry secrets)"); }
    }
    const { value, stripped } = sanitizeSettings(parsed);
    return { entries: [{ path: "settings.json", text: JSON.stringify(value, null, 2) + "\n" }], stripped };
  }
  if (section === "memory") {
    if (typeof source === "string") return { entries: [{ path: "memory/WINKIT_MEMORY.md", text: asText(source) }], stripped: [] };
    const { text, stripped } = sanitizedJson(source);
    return { entries: [{ path: "memory/memory.json", text }], stripped };
  }
  if (section === "goals") {
    if (typeof source === "string") {
      let parsed;
      try { parsed = JSON.parse(source); }
      catch { throw new Error("refusing to export non-JSON goals (raw text could carry secrets)"); }
      const { text, stripped } = sanitizedJson(parsed);
      return { entries: [{ path: "goals.json", text }], stripped };
    }
    const { text, stripped } = sanitizedJson(source);
    return { entries: [{ path: "goals.json", text }], stripped };
  }
  if (section === "procedures") {
    if (typeof source === "string") {
      try {
        const { text, stripped } = sanitizedJson(JSON.parse(source));
        return { entries: [{ path: "procedures/procedure-library.json", text }], stripped };
      } catch {
        return { entries: [{ path: "procedures/procedure-library.json", text: asText(source) }], stripped: [] };
      }
    }
    const list = Array.isArray(source) ? source : [source];
    const entries = [];
    const stripped = [];
    list.forEach((item, i) => {
      const name = String(item?.name || item?.title || `procedure-${i + 1}`).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || `procedure-${i + 1}`;
      const raw = typeof item?.text === "string" ? item.text : JSON.stringify(stripSecrets(item?.data ?? item).value, null, 2) + "\n";
      entries.push({ path: `procedures/${name}/SKILL.md`, text: asText(raw) });
    });
    return { entries, stripped };
  }
  if (section === "trajectories") {
    const list = Array.isArray(source) ? source : [{ name: "trajectory.jsonl", text: asText(source) }];
    return { entries: list.map((t, i) => ({ path: `trajectories/${String(t.name || `run-${i + 1}.ndjson`).replace(/[^a-zA-Z0-9._-]+/g, "-")}`, text: asText(redactSecrets(t.text ?? "")) })), stripped: [] };
  }
  return { entries: [], stripped: [] };
}

/**
 * Build a bundle from already-collected sections. Pure: no filesystem access.
 * `sections` is `{ settings?, memory?, goals?, procedures?, trajectories? }`.
 */
export function buildBundle({ workspaceId = "default", createdAt = new Date().toISOString(), toolVersion = null, sections = {} } = {}) {
  if (!WORKSPACE_RE.test(workspaceId)) throw new Error(`invalid workspace id ${JSON.stringify(workspaceId)}`);
  const files = [];
  const stripped = [];
  for (const section of BUNDLE_SECTIONS) {
    const r = sectionEntries(section, sections[section]);
    stripped.push(...r.stripped);
    for (const e of r.entries) {
      if (!safeRelativePath(e.path) || !sectionPathOk(section, e.path)) throw new Error(`refusing unsafe bundle path ${e.path}`);
      const text = String(e.text ?? "");
      if (text.includes("\u0000")) throw new Error(`refusing NUL byte in ${e.path}`);
      if (byteLength(text) > MAX_FILE_BYTES) throw new Error(`${e.path} is larger than ${MAX_FILE_BYTES} bytes`);
      const leaked = scanSecretShapes(text, e.path);
      if (leaked.length) throw new Error(`refusing to export ${e.path}: ${leaked[0].message}`);
      files.push({ path: e.path, section, bytes: byteLength(text), sha256: sha256Hex(text), text });
    }
  }
  if (files.length > MAX_FILES) throw new Error(`bundle has ${files.length} files (cap ${MAX_FILES})`);
  const total = files.reduce((n, f) => n + f.bytes, 0);
  if (total > MAX_TOTAL_BYTES) throw new Error(`bundle is larger than ${MAX_TOTAL_BYTES} bytes`);

  const sectionSummary = {};
  for (const section of BUNDLE_SECTIONS) {
    const mine = files.filter((f) => f.section === section);
    sectionSummary[section] = {
      files: mine.length,
      bytes: mine.reduce((n, f) => n + f.bytes, 0),
      sha256: sha256Hex(mine.map((f) => `${f.path}:${f.sha256}`).join("\n")),
    };
  }
  const manifest = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    createdAt,
    workspaceId,
    ...(toolVersion ? { toolVersion } : {}),
    sections: BUNDLE_SECTIONS,
    secretsExcluded: true,
    strippedKeys: [...new Set(stripped)].sort(),
    counts: Object.fromEntries(BUNDLE_SECTIONS.map((s) => [s, sectionSummary[s].files])),
    bytes: total,
    sectionSummary,
    files: files.map(({ path: p, section, bytes, sha256 }) => ({ path: p, section, bytes, sha256 })),
  };
  return { manifest, files: files.map(({ path: p, section, text, sha256, bytes }) => ({ path: p, section, text, sha256, bytes })) };
}

/* ───────────────────────── verification ───────────────────────── */

/**
 * Validates a parsed bundle end to end. Returns `{ ok, issues, manifest, files }`.
 * Never throws on hostile input.
 */
export function verifyBundle(bundle) {
  const issues = [];
  const issue = (pathAt, code, message) => issues.push({ path: pathAt, code, message });
  if (!bundle || typeof bundle !== "object") return { ok: false, issues: [issue("", "not-object", "bundle must be a JSON object")], manifest: null, files: [] };
  const manifest = bundle.manifest;
  if (!manifest || typeof manifest !== "object") return { ok: false, issues: [issue("manifest", "missing-manifest", "bundle.manifest is missing")], manifest: null, files: [] };
  if (manifest.format !== BUNDLE_FORMAT) issue("manifest.format", "bad-format", `expected ${BUNDLE_FORMAT}`);
  if (manifest.version !== BUNDLE_VERSION) issue("manifest.version", "bad-version", `unsupported bundle version ${String(manifest.version)} (expected ${BUNDLE_VERSION})`);
  if (!WORKSPACE_RE.test(String(manifest.workspaceId || ""))) issue("manifest.workspaceId", "bad-workspace", "workspaceId must be a valid workspace id");
  if (manifest.secretsExcluded !== true) issue("manifest.secretsExcluded", "secrets-not-excluded", "bundle does not assert that secrets were excluded");
  if (!Array.isArray(bundle.files) || bundle.files.length === 0) issue("files", "empty", "bundle has no files");
  const files = Array.isArray(bundle.files) ? bundle.files : [];
  if (files.length > MAX_FILES) issue("files", "too-many-files", `bundle has ${files.length} files (cap ${MAX_FILES})`);
  if (Array.isArray(manifest.files) && manifest.files.length > MAX_FILES) issue("manifest.files", "too-many-files", `manifest lists ${manifest.files.length} files (cap ${MAX_FILES})`);
  const seen = new Set();
  let total = 0;
  const normalized = [];
  for (const f of files) {
    const at = f && typeof f.path === "string" ? f.path : "files[]";
    if (!f || typeof f !== "object") {
      issue(at, "bad-entry", "file entry must be an object");
      continue;
    }
    if (!safeRelativePath(f.path)) { issue(at, "unsafe-path", "path must be relative, without .. or sensitive names"); continue; }
    if (!BUNDLE_SECTIONS.includes(f.section)) { issue(at, "bad-section", `unknown section ${String(f.section)}`); continue; }
    if (!sectionPathOk(f.section, f.path)) { issue(at, "section-prefix", `path does not belong in section ${f.section}`); continue; }
    if (seen.has(f.path)) { issue(at, "duplicate", "duplicate path"); continue; }
    seen.add(f.path);
    if (typeof f.text !== "string") { issue(at, "bad-text", "text must be a string"); continue; }
    if (f.text.includes("\u0000")) { issue(at, "nul", "NUL bytes are not allowed"); continue; }
    const bytes = byteLength(f.text);
    if (bytes > MAX_FILE_BYTES) { issue(at, "too-large", `larger than ${MAX_FILE_BYTES} bytes`); continue; }
    total += bytes;
    const digest = sha256Hex(f.text);
    if (f.sha256 !== digest) { issue(at, "checksum", "SHA-256 does not match the content (tampered or truncated)"); continue; }
    if (f.bytes !== bytes) issue(at, "size", `declared ${String(f.bytes)} bytes but content is ${bytes}`);
    // Settings are where key names matter (they were stripped on export); for
    // user content only high-confidence credential shapes are refused.
    const found = f.section === "settings" ? scanForSecrets(f.text, f.path) : scanSecretShapes(f.text, f.path);
    for (const s of found) issue(s.path, s.code, s.message);
    normalized.push({ path: f.path, section: f.section, text: f.text, bytes, sha256: digest });
  }
  if (total > MAX_TOTAL_BYTES) issue("files", "total-too-large", `bundle exceeds ${MAX_TOTAL_BYTES} bytes`);

  const manifestFiles = Array.isArray(manifest.files) ? manifest.files : [];
  if (manifestFiles.length !== normalized.length) issue("manifest.files", "count", "manifest file list does not match the bundle files");
  const byPath = new Map(manifestFiles.map((f) => [f && f.path, f]));
  for (const f of normalized) {
    const m = byPath.get(f.path);
    if (!m) issue(f.path, "manifest-missing", "file is absent from the manifest");
    else if (m.sha256 !== f.sha256 || m.bytes !== f.bytes || m.section !== f.section) issue(f.path, "manifest-mismatch", "manifest entry disagrees with the file");
  }
  for (const section of BUNDLE_SECTIONS) {
    const mine = normalized.filter((f) => f.section === section);
    const expected = sha256Hex(mine.map((f) => `${f.path}:${f.sha256}`).join("\n"));
    const declared = manifest.sectionSummary && manifest.sectionSummary[section] ? manifest.sectionSummary[section].sha256 : undefined;
    if (declared !== undefined && declared !== expected) issue(`manifest.sectionSummary.${section}`, "section-checksum", "section checksum does not match its files");
  }
  return { ok: issues.length === 0, issues, manifest, files: normalized };
}

/* ───────────────────────── collection ───────────────────────── */

export function readIfFile(file) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (st.size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function listFiles(dir, filter) {
  const out = [];
  const walk = (d, rel = "", depth = 0) => {
    if (depth > 6) return;
    let names = [];
    try {
      names = fs.readdirSync(d).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      // Never follow symlinks out of the Winkit home while collecting.
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full, r, depth + 1);
      else if (st.isFile() && filter(r)) out.push({ rel: r, full, mtime: st.mtimeMs, size: st.size });
    }
  };
  walk(dir);
  return out;
}

/**
 * Reads the allowlisted, secret-free parts of a Winkit home. Browser-owned
 * sections can be supplied as JSON files exported by the web app.
 */
export function collectWorkspace(input = {}) {
  const home = path.resolve(input.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  const workspaceId = input.workspaceId || "default";
  if (!WORKSPACE_RE.test(workspaceId)) throw new Error(`invalid workspace id ${JSON.stringify(workspaceId)}`);
  const work = path.join(home, "workspaces", workspaceId, "work");
  const legacy = path.join(home, "workspace");
  const notes = [];
  const sections = {};
  const readSource = (label, explicit, candidates) => {
    if (explicit) {
      const text = readIfFile(path.resolve(explicit));
      if (text == null) notes.push(`${label}: ${explicit} not found or not a file`);
      return text;
    }
    for (const c of candidates) {
      const text = readIfFile(c);
      if (text != null) return text;
    }
    return null;
  };

  const settings = readSource("settings", input.settingsPath, [path.join(home, "imported", "settings.json"), path.join(home, "settings.json")]);
  if (settings != null) sections.settings = settings;
  const memory = readSource("memory", input.memoryPath, [path.join(work, "WINKIT_MEMORY.md"), path.join(legacy, "WINKIT_MEMORY.md")]);
  if (memory != null) sections.memory = memory;
  const goals = readSource("goals", input.goalsPath, [path.join(home, "goals.json")]);
  if (goals != null) sections.goals = goals;

  const procedures = [];
  const procFile = readSource("procedures", input.proceduresPath, [path.join(home, "imported", "procedures.json")]);
  if (procFile != null) procedures.push({ name: "procedure-library", text: procFile });
  for (const f of listFiles(path.join(work, ".winkit", "skills"), (r) => /(^|\/)SKILL\.md$/.test(r))) {
    const text = readIfFile(f.full);
    if (text != null) procedures.push({ name: f.rel.split("/").slice(-2, -1)[0] || "skill", text });
  }
  if (procedures.length) sections.procedures = procedures;

  // Trajectories are opt-in: run journals can quote anything the agent saw.
  const limit = input.trajectories == null || input.trajectories === "none" ? 0 : input.trajectories === "all" ? Infinity : Math.max(0, Number(input.trajectories) || 0);
  if (limit > 0) {
    const runs = listFiles(path.join(home, "runs"), (r) => r.endsWith(".ndjson") || r.endsWith(".jsonl"))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit === Infinity ? undefined : limit)
      .map((f) => ({ name: f.rel.replaceAll("/", "-"), text: readIfFile(f.full) }))
      .filter((f) => f.text != null);
    if (runs.length) sections.trajectories = runs;
  }

  return { home, workspaceId, sections, notes };
}

/* ───────────────────────── import ───────────────────────── */

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function importTarget(home, workspaceId, file) {
  const rest = file.path.split("/").slice(1).join("/");
  switch (file.section) {
    case "settings":
      return path.join(home, "imported", "settings.json");
    case "goals":
      return path.join(home, "goals.json");
    case "memory":
      return file.path === "memory/WINKIT_MEMORY.md" ? path.join(home, "workspaces", workspaceId, "work", "WINKIT_MEMORY.md") : path.join(home, "workspaces", workspaceId, "work", ".winkit", "memory", rest);
    case "procedures":
      return path.join(home, "workspaces", workspaceId, "work", ".winkit", "skills", rest);
    case "trajectories":
      return path.join(home, "runs", rest);
    default:
      return null;
  }
}

/**
 * Plans an import without touching disk. `ok` is false when a target exists
 * and --force was not given (conflicts), or the bundle does not verify.
 */
export function planImport(bundle, { home, workspaceId, force = false, withTrajectories = true, now = Date.now() } = {}) {
  const root = path.resolve(home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  const v = verifyBundle(bundle);
  if (!v.ok) return { ok: false, issues: v.issues, entries: [], root };
  const ws = workspaceId || v.manifest.workspaceId;
  if (!WORKSPACE_RE.test(ws)) return { ok: false, issues: [{ path: "workspaceId", code: "bad-workspace", message: "invalid workspace id" }], entries: [], root };
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const entries = [];
  for (const f of v.files) {
    if (f.section === "trajectories" && !withTrajectories) {
      entries.push({ path: f.path, section: f.section, target: null, action: "skip", reason: "--no-trajectories" });
      continue;
    }
    const target = importTarget(root, ws, f);
    if (!target || !inside(root, target)) {
      entries.push({ path: f.path, section: f.section, target, action: "reject", reason: "target escapes the Winkit home" });
      continue;
    }
    const exists = fs.existsSync(target);
    entries.push({ path: f.path, section: f.section, target, action: exists ? (force ? "backup+write" : "conflict") : "write", backup: exists ? `${target}.bak-${stamp}` : null, text: f.text });
  }
  const ok = entries.every((e) => e.action === "write" || e.action === "backup+write" || e.action === "skip");
  return { ok, issues: [], entries, root, workspaceId: ws, stamp };
}

/** True when `target`'s nearest existing ancestor really is inside `rootReal` (no symlink escape). */
function ancestorInside(rootReal, target) {
  let p = path.dirname(target);
  while (!fs.existsSync(p) && path.dirname(p) !== p) p = path.dirname(p);
  const real = fs.realpathSync(p);
  return real === rootReal || real.startsWith(rootReal + path.sep);
}

/** Applies a plan. Conflicts and rejects are never written. */
export function applyImport(plan) {
  if (!plan || !plan.ok) return { ok: false, written: 0, backedUp: 0, skipped: 0, error: "plan has conflicts or invalid entries; nothing was written" };
  fs.mkdirSync(plan.root, { recursive: true, mode: 0o700 });
  const rootReal = fs.realpathSync(plan.root);
  const writable = plan.entries.filter((e) => e.action === "write" || e.action === "backup+write");
  // Validate every destination before the first write, including symlinked parents.
  for (const e of writable) {
    if (!ancestorInside(rootReal, e.target)) return { ok: false, written: 0, backedUp: 0, skipped: 0, error: `refusing to write outside ${plan.root}: ${e.path}` };
  }
  let written = 0;
  let backedUp = 0;
  let skipped = 0;
  for (const e of plan.entries) {
    if (e.action === "skip") {
      skipped++;
      continue;
    }
    if (e.action !== "write" && e.action !== "backup+write") continue;
    fs.mkdirSync(path.dirname(e.target), { recursive: true, mode: 0o700 });
    if (e.action === "backup+write" && fs.existsSync(e.target)) {
      fs.renameSync(e.target, e.backup);
      backedUp++;
    }
    const tmp = `${e.target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, e.text, { mode: 0o600 });
    fs.renameSync(tmp, e.target);
    written++;
  }
  return { ok: true, written, backedUp, skipped };
}

/* ───────────────────────── CLI ───────────────────────── */

export function parseArgs(argv = []) {
  const out = { command: null, file: null, home: process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"), workspaceId: null, out: null, settingsPath: null, memoryPath: null, goalsPath: null, proceduresPath: null, trajectories: 0, force: false, dryRun: false, withTrajectories: true, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (!a.startsWith("-") && !out.command) out.command = a;
    else if (!a.startsWith("-") && !out.file) out.file = a;
    else if (a === "--home") out.home = val();
    else if (a === "--workspace") out.workspaceId = val();
    else if (a === "--out") out.out = val();
    else if (a === "--settings") out.settingsPath = val();
    else if (a === "--memory") out.memoryPath = val();
    else if (a === "--goals") out.goalsPath = val();
    else if (a === "--procedures") out.proceduresPath = val();
    else if (a === "--trajectories") {
      const v = val();
      out.trajectories = v === "all" ? "all" : v === "none" ? "none" : Number(v);
    }
    else if (a === "--no-trajectories") out.withTrajectories = false;
    else if (a === "--force") out.force = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  out.home = path.resolve(out.home.replace(/^~(?=$|\/)/, os.homedir()));
  return out;
}

const HELP = `Winkit workspace bundles

Usage:
  node scripts/workspace-bundle.mjs export --out <file> [options]
  node scripts/workspace-bundle.mjs import <file> [options]

Export options:
  --home <dir>        Winkit home to read daemon state from (default: ~/.winkit)
  --workspace <id>    Workspace id (default: default)
  --settings <file>   Settings JSON exported by the web app
  --memory <file>     Memory JSON exported by the web app
  --goals <file>      Goals JSON (default: <home>/goals.json)
  --procedures <file> Procedure library JSON exported by the web app
  --trajectories <n|all>  Recent run journals to include, redacted (default: none; opt-in)
  --out <file>        Where to write the bundle (default: stdout)
  --dry-run           Summarize only; write nothing
  --json              Machine-readable summary

Import options:
  --home <dir>        Winkit home to restore into (default: ~/.winkit)
  --workspace <id>    Override the bundle's workspace id
  --force             Back up existing files and overwrite
  --no-trajectories   Skip run journals
  --dry-run           Validate and print the plan; write nothing
  --json              Machine-readable plan

Layered secret exclusion: vault.enc, token, local-pair and .env files are not
read, settings export by allowlist, trajectories are opt-in and redacted.
Review a bundle before sharing it; no scanner knows every secret shape.
`;

function summaryText(bundle, notes = []) {
  const lines = [`workspace ${bundle.manifest.workspaceId}`, `created ${bundle.manifest.createdAt}`, `${bundle.files.length} files, ${bundle.manifest.bytes} bytes`];
  for (const [section, c] of Object.entries(bundle.manifest.counts)) lines.push(`  ${section.padEnd(13)} ${c} file(s)`);
  if (bundle.manifest.strippedKeys.length) lines.push(`  stripped secret keys: ${bundle.manifest.strippedKeys.join(", ")}`);
  for (const n of notes) lines.push(`  note: ${n}`);
  return lines.join("\n");
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exitCode = 2;
    return;
  }
  if (o.help || !o.command) {
    console.log(HELP);
    return;
  }
  if (o.command === "export") {
    const collected = collectWorkspace(o);
    const bundle = buildBundle({ workspaceId: o.workspaceId || collected.workspaceId, sections: collected.sections, toolVersion: BUNDLE_VERSION });
    if (o.json) console.log(JSON.stringify({ ok: true, dryRun: o.dryRun, manifest: bundle.manifest, notes: collected.notes }, null, 2));
    else console.log(summaryText(bundle, collected.notes));
    if (!o.dryRun) {
      const text = JSON.stringify(bundle, null, 2) + "\n";
      if (o.out) {
        const out = path.resolve(o.out.replace(/^~(?=$|\/)/, os.homedir()));
        fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
        fs.writeFileSync(out, text, { mode: 0o600 });
        fs.chmodSync(out, 0o600);
        if (!o.json) console.log(`\nwrote ${out}`);
      } else {
        process.stdout.write(text);
      }
    }
    return;
  }
  if (o.command === "import") {
    if (!o.file) {
      console.error("import needs a bundle file");
      process.exitCode = 2;
      return;
    }
    const file = path.resolve(o.file.replace(/^~(?=$|\/)/, os.homedir()));
    let bundle;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_TOTAL_BYTES * 2) throw new Error(`bundle file is too large (${st.size} bytes)`);
      bundle = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error(`cannot read bundle: ${String(e.message || e)}`);
      process.exitCode = 1;
      return;
    }
    const plan = planImport(bundle, { home: o.home, workspaceId: o.workspaceId, force: o.force, withTrajectories: o.withTrajectories });
    if (o.json) console.log(JSON.stringify({ ok: plan.ok, dryRun: o.dryRun, root: plan.root, workspaceId: plan.workspaceId, issues: plan.issues, entries: (plan.entries || []).map(({ text, ...e }) => e) }, null, 2));
    else {
      console.log(`\nWinkit workspace import${o.dryRun ? " (dry run)" : ""} into ${plan.root}${plan.workspaceId ? ` (workspace ${plan.workspaceId})` : ""}\n`);
      for (const i of plan.issues) console.log(`  FAIL ${i.path}: ${i.message}`);
      for (const e of plan.entries || []) console.log(`  ${e.action.padEnd(12)} ${e.path}${e.target ? ` → ${e.target}` : ""}${e.reason ? ` (${e.reason})` : ""}`);
    }
    if (!plan.ok) {
      if (!o.json) console.log("\nImport refused: fix the issues above or pass --force to back up and overwrite.\n");
      process.exitCode = 1;
      return;
    }
    if (o.dryRun) {
      if (!o.json) console.log("\nNo changes were made. Re-run without --dry-run to import.\n");
      return;
    }
    const r = applyImport(plan);
    if (o.json) console.log(JSON.stringify(r, null, 2));
    else console.log(`\n${r.written} file(s) written, ${r.backedUp} backed up, ${r.skipped} skipped.\n`);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  console.error(`unknown command ${o.command}`);
  process.exitCode = 2;
}

// Symlink-safe self-invocation (see install.mjs invokedDirectly).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (invokedDirectly()) {
  await main();
}
