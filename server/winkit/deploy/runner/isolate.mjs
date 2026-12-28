/**
 * Loaded before the daemon (node --import) on a host where it holds the Docker
 * socket. The container starts as root; the daemon drops to its normal user and
 * every child goes through as-agent.pl: `docker` keeps the socket, all else
 * loses it and can read only system folders and the folders it is given.
 */
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "as-agent.pl");
const PERL = "/usr/bin/perl";
const uid = Number(process.env.WINKIT_AGENT_UID);
if (!Number.isInteger(uid) || uid < 1) throw new Error("WINKIT_AGENT_UID must name the unprivileged user");
if (process.getuid() !== 0) throw new Error("isolate.mjs needs the container to start as root");
process.setgroups([uid]);
process.setegid(uid);
process.seteuid(uid);

const HOME = process.env.WINKIT_HOME || path.join(process.env.HOME || "/home/winkit", ".winkit");
/** Folders the daemon's own helpers (git, checks) work in. Files directly in HOME, such as the vault, are never listed. */
const SHARED = ["workspaces", "workspace", "run", "checkpoints", "loop", "claude-sessions", "browser-profiles"].map((d) => path.join(HOME, d));
const dockerBin = process.env.WINKIT_DOCKER_BIN || "docker";

function findProgram(cmd, { cwd, env } = {}) {
  const name = String(cmd);
  if (name.includes("/")) return fs.existsSync(path.resolve(String(cwd ?? process.cwd()), name));
  return String((env || process.env).PATH ?? "/usr/bin:/bin").split(":").some((d) => fs.existsSync(path.resolve(String(cwd ?? process.cwd()), d, name)));
}
/** Only the daemon's own docker keeps root, and it is found on the daemon's PATH, never a caller's. */
const DOCKER = dockerBin.includes("/") ? dockerBin
  : String(process.env.PATH || "").split(":").filter((d) => path.isAbsolute(d)).map((d) => path.join(d, dockerBin)).find((f) => fs.existsSync(f));
const isDocker = (cmd) => cmd === dockerBin || cmd === "docker";
function wrap(cmd, args, opts) {
  // Nothing may start unwrapped: the daemon's real uid is root, so such a child could be root.
  // A missing program still fails with ENOENT.
  const docker = isDocker(cmd);
  if (docker ? !DOCKER : !findProgram(cmd, opts)) return ["/nonexistent/winkit-missing-program", []];
  if (opts?.shell) throw new Error("shell children are not allowed here: pass the program and its arguments");
  const paths = opts?.winkitPaths ?? SHARED;
  if (paths.some((p) => p.includes(":"))) throw new Error("a sandbox path may not contain ':'");
  return [PERL, [HELPER, docker ? "docker" : "agent", String(uid), paths.join(":"), docker ? DOCKER : String(cmd), ...args.map(String)]];
}
const split = (rest) => {
  // spawn(cmd, undefined, options) is valid Node: the options must not be lost.
  if (rest.length > 1 && rest[0] == null) rest.shift();
  const args = Array.isArray(rest[0]) ? rest.shift() : [];
  const opts = rest[0] && typeof rest[0] === "object" ? rest.shift() : undefined;
  return { args, opts, tail: rest };
};
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  const real = cp[name];
  cp[name] = function (cmd, ...rest) {
    const { args, opts, tail } = split(rest);
    const [bin, argv] = wrap(cmd, args, opts);
    return real.call(this, bin, argv, ...(opts ? [opts] : [{}]), ...tail);
  };
  if (name === "execFile") {
    const run = real[promisify.custom];
    cp.execFile[promisify.custom] = (cmd, ...rest) => { const { args, opts } = split(rest); const [bin, argv] = wrap(cmd, args, opts); return run(bin, argv, opts ?? {}); };
  }
}
for (const name of ["exec", "execSync", "fork"]) cp[name] = () => { throw new Error(name + " is not available: it would bypass child isolation"); };
syncBuiltinESMExports();

// Prove it before serving anything. A child that still reaches Docker stops the start.
const probe = path.join(HOME, ".isolation-probe");
fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
fs.writeFileSync(probe, "x", { mode: 0o600 });
const script = `const fs=require("fs"),net=require("net");let f=true;try{fs.readFileSync(${JSON.stringify(probe)})}catch{f=false}
const done=(d)=>{process.stdout.write(JSON.stringify({docker:d,files:f,uid:process.getuid(),groups:process.getgroups()}));process.exit(0)};
const s=net.connect("/var/run/docker.sock");s.on("connect",()=>done(true));s.on("error",()=>done(false));`;
const seen = JSON.parse(cp.execFileSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 20_000 }));
fs.unlinkSync(probe);
if (seen.docker || seen.uid !== uid || seen.groups.some((g) => g !== uid)) throw new Error("agent processes are not isolated from Docker; refusing to start");
globalThis.__winkitAgentIsolation = { docker: "blocked", files: seen.files ? "shared" : "limited" };
console.log("agent isolation: Docker blocked, server files " + (seen.files ? "READABLE (this kernel has no Landlock)" : "blocked"));
