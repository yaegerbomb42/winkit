// Shared harness for the yaeger-api HTTP integration tests.
//
// server.mjs has no exports and listens at import time, so each test file
// spawns it as a child process on a free port, with:
//   - PORT picked from an ephemeral port (net server listen 0, then closed)
//   - LITELLM_URL=http://127.0.0.1:9 (closed port: connection refused fast,
//     so /api/health reports litellm:false and LLM routes fail fast with a
//     JSON error instead of hanging on a real upstream)
//   - every provider key env var emptied (GROQ_/MISTRAL_/NVIDIA_API_KEY*,
//     LITELLM_MASTER_KEY, ARIA_SESSION_TOKEN) so pool inventory is
//     deterministic (0 keys) regardless of the host/CI environment
//
// Persistence is intentionally not relied on: server.mjs saves to
// /data/state.json and /data does not exist (nor is it writable) on a dev
// machine or CI, so saveState() errors are swallowed by the server and each
// spawn starts from the in-code defaults. Tests must only assert behaviour
// of a single fresh process.
//
// Usage (one server per test file):
//   import { before, after } from "node:test";
//   import { startServer } from "./helpers/server.mjs";
//   let srv;
//   before(async () => { srv = await startServer(); });
//   after(async () => { await srv.stop(); });
//   const r = await srv.req("/api/health");            // {status, headers, text, json}
//   const r2 = await srv.req("/api/notes", { method: "POST", body: { content: "hi" } });
//
// Every helper request carries a 5s timeout (AbortSignal / socket timeout)
// so a hung route fails the test instead of stalling the suite.

import { spawn } from "node:child_process";
import { createServer } from "node:net";
import http from "node:http";
import { fileURLToPath } from "node:url";

const SERVER_DIR = fileURLToPath(new URL("../../", import.meta.url));
const SERVER_ENTRY = fileURLToPath(new URL("../../server.mjs", import.meta.url));
export const REQUEST_TIMEOUT_MS = 5000;
export const START_TIMEOUT_MS = 10000;

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function childEnv(port, overrides = {}) {
  const env = { ...process.env };
  // Empty every provider-key shaped var present on the host, plus the
  // canonical names from .env.example even when unset locally.
  for (const key of Object.keys(env)) {
    if (/^(GROQ|MISTRAL|NVIDIA)_API_KEY(_\d+)?$/.test(key)) env[key] = "";
  }
  for (const prefix of ["GROQ_API_KEY", "MISTRAL_API_KEY", "NVIDIA_API_KEY"]) {
    env[prefix] = "";
    for (let i = 1; i <= 20; i++) env[`${prefix}_${i}`] = "";
  }
  env.PORT = String(port);
  env.LITELLM_URL = "http://127.0.0.1:9";
  env.LITELLM_MASTER_KEY = "";
  env.ARIA_SESSION_TOKEN = "";
  // Optional per-suite overrides (e.g. YAEGER_ADMIN_TOKEN, REST_AUTH_MODE).
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v === undefined) delete env[k];
    else env[k] = String(v);
  }
  return env;
}

function waitForListening(child, getLog) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(
        `server did not log "listening" within ${START_TIMEOUT_MS}ms.\n--- child output ---\n${getLog()}`,
      ));
    }, START_TIMEOUT_MS);
    const onData = () => {
      if (getLog().includes("listening")) {
        cleanup();
        resolve();
      }
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(
        `server exited before listening (code=${code} signal=${signal}).\n--- child output ---\n${getLog()}`,
      ));
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    function cleanup() {
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
    }
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
    // The child may already have logged before we attached listeners.
    onData();
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try { child.kill("SIGTERM"); } catch { /* already gone */ }
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
  ]);
  if (!graceful) {
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
    await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
}

/**
 * Raw HTTP request (node:http) that allows arbitrary headers such as Origin
 * and rejects on socket/timeout errors. Used for CORS checks and for the
 * oversized-body case where the server destroys the request socket.
 */
export function rawRequest(base, path, { method = "GET", headers = {}, body = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch { /* plain text / empty */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error(`request to ${path} timed out after ${timeoutMs}ms`), { code: "ETIMEDOUT" }));
    });
    req.once("error", reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

/**
 * Spawn server.mjs once and return helpers bound to its base URL.
 * Retries a couple of times with a fresh port in case the probed port was
 * taken between the probe closing and the child binding.
 */
export async function startServer({ env: envOverrides = {} } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: SERVER_DIR,
      env: childEnv(port, envOverrides),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const append = (chunk) => {
      log += chunk.toString();
      if (log.length > 16384) log = log.slice(-16384);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    try {
      await waitForListening(child, () => log);
    } catch (err) {
      lastError = err;
      await stopChild(child);
      continue;
    }

    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await stopChild(child);
    };

    /**
     * fetch-based helper: JSON-parses the body when possible.
     * opts: { method, body (object -> JSON), rawBody (string), headers, timeoutMs }
     * Returns { status, ok, headers (Headers), text, json }.
     */
    const req = async (path, opts = {}) => {
      const { method = "GET", body, rawBody, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS } = opts;
      const finalHeaders = { ...headers };
      let payload;
      if (rawBody !== undefined) {
        payload = rawBody;
      } else if (body !== undefined) {
        payload = JSON.stringify(body);
        if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === "content-type")) {
          finalHeaders["Content-Type"] = "application/json";
        }
      }
      const res = await fetch(base + path, {
        method,
        headers: finalHeaders,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* plain text / empty (204, /ping) */ }
      return { status: res.status, ok: res.ok, headers: res.headers, text, json };
    };

    const raw = (path, opts = {}) => rawRequest(base, path, opts);

    return {
      port,
      base,
      url: base,
      child,
      req,
      raw,
      stop,
      logs: () => log,
    };
  }
  throw lastError ?? new Error("could not start server");
}
