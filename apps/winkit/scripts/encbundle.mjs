#!/usr/bin/env node
// BUILDER-58 — encrypted off-box bundle (.wkenc v1) for 42/46-style backup dests.
//
// Format v1 (single file, LF-terminated JSON lines + raw ciphertext):
//   Magic header line:
//     {"v":1,"kdf":"scrypt","N":16384,"r":8,"p":1,"saltB64":"<16B b64>",
//      "createdAt":"<ISO-8601>","tool":"sprint/58"}
//     v=format version · kdf="scrypt" · N/r/p scrypt cost params
//     saltB64 = per-bundle random 16-byte salt · createdAt = bundle creation
//     tool = producer identity (this script's sprint id)
//   Per entry (sorted by path):
//     {"path":"_blobs/<sha256>","size":<plaintext bytes>,
//      "sha256":"<hex sha256 of PLAINTEXT>","ivB64":"<12B b64>","tagB64":"<16B b64>"}\n
//     followed immediately by exactly `size` ciphertext bytes (no separator).
//     path = "_blobs/<sha256>" for store blobs, or
//            "manifests/<timestamp>/manifest.json" for dest manifests
//            (manifests are entries too, so a bundle is self-describing).
//     size/sha256 describe the plaintext; iv/tag are the AES-256-GCM nonce/tag.
//   Footer line: {"end":true,"entries":<count>}\n   (EOF before it = truncated)
//
// Crypto: key = scrypt(passphrase, salt, 32, {N,r,p}); per entry AES-256-GCM
// with a fresh random 12-byte IV. Plaintext sha256 is verified on decode
// BEFORE anything is written. Entry headers are not GCM-authenticated in v1
// (see 58-encbundle.md threat model for what that does/doesn't allow).
//
// Passphrase comes from --passphrase-env VAR (default WINKIT_BACKUP_PASSPHRASE)
// or --passphrase-file (0600 expected; looser permissions WARN, still proceed).
// --passphrase on argv is REFUSED (visible in `ps`). The passphrase and any
// plaintext secret are never printed.
//
//   node scripts/encbundle.mjs export --dest <46dest> --out <file.wkenc>
//   node scripts/encbundle.mjs import --bundle <file.wkenc> --to <destdir>
//   node scripts/encbundle.mjs verify --bundle <file.wkenc>

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export class BundleError extends Error {
  constructor(message, kind = "format") {
    super(message);
    this.kind = kind; // auth | truncated | format | hash
  }
}
class UsageError extends Error {}

export const DEFAULT_KDF = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 32;
const IV_LEN = 12;
const SALT_LEN = 16;
const BLOB_NAME_RE = /^[0-9a-f]{64}$/;

/* ---------------- crypto core ---------------- */

export function sha256buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function deriveKey(passphrase, salt, params) {
  const { N, r, p } = params;
  if (!Number.isInteger(N) || N < 1024 || N > 1048576 || (N & (N - 1)) !== 0) throw new BundleError(`invalid scrypt N in bundle header: ${N}`);
  if (!Number.isInteger(r) || r < 1 || r > 32) throw new BundleError(`invalid scrypt r in bundle header: ${r}`);
  if (!Number.isInteger(p) || p < 1 || p > 16) throw new BundleError(`invalid scrypt p in bundle header: ${p}`);
  return crypto.scryptSync(String(passphrase), salt, KEY_LEN, { N, r, p, maxmem: 256 * 1024 * 1024 });
}

export function encodeBundle({ entries, passphrase, kdf = DEFAULT_KDF, now = new Date() }) {
  const salt = crypto.randomBytes(SALT_LEN);
  const key = deriveKey(passphrase, salt, kdf);
  const header = { v: 1, kdf: "scrypt", N: kdf.N, r: kdf.r, p: kdf.p, saltB64: salt.toString("base64"), createdAt: now.toISOString(), tool: "sprint/58" };
  const parts = [Buffer.from(JSON.stringify(header) + "\n", "utf8")];
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  for (const e of sorted) {
    const plain = Buffer.isBuffer(e.plaintext) ? e.plaintext : Buffer.from(e.plaintext);
    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const eh = { path: e.path, size: plain.length, sha256: sha256buf(plain), ivB64: iv.toString("base64"), tagB64: tag.toString("base64") };
    parts.push(Buffer.from(JSON.stringify(eh) + "\n", "utf8"), ct);
  }
  parts.push(Buffer.from(JSON.stringify({ end: true, entries: sorted.length }) + "\n", "utf8"));
  return Buffer.concat(parts);
}

function readHeaderLine(buf, offset, what) {
  const nl = buf.indexOf(0x0a, offset);
  if (nl === -1) throw new BundleError(`bundle truncated: no newline for ${what}`, "truncated");
  if (nl - offset > 65536) throw new BundleError(`bundle corrupt: ${what} header too large`, "format");
  const line = buf.subarray(offset, nl).toString("utf8");
  try {
    return { json: JSON.parse(line), next: nl + 1 };
  } catch {
    throw new BundleError(`bundle corrupt: invalid JSON in ${what}`, "format");
  }
}

export function safeEntryParts(entryPath) {
  const raw = String(entryPath);
  if (raw.includes("\\") || path.isAbsolute(raw)) throw new BundleError(`unsafe entry path in bundle: ${raw}`, "format");
  const parts = raw.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === ".." || p === ".")) throw new BundleError(`unsafe entry path in bundle: ${raw}`, "format");
  return parts;
}

export function decodeBundle(bundle, passphrase) {
  const buf = Buffer.isBuffer(bundle) ? bundle : Buffer.from(bundle);
  if (!buf.length) throw new BundleError("bundle truncated: empty file", "truncated");
  const first = readHeaderLine(buf, 0, "magic header");
  const h = first.json;
  if (h.v !== 1 || h.kdf !== "scrypt" || h.tool !== "sprint/58") throw new BundleError("bundle corrupt: unsupported .wkenc header (expected v1 scrypt sprint/58)", "format");
  const salt = Buffer.from(h.saltB64 || "", "base64");
  if (salt.length < 8) throw new BundleError("bundle corrupt: bad salt in header", "format");
  const key = deriveKey(passphrase, salt, { N: h.N, r: h.r, p: h.p });
  let offset = first.next;
  const entries = [];
  const seenPaths = new Set();
  while (offset < buf.length) {
    const { json: eh, next } = readHeaderLine(buf, offset, "entry header");
    offset = next;
    if (eh.end === true) {
      if (eh.entries !== entries.length) throw new BundleError(`bundle corrupt: footer entry count ${eh.entries} ≠ decoded ${entries.length}`, "format");
      if (offset !== buf.length) throw new BundleError("bundle corrupt: trailing bytes after footer", "format");
      return { header: h, entries };
    }
    if (typeof eh.path !== "string" || !Number.isInteger(eh.size) || eh.size < 0 || typeof eh.sha256 !== "string" || typeof eh.ivB64 !== "string" || typeof eh.tagB64 !== "string") {
      throw new BundleError("bundle corrupt: malformed entry header", "format");
    }
    safeEntryParts(eh.path); // throws BundleError on traversal/absolute paths
    if (seenPaths.has(eh.path)) throw new BundleError(`bundle corrupt: duplicate entry path ${eh.path}`, "format");
    seenPaths.add(eh.path);
    if (offset + eh.size > buf.length) throw new BundleError(`bundle truncated: entry ${eh.path} needs ${eh.size} bytes, ${buf.length - offset} remain`, "truncated");
    const ct = buf.subarray(offset, offset + eh.size);
    offset += eh.size;
    let plain;
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(eh.ivB64, "base64"));
      decipher.setAuthTag(Buffer.from(eh.tagB64, "base64"));
      plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
      throw new BundleError(`decryption failed (wrong passphrase or corrupt bundle) — entry ${eh.path}`, "auth");
    }
    if (plain.length !== eh.size || sha256buf(plain) !== eh.sha256) {
      throw new BundleError(`hash mismatch — entry ${eh.path} (plaintext sha256 does not match bundle header)`, "hash");
    }
    entries.push({ path: eh.path, size: eh.size, sha256: eh.sha256, plaintext: plain });
  }
  throw new BundleError("bundle truncated: EOF before footer", "truncated");
}

/* ---------------- dest enumeration + passphrase ---------------- */

function enumerateDest(dest) {
  const absDest = path.resolve(dest);
  if (!fs.existsSync(absDest) || !fs.statSync(absDest).isDirectory()) throw new BundleError(`dest does not exist or is not a directory: ${absDest}`);
  const entries = [];
  const skipped = [];
  const blobsDir = path.join(absDest, "_blobs");
  let blobNames = [];
  try { blobNames = fs.readdirSync(blobsDir).sort(); } catch { blobNames = []; }
  for (const name of blobNames) {
    const file = path.join(blobsDir, name);
    if (BLOB_NAME_RE.test(name) && fs.statSync(file).isFile()) entries.push({ path: `_blobs/${name}`, absPath: file });
    else skipped.push(`_blobs/${name}`);
  }
  for (const name of fs.readdirSync(absDest).sort()) {
    if (name === "_blobs") continue;
    const dir = path.join(absDest, name);
    const man = path.join(dir, "manifest.json");
    if (fs.statSync(dir).isDirectory() && fs.existsSync(man)) entries.push({ path: `manifests/${name}/manifest.json`, absPath: man });
    else skipped.push(name);
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries, skipped };
}

export function resolvePassphrase(opts) {
  const passFile = opts.passphraseFile;
  const passEnvExplicit = opts.passphraseEnvExplicit;
  if (passFile && passEnvExplicit) throw new UsageError("pass --passphrase-env OR --passphrase-file, not both");
  if (passFile) {
    const file = path.resolve(passFile);
    let st;
    try { st = fs.statSync(file); } catch { throw new BundleError(`passphrase file not found: ${file}`); }
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      console.error(`warning: passphrase file ${file} has mode 0o${(st.mode & 0o777).toString(8)} (looser than 0600) — other users may read it; chmod 600 ${file}`);
    }
    const secret = fs.readFileSync(file, "utf8").replace(/\r?\n$/, "");
    if (!secret) throw new BundleError(`passphrase file is empty: ${file}`);
    return secret;
  }
  const varName = opts.passphraseEnv || "WINKIT_BACKUP_PASSPHRASE";
  const value = process.env[varName];
  if (value === undefined || value === "") throw new BundleError(`passphrase env var ${varName} is not set or empty (export it, or use --passphrase-file)`);
  return value;
}

/* ---------------- export / import / verify ---------------- */

export function exportBundle(dest, out, passphrase, opts = {}) {
  const { entries: enumerated, skipped } = enumerateDest(dest);
  if (!enumerated.length) throw new BundleError(`dest contains no _blobs/* or manifests/*/manifest.json entries to export: ${dest}`);
  const absOut = path.resolve(out);
  if (fs.existsSync(absOut) && !opts.force) throw new BundleError(`output already exists (refusing to overwrite; pass --force): ${absOut}`);
  const entries = enumerated.map((e) => ({ path: e.path, plaintext: fs.readFileSync(e.absPath) }));
  const plaintextBytes = entries.reduce((a, e) => a + e.plaintext.length, 0);
  const kdf = { ...DEFAULT_KDF, ...(opts.kdfN ? { N: opts.kdfN } : {}) };
  const bundle = encodeBundle({ entries, passphrase, kdf, now: opts.now });
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const staging = `${absOut}.tmp-${process.pid}`;
  fs.writeFileSync(staging, bundle, { mode: 0o600 });
  fs.renameSync(staging, absOut);
  const st = fs.statSync(absOut);
  return { entries: entries.length, plaintextBytes, bundleBytes: st.size, bundleSha256: sha256buf(bundle), out: absOut, skipped };
}

export function importBundle(bundlePath, toDir, passphrase) {
  const absTo = path.resolve(toDir);
  if (fs.existsSync(absTo)) {
    const st = fs.statSync(absTo);
    if (!st.isDirectory()) throw new BundleError(`import target exists and is not a directory: ${absTo}`);
    if (fs.readdirSync(absTo).length) throw new BundleError(`import target exists and is not empty (refusing): ${absTo}`);
  }
  const bundle = fs.readFileSync(path.resolve(bundlePath));
  const decoded = decodeBundle(bundle, passphrase); // ALL decryption + hash checks happen here, before any write
  fs.mkdirSync(absTo, { recursive: true });
  let bytes = 0;
  for (const e of decoded.entries) {
    const dst = path.join(absTo, ...safeEntryParts(e.path));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, e.plaintext, { flag: "wx", mode: 0o600 });
    const written = fs.readFileSync(dst);
    if (sha256buf(written) !== e.sha256) throw new BundleError(`written file re-hash mismatch — entry ${e.path}`);
    bytes += e.plaintext.length;
  }
  return { entries: decoded.entries.length, bytes, to: absTo, header: decoded.header };
}

export function verifyBundle(bundlePath, passphrase) {
  const bundle = fs.readFileSync(path.resolve(bundlePath));
  const decoded = decodeBundle(bundle, passphrase);
  return {
    header: decoded.header,
    entries: decoded.entries.length,
    plaintextBytes: decoded.entries.reduce((a, e) => a + e.plaintext.length, 0),
    hashMatches: decoded.entries.length, // decodeBundle verifies every sha256 before returning
    paths: decoded.entries.map((e) => e.path),
  };
}

/* ---------------- CLI ---------------- */

const HELP = `Winkit encrypted bundle (BUILDER-58) — .wkenc v1: scrypt + AES-256-GCM,
single-file off-box transport for 42/46-style backup dests.

Usage:
  node scripts/encbundle.mjs export --dest <D> --out <file.wkenc> [--force]
  node scripts/encbundle.mjs import --bundle <file.wkenc> --to <DIR>
  node scripts/encbundle.mjs verify --bundle <file.wkenc>

Options:
  --passphrase-env <VAR>   env var holding the passphrase (default WINKIT_BACKUP_PASSPHRASE)
  --passphrase-file <PATH> read passphrase from a 0600 file (looser perms WARN)
  --kdf-n <n>              scrypt N, power of two (export only; default 16384)
  --force                  export: overwrite existing --out file
  --json                   print only the JSON result to stdout
  -h, --help

The passphrase is NEVER accepted on argv (--passphrase … is refused: visible
in ps). Wrong passphrase, tag failure, or hash mismatch refuses import with
nothing written. See sprint/58-encbundle.md for format + threat model.`;

export function parseArgs(argv = []) {
  for (const tok of argv) {
    if (tok === "--passphrase" || tok.startsWith("--passphrase=")) {
      throw new UsageError("--passphrase on argv is refused (passphrases in argv are visible in `ps`): use --passphrase-env VAR or --passphrase-file PATH");
    }
  }
  const rest = [...argv];
  if (!rest.length || rest[0].startsWith("-")) throw new UsageError("a subcommand is required: export|import|verify (try --help)");
  const command = rest.shift();
  if (!["export", "import", "verify"].includes(command)) throw new UsageError(`unknown command: ${command} (expected export|import|verify)`);
  const opts = {
    command,
    dest: undefined,
    out: undefined,
    bundle: undefined,
    to: undefined,
    passphraseEnv: undefined,
    passphraseEnvExplicit: false,
    passphraseFile: undefined,
    kdfN: undefined,
    force: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const raw = rest[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= rest.length) throw new UsageError(`missing value for ${flag}`); return rest[++i]; };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--force": opts.force = true; break;
      case "--dest": opts.dest = String(value()); break;
      case "--out": opts.out = String(value()); break;
      case "--bundle": opts.bundle = String(value()); break;
      case "--to": opts.to = String(value()); break;
      case "--passphrase-env": opts.passphraseEnv = String(value()); opts.passphraseEnvExplicit = true; break;
      case "--passphrase-file": opts.passphraseFile = String(value()); break;
      case "--kdf-n": {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 1024 || n > 1048576 || (n & (n - 1)) !== 0) throw new UsageError(`--kdf-n must be a power of two between 1024 and 1048576, got: ${n}`);
        opts.kdfN = n;
        break;
      }
      default: throw new UsageError(`unknown flag: ${raw} (try --help)`);
    }
  }
  if (command === "export") {
    if (!opts.dest) throw new UsageError("export requires --dest <D>");
    if (!opts.out) throw new UsageError("export requires --out <file.wkenc>");
  }
  if (command === "import") {
    if (!opts.bundle) throw new UsageError("import requires --bundle <file.wkenc>");
    if (!opts.to) throw new UsageError("import requires --to <DIR>");
  }
  if (command === "verify" && !opts.bundle) throw new UsageError("verify requires --bundle <file.wkenc>");
  return opts;
}

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { console.log(HELP); return 0; }
  const started = Date.now();
  try {
    const passphrase = resolvePassphrase(opts);
    if (opts.command === "export") {
      const r = exportBundle(opts.dest, opts.out, passphrase, { force: opts.force, kdfN: opts.kdfN });
      const ms = Date.now() - started;
      if (opts.json) console.log(JSON.stringify({ command: "export", ...r, durationMs: ms }, null, 2));
      else {
        console.log(`export: ${r.entries} entries, ${r.plaintextBytes} plaintext bytes -> ${r.out}`);
        console.log(`bundle: ${r.bundleBytes} bytes, sha256 ${r.bundleSha256} (${ms}ms)`);
        if (r.skipped?.length) console.log(`skipped in dest: ${r.skipped.join(", ")}`);
      }
      return 0;
    }
    if (opts.command === "import") {
      const r = importBundle(opts.bundle, opts.to, passphrase);
      const ms = Date.now() - started;
      if (opts.json) console.log(JSON.stringify({ command: "import", entries: r.entries, bytes: r.bytes, to: r.to, durationMs: ms }, null, 2));
      else console.log(`import: ${r.entries} entries, ${r.bytes} bytes -> ${r.to} (${ms}ms; all hashes verified before any write)`);
      return 0;
    }
    const v = verifyBundle(opts.bundle, passphrase);
    const ms = Date.now() - started;
    if (opts.json) console.log(JSON.stringify({ command: "verify", entries: v.entries, plaintextBytes: v.plaintextBytes, hashMatches: v.hashMatches, createdAt: v.header.createdAt, durationMs: ms }, null, 2));
    else console.log(`verify: OK — ${v.entries} entries, ${v.plaintextBytes} plaintext bytes, ${v.hashMatches} hash matches, created ${v.header.createdAt} (${ms}ms; nothing written)`);
    return 0;
  } catch (e) {
    // Clean operational errors only: never a stack trace, never secrets.
    console.error(`error: ${e.message}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) process.exitCode = main();
