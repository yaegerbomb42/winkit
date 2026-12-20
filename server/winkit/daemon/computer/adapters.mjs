// Custom computer control adapters. Winkit owns loop/policy/verify;
// external drivers are optional, license-checked, never copied proprietary.
// OpenAI CUA/Operator: proprietary. Cua Driver MIT (Spaces FSL, cua-som
// AGPL excluded). Browser Use MIT library, cloud paid separate.
export const COMPUTER_ADAPTERS = Object.freeze([
  { id: "winkit-native", license: "MIT (Winkit)", kind: "computer+browser", capabilities: ["screenshot", "ax", "dom", "ground", "act", "verify", "takeover"] },
  { id: "cua-driver", license: "MIT", source: "https://github.com/trycua/cua", binary: "cua-driver", mcpArgs: ["mcp"], capabilities: ["screenshot", "ax", "act", "browser"], excluded: ["Cua Spaces FSL-1.1-MIT", "cua-som AGPL-3.0"] },
  { id: "browser-use", license: "MIT", source: "https://github.com/browser-use/browser-use", binary: "browser-use", capabilities: ["dom", "cdp", "browser"], note: "pin exact version; cloud paid separate" },
  { id: "openai-cua", license: "proprietary", source: "https://openai.com/index/computer-using-agent/", capabilities: ["paid-api-only"], note: "do not copy" },
]);

export function detectAdapters({ which = () => null } = {}) {
  return COMPUTER_ADAPTERS.map((a) => {
    const path = a.binary ? which(a.binary) : null;
    return { ...a, path, available: a.binary ? Boolean(path) : a.id === "winkit-native" };
  });
}

export function claudeMcpConfig(adapters = detectAdapters()) {
  const mcpServers = {};
  for (const a of adapters) {
    if (a.available && a.mcpArgs) {
      mcpServers[a.id] = { command: a.path || a.binary, args: a.mcpArgs };
    }
  }
  return { mcpServers };
}

export function groundingPriority(obs = {}) {
  if (obs.ax?.length) return { source: "ax", elements: obs.ax, confidence: 0.95 };
  if (obs.dom?.length) return { source: "dom", elements: obs.dom, confidence: 0.9 };
  if (obs.cdp?.length) return { source: "cdp", elements: obs.cdp, confidence: 0.85 };
  if (obs.screenshot) return { source: "screenshot-vision", elements: obs.vision || [], confidence: 0.6 };
  return { source: "none", elements: [], confidence: 0 };
}

export function normalizeAction(a = {}) {
  const type = String(a.type || "").toLowerCase();
  const allowed = ["click", "type", "key", "scroll", "drag", "wait", "screenshot"];
  if (!allowed.includes(type)) return { ok: false, reason: `unsupported action ${type}` };
  if (type === "click" && !(a.point || a.elementId)) {
    return { ok: false, reason: "click needs grounded point/elementId" };
  }
  return {
    ok: true,
    action: {
      type, point: a.point || null, elementId: a.elementId || null,
      text: a.text || null, key: a.key || null,
      verify: a.verify || { screenshotChanged: true },
    },
  };
}

export function powerOnboarding({ ollama = null, vmRuntime = null, hasKey = false, paired = false } = {}) {
  const steps = [
    ollama?.models?.length
      ? { id: "ollama", state: "ready", detail: `Local Ollama ${ollama.models[0]} ready, no key` }
      : { id: "ollama", state: "one-click", detail: "Install/start Ollama, auto-pull hardware model, 64K context" },
    vmRuntime
      ? { id: "vm", state: "ready", detail: `${vmRuntime} detected, start local VM` }
      : { id: "vm", state: "one-click", detail: "Install Podman/Colima/WSL2 runtime, start isolated workspace" },
    hasKey
      ? { id: "key", state: "ready", detail: "Key saved locally only" }
      : { id: "key", state: "optional", detail: "Paste free/paid key, stored browser/daemon vault 0600, never VPS" },
    paired
      ? { id: "pair", state: "ready", detail: "Daemon paired" }
      : { id: "pair", state: "one-click", detail: "Pair local daemon with winkit.live" },
  ];
  const next = steps.find((s) => s.state !== "ready" && s.state !== "optional") || null;
  return { ready: !next, steps, next };
}

export function takeoverState(owner = "agent") {
  return {
    owner,
    agentInput: owner === "agent",
    userInput: owner === "user",
    resumeRequiresReobserve: owner === "user",
  };
}
