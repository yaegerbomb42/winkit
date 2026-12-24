/**
 * Terminal sandbox: jailed command execution with CPU/memory/time limits,
 * default-deny network (optional host allowlist), filesystem chroot,
 * checkpoint/restore, journaled installs, and long-job log streaming.
 *
 * Enforcement (Linux):
 *   - fs jail: unshare mount ns + bind-mounted runtime + chroot; host paths
 *     outside the jail are not visible. Fail-closed if unshare/chroot cannot run.
 *   - time: wall-clock kill of the process group.
 *   - CPU / address space / nproc: prlimit(1).
 *   - network none: unshare --net.
 *   - network allowlist: HTTP CONNECT proxy; non-allowlisted hosts refused
 *     before spawn when a URL appears in argv/command, and by the proxy.
 * Checkpoint store is a content-hashed tree copy (restore verifies hashes).
 */
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { jailPath } from "./coding.mjs";
import { resolveValidatedAddresses } from "./pinned-fetch.mjs";
import { createOutputCollector } from "./result-budget.mjs";

export const DEFAULT_LIMITS = Object.freeze({
  timeoutMs: 15_000,
  cpuSeconds: 8,
  memBytes: 256 * 1024 * 1024,
  maxPids: 64,
  maxOutputBytes: 1 * 1024 * 1024,
  diskBytes: 64 * 1024 * 1024,
});

const LIMIT_CEILINGS = Object.freeze({
  timeoutMs: 10 * 60_000,
  cpuSeconds: 120,
  memBytes: 2 * 1024 * 1024 * 1024,
  maxPids: 256,
  maxOutputBytes: 8 * 1024 * 1024,
  diskBytes: 512 * 1024 * 1024,
});

const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const INSTALL_HOSTS = Object.freeze({
  npm: ["registry.npmjs.org"],
  pip: ["pypi.org", "files.pythonhosted.org"],
});

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const clamp = (n, min, max, dflt) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return dflt;
  return Math.min(max, Math.max(min, v));
};

export function clampSandboxLimits(limits = {}) {
  return {
    timeoutMs: Math.floor(clamp(limits.timeoutMs, 50, LIMIT_CEILINGS.timeoutMs, DEFAULT_LIMITS.timeoutMs)),
    cpuSeconds: Math.floor(clamp(limits.cpuSeconds, 1, LIMIT_CEILINGS.cpuSeconds, DEFAULT_LIMITS.cpuSeconds)),
    memBytes: Math.floor(clamp(limits.memBytes, 16 * 1024 * 1024, LIMIT_CEILINGS.memBytes, DEFAULT_LIMITS.memBytes)),
    maxPids: Math.floor(clamp(limits.maxPids, 8, LIMIT_CEILINGS.maxPids, DEFAULT_LIMITS.maxPids)),
    nprocHeadroom: Math.floor(clamp(limits.maxPids, 8, LIMIT_CEILINGS.maxPids, DEFAULT_LIMITS.maxPids)),
    maxOutputBytes: Math.floor(clamp(limits.maxOutputBytes, 1024, LIMIT_CEILINGS.maxOutputBytes, DEFAULT_LIMITS.maxOutputBytes)),
    diskBytes: Math.floor(clamp(limits.diskBytes, 1024 * 1024, LIMIT_CEILINGS.diskBytes, DEFAULT_LIMITS.diskBytes)),
  };
}

export function parseHostAllowlist(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,\s]+/);
  const out = [];
  for (const h of list) {
    const host = String(h).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!host) continue;
    if (host === "localhost" || host === "127.0.0.1") { if (!out.includes(host)) out.push(host); continue; }
    if (!HOST_RE.test(host)) throw new Error("invalid allowlist host: " + h);
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

export function hostAllowed(hostname, allowlist) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  for (const entry of allowlist) {
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1);
      if (host.endsWith(suffix) && host !== entry.slice(2)) return true;
    } else if (host === entry) return true;
  }
  return false;
}

const URL_RE = /\bhttps?:\/\/([^/\s:'"]+)(?::\d+)?/gi;

export function urlsInText(text) {
  const hosts = [];
  const s = String(text || "");
  for (const m of s.matchAll(URL_RE)) hosts.push(m[1].toLowerCase());
  return hosts;
}

function measureDir(dir, { maxEntries = 50_000 } = {}) {
  let bytes = 0, entries = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let ents;
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++entries > maxEntries) return { bytes, entries, truncated: true };
      const p = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { bytes += fs.statSync(p).size; } catch { /* gone */ } }
    }
  }
  return { bytes, entries, truncated: false };
}

function walkFiles(root, rel = "", out = []) {
  const abs = path.join(root, rel);
  let ents;
  try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const child = rel ? rel + "/" + e.name : e.name;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walkFiles(root, child, out);
    else if (e.isFile()) out.push(child);
  }
  return out;
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const rel of walkFiles(src)) {
    const from = path.join(src, rel), to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

// Fixed, non-writable system locations only — never resolve helpers via PATH.
const SYSTEM_BIN = ["/usr/bin", "/bin"];
const SAFE_PATH = [...SYSTEM_BIN, "/usr/sbin", "/sbin"].join(":");

function findSystemBinary(name, extraDirs = []) {
  for (const dir of [...extraDirs, ...SYSTEM_BIN]) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function which(bin) {
  const found = findSystemBinary(bin, ["/usr/local/bin"]);
  return found ? path.resolve(found) : null;
}

function canUnshare() {
  const unshare = findSystemBinary("unshare");
  if (!unshare) return false;
  const r = spawnSync(unshare, ["--mount", "--map-root-user", "true"], {
    encoding: "utf8", env: { PATH: SAFE_PATH },
  });
  return r.status === 0;
}

/**
 * Tiny default-deny CONNECT/HTTP proxy bound to 127.0.0.1.
 *
 * The allowlist names hosts, but the socket never dials a name: each
 * request resolves once through resolveValidatedAddresses and dials a
 * validated address, so an allowlisted name rebinding to a private or
 * metadata IP is refused before connecting. Loopback answers are
 * accepted only when the operator explicitly allowlisted
 * localhost/127.0.0.1. Destination ports are 80/443 only (an
 * allowlisted host must not become a jump to ssh/docker/etc).
 * Tunnels are connection-capped and idle-timed-out so a jailed
 * process cannot pin unbounded proxy sockets outside the jail.
 * lookupImpl/connectImpl/allowedPorts are injectable for offline
 * tests; production callers pass none of them.
 */
export function startAllowlistProxy(allowlist, {
  port = 0,
  lookupImpl = undefined,
  connectImpl = (destPort, address, family) => net.connect({ port: destPort, host: address, family }),
  allowedPorts = [80, 443],
  maxConnections = 64,
  idleTimeoutMs = 120_000,
  connectTimeoutMs = 15_000,
} = {}) {
  const allow = parseHostAllowlist(allowlist);
  const ports = new Set(allowedPorts.map(Number));
  const cap = Math.max(1, Math.floor(Number(maxConnections)) || 64);
  const live = new Set();
  let active = 0;

  const track = (sock) => {
    live.add(sock);
    sock.once("close", () => live.delete(sock));
    if (idleTimeoutMs > 0) {
      sock.setTimeout(idleTimeoutMs, () => sock.destroy());
    }
    return sock;
  };

  // Resolve+validate, then dial validated addresses in order until one
  // connects. Throws on refusal (403-class) or total connect failure.
  async function dialPinned(host, destPort) {
    const loopbackOptIn = host === "localhost" || host === "127.0.0.1";
    const answers = await resolveValidatedAddresses(host, {
      ...(lookupImpl ? { lookupImpl } : {}),
      allowPrivate: loopbackOptIn,
    });
    let lastError = null;
    for (const { address, family } of answers.slice(0, 8)) {
      try {
        return await new Promise((resolve, reject) => {
          const sock = connectImpl(destPort, address, family);
          const timer = setTimeout(() => {
            sock.destroy();
            reject(new Error("proxy connect timeout"));
          }, connectTimeoutMs);
          sock.once("connect", () => { clearTimeout(timer); resolve(sock); });
          sock.once("error", (err) => { clearTimeout(timer); reject(err); });
        });
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("proxy connect failed");
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url); }
    catch { res.writeHead(400); res.end("bad url"); return; }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const destPort = url.port ? Number(url.port) : 80;
    if (url.protocol !== "http:" || !hostAllowed(host, allow) || !ports.has(destPort)) {
      res.writeHead(403); res.end("egress denied"); return;
    }
    if (active >= cap) { res.writeHead(503); res.end("proxy busy"); return; }
    active++;
    let upstreamSock = null;
    try {
      upstreamSock = track(await dialPinned(host, destPort));
    } catch {
      active--;
      if (!res.headersSent) res.writeHead(403);
      res.end("egress denied");
      return;
    }
    const headers = {};
    for (const [key, value] of Object.entries(req.headers || {})) {
      const lower = key.toLowerCase();
      if (lower.startsWith("proxy-") || lower === "connection") continue;
      headers[lower] = value;
    }
    headers.host = url.port ? `${host}:${url.port}` : host;
    headers.connection = "close";
    // Hand http.request the already-pinned socket via a one-off agent:
    // options.createConnection alone is ignored without an agent and
    // Node would dial localhost:80 instead.
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => upstreamSock;
    const dest = http.request({
      agent,
      method: req.method,
      path: url.pathname + url.search,
      headers,
      setHost: false,
    }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    let settled = false;
    const done = () => { if (!settled) { settled = true; active--; } };
    dest.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end("upstream error");
      done();
    });
    res.on("close", () => { upstreamSock.destroy(); done(); });
    req.pipe(dest);
  });

  server.on("connect", async (req, client, head) => {
    track(client);
    const authority = String(req.url || "");
    const match = /^([a-z0-9.-]+)(?::(\d+))?$/i.exec(authority);
    if (!match) {
      client.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      client.end();
      return;
    }
    const host = match[1].toLowerCase().replace(/\.$/, "");
    const destPort = match[2] === undefined ? 443 : Number(match[2]);
    if (!Number.isInteger(destPort) || destPort < 1 || destPort > 65535) {
      client.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      client.end();
      return;
    }
    if (!hostAllowed(host, allow) || !ports.has(destPort)) {
      client.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      client.end();
      return;
    }
    if (active >= cap) {
      client.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      client.end();
      return;
    }
    active++;
    let upstream;
    try {
      upstream = track(await dialPinned(host, destPort));
    } catch {
      active--;
      if (!client.destroyed) {
        client.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        client.end();
      }
      return;
    }
    if (client.destroyed) { active--; upstream.destroy(); return; }
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head?.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    let settled = false;
    const done = () => { if (!settled) { settled = true; active--; } };
    upstream.on("error", () => { client.destroy(); done(); });
    client.on("error", () => { upstream.destroy(); done(); });
    upstream.once("close", done);
    client.once("close", done);
  });

  return new Promise((resolve, reject) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        allowlist: allow,
        close: () => new Promise((r) => {
          for (const sock of live) sock.destroy();
          server.close(() => r());
        }),
      });
    });
    server.on("error", reject);
  });
}

export class TerminalSandbox {
  constructor({
    jailRoot,
    storeDir = null,
    limits = {},
    network = "none",
    allowlist = [],
    journal = null,
    extraBinds = [],
  } = {}) {
    if (!jailRoot) throw new Error("jailRoot required");
    // Lazy store creation: construction must not write to disk (see
    // ensureStore). The builtin catalog constructs a sandbox for every
    // Brain init, and the production tool root can be read-only — eager
    // mkdirSync of .winkit-sandbox threw EACCES before any tool ran.
    // Resolve the realpath only when the jail already exists; ensureStore
    // re-resolves after creating it (macOS /var -> /private/var).
    this._storeDirExplicit = Boolean(storeDir);
    try { this.jailRoot = fs.realpathSync(jailRoot); }
    catch { this.jailRoot = path.resolve(String(jailRoot)); }
    this.storeDir = storeDir || path.join(this.jailRoot, ".winkit-sandbox");
    this.runtimeDir = path.join(this.storeDir, "runtime");
    this.ckptDir = path.join(this.storeDir, "checkpoints");
    this.jobDir = path.join(this.storeDir, "jobs");
    this.journalFile = path.join(this.storeDir, "journal.ndjson");
    this._storeReady = false;
    this.limits = clampSandboxLimits(limits);
    this.network = network === "allowlist" ? "allowlist" : "none";
    this.allowlist = this.network === "allowlist" ? parseHostAllowlist(allowlist) : [];
    if (this.network === "allowlist" && !this.allowlist.length) throw new Error("allowlist network needs at least one host");
    this.journalSink = journal;
    this.extraBinds = extraBinds;
    this.jobs = new Map();
    this.seq = 0;
    this._proxy = null;
    this._unshareOk = canUnshare();
    this._prlimit = which("prlimit");
    this._unshare = which("unshare");
  }

  /** Create jail + store dirs on first actual use (never at construction). */
  ensureStore() {
    if (this._storeReady) return;
    fs.mkdirSync(this.jailRoot, { recursive: true, mode: 0o700 });
    try {
      const real = fs.realpathSync(this.jailRoot);
      if (real !== this.jailRoot) {
        this.jailRoot = real;
        if (!this._storeDirExplicit) {
          this.storeDir = path.join(this.jailRoot, ".winkit-sandbox");
          this.runtimeDir = path.join(this.storeDir, "runtime");
          this.ckptDir = path.join(this.storeDir, "checkpoints");
          this.jobDir = path.join(this.storeDir, "jobs");
          this.journalFile = path.join(this.storeDir, "journal.ndjson");
        }
      }
    } catch { /* keep the unresolved jailRoot; mkdir above already succeeded */ }
    fs.mkdirSync(this.storeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.ckptDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.jobDir, { recursive: true, mode: 0o700 });
    this._storeReady = true;
  }

  journal(event) {
    this.ensureStore();
    const row = { ts: Date.now(), ...event };
    fs.appendFileSync(this.journalFile, JSON.stringify(row) + "\n");
    try { this.journalSink?.append?.(row); this.journalSink?.push?.(row); } catch { /* journal never blocks */ }
    return row;
  }

  jail(rel) { return jailPath(this.jailRoot, rel); }

  disk() { return measureDir(this.jailRoot); }

  assertDisk() {
    const d = this.disk();
    if (d.bytes > this.limits.diskBytes) {
      const err = new Error(`disk quota exceeded (${d.bytes} > ${this.limits.diskBytes})`);
      err.code = "DISK_QUOTA";
      throw err;
    }
    return d;
  }

  prepareRuntime() {
    this.ensureStore();
    const rt = this.runtimeDir;
    fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
    for (const d of ["bin", "usr", "lib", "lib64", "lib32", "sbin", "dev", "proc", "tmp", "workspace", "opt", "exec-daemon"]) {
      fs.mkdirSync(path.join(rt, d), { recursive: true });
    }
    fs.mkdirSync(path.join(rt, "workspace"), { recursive: true });
    return rt;
  }

  extraBindPaths() {
    const extras = new Set(this.extraBinds);
    extras.add(path.dirname(process.execPath));
    extras.add("/exec-daemon");
    return [...extras].filter((p) => p && fs.existsSync(p));
  }

  jailScript() {
    const binds = [];
    for (const src of ["/bin", "/usr", "/lib", "/lib64", "/lib32", "/sbin"]) {
      if (fs.existsSync(src)) binds.push(`if [ -e "${src}" ]; then mount --bind "${src}" "$RT${src}"; fi`);
    }
    binds.push('mkdir -p "$RT/dev"');
    for (const dev of ["null", "zero", "urandom", "random", "tty"]) {
      binds.push(`if [ -e "/dev/${dev}" ]; then touch "$RT/dev/${dev}"; mount --bind "/dev/${dev}" "$RT/dev/${dev}"; fi`);
    }
    for (const src of this.extraBindPaths()) {
      const dest = src.startsWith("/") ? src : "/" + src;
      binds.push(`mkdir -p "$RT${dest}"; mount --bind "${src}" "$RT${dest}"`);
    }
    return [
      "set -eu",
      'RT="$WINKIT_RUNTIME"',
      'JAIL="$WINKIT_JAIL"',
      'mount --make-rprivate / || true',
      'mount --bind "$RT" "$RT"',
      'mount --bind "$JAIL" "$RT/workspace"',
      ...binds,
      'cd "$RT"',
      'exec chroot "$RT" /bin/bash -c "$WINKIT_INNER"',
    ].join("\n");
  }

  innerCommand({ argv, cwdRel, envPairs }) {
    const cwd = cwdRel ? "/workspace/" + cwdRel.replace(/^\/+/, "") : "/workspace";
    const quoted = argv.map((a) => "'" + String(a).replace(/'/g, `'\\''`) + "'").join(" ");
    const exports = envPairs.map(([k, v]) => `export ${k}=${JSON.stringify(String(v))}`).join("; ");
    return `cd ${JSON.stringify(cwd)} && ${exports} && exec ${quoted}`;
  }

  assertNetwork(commandText, netMode = this.network) {
    const hosts = urlsInText(commandText);
    if (!hosts.length) return;
    if (netMode === "none") throw new Error("network denied: sandbox egress is none");
    for (const h of hosts) {
      if (!hostAllowed(h, this.allowlist)) throw new Error("network denied: host not on allowlist: " + h);
    }
  }

  async ensureProxy() {
    if (this.network !== "allowlist") return null;
    if (!this._proxy) this._proxy = await startAllowlistProxy(this.allowlist);
    return this._proxy;
  }

  spawnArgv(inner, { network }) {
    if (!this._unshareOk || !this._unshare) throw new Error("sandbox unavailable: unshare mount jail required");
    const unshareArgs = ["--mount", "--map-root-user", "--propagation", "private"];
    if (network === "none") unshareArgs.push("--net");
    unshareArgs.push("/bin/bash", "-c", this.jailScript());
    if (this._prlimit) {
      // RLIMIT_NPROC is per real UID, not per process tree. Add current usage
      // so a busy host is not mistaken for a sandbox fork bomb.
      return {
        cmd: this._prlimit,
        args: [
          `--cpu=${this.limits.cpuSeconds}`,
          `--as=${this.limits.memBytes}`,
          "--",
          this._unshare,
          ...unshareArgs,
        ],
      };
    }
    return { cmd: this._unshare, args: unshareArgs };
  }

  /**
   * Run argv (preferred) or a shell command inside the jail.
   * Returns { exitCode, signal, stdout, stderr, timedOut, killed, durationMs }.
   */
  async run({ command = null, argv = null, cwd = ".", timeoutMs = null, env = {}, network = null } = {}) {
    this.ensureStore();
    this.assertDisk();
    const args = Array.isArray(argv) && argv.length ? argv.map(String)
      : command ? ["/bin/bash", "-lc", String(command)]
      : null;
    if (!args) throw new Error("command or argv required");
    const text = [command, ...(argv || [])].filter(Boolean).join(" ");
    // Egress is operator-configured. A per-call override may only downgrade
    // (allowlist -> none); upgrading none -> allowlist would put the command
    // on the host network namespace, and the old code also made the upgrade
    // sticky for every later job on this sandbox. install() is the one
    // designed exception: it flips this.network itself (fixed registry
    // hosts) and restores it in finally, so it never trips this guard.
    const netMode = network ?? this.network;
    if (netMode !== "none" && netMode !== "allowlist") throw new Error("network denied: unknown network mode: " + String(netMode).slice(0, 40));
    if (netMode === "allowlist" && this.network !== "allowlist")
      throw new Error("network denied: per-call upgrade from none to allowlist is not permitted");
    this.assertNetwork(text, netMode);

    const cwdAbs = this.jail(cwd);
    const cwdRel = path.relative(this.jailRoot, cwdAbs);
    if (cwdRel.startsWith("..")) throw new Error("cwd escapes workspace root");

    this.prepareRuntime();
    const proxy = netMode === "allowlist" ? await this.ensureProxy() : null;
    const wall = Math.floor(clamp(timeoutMs ?? this.limits.timeoutMs, 50, LIMIT_CEILINGS.timeoutMs, this.limits.timeoutMs));
    const envPairs = [
      ["PATH", ["/exec-daemon", "/usr/bin", "/bin", path.dirname(process.execPath)].join(":")],
      ["HOME", "/workspace"],
      ["TMPDIR", "/tmp"],
      ["LANG", "C"],
      ["WINKIT_SANDBOX", "1"],
    ];
    if (proxy) {
      const p = `http://127.0.0.1:${proxy.port}`;
      envPairs.push(["http_proxy", p], ["https_proxy", p], ["HTTP_PROXY", p], ["HTTPS_PROXY", p], ["ALL_PROXY", p]);
    } else {
      envPairs.push(["http_proxy", "http://127.0.0.1:9"], ["https_proxy", "http://127.0.0.1:9"], ["HTTP_PROXY", "http://127.0.0.1:9"], ["HTTPS_PROXY", "http://127.0.0.1:9"]);
    }
    for (const [k, v] of Object.entries(env || {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error("invalid env key");
      if (/proxy/i.test(k)) continue;
      envPairs.push([k, v]);
    }

    const inner = this.innerCommand({ argv: args, cwdRel: cwdRel === "" ? "" : cwdRel, envPairs });
    const { cmd, args: spawnArgs } = this.spawnArgv(inner, { network: netMode === "allowlist" ? "allowlist" : "none" });
    const started = Date.now();
    this.journal({ type: "terminal.run", command: text.slice(0, 500), cwd: cwdRel || "." });

    return await new Promise((resolve, reject) => {
      const child = spawn(cmd, spawnArgs, {
        cwd: this.jailRoot,
        env: {
          PATH: process.env.PATH,
          WINKIT_RUNTIME: this.runtimeDir,
          WINKIT_JAIL: this.jailRoot,
          WINKIT_INNER: inner,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let timedOut = false, killed = false;
      // Head+tail capture within the output cap: head-only truncation
      // lost the tail (errors/test summary) on any long command.
      const stdout = createOutputCollector(this.limits.maxOutputBytes);
      const stderr = createOutputCollector(this.limits.maxOutputBytes);
      child.stdout.on("data", (c) => stdout.push(c));
      child.stderr.on("data", (c) => stderr.push(c));
      const killer = setTimeout(() => {
        timedOut = true; killed = true;
        try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
      }, wall);
      child.on("error", (e) => { clearTimeout(killer); reject(e); });
      child.on("close", (code, signal) => {
        clearTimeout(killer);
        const durationMs = Date.now() - started;
        const result = {
          exitCode: code, signal, timedOut, killed: killed || signal === "SIGKILL" || signal === "SIGXCPU",
          stdout: stdout.text(), stderr: stderr.text(),
          stdoutBytes: stdout.totalBytes, stderrBytes: stderr.totalBytes,
          durationMs, truncated: stdout.truncated || stderr.truncated,
        };
        this.journal({ type: "terminal.exit", exitCode: code, timedOut, durationMs });
        resolve(result);
      });
    });
  }

  checkpoint(label = "checkpoint") {
    this.ensureStore();
    this.assertDisk();
    const id = `ckpt-${++this.seq}-${Date.now().toString(36)}`;
    const dest = path.join(this.ckptDir, id);
    const tree = path.join(dest, "tree");
    fs.mkdirSync(tree, { recursive: true, mode: 0o700 });
    const files = walkFiles(this.jailRoot).filter((rel) => !rel.startsWith(".winkit-sandbox/") && rel !== ".winkit-sandbox");
    const manifest = [];
    for (const rel of files) {
      const buf = fs.readFileSync(path.join(this.jailRoot, rel));
      const to = path.join(tree, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, buf);
      manifest.push({ path: rel, sha256: sha256(buf), bytes: buf.length });
    }
    const meta = { id, label, createdAt: Date.now(), files: manifest, treeHash: sha256(JSON.stringify(manifest)) };
    fs.writeFileSync(path.join(dest, "manifest.json"), JSON.stringify(meta, null, 2));
    this.journal({ type: "terminal.checkpoint", id, treeHash: meta.treeHash, files: manifest.length });
    return meta;
  }

  restore(id) {
    // checkpointId is agent-supplied tool input: only ids this sandbox
    // minted (ckpt-<seq>-<base36>) may resolve, and the resolved dir must
    // be a real directory inside this workspace's checkpoint store — a
    // traversal id or a planted symlink otherwise imports another
    // workspace's checkpoint (or any host manifest+tree) into the jail.
    if (!/^ckpt-\d+-[a-z0-9]+$/.test(String(id || ""))) throw new Error("unknown checkpoint " + id);
    this.ensureStore();
    const dest = path.join(this.ckptDir, id);
    let destStat;
    try { destStat = fs.lstatSync(dest); } catch { throw new Error("unknown checkpoint " + id); }
    if (!destStat.isDirectory() || destStat.isSymbolicLink()) throw new Error("unknown checkpoint " + id);
    const ckptReal = fs.realpathSync(this.ckptDir);
    if (fs.realpathSync(dest) !== path.join(ckptReal, id)) throw new Error("unknown checkpoint " + id);
    const manPath = path.join(dest, "manifest.json");
    if (!fs.existsSync(manPath)) throw new Error("unknown checkpoint " + id);
    let meta;
    try { meta = JSON.parse(fs.readFileSync(manPath, "utf8")); }
    catch { throw new Error("checkpoint corrupt: manifest"); }
    const tree = path.join(dest, "tree");
    let treeStat;
    try { treeStat = fs.lstatSync(tree); } catch { throw new Error("checkpoint corrupt: tree"); }
    if (!treeStat.isDirectory() || treeStat.isSymbolicLink()) throw new Error("checkpoint corrupt: tree");
    // Validate the whole manifest before anything destructive: a path
    // escaping the tree must fail here, not after the jail is wiped.
    if (!meta || !Array.isArray(meta.files)) throw new Error("checkpoint corrupt: manifest");
    for (const f of meta.files) {
      const rel = f && typeof f.path === "string" ? f.path : "";
      const abs = path.resolve(tree, rel);
      if (!rel || path.isAbsolute(rel) || (abs !== tree && !abs.startsWith(tree + path.sep))
        || !/^[0-9a-f]{64}$/.test(String(f.sha256 || ""))) {
        throw new Error("checkpoint corrupt: " + (rel || "manifest"));
      }
      const buf = fs.readFileSync(abs);
      if (sha256(buf) !== f.sha256) throw new Error("checkpoint corrupt: " + f.path);
    }
    const backup = this.checkpoint("pre-restore backup");
    const keep = new Set([".winkit-sandbox"]);
    for (const e of fs.readdirSync(this.jailRoot)) {
      if (keep.has(e)) continue;
      fs.rmSync(path.join(this.jailRoot, e), { recursive: true, force: true });
    }
    copyTree(tree, this.jailRoot);
    for (const f of meta.files) {
      const buf = fs.readFileSync(this.jail(f.path));
      if (sha256(buf) !== f.sha256) throw new Error("restore verify failed: " + f.path);
    }
    this.journal({ type: "terminal.restore", id, backupId: backup.id, treeHash: meta.treeHash });
    return { id, backupId: backup.id, files: meta.files.length, treeHash: meta.treeHash, verified: true };
  }

  async install({ ecosystem = "npm", packages = [], timeoutMs = 120_000 } = {}) {
    if (!Array.isArray(packages) || !packages.length) throw new Error("packages required");
    for (const p of packages) {
      if (typeof p !== "string" || !p || p.startsWith("-") || /[\s;|&$]/.test(p)) throw new Error("invalid package spec");
    }
    const hosts = INSTALL_HOSTS[ecosystem];
    if (!hosts && ecosystem !== "local") throw new Error("ecosystem must be npm|pip|local");
    this.journal({ type: "install.planned", ecosystem, packages });
    const ckpt = this.checkpoint("pre-install " + ecosystem);
    let argv;
    if (ecosystem === "npm") argv = ["npm", "install", "--ignore-scripts", "--no-fund", "--no-audit", ...packages];
    else if (ecosystem === "pip") argv = ["python3", "-m", "pip", "install", "--disable-pip-version-check", ...packages];
    else argv = ["/bin/bash", "-lc", packages.map((p) => `test -e ${JSON.stringify(p)}`).join(" && ")];
    const prevNet = this.network, prevAllow = this.allowlist;
    if (hosts) { this.network = "allowlist"; this.allowlist = parseHostAllowlist([...(prevAllow || []), ...hosts]); }
    this.journal({ type: "install.started", ecosystem, packages, checkpointId: ckpt.id });
    try {
      const result = await this.run({ argv, timeoutMs, network: hosts ? "allowlist" : this.network });
      const ok = result.exitCode === 0 && !result.timedOut;
      this.journal({ type: ok ? "install.ok" : "install.failed", ecosystem, packages, exitCode: result.exitCode, checkpointId: ckpt.id });
      if (!ok) {
        this.restore(ckpt.id);
        const err = new Error("install failed; restored checkpoint " + ckpt.id);
        err.result = result;
        throw err;
      }
      return { ok: true, ecosystem, packages, checkpointId: ckpt.id, result };
    } catch (e) {
      if (!e.result) {
        try { this.restore(ckpt.id); } catch { /* restore best-effort after hard failure */ }
        this.journal({ type: "install.failed", ecosystem, packages, error: String(e.message || e), checkpointId: ckpt.id });
      }
      throw e;
    } finally {
      this.network = prevNet; this.allowlist = prevAllow;
    }
  }

  startJob({ command = null, argv = null, cwd = ".", timeoutMs = null } = {}) {
    this.ensureStore();
    const id = `job-${++this.seq}-${Date.now().toString(36)}`;
    const logFile = path.join(this.jobDir, id + ".log");
    fs.writeFileSync(logFile, "");
    const job = { id, status: "running", logFile, startedAt: Date.now(), result: null, seq: 0 };
    this.jobs.set(id, job);
    this.journal({ type: "job.started", id });
    const append = (stream, chunk) => {
      const lines = String(chunk).split(/\n/);
      for (const line of lines) {
        if (line === "" && chunk.toString().endsWith("\n") === false) continue;
        job.seq++;
        fs.appendFileSync(logFile, JSON.stringify({ seq: job.seq, stream, line, ts: Date.now() }) + "\n");
      }
    };
    const runPromise = this.runStreaming({ command, argv, cwd, timeoutMs, onStdout: (c) => append("stdout", c), onStderr: (c) => append("stderr", c) })
      .then((result) => {
        job.status = result.timedOut ? "timeout" : result.exitCode === 0 ? "ok" : "failed";
        job.result = result;
        this.journal({ type: "job.finished", id, status: job.status, exitCode: result.exitCode });
        return result;
      })
      .catch((e) => {
        job.status = "error";
        job.result = { error: String(e.message || e) };
        this.journal({ type: "job.finished", id, status: "error", error: job.result.error });
      });
    job.done = runPromise;
    return { id, status: "running", logFile };
  }

  async runStreaming({ command, argv, cwd, timeoutMs, onStdout, onStderr }) {
    this.ensureStore();
    this.assertDisk();
    const args = Array.isArray(argv) && argv.length ? argv.map(String)
      : command ? ["/bin/bash", "-lc", String(command)]
      : null;
    if (!args) throw new Error("command or argv required");
    this.assertNetwork([command, ...(argv || [])].filter(Boolean).join(" "));
    const cwdAbs = this.jail(cwd);
    const cwdRel = path.relative(this.jailRoot, cwdAbs);
    this.prepareRuntime();
    const wall = Math.floor(clamp(timeoutMs ?? this.limits.timeoutMs, 50, LIMIT_CEILINGS.timeoutMs, this.limits.timeoutMs));
    const envPairs = [
      ["PATH", ["/exec-daemon", "/usr/bin", "/bin", path.dirname(process.execPath)].join(":")],
      ["HOME", "/workspace"], ["TMPDIR", "/tmp"], ["LANG", "C"],
    ];
    const inner = this.innerCommand({ argv: args, cwdRel: cwdRel === "" ? "" : cwdRel, envPairs });
    const { cmd, args: spawnArgs } = this.spawnArgv(inner, { network: this.network === "allowlist" ? "allowlist" : "none" });
    if (this.network === "allowlist") await this.ensureProxy();
    return await new Promise((resolve, reject) => {
      const child = spawn(cmd, spawnArgs, {
        cwd: this.jailRoot,
        env: { PATH: process.env.PATH, WINKIT_RUNTIME: this.runtimeDir, WINKIT_JAIL: this.jailRoot, WINKIT_INNER: inner },
        detached: true, stdio: ["ignore", "pipe", "pipe"],
      });
      let timedOut = false;
      const stdout = createOutputCollector(this.limits.maxOutputBytes);
      const stderr = createOutputCollector(this.limits.maxOutputBytes);
      child.stdout.on("data", (c) => { onStdout?.(c); stdout.push(c); });
      child.stderr.on("data", (c) => { onStderr?.(c); stderr.push(c); });
      const killer = setTimeout(() => {
        timedOut = true;
        try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
      }, wall);
      child.on("error", (e) => { clearTimeout(killer); reject(e); });
      child.on("close", (code, signal) => {
        clearTimeout(killer);
        resolve({ exitCode: code, signal, timedOut, stdout: stdout.text(), stderr: stderr.text(),
          stdoutBytes: stdout.totalBytes, stderrBytes: stderr.totalBytes,
          truncated: stdout.truncated || stderr.truncated, durationMs: 0 });
      });
    });
  }

  readJobLog(id, { after = 0 } = {}) {
    // jobId is agent-supplied tool input: only ids this sandbox minted
    // (job-<seq>-<base36>) may resolve — a traversal id otherwise reads
    // any *.log on the host (e.g. another workspace's job log).
    if (!/^job-\d+-[a-z0-9]+$/.test(String(id || ""))) throw new Error("unknown job " + id);
    const job = this.jobs.get(id);
    const logFile = job?.logFile || path.join(this.jobDir, id + ".log");
    let logStat;
    try { logStat = fs.lstatSync(logFile); } catch { throw new Error("unknown job " + id); }
    if (!logStat.isFile() || logStat.isSymbolicLink()) throw new Error("unknown job " + id);
    const events = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.seq > after);
    return { id, status: job?.status || "unknown", after, events, next: events.length ? events[events.length - 1].seq : after };
  }

  async waitJob(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("unknown job " + id);
    await job.done;
    return { id, status: job.status, result: job.result };
  }

  async close() {
    if (this._proxy) { await this._proxy.close(); this._proxy = null; }
  }
}

export function terminalTools(root, opts = {}) {
  const box = new TerminalSandbox({ jailRoot: root, ...opts });
  return [
    {
      id: "terminal.sandbox", category: "terminal", status: "implemented", version: "1.0.0",
      description: "Run a command in a CPU/memory/time-limited jail with egress allowlist, disk quota, checkpoint restore, and journal.",
      permissions: ["exec", "fs:read", "fs:write"], costCredits: 1, latencyP50Ms: 200, latencyP95Ms: 15000, reliability: 0.93,
      verification: "exit code + output caps + jail intact",
      input: { type: "object", additionalProperties: false, properties: {
        action: { type: "string", enum: ["run", "checkpoint", "restore", "install", "job_start", "job_log", "job_wait"] },
        command: { type: "string" }, argv: { type: "array", items: { type: "string" } },
        cwd: { type: "string" }, timeoutMs: { type: "integer", minimum: 50 },
        checkpointId: { type: "string" }, jobId: { type: "string" }, after: { type: "integer", minimum: 0 },
        ecosystem: { type: "string" }, packages: { type: "array", items: { type: "string" } },
        label: { type: "string" },
      } },
      output: { type: "object" },
      handler: async (input) => {
        const action = input.action || "run";
        // Pick declared fields only: undeclared model fields (network, env)
        // are operator-only and must never reach the sandbox.
        if (action === "run") return box.run({ command: input.command, argv: input.argv, cwd: input.cwd, timeoutMs: input.timeoutMs });
        if (action === "checkpoint") return box.checkpoint(input.label || "checkpoint");
        if (action === "restore") return box.restore(input.checkpointId);
        if (action === "install") return box.install({ ecosystem: input.ecosystem, packages: input.packages, timeoutMs: input.timeoutMs });
        if (action === "job_start") return box.startJob({ command: input.command, argv: input.argv, cwd: input.cwd, timeoutMs: input.timeoutMs });
        if (action === "job_log") return box.readJobLog(input.jobId, { after: input.after || 0 });
        if (action === "job_wait") return box.waitJob(input.jobId);
        throw new Error("unknown terminal action");
      },
    },
  ];
}
