// Pure builder for the GUI-computer container spec (WINKIT_COMPUTER).
// Builds a `docker run` argv + metadata; executes nothing, so tests assert
// the hardening directly. The VNC (DES) password is NEVER an argv element
// (argv is world-readable in `ps`): it reaches the container only through a
// daemon-written --env-file (mode 0600), and passing one here throws.
import path from "node:path";

export const COMPUTER_IMAGE = "winkit/computer:latest";
export const LIMIT_CEILINGS = Object.freeze({ cpus: 2, memGiB: 8, pids: 512 });
export const EGRESS_POLICIES = Object.freeze(["none", "allowlist", "web", "open"]);
// Browser profile lives inside the one durable workspace mount, so cookies/
// logins/history survive container recreation and daemon restarts. The
// image's chromium wrapper reads WINKIT_BROWSER_PROFILE (--user-data-dir);
// entrypoint creates the dirs. Counted by the workspace disk quota.
export const BROWSER_PROFILE_DIR = "/home/winkit/workspace/.winkit-computer/browser-profile";
export const COMPUTER_HOME_DIR = "/home/winkit/workspace/.winkit-computer";

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

export function clampLimits(limits = {}) {
  const num = (v, dflt, max) => Math.min(max, Math.max(0.25, Number(v) || dflt));
  return {
    cpus: num(limits.cpus, 1, LIMIT_CEILINGS.cpus),
    memGiB: num(limits.memGiB, 4, LIMIT_CEILINGS.memGiB),
    pids: Math.min(LIMIT_CEILINGS.pids, Math.max(32, Math.floor(Number(limits.pids) || 512))),
  };
}

/**
 * @param {object} opts
 * @param {string} opts.sessionId
 * @param {string} opts.userId
 * @param {string} opts.workspaceDir  absolute host dir, the ONLY rw mount
 * @param {string} opts.envFile       absolute path; carries VNC_PASSWORD
 * @param {string} [opts.image]
 * @param {{cpus,memGiB,pids}} [opts.limits]  clamped to LIMIT_CEILINGS
 * @param {"none"|"allowlist"|"web"|"open"} [opts.egress]  default "allowlist"
 * @param {string} [opts.egressNetwork]  pre-created filtered network (allowlist)
 * @param {string} [opts.runtime]  "gvisor" adds --runtime=runsc
 * @param {string} [opts.resolution]
 */
export function buildContainerSpec(opts = {}) {
  if ("vncPassword" in opts || "password" in opts) {
    throw new Error("VNC password must travel via envFile, never through the spec/argv");
  }
  const { sessionId, userId, workspaceDir, envFile } = opts;
  if (!ID_RE.test(sessionId || "")) throw new Error("invalid sessionId");
  if (!ID_RE.test(userId || "")) throw new Error("invalid userId");
  if (!path.isAbsolute(workspaceDir || "")) throw new Error("workspaceDir must be absolute");
  if (!path.isAbsolute(envFile || "")) throw new Error("envFile must be absolute");
  const egress = opts.egress || "allowlist";
  if (!EGRESS_POLICIES.includes(egress)) throw new Error(`egress must be one of ${EGRESS_POLICIES.join("/")}`);
  const limits = clampLimits(opts.limits);
  const image = opts.image || COMPUTER_IMAGE;
  const warnings = [];

  // Egress: "none" is enforced by docker itself. "allowlist" only attaches
  // to an operator-created filtered network — the label records intent, the
  // filtering itself is the network's job and is NOT claimed here.
  let network = "none";
  if (egress === "allowlist" || egress === "web") {
    network = opts.egressNetwork || "winkit-egress";
    warnings.push(`egress=${egress} assumes network "${network}" is pre-created with filtering; the spec alone does not enforce an allowlist`);
  } else if (egress === "open") {
    network = "bridge";
    warnings.push("egress=open gives the session unrestricted outbound network (abuse risk)");
  }

  const labels = {
    "winkit.computer": "1",
    "winkit.computer.session": sessionId,
    "winkit.computer.user": userId,
    "winkit.computer.egress": egress,
    ...(opts.persistent ? { "winkit.computer.persistent": "1" } : {}),
  };
  const argv = [
    "run", "--detach",
    "--name", `winkit-computer-${sessionId}`,
    "--hostname", "winkit-computer",
    ...(opts.runtime === "gvisor" ? ["--runtime=runsc"] : []),
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true",
    "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=512m",
    "--tmpfs", "/run:rw,noexec,nosuid,size=64m",
    "--tmpfs", "/home/winkit/.cache:rw,noexec,nosuid,uid=10001,gid=10001,size=1g",
    "--tmpfs", "/home/winkit/.vnc:rw,noexec,nosuid,uid=10001,gid=10001,size=16m",
    "--tmpfs", "/home/winkit/.config:rw,noexec,nosuid,uid=10001,gid=10001,size=64m",
    "--tmpfs", "/home/winkit/.local:rw,noexec,nosuid,uid=10001,gid=10001,size=64m",
    "--user", "10001:10001",
    "--cpus", String(limits.cpus),
    "--memory", `${limits.memGiB}g`,
    "--memory-swap", `${limits.memGiB}g`, // no swap escape from the mem cap
    "--pids-limit", String(limits.pids),
    "--network", network,
    // Only noVNC + Chromium CDP are published, loopback-only; raw VNC
    // (5900) stays inside the container (x11vnc -localhost) behind the
    // daemon's auth proxy. CDP is unauthenticated by design, so loopback
    // publish is the boundary: only daemon-local processes (the agent's
    // browser-local MCP) can reach it, never the network.
    "--publish", "127.0.0.1::6080",
    "--publish", "127.0.0.1::9222",
    "--env-file", envFile,
    "--env", "DISPLAY=:99",
    "--env", `WINKIT_BROWSER_PROFILE=${BROWSER_PROFILE_DIR}`,
    "--env", `WINKIT_COMPUTER_HOME=${COMPUTER_HOME_DIR}`,
    "--env", `WINKIT_RESOLUTION=${opts.resolution || "1280x800x24"}`,
    "--mount", `type=bind,src=${workspaceDir},dst=/home/winkit/workspace`,
    "--restart", "no",
    "--stop-timeout", "10",
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    image,
  ];
  return {
    argv,
    image,
    containerName: `winkit-computer-${sessionId}`,
    labels,
    limits,
    egress,
    network,
    envFile,
    mounts: [{ src: workspaceDir, dst: "/home/winkit/workspace", readOnly: false }],
    ports: [
      { hostIp: "127.0.0.1", hostPort: null, containerPort: 6080, service: "novnc" },
      { hostIp: "127.0.0.1", hostPort: null, containerPort: 9222, service: "cdp" },
    ],
    warnings,
  };
}
