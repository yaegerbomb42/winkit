// BYOC local-computer setup card (James 2026-12-23 19:40 CST).
//
// Model: the VPS persistent computer is admin/James only. Every other
// user runs their agent's computer on their own machine (BYOC), set up
// with one command. This module is pure: it turns (isAdmin, OS hint,
// client-reported pairing state) into the exact card contract the
// dashboard renders. The server cannot see a user's machine, so local
// state is client-reported and labeled as such — never fabricated.
//
// Honest labels: admin computer = hardened container on the VPS (not a
// VM; no nested KVM). Local computer = daemon + optional container/VM
// runtime on the user's machine, whatever their hardware supports.

export const INSTALL_SH_URL =
  "https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh";
export const INSTALL_PS1_URL =
  "https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.ps1";
export const PAIRING_URL = "https://winkit.live/#pair=";

const OS_PLANS = {
  macos: {
    os: "macos",
    label: "macOS",
    command: `curl -fsSL ${INSTALL_SH_URL} | bash -s -- --helper`,
    shell: "Terminal",
    steps: [
      "Copy the one command and paste it in Terminal.",
      "The installer sets up Winkit, a local model if your hardware fits, and opens winkit.live already paired.",
      "Approve the macOS permission prompts you want (Screen Recording / Accessibility) — the agent cannot click for you until you do.",
    ],
    permissions: [
      "macOS will ask for Screen Recording and Accessibility (TCC) before computer control works; these prompts cannot be skipped or pre-approved by Winkit.",
      "No admin password needed for the default install under ~/.winkit.",
    ],
    limits: [
      "Unsigned installer today: one paste in Terminal, not a signed one-click app. Signing/notarization is future work.",
    ],
  },
  linux: {
    os: "linux",
    label: "Linux",
    command: `curl -fsSL ${INSTALL_SH_URL} | bash -s -- --helper`,
    shell: "terminal",
    steps: [
      "Copy the one command and paste it in your terminal.",
      "The installer sets up Winkit, a local model if your hardware fits, and opens winkit.live already paired.",
    ],
    permissions: [
      "No sudo needed for the default install under ~/.winkit; Docker/Podman is optional and only for the container computer.",
    ],
    limits: [
      "Unsigned installer today: one paste in a terminal, not a signed one-click app.",
    ],
  },
  windows: {
    os: "windows",
    label: "Windows",
    command: `powershell -ExecutionPolicy Bypass -Command "iwr ${INSTALL_PS1_URL} -OutFile $env:TEMP\\winkit-install.ps1; & $env:TEMP\\winkit-install.ps1 -Helper"`,
    shell: "PowerShell",
    steps: [
      "Copy the one command and paste it in PowerShell.",
      "The helper installs Ollama if missing, then prints the WSL2 command that finishes daemon + pairing setup.",
      "Run that command inside WSL2; it opens winkit.live already paired.",
    ],
    permissions: [
      "Windows runs the daemon inside WSL2; installing WSL2 may ask for admin approval and a restart — Winkit cannot bypass that.",
    ],
    limits: [
      "Two pastes on Windows today (PowerShell, then WSL2), not true one-click. A signed native installer is future work.",
    ],
  },
};

export function detectOs({ userAgent = "", platform = "" } = {}) {
  const s = `${platform} ${userAgent}`.toLowerCase();
  if (/mac|darwin|iphone|ipad/.test(s)) return "macos";
  if (/win/.test(s)) return "windows";
  if (/linux|x11|cros/.test(s)) return "linux";
  return "unknown";
}

export function installPlan(os) {
  if (OS_PLANS[os]) return { ...OS_PLANS[os] };
  return {
    os: "unknown",
    label: "Choose your system",
    command: null,
    shell: null,
    steps: ["Pick macOS, Linux, or Windows to get your one command."],
    permissions: [],
    limits: [],
    choices: Object.values(OS_PLANS).map((p) => ({ ...p })),
  };
}

// Client-reported local state -> card state. The dashboard probes the
// local daemon (loopback) and reports paired/online; the server only
// shapes it. Unknown/absent report = not-installed guidance, honestly
// labeled "we can't see your machine from here".
export function localSetupState({ installing = false, paired = false, online = false } = {}) {
  if (online) return "online";
  if (paired) return "offline";
  if (installing) return "installing";
  return "not-installed";
}

export function computerSetupCard({
  isAdmin = false,
  adminOnly = false,
  os = "unknown",
  userAgent = "",
  platform = "",
  installing = false,
  paired = false,
  online = false,
} = {}) {
  if (isAdmin && adminOnly) {
    return {
      kind: "vps-persistent",
      audience: "admin",
      title: "Your computer",
      headline: "Your agent's computer runs on your VPS, always on.",
      state: "ready",
      isolation: "container",
      honestLabel: "Hardened container on the VPS — not a VM (no nested KVM on this host).",
      install: null,
      pairing: null,
      controls: ["takeover", "kill-switch", "approvals", "egress-allowlist"],
    };
  }
  const detected = os !== "unknown" ? os : detectOs({ userAgent, platform });
  const plan = installPlan(detected);
  const state = localSetupState({ installing, paired, online });
  return {
    kind: "local-byoc",
    audience: "user",
    title: "Your computer",
    headline: "Your agent's computer runs on your machine. One click.",
    state,
    stateSource: "client-reported",
    stateDetail: state === "not-installed"
      ? "We can't see your machine from here — if Winkit is already installed, open it and this card will pair."
      : state === "installing"
        ? "Installer running — pairing opens automatically when it finishes."
        : state === "offline"
          ? "Paired before, but your computer is offline. Start Winkit on your machine to reconnect."
          : "Your computer is online and paired.",
    isolation: "local",
    honestLabel: "Runs on your machine (local daemon, container/VM only if your hardware supports it). Nothing runs on our VPS for you.",
    install: plan,
    pairing: {
      url: PAIRING_URL,
      detail: "The installer opens winkit.live with a one-time pairing code (#pair=). Manual code entry is the fallback.",
    },
    controls: ["takeover", "kill-switch", "approvals", "egress-allowlist", "auto-start", "auto-update"],
  };
}
