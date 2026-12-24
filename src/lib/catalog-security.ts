/**
 * Catalog security (docs/notes/02): digest resolution, command allowlist, remote URL/SSRF checks,
 * tool-schema hashing and in-VM install specs.
 */
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isExactVersion, mcpInstallDir, mcpInstallSlug, pypiScriptName, MCP_INSTALL_ROOT, type CatalogEntry, type CatalogPackage } from "./catalog-schema";
import { ipKind } from "./providers/probe";

/**
 * Commands a locked catalog MCP config may invoke inside the VM. There is no
 * Docker CLI/socket in the VM, so `docker` is deliberately absent; PyPI
 * servers run via their venv console script (path-checked separately).
 */
export const ALLOWED_COMMANDS = new Set(["node", "python", "python3", "npx"]);

export const VENV_SCRIPT_RE = new RegExp("^" + MCP_INSTALL_ROOT.replace(/\//g, "\\/") + "\\/[a-z0-9][a-z0-9-]*\\/\\.venv\\/bin\\/[A-Za-z0-9][A-Za-z0-9._-]*$");

export const sha256Hex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** Deterministic JSON: object keys sorted recursively. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

/** Hash of a tools/list result, independent of key and tool ordering. */
export function hashToolSchemas(tools: unknown): string {
  const list = Array.isArray(tools) ? tools : Array.isArray((tools as { tools?: unknown[] })?.tools) ? (tools as { tools: unknown[] }).tools : [];
  const normalized = list
    .map((t) => {
      const o = (t ?? {}) as Record<string, unknown>;
      return { name: o.name, description: o.description ?? "", inputSchema: o.inputSchema ?? {} };
    })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return sha256Hex(canonicalJson(normalized));
}

export function detectToolSchemaDrift(previousHash: string | undefined, tools: unknown): { hash: string; changed: boolean } {
  const hash = hashToolSchemas(tools);
  return { hash, changed: !!previousHash && previousHash !== hash };
}

/* ───────────── remote URL hygiene ───────────── */

const LOOPBACK = /^(localhost|127(?:\.\d+){3}|\[::1\]|::1)$/i;
const METADATA = new Set(["169.254.169.254", "metadata.google.internal", "metadata", "100.100.100.200", "fd00:ec2::254"]);

export function checkRemoteUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
  // Strip brackets + trailing root dot so "[::ffff:7f00:1]" (the URL-normalized
  // form of ::ffff:127.0.0.1) and "metadata.google.internal." cannot slip past.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (url.username || url.password) return { ok: false, reason: "credentials in URL are not allowed" };
  if (METADATA.has(host)) return { ok: false, reason: "metadata endpoint blocked" };
  const loopback = LOOPBACK.test(host) || host.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return { ok: false, reason: "remote MCP URLs must use HTTPS" };
  // ipKind classifies IPv4-mapped/NAT64 IPv6 by its embedded IPv4 target and
  // covers fe80::/10, fc00::/7, CGNAT and reserved ranges uniformly.
  const kind = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") ? ipKind(host) : null;
  if (kind === "blocked" || kind === "linklocal") return { ok: false, reason: "private or link-local address blocked" };
  if (!loopback && (kind === "private" || kind === "loopback")) return { ok: false, reason: "private or link-local address blocked" };
  return { ok: true, url };
}

/* ───────────── digest resolution ───────────── */

export type ResolvedPackage = CatalogPackage & { version: string; digest: string; filename?: string };

// Registry metadata cap. Measured 2026-12-20: npm single-version manifest
// 5.2KB (typescript/latest), PyPI full JSON 3.4MB (boto3, all releases).
// 8MiB is ~2.4x the largest measured legitimate body (estimate headroom);
// anything past it is a broken/hostile registry, not metadata we need.
export const MAX_REGISTRY_JSON_BYTES = 8 * 1024 * 1024;

/** Best-effort stream cancel; failure never changes the verdict. */
async function cancelQuietly(cancel: () => Promise<void> | void): Promise<boolean> {
  try {
    await cancel();
    return true;
  } catch {
    return false;
  }
}

/**
 * Registry transport seam (tests inject lookup/request; production uses the
 * DNS-pinned default below). The request target is a validated address —
 * never the hostname — while TLS SNI/cert verification and Host keep the
 * registry name, so a rebinding/takeover answer cannot swap in a private
 * or metadata endpoint between check and connect (the TOCTOU plain
 * fetch-by-hostname had: it re-resolves at connect with zero validation).
 * Self-contained here because this file is mirrored to apps/winkit, which
 * has no daemon/tools/pinned-fetch.mjs to import.
 */
export type RegistryAddress = { address: string; family: number };
export type RegistryResponse = {
  status: number;
  headers: { get(name: string): string | null };
  body: (AsyncIterable<Uint8Array> & { cancel?: () => Promise<void> | void; destroy?: () => void }) | null;
  text?: () => Promise<string>;
};
export type RegistryRequestOptions = {
  url: string;
  hostname: string;
  address: string;
  family: number;
  path: string;
  signal: AbortSignal;
};
export type RegistryDeps = {
  lookup?: (hostname: string) => Promise<RegistryAddress[]>;
  request?: (opts: RegistryRequestOptions) => Promise<RegistryResponse>;
};

// The only hosts digest resolution may ever talk to, https/443 only.
export const REGISTRY_HOSTS = new Set(["registry.npmjs.org", "pypi.org"]);
const MAX_REGISTRY_ADDRESSES = 8;

// Test-only override for callers that pass no deps (the install route):
// in-process tests stub DNS/transport here instead of global fetch, which
// the pinned transport deliberately never uses. Null in production.
let registryDepsOverride: RegistryDeps | null = null;
export function setRegistryDepsForTests(deps: RegistryDeps | null): void {
  registryDepsOverride = deps;
}

function defaultRegistryRequest(opts: RegistryRequestOptions): Promise<RegistryResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: opts.address,
        family: opts.family,
        port: 443,
        servername: opts.hostname, // SNI + cert verification vs the name, not the IP
        path: opts.path,
        method: "GET",
        signal: opts.signal,
        headers: { host: opts.hostname, accept: "application/json", "accept-encoding": "identity", connection: "close" },
      },
      (res) => {
        const body = res as unknown as RegistryResponse["body"];
        resolve({
          status: res.statusCode ?? 0,
          headers: {
            get(name: string) {
              const v = res.headers[name.toLowerCase()];
              return v == null ? null : Array.isArray(v) ? v.join(", ") : String(v);
            },
          },
          body,
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function fetchJson(url: string, depsArg: RegistryDeps = {}, timeoutMs = 10_000): Promise<unknown> {
  const deps: RegistryDeps = { ...registryDepsOverride, ...depsArg };
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !REGISTRY_HOSTS.has(host) || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) {
    throw new Error("registry host not allowed: " + host);
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const lookup = deps.lookup ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let answers: RegistryAddress[];
  try {
    answers = await Promise.race([
      lookup(host),
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("registry lookup timed out for " + host)), { once: true })),
    ]);
  } catch (err) {
    if (err instanceof Error && /timed out/.test(err.message)) throw err;
    throw new Error("registry host could not be resolved: " + host);
  }
  // Every answer must be a public unicast address: one private/metadata/
  // mixed answer poisons the whole name (rebinding smell), refuse pre-connect.
  const seen = new Set<string>();
  const addresses: RegistryAddress[] = [];
  for (const a of answers ?? []) {
    if (!a || typeof a.address !== "string" || seen.has(a.address)) continue;
    seen.add(a.address);
    if (!net.isIP(a.address) || METADATA.has(a.address.toLowerCase()) || ipKind(a.address) !== "public") {
      throw new Error("registry host resolves to a non-public address: " + host);
    }
    addresses.push({ address: a.address, family: a.family === 6 || a.address.includes(":") ? 6 : 4 });
  }
  if (!addresses.length) throw new Error("registry host could not be resolved: " + host);

  const request = deps.request ?? defaultRegistryRequest;
  let lastError: unknown = null;
  for (const target of addresses.slice(0, MAX_REGISTRY_ADDRESSES)) {
    let r: RegistryResponse;
    try {
      // GET is idempotent: a pre-response connect failure may try the next
      // validated address; once a response arrives its verdict is final.
      r = await request({ url, hostname: host, address: target.address, family: target.family, path: parsed.pathname + parsed.search, signal });
    } catch (err) {
      lastError = err;
      if (signal.aborted) break;
      continue;
    }
    const cancelBody = () => cancelQuietly(() => (r.body?.cancel ? r.body.cancel() : r.body?.destroy?.()));
    if (r.status < 200 || r.status >= 300) {
      // Redirects are refused, never followed to an unvalidated host.
      await cancelBody();
      throw new Error("HTTP " + r.status + " from " + host);
    }
    const declared = Number(r.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > MAX_REGISTRY_JSON_BYTES) {
      await cancelBody();
      throw new Error("registry response too large from " + host);
    }
    let text: string;
    if (r.body && typeof r.body[Symbol.asyncIterator] === "function") {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of r.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += buf.byteLength;
        if (total > MAX_REGISTRY_JSON_BYTES) {
          await cancelBody();
          throw new Error("registry response too large from " + host);
        }
        chunks.push(buf);
      }
      text = new TextDecoder().decode(Buffer.concat(chunks, total));
    } else if (typeof r.text === "function") {
      text = await r.text();
      if (text.length > MAX_REGISTRY_JSON_BYTES) throw new Error("registry response too large from " + host);
    } else {
      throw new Error("invalid JSON from " + host);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("invalid JSON from " + host);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("registry request failed for " + host);
}

/** Resolves an exact version (latest when absent) and its integrity digest from the package registry. */
export async function resolvePackageDigest(pkg: CatalogPackage, deps: RegistryDeps = {}): Promise<ResolvedPackage> {
  if (pkg.version && !isExactVersion(pkg.version) && pkg.registry !== "oci") throw new Error("floating version '" + pkg.version + "' is not allowed");
  if (pkg.registry === "npm") {
    // Single-version manifest, never the full packument: measured
    // typescript packument 16.1MB vs 5.2KB for /<pkg>/latest (~3080x).
    const manifest = (await fetchJson("https://registry.npmjs.org/" + pkg.identifier.replace("/", "%2F") + "/" + (pkg.version ?? "latest"), deps)) as { version?: string; dist?: { integrity?: string } };
    const version = manifest.version ?? "";
    if (!isExactVersion(version)) throw new Error("could not resolve an exact npm version");
    if (pkg.version && version !== pkg.version) throw new Error("npm version mismatch: pinned " + pkg.version + ", registry returned " + version);
    const integrity = manifest.dist?.integrity;
    if (!integrity || !integrity.startsWith("sha512-")) throw new Error("npm package has no sha512 integrity");
    if (pkg.digest && pkg.digest !== integrity) throw new Error("npm integrity mismatch for pinned digest");
    return { ...pkg, version, digest: integrity };
  }
  if (pkg.registry === "pypi") {
    const name = pkg.identifier;
    const meta = (await fetchJson(pkg.version ? "https://pypi.org/pypi/" + encodeURIComponent(name) + "/" + encodeURIComponent(pkg.version) + "/json" : "https://pypi.org/pypi/" + encodeURIComponent(name) + "/json", deps)) as {
      info?: { version?: string };
      urls?: { digests?: { sha256?: string }; packagetype?: string; filename?: string }[];
    };
    const version = pkg.version ?? meta.info?.version ?? "";
    if (!isExactVersion(version)) throw new Error("could not resolve an exact PyPI version");
    // Wheel-only: installing an sdist executes its build backend, which would
    // break the --ignore-scripts-equivalent guarantee the npm path gives.
    const file = (meta.urls ?? []).find((u) => u.packagetype === "bdist_wheel");
    if (!file) throw new Error("PyPI release has no wheel; sdist-only packages are not installable");
    const digest = file.digests?.sha256;
    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) throw new Error("PyPI release has no sha256 digest");
    if (pkg.digest && pkg.digest !== digest) throw new Error("PyPI digest mismatch for pinned digest");
    return { ...pkg, version, digest, filename: file.filename };
  }
  if (pkg.registry === "oci") {
    if (!pkg.digest || !/^sha256:[0-9a-f]{64}$/.test(pkg.digest)) throw new Error("OCI images must be pinned by @sha256 digest");
    return { ...pkg, version: pkg.version ?? pkg.digest, digest: pkg.digest };
  }
  throw new Error("unsupported package registry " + pkg.registry);
}

/* ───────────── in-VM install ───────────── */

export type InVmInstallSpec = {
  slug: string;
  /** Absolute path inside the VM: /workspace/.winkit/mcp/<slug> (workspace bind mount). */
  installDir: string;
  /** Provisional lock config; the daemon finalizes the exact bin/script after install. */
  config: { command: string; args: string[] };
  /** In-VM install argv the daemon executes (npm) or describes (pypi venv + hashed wheel). */
  install: { command: string; args: string[] };
  env: Record<string, string>;
};

/**
 * Builds the in-VM install spec for a pinned catalog package. The server runs
 * inside the workspace VM (the isolation boundary), installed under
 * /workspace/.winkit/mcp/<slug> so Claude Code can invoke it directly:
 * npm via `node <installDir>/node_modules/<identifier>/<bin>` (bin resolved
 * by the daemon from the installed package.json), PyPI via the venv console
 * script <installDir>/.venv/bin/<script> (confirmed from dist-info).
 * {{workspace}} args resolve to /workspace, which is already bind-mounted.
 */
export function buildInVmInstall(entryId: string, pkg: ResolvedPackage, env: Record<string, string>): InVmInstallSpec {
  const slug = mcpInstallSlug(entryId);
  const installDir = mcpInstallDir(entryId);
  const userArgs = pkg.args.map((a) => (a === "{{workspace}}" ? "/workspace" : a));
  if (pkg.registry === "npm") {
    return {
      slug,
      installDir,
      config: { command: "node", args: [installDir + "/node_modules/" + pkg.identifier, ...userArgs] },
      install: {
        command: "npm",
        args: ["install", "--prefix", installDir, "--ignore-scripts", "--no-audit", "--no-fund", pkg.identifier + "@" + pkg.version],
      },
      env,
    };
  }
  if (pkg.registry === "pypi") {
    return {
      slug,
      installDir,
      config: { command: installDir + "/.venv/bin/" + pypiScriptName(pkg.identifier), args: userArgs },
      install: {
        command: "python3",
        args: ["-m", "venv", installDir + "/.venv"],
      },
      env,
    };
  }
  throw new Error("registry " + pkg.registry + " has no in-VM install path");
}

/** Validates a locked stdio command: in-VM executables only, never docker, no npx -y. */
export function validateStdioCommand(command: string, args: string[]): string | null {
  if (command === "docker") return "docker commands cannot run inside the VM";
  if (VENV_SCRIPT_RE.test(command)) return null;
  if (!ALLOWED_COMMANDS.has(command)) return "command '" + command + "' is not allowed";
  if (command === "node") {
    const script = args[0] || "";
    if (!script.startsWith(MCP_INSTALL_ROOT + "/")) return "node MCP servers must run from " + MCP_INSTALL_ROOT;
  }
  if (command === "npx") {
    if (args.includes("-y") || args.includes("--yes")) return "npx -y is not allowed; use pinned npx --no-install";
    if (!args.includes("--no-install")) return "npx must run with --no-install";
    const spec = args.find((a) => !a.startsWith("-"));
    const at = spec ? spec.lastIndexOf("@") : -1;
    if (!spec || at <= 0 || !isExactVersion(spec.slice(at + 1))) return "npx package must be pinned to an exact version";
  }
  return null;
}


export function entryInstallable(entry: CatalogEntry): { ok: boolean; reason?: string } {
  if (entry.kind !== "mcp") return { ok: false, reason: "only MCP servers can be installed" };
  if (entry.trust === "blocked") return { ok: false, reason: "entry is blocked" };
  if (entry.deprecated) return { ok: false, reason: "entry is deprecated" };
  if (entry.transport === "stdio" && !entry.packages.some((p) => ["npm", "pypi"].includes(p.registry))) return { ok: false, reason: "no supported package" };
  if (entry.transport !== "stdio") {
    const remote = entry.remotes[0];
    if (!remote) return { ok: false, reason: "no remote endpoint" };
    const c = checkRemoteUrl(remote.url);
    if (!c.ok) return { ok: false, reason: c.reason };
  }
  return { ok: true };
}

/* ───────────── secret delivery, workspace mount and registry gates ───────────── */

/**
 * Host directory bind-mounted for {{workspace}} templates. Mirrors the daemon's legacy fallback:
 * the default workspace keeps ~/.winkit/workspace when it already exists.
 */
export function workspaceMountDir(id: string, home = process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit")): string {
  const root = path.join(home, "workspaces", id);
  if (id === "default" && !fs.existsSync(root) && fs.existsSync(path.join(home, "workspace"))) return path.join(home, "workspace");
  return root;
}

const envName = (key: string) => String(key).replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();

/**
 * Deep-replaces secret values with ${NAME} references. Plans and API responses are built from the
 * result, so a credential is never echoed back to the browser or baked into a lock entry.
 */
export function redactConfigSecrets<T>(value: T, secrets: Record<string, string> = {}): T {
  const pairs = Object.entries(secrets)
    .filter(([, v]) => typeof v === "string" && v.length >= 4)
    .sort((a, b) => b[1].length - a[1].length);
  const scrub = (s: string) => {
    let out = s;
    for (const [k, v] of pairs) out = out.split(v).join("${" + k + "}");
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const sensitiveKey = /token|key|secret|authorization|password|credential/i.test(k);
        const walked = walk(x);
        out[k] = sensitiveKey && typeof x === "string" && typeof walked === "string" && !walked.includes("${") && walked ? "${" + envName(k) + "}" : walked;
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

/** Registries with no in-VM install path: refuse. OCI needs a Docker runtime the VM does not have. */
export function unsupportedInstallRegistry(registry: string | undefined): string | null {
  if (registry === "oci") return "oci packages are not installable: the VM has no Docker runtime";
  if (registry !== "npm" && registry !== "pypi") return String(registry) + " packages are not installable yet";
  return null;
}
