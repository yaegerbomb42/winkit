// Computer-use driver registry: every option James named, toggleable,
// honest state per option. No fake "ready": a driver is selectable only
// when Winkit can actually dispatch through it here. External apps that
// run on the user's own machine (BYOC) are platform-only on the VPS and
// become selectable only when detected on a paired local daemon.
// One active driver per workspace; selection journaled by caller.
// Driver failure mid-action = UNCERTAIN, never auto-retry (see
// flashcua-ril.mjs dispatch + adapters.mjs takeover rules).
import { whichOnPath } from "./adapters.mjs";

export const CUA_DRIVERS = Object.freeze([
  { id: "winkit-desk", name: "Winkit desk", license: "Winkit (own code)",
    os: ["linux"], where: "computer",
    note: "Accessibility, browser and vision control behind two tools. Works with any model. Default." },
  { id: "mini-skydive", name: "Mini-Skydive AX", license: "Winkit (own code)",
    os: ["linux", "darwin", "win32"], where: "server",
    note: "Browser only: AX snapshot/diff grounding over CDP." },
  { id: "flashcua", name: "FlashCUA RIL", license: "Apache-2.0",
    os: ["linux", "darwin"], where: "unwired", source: "https://github.com/Pranjal2041/FlashCUA",
    note: "Screenshot + RIL actions. Winkit has the parser only; no desktop is connected to it yet." },
  { id: "freefall", name: "Freefall", license: "MIT",
    os: ["darwin"], where: "byoc", binary: "freefall",
    note: "macOS 14+ voice-first, Accessibility background control. Runs on your Mac, not the VPS." },
  { id: "opensky", name: "Opensky", license: "MIT",
    os: ["darwin", "win32"], where: "byoc", binary: "opensky",
    note: "Signed installers, ChatGPT plan or local Ollama+Whisper. Runs on your computer." },
  { id: "agent-s", name: "Agent S", license: "Apache-2.0",
    os: ["linux", "darwin", "win32"], where: "sidecar", binary: "agent-s",
    note: "Sandboxed private desktop sidecar; selectable when installed on this host." },
  { id: "deskdive", name: "DeskDive", license: "Apache-2.0 / MIT",
    os: ["linux", "darwin", "win32"], where: "sidecar", binary: "deskdive",
    note: "Lightweight Rust CLI sidecar; selectable when installed on this host." },
  { id: "autocua", name: "AutoCua", license: "MIT",
    os: ["linux", "darwin", "win32"], where: "sidecar", binary: "autocua",
    note: "Long-running background tasks; selectable when installed on this host." },
  { id: "claude-cu", name: "Claude Computer Use", license: "Proprietary API",
    os: ["linux", "darwin", "win32"], where: "api",
    note: "Only with your Anthropic key + a model supporting computer toolset. Paid, never default." },
]);

/**
 * Availability in a concrete environment.
 * env: { platform, which, hasAnthropicKey, byocPlatform }
 * state: ready | needs-install | needs-key | platform-only
 */
export function cuaAvailability(env = {}) {
  const platform = env.platform || process.platform;
  const which = env.which || whichOnPath;
  return CUA_DRIVERS.map((d) => {
    let state, reason;
    if (d.where === "computer") {
      state = d.os.includes(platform) ? "ready" : "platform-only";
      reason = state === "ready" ? "built into the Winkit computer" : `not on ${platform}`;
    } else if (d.where === "unwired") {
      state = "needs-install"; reason = "not connected to a desktop yet";
    } else if (d.id === "mini-skydive") {
      state = d.os.includes(platform) ? "ready" : "platform-only";
      reason = state === "ready" ? "wired in Winkit" : `not on ${platform}`;
    } else if (d.where === "byoc") {
      if (env.byocPlatform && d.os.includes(env.byocPlatform) && which(d.binary)) {
        state = "ready"; reason = `detected on your ${env.byocPlatform} computer`;
      } else if (env.byocPlatform && d.os.includes(env.byocPlatform)) {
        state = "needs-install"; reason = `install ${d.name} on your computer, then re-check`;
      } else {
        state = "platform-only";
        reason = `runs on your own ${d.os.join("/")} computer (BYOC), not this server`;
      }
    } else if (d.where === "sidecar") {
      if (!d.os.includes(platform)) { state = "platform-only"; reason = `not on ${platform}`; }
      else if (which(d.binary)) { state = "ready"; reason = `${d.binary} detected on this host`; }
      else { state = "needs-install"; reason = `${d.binary} not installed on this host`; }
    } else if (d.id === "claude-cu") {
      state = env.hasAnthropicKey ? "ready" : "needs-key";
      reason = env.hasAnthropicKey ? "your Anthropic key is configured" : "add an Anthropic key first";
    }
    return { ...d, state, reason, selectable: state === "ready" };
  });
}

export const DEFAULT_CUA = "winkit-desk";

/** Validate a toggle. Refuses unselectable drivers with the honest reason. */
export function selectCua(id, env = {}) {
  const all = cuaAvailability(env);
  const want = all.find((d) => d.id === id);
  if (!want) return { ok: false, error: `unknown computer-use driver ${id}`, drivers: all };
  if (!want.selectable) return { ok: false, error: `${want.name}: ${want.reason}`, drivers: all };
  return { ok: true, selected: want.id, drivers: all };
}

/** Per-workspace selection store (process-lifetime; selection is a
 *  preference, re-derivable, never a safety state). */
export function createCuaStore() {
  const byWorkspace = new Map();
  return {
    get: (wsId) => byWorkspace.get(wsId) || DEFAULT_CUA,
    set: (wsId, id) => { byWorkspace.set(wsId, id); return id; },
  };
}
