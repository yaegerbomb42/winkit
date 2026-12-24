// Daemon-owned desktop transport (Astra Worker 04).
//
// The VM controller (winkit_daemon.py) listens on /run/winkit/vm.sock inside
// the container; /run/winkit is the per-workspace runDir bind mount, so the
// host daemon reaches the same socket at <runDir>/vm.sock. That filesystem
// path — inside a 0700 workspace dir — is the validated attachment transport:
// no network endpoint, no Docker authority handed to the agent, and the
// socket only exists while the workspace VM is actually running.
//
// SceneV1 is assembled host-side from the controller's AX/OCR evidence with
// the same scene.cjs the in-VM shim uses. DOM/CDP evidence is passed through
// when the controller supplies it (browser-mcp CDP); when it does not, scenes
// honestly report dom:"unavailable" instead of faking an empty DOM.
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sceneLib = require("../../vm/scene.cjs");

let seq = 0;

/** One NDJSON request/response round-trip to the VM controller socket. */
export function vmSocketCall(socketPath, method, params = {}, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const sock = net.createConnection(socketPath);
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); reject(Object.assign(new Error("VM daemon timed out"), { code: "TRANSPORT_LOST" })); }, timeoutMs);
    sock.on("connect", () => sock.write(JSON.stringify({ id, method, params }) + "\n"));
    sock.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        const msg = JSON.parse(buf.slice(0, i));
        if (msg.error) reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
        else resolve(msg.result || {});
      } catch (e) { reject(e); }
    });
    sock.on("error", (e) => { clearTimeout(timer); reject(Object.assign(new Error("VM control daemon unavailable: " + e.message), { code: "TRANSPORT_LOST" })); });
  });
}

export function vmSocketPath(w) {
  return path.join(w.runDir, "vm.sock");
}

/**
 * Broker transport for one workspace. previousScene is kept per transport so
 * scene diffs (changes) work across broker observations.
 */
export function createVmTransport(w, { call = vmSocketCall } = {}) {
  const socketPath = vmSocketPath(w);
  let previousScene = null;
  return {
    socketPath,
    async health() {
      try {
        const r = await call(socketPath, "ping", {}, { timeoutMs: 3000 });
        return !!(r && r.ok);
      } catch { return false; }
    },
    async observe(args = {}) {
      const result = await call(socketPath, "observe", { scene: true, include_image: false, ...args });
      const sources = result.scene_sources || {};
      delete result.scene_sources;
      if (sources.blocked) {
        previousScene = null;
        return { ...result, scene: null, scene_blocked: sources.blocked };
      }
      const display = { width: result.width, height: result.height };
      const scene = sceneLib.buildScene({
        display,
        foreground: sources.foreground || null,
        sources: {
          ax: (sources.ax && sources.ax.elements) || [],
          // DOM outranks CDP in grounding order; CDP-only evidence still
          // grounds, tagged so the loop knows its confidence ceiling.
          dom: [
            ...((sources.dom && sources.dom.elements) || []),
            ...((sources.cdp && sources.cdp.elements) || []).map((e) => ({ ...e, source: "cdp" })),
          ],
          ocr: (sources.ocr && sources.ocr.elements) || [],
        },
        sourceStatus: {
          ax: sources.ax && sources.ax.status,
          dom: (sources.dom && sources.dom.status)
            || (sources.cdp && sources.cdp.elements?.length ? "cdp" : "unavailable"),
          ocr: sources.ocr && sources.ocr.status,
        },
        frame: { dhash: result.dhash },
        desktopEpoch: result.desktopEpoch,
        previous: previousScene,
      });
      previousScene = scene;
      return { ...result, scene, scene_text: sceneLib.renderSceneText(scene) };
    },
    async act(actions, args = {}) {
      return call(socketPath, "act", { actions, ...args });
    },
  };
}
