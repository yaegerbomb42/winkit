// Reaching the desktop container from the daemon.
//
// Published ports only exist on the Docker host's loopback. The production
// daemon runs in its own container, where 127.0.0.1 is itself, so the screen
// and the browser were unreachable there. Both sides already share the
// workspace mount at an identical path: the container listens on unix sockets
// in <workspace>/.winkit-computer/run and we dial those. Ports remain the
// fallback for hosts whose mounts do not carry unix sockets (Docker on macOS).
import http from "node:http";
import net from "node:net";
import path from "node:path";

export const runDir = (workspaceDir) => path.join(workspaceDir, ".winkit-computer", "run");
export const screenSocket = (workspaceDir) => path.join(runDir(workspaceDir), "screen.sock");
export const deskSocket = (workspaceDir) => path.join(runDir(workspaceDir), "desk.sock");

/** A socket file outlives a killed container; only an accepted connection proves it is live. */
export function socketAlive(socketPath, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const s = net.connect(socketPath);
    const done = (ok) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), timeoutMs);
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

export async function waitForScreenSocket(workspaceDir, { timeoutMs = 20_000, stepMs = 250 } = {}) {
  const file = screenSocket(workspaceDir);
  for (const end = Date.now() + timeoutMs; Date.now() < end;) {
    if (await socketAlive(file)) return file;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

/** http.request options for a session's noVNC, or null when it has no screen. */
export function screenTarget(live) {
  if (live?.screenSock) return { socketPath: live.screenSock };
  if (live?.hostPort) return { host: "127.0.0.1", port: live.hostPort };
  return null;
}

/** Raw connection to the same target (net.connect names a unix socket `path`, http `socketPath`). */
export const connectTarget = (target) => net.connect(target.socketPath ? { path: target.socketPath } : target);

export const hasScreen = (live) => !!screenTarget(live);

/** One bounded request over a target; resolves {status, headers, body}. */
export function requestTarget(target, { path: route, method = "GET", body = null, timeoutMs = 10_000, maxBytes = 16 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    const data = body === null ? null : JSON.stringify(body);
    const req = http.request({ ...target, path: route, method, headers: {
      host: "127.0.0.1", ...(data === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(data) }) } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => { size += c.length; if (size > maxBytes) req.destroy(new Error("response too large")); else chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    const t = setTimeout(() => req.destroy(Object.assign(new Error("timed out"), { code: "DESK_TIMEOUT" })), timeoutMs);
    req.on("close", () => clearTimeout(t));
    req.on("error", reject);
    req.end(data ?? undefined);
  });
}

const VERBS = Object.freeze({
  status: "GET", tools: "GET", look: "POST", act: "POST", configure: "POST", human: "POST",
});
export const isDeskVerb = (verb) => Object.hasOwn(VERBS, verb);

/**
 * Forward one call to the desktop controller. A lost connection during `act`
 * is UNCERTAIN: the input may have landed, so it is reported, never retried.
 */
export async function deskCall(live, verb, body = {}, { request = requestTarget } = {}) {
  if (!isDeskVerb(verb)) return { status: 404, body: { ok: false, error: { code: "NOT_FOUND", message: "unknown desktop call" } } };
  if (!live?.workspaceDir) return { status: 409, body: { ok: false, error: { code: "NO_COMPUTER", message: "start the computer first" } } };
  try {
    const r = await request({ socketPath: deskSocket(live.workspaceDir) },
      { path: "/" + verb, method: VERBS[verb], body: VERBS[verb] === "POST" ? body : null, timeoutMs: 130_000 });
    return { status: r.status, body: JSON.parse(r.body.toString("utf8")) };
  } catch (e) {
    const refused = ["ENOENT", "ECONNREFUSED"].includes(e.code);
    return { status: 503, body: { ok: false, error: refused || verb !== "act"
      ? { code: "DESK_UNAVAILABLE", message: "the desktop controller is not answering yet" }
      : { code: "UNCERTAIN", message: "connection lost; the action may have landed, look before repeating it" } } };
  }
}
