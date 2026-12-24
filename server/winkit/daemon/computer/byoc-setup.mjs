// BYOC local-computer setup card (James 2026-12-23 19:40 CST).
//
// Model: the VPS persistent computer is admin/James only. Every other
// user runs their agent's computer on their own machine (BYOC), set up
// with one command. Admin gets BOTH computers (James 2026-12-23 21:37):
// the always-on VPS one and a local BYOC one like everyone else, as two
// selectable choices — picking one never disables the other. This module is pure: it turns (isAdmin, OS hint,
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

export const COMPUTER_CHOICE_IDS = ["vps-persistent", "local-byoc"];

// Where work can run right now, given the admin's preference. The VPS
// computer is always ready, so it is the honest fallback until the
// local computer is actually online — `selected` is the preference,
// `active` is reality, and the UI must never conflate them.
function resolveActive({ selected, localState }) {
  if (selected === "local-byoc" && localState === "online") return "local-byoc";
  return "vps-persistent";
}

function vpsChoice({ selected, active }) {
  return {
    id: "vps-persistent",
    kind: "vps-persistent",
    title: "VM on your VPS",
    label: "VM",
    headline: "Always on, even when this computer is off.",
    state: "ready",
    available: true,
    selected: selected === "vps-persistent",
    active: active === "vps-persistent",
    isolation: "container",
    honestLabel: "Hardened container on the VPS — not a VM (no nested KVM on this host).",
    recommendedFor: "Long or overnight runs, and work you want done while you're away from this computer.",
    steps: [
      "Nothing to install — it's already running on your VPS.",
      "Pick \"On your VPS\" and give your agent a task.",
      "Watch it work, take over, or walk away; it keeps going.",
    ],
    permissions: [
      "Admin only: no other user can see or use this computer.",
      "Takeover, kill switch, approvals, and the egress allowlist stay in your hands.",
    ],
    limits: [
      "It only has what's on the VPS — not this computer's files or apps.",
      "One persistent computer, shared by your runs; not a VM (no nested KVM on this host).",
    ],
    install: null,
    pairing: null,
    controls: ["takeover", "kill-switch", "approvals", "egress-allowlist"],
  };
}

function localChoice({ plan, state, stateDetail, selected, active }) {
  return {
    id: "local-byoc",
    kind: "local-byoc",
    title: "VM on this computer",
    label: "VM",
    headline: "Use this computer. Paste one command, done.",
    state,
    stateSource: "client-reported",
    stateDetail,
    available: true,
    selected: selected === "local-byoc",
    active: active === "local-byoc",
    isolation: "local",
    honestLabel: "Runs on your machine (local daemon, container/VM only if your hardware supports it). Nothing runs on our VPS for you.",
    recommendedFor: "Work that needs this computer's files, apps, or hardware — like every other Winkit user.",
    steps: plan.steps,
    permissions: plan.permissions,
    limits: plan.limits,
    install: plan,
    pairing: {
      url: PAIRING_URL,
      detail: "The installer opens winkit.live with a one-time pairing code (#pair=). Manual code entry is the fallback.",
    },
    controls: ["takeover", "kill-switch", "approvals", "egress-allowlist", "auto-start", "auto-update"],
  };
}

function localStateDetail(state) {
  return state === "not-installed"
    ? "We can't see your machine from here — if Winkit is already installed, open it and this card will pair."
    : state === "installing"
      ? "Installer running — pairing opens automatically when it finishes."
      : state === "offline"
        ? "Paired before, but your computer is offline. Start Winkit on your machine to reconnect."
        : "Your computer is online and paired.";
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
  selected = "vps-persistent",
} = {}) {
  const detected = os !== "unknown" ? os : detectOs({ userAgent, platform });
  const plan = installPlan(detected);
  const localState = localSetupState({ installing, paired, online });
  const stateDetail = localStateDetail(localState);

  if (isAdmin && adminOnly) {
    // Both computers, both selectable. An invalid preference falls back
    // to the ready VPS computer; it never breaks or empties the card.
    const picked = COMPUTER_CHOICE_IDS.includes(selected) ? selected : "vps-persistent";
    const active = resolveActive({ selected: picked, localState });
    return {
      kind: "vps-persistent",
      audience: "admin",
      title: "VM",
      label: "VM",
      headline: "Choose where your agent works: on your VPS (always on) or on this computer (one command).",
      state: "ready",
      isolation: "container",
      honestLabel: "Hardened container on the VPS — not a VM (no nested KVM on this host).",
      install: null,
      pairing: null,
      controls: ["takeover", "kill-switch", "approvals", "egress-allowlist"],
      bothAvailable: true,
      selected: picked,
      active,
      choiceNote: picked === "local-byoc" && active !== "local-byoc"
        ? "You picked this computer — paste the one command below to finish setup. Until it's online, work runs on your VPS computer, which stays ready either way."
        : "Both computers stay available — switch any time. Picking one never turns the other off.",
      choices: [
        vpsChoice({ selected: picked, active }),
        localChoice({ plan, state: localState, stateDetail, selected: picked, active }),
      ],
    };
  }

  // Everyone else: local only, exactly as before. A request for the VPS
  // computer is forced away — tenants are never offered it.
  const active = localState === "online" ? "local-byoc" : null;
  return {
    kind: "local-byoc",
    audience: "user",
    title: "VM",
    label: "VM",
    headline: "Your agent's VM runs on your machine. One click.",
    state: localState,
    stateSource: "client-reported",
    stateDetail,
    isolation: "local",
    honestLabel: "Runs on your machine (local daemon, container/VM only if your hardware supports it). Nothing runs on our VPS for you.",
    install: plan,
    pairing: {
      url: PAIRING_URL,
      detail: "The installer opens winkit.live with a one-time pairing code (#pair=). Manual code entry is the fallback.",
    },
    controls: ["takeover", "kill-switch", "approvals", "egress-allowlist", "auto-start", "auto-update"],
    bothAvailable: false,
    selected: "local-byoc",
    active,
    choiceNote: null,
    choices: [
      localChoice({ plan, state: localState, stateDetail, selected: "local-byoc", active }),
    ],
  };
}
