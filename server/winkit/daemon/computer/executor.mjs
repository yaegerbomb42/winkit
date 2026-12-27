// Container executor for computer sessions: the only place docker is
// invoked for WINKIT_COMPUTER. Session manager owns state; this owns
// effects. Every docker call goes through injectable `run` so tests
// assert argv without a daemon. Ambiguous docker failures (timeout /
// unknown outcome) surface as code DOCKER_UNCERTAIN so the caller can
// park the session in `uncertain` instead of guessing.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { egressConfig, proxyEnv, tinyproxyConf, tinyproxyFilter, usesProxy } from "./egress.mjs";
import { COMPUTER_IMAGE } from "./container-spec.mjs";
import { quotaBytes, quotaStatus } from "./quota.mjs";
import { resolveUserWorkspace, userDir } from "./persistence.mjs";
import { waitForScreenSocket } from "./desk.mjs";

export function defaultRun(cmd, args, { timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout; err.stderr = stderr;
        if (err.killed || err.signal) err.code = "DOCKER_UNCERTAIN";
        reject(err);
      } else resolve({ stdout, stderr });
    });
  });
}

export class ComputerExecutor {
  constructor({ service, env = process.env, run = defaultRun, rootDir, fsImpl = fs,
    // Injected docker (tests) has no container to listen on a socket.
    findScreen = run === defaultRun ? waitForScreenSocket : async () => null } = {}) {
    if (!service) throw new Error("ComputerExecutor needs a computer service");
    this.service = service;
    this.env = env;
    this.run = run;
    this.fs = fsImpl;
    this.findScreen = findScreen;
    this.rootDir = rootDir || env.WINKIT_COMPUTER_ROOT || path.join(process.env.HOME || "/tmp", ".winkit", "computer");
    this.egress = egressConfig(env);
    this.quotaLimit = quotaBytes(env);
    this.live = new Map(); // sessionId -> {containerName, workspaceDir, envFile, hostPort}
  }

  // Persistent per-user workspace (shared with Claude Code cwd): sessions
  // and containers are ephemeral, files are not. State/journal live in a
  // sibling dir that is never mounted (persistence.mjs).
  workspaceDir(session) { return resolveUserWorkspace(this.rootDir, session.userId, this.fs); }
  sessionDir(session) { return path.join(userDir(this.rootDir, session.userId), "sessions", session.id); }

  async #docker(args, opts) { return this.run(this.env.WINKIT_DOCKER_BIN || "docker", args, opts); }

  /** Internal network + proxy sidecar; idempotent. The sidecar is replaced when its policy or image changed. */
  async ensureEgress() {
    if (!usesProxy(this.egress)) return { policy: this.egress.policy };
    const web = this.egress.policy === "web";
    const image = web ? COMPUTER_IMAGE : this.env.WINKIT_COMPUTER_PROXY_IMAGE || "tinyproxy/tinyproxy:latest";
    // The tag stays "latest" across releases, so only the image id tells an old sidecar from a new one.
    const build = web ? String((await this.#docker(["image", "inspect", "-f", "{{.Id}}", image]).catch(() => null))?.stdout ?? "").trim() : "";
    const version = crypto.createHash("sha256").update(JSON.stringify([this.egress.policy, this.egress.allowlist, this.egress.proxyPort, image, build])).digest("hex").slice(0, 16);
    const net = this.egress.network;
    try { await this.#docker(["network", "inspect", net]); }
    catch { await this.#docker(["network", "create", "--internal", net]); }
    const dir = path.join(this.rootDir, "egress");
    this.fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.fs.writeFileSync(path.join(dir, "filter"), tinyproxyFilter(this.egress.allowlist), { mode: 0o600 });
    this.fs.writeFileSync(path.join(dir, "tinyproxy.conf"), tinyproxyConf({ port: this.egress.proxyPort }), { mode: 0o600 });
    const proxyName = this.egress.proxyName;
    let proxyExists = false;
    try { await this.#docker(["inspect", proxyName]); proxyExists = true; } catch {}
    if (proxyExists) {
      let running = false;
      try {
        const { stdout } = await this.#docker(["inspect", "-f", "{{.State.Running}} {{index .Config.Labels \"winkit.computer.egress-version\"}}", proxyName]);
        running = String(stdout).trim() === "true " + version;
      } catch (e) {
        if (e.code === "DOCKER_UNCERTAIN") throw e;
      }
      // Stopped by an earlier crash, or serving an older policy: replace it.
      if (!running) {
        await this.#docker(["rm", "-f", proxyName]);
        proxyExists = false;
      }
    }
    if (!proxyExists) {
      await this.#docker([
        "run", "--detach", "--name", proxyName, "--restart", "unless-stopped",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
        "--network", net,
        "--no-healthcheck", "--label", "winkit.computer.egress-proxy=1", "--label", "winkit.computer.egress-version=" + version,
        ...(web
          ? ["--read-only", "--memory", "256m", "--pids-limit", "64", "--env", "PORT=" + this.egress.proxyPort, "--entrypoint", "node", image, "/opt/winkit/egress-proxy.cjs"]
          : ["--mount", `type=bind,src=${dir},dst=/etc/tinyproxy,readonly`, image]),
      ]);
      // Second leg: bridge for actual outbound. Sessions never join it.
      await this.#docker(["network", "connect", "bridge", proxyName]);
    }
    return { policy: this.egress.policy, network: net, proxy: this.egress.proxyName, allowlist: this.egress.allowlist };
  }

  quota(session) { return quotaStatus(this.workspaceDir(session), this.quotaLimit, { fsImpl: this.fs }); }

  async start(session, opts = {}) {
    const workspaceDir = this.workspaceDir(session);
    const dir = this.sessionDir(session);
    this.fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
    // Durable browser profile + downloads inside the workspace mount, so
    // they survive container recreation (container-spec BROWSER_PROFILE_DIR).
    this.fs.mkdirSync(path.join(workspaceDir, ".winkit-computer", "browser-profile"), { recursive: true, mode: 0o700 });
    this.fs.mkdirSync(path.join(workspaceDir, ".winkit-computer", "downloads"), { recursive: true, mode: 0o700 });
    this.fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const q = this.quota(session);
    if (q.over) throw Object.assign(new Error(`workspace over disk quota (${q.reason === "bytes" ? `${q.bytes} > ${q.limitBytes} bytes` : `measurement ${q.reason}: ${q.entries} entries, ${q.bytes} bytes seen of ${q.limitBytes} limit`})`), { code: "DISK_QUOTA" });
    await this.ensureEgress();
    const envFile = path.join(dir, "session.env");
    const password = crypto.randomBytes(6).toString("base64url").slice(0, 8); // DES: 8 chars effective
    const extra = Object.entries(proxyEnv(this.egress)).map(([k, v]) => `${k}=${v}`);
    this.fs.writeFileSync(envFile, [`VNC_PASSWORD=${password}`, ...extra, ""].join("\n"), { mode: 0o600 });
    const spec = this.service.specFor(session, {
      workspaceDir, envFile,
      persistent: session.persistent === true,
      egress: this.egress.policy,
      egressNetwork: this.egress.network,
      ...opts,
    });
    const { stdout } = await this.#docker(spec.argv, { timeoutMs: 120_000 });
    let hostPort = null;
    let cdpHostPort = null;
    try {
      const portOut = await this.#docker(["port", spec.containerName, "6080/tcp"]);
      hostPort = Number(String(portOut.stdout).trim().split(":").pop()) || null;
    } catch {}
    try {
      const cdpOut = await this.#docker(["port", spec.containerName, "9222/tcp"]);
      cdpHostPort = Number(String(cdpOut.stdout).trim().split(":").pop()) || null;
    } catch {}
    // Colima/Docker: publishing a port from a container whose only network
    // is --internal yields Ports:{"6080/tcp":null} — session runs, screen
    // ticket then 401s. Fallback: a fixed-target screen proxy sidecar whose
    // primary network is bridge (publish works, loopback only) with a second
    // leg on the internal egress network; it forwards ONLY to this session's
    // noVNC. The session itself stays internal-only (no egress widening).
    let screenProxy = null;
    const screenSock = await this.findScreen(workspaceDir);
    if (!screenSock && !hostPort && usesProxy(this.egress)) {
      screenProxy = `winkit-screen-${session.id}`;
      const proxyCode = "import socket,threading,sys\n"
        + "tgt=(sys.argv[1],6080)\n"
        + "srv=socket.socket();srv.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);srv.bind(('0.0.0.0',6080));srv.listen(16)\n"
        + "cdp=socket.socket();cdp.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);cdp.bind(('0.0.0.0',9222));cdp.listen(16)\n"
        + "def accept_cdp():\n"
        + " while True:\n"
        + "  c,_=cdp.accept()\n"
        + "  try: u=socket.create_connection((sys.argv[1],9222),timeout=5)\n"
        + "  except OSError: c.close(); continue\n"
        + "  threading.Thread(target=pipe,args=(c,u),daemon=True).start()\n"
        + "  threading.Thread(target=pipe,args=(u,c),daemon=True).start()\n"
        + "def pipe(a,b):\n"
        + " try:\n"
        + "  while True:\n"
        + "   d=a.recv(65536)\n"
        + "   if not d: break\n"
        + "   b.sendall(d)\n"
        + " except OSError: pass\n"
        + " finally:\n"
        + "  [s.close() for s in (a,b)]\n"
        + "threading.Thread(target=accept_cdp,daemon=True).start()\n"
        + "while True:\n"
        + " c,_=srv.accept()\n"
        + " try: u=socket.create_connection(tgt,timeout=5)\n"
        + " except OSError: c.close(); continue\n"
        + " threading.Thread(target=pipe,args=(c,u),daemon=True).start()\n"
        + " threading.Thread(target=pipe,args=(u,c),daemon=True).start()\n";
      try {
        await this.#docker(["rm", "-f", screenProxy]).catch(() => {});
        await this.#docker([
          "run", "--detach", "--name", screenProxy, "--restart", "no",
          "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
          "--read-only", "--user", "10001:10001", "--pids-limit", "64",
          "--memory", "128m", "--cpus", "0.25",
          "--network", "bridge", "--publish", "127.0.0.1::6080", "--publish", "127.0.0.1::9222",
          "--no-healthcheck", "--label", "winkit.computer.screen-proxy=1",
          "--entrypoint", "python3", spec.image, "-c", proxyCode, spec.containerName,
        ], { timeoutMs: 60_000 });
        await this.#docker(["network", "connect", this.egress.network, screenProxy]);
        const portOut = await this.#docker(["port", screenProxy, "6080/tcp"]);
        hostPort = Number(String(portOut.stdout).trim().split(":").pop()) || null;
        try {
          const cdpOut = await this.#docker(["port", screenProxy, "9222/tcp"]);
          cdpHostPort = Number(String(cdpOut.stdout).trim().split(":").pop()) || null;
        } catch {}
      } catch { hostPort = null; }
      if (!hostPort) {
        await this.#docker(["rm", "-f", screenProxy]).catch(() => {});
        await this.#docker(["rm", "-f", spec.containerName]).catch(() => {});
        throw Object.assign(new Error("screen port unpublished on internal network and screen-proxy fallback failed; session not started (blank-screen prevention)"), { code: "SCREEN_PORT_UNPUBLISHED" });
      }
    }
    const live = { containerName: spec.containerName, workspaceDir, envFile, hostPort, cdpHostPort, screenSock, screenProxy, containerId: String(stdout).trim(), vncPassword: password };
    this.live.set(session.id, live);
    // vncPassword stays in the live map (server-side viewer injection only);
    // it must never ride a session/state response to the client.
    const { vncPassword: _secret, screenSock: _sock, ...publicLive } = live;
    return { ...publicLive, warnings: spec.warnings, egress: this.egress.policy, quota: q };
  }

  async #act(session, verb, args) {
    const live = this.live.get(session.id);
    const name = live?.containerName || `winkit-computer-${session.id}`;
    return this.#actName(name, verb, args);
  }

  async #actName(name, verb, args) {
    try { await this.#docker([verb, ...args, name]); }
    catch (e) {
      if (e.code === "DOCKER_UNCERTAIN") throw e;
      if (!/no such|not found|not running|already/i.test(String(e.stderr || e.message))) throw e;
    }
    return { ok: true, containerName: name };
  }

  pause(session) { return this.#act(session, "pause", []); }
  resume(session) { return this.#act(session, "unpause", []); }

  async stop(session, { remove = true } = {}) {
    const proxy = this.live.get(session.id)?.screenProxy;
    if (proxy) await this.#docker(["rm", "-f", proxy]).catch((e) => { if (e.code === "DOCKER_UNCERTAIN") throw e; });
    const r = await this.#act(session, "stop", ["-t", "10"]);
    if (remove) await this.#act(session, "rm", ["-f"]).catch((e) => { if (e.code === "DOCKER_UNCERTAIN") throw e; });
    this.live.delete(session.id);
    return r; // workspace kept on disk (quota-governed), never auto-deleted
  }

  /** Stop+remove a container by name (orphan reconcile after restart). */
  async stopName(name) {
    const r = await this.#actName(name, "stop", ["-t", "10"]);
    await this.#actName(name, "rm", ["-f"]).catch((e) => { if (e.code === "DOCKER_UNCERTAIN") throw e; });
    for (const [id, live] of this.live) if (live.containerName === name) this.live.delete(id);
    return r;
  }

  // Container evidence: only docker's own "no such object/container"
  // proves absence. Every other inspect failure (daemon down/restarting,
  // socket permission, missing binary, timeout) is UNKNOWN evidence —
  // lifecycle treats "absent" as definitive truth (frees the slot,
  // journals phase absent, skips orphan reconcile), so misclassifying a
  // daemon error as absent orphans a live container and lets the next
  // ensure start a second writer on the same workspace.
  async inspectName(name) {
    try {
      const { stdout } = await this.#docker(["inspect", "-f", "{{.State.Status}}", name]);
      return { exists: true, status: String(stdout).trim(), containerName: name };
    } catch (e) {
      if (/no such (object|container)/i.test(String(e.stderr || e.message || ""))) {
        return { exists: false, status: "absent", containerName: name };
      }
      return { exists: null, status: "uncertain", containerName: name, error: String(e.stderr || e.message || e).trim() };
    }
  }

  async inspect(session) {
    const name = this.live.get(session.id)?.containerName || `winkit-computer-${session.id}`;
    const seen = await this.inspectName(name);
    return seen.exists
      ? { ...seen, hostPort: this.live.get(session.id)?.hostPort ?? null }
      : seen;
  }
}
