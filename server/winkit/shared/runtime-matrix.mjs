/**
 * One-click local runtime matrix (pure, dependency-free).
 *
 * Answers one question for every OS and tool combination:
 * "How does this machine run a local Winkit VM/computer + Ollama, and if it
 * cannot, what exact error and recovery step does the user get?"
 *
 * The actual execution lives in scripts/lib/helper.mjs (Ollama + daemon),
 * scripts/lib/runtime.mjs (status/snapshot/resume) and the daemon's /vm routes
 * (container lifecycle, caps, persistence). Everything here is pure so tests
 * can mock Windows/macOS/Linux and every tool combination.
 */

export const RUNTIME_OS = Object.freeze({ darwin: "macos", linux: "linux", win32: "windows" });

/** Normalize a Node platform string into the public OS name. */
export function detectOsHost({ platform = process.platform, arch = process.arch, release = "" } = {}) {
  const supported = Object.prototype.hasOwnProperty.call(RUNTIME_OS, platform);
  return {
    os: supported ? RUNTIME_OS[platform] : "unsupported",
    platform,
    arch: String(arch || "unknown"),
    release: String(release || ""),
    supported,
    label: supported ? `${RUNTIME_OS[platform]} ${arch}` : `${platform} ${arch}`,
  };
}

/**
 * Ordered runtime candidates for one probe.
 * probe: {
 *   platform, arch,
 *   hasWsl, hasDocker, dockerUp, hasPodman, hasColima, hasOrbStack,
 *   hasDockerDesktop, hasAgentCli, vm (default true)
 * }
 * Container candidates are real VM/computer hosts; "native" is honest runner
 * mode (no VM) that needs the Claude Code CLI on PATH.
 */
export function runtimeMatrix(probe = {}) {
  const platform = probe.platform || process.platform;
  const os = detectOsHost({ platform, arch: probe.arch || process.arch }).os;
  const vm = probe.vm !== false;
  const candidates = [];
  const errors = [];
  const warnings = [];
  const add = (c) => candidates.push(c);

  if (os === "macos") {
    const dockerDrivers = [];
    if (probe.hasDockerDesktop) dockerDrivers.push("Docker Desktop");
    if (probe.hasColima) dockerDrivers.push("Colima");
    if (probe.hasOrbStack) dockerDrivers.push("OrbStack");
    add({
      id: "docker",
      kind: "container",
      runtime: "docker",
      label: "Docker",
      available: !!probe.hasDocker,
      ready: !!probe.hasDocker && probe.dockerUp !== false,
      detail: probe.hasDocker
        ? `Docker CLI found${dockerDrivers.length ? ` (${dockerDrivers.join(", ")})` : ""}`
        : "Docker not found",
      recovery: probe.hasDocker ? (probe.dockerUp === false ? "Start Docker Desktop or run: colima start" : null)
        : "Install Docker Desktop, Colima or OrbStack, then re-run the helper.",
    });
    add({
      id: "podman",
      kind: "container",
      runtime: "podman",
      label: "Podman",
      available: !!probe.hasPodman,
      ready: !!probe.hasPodman && probe.podmanUp !== false,
      detail: probe.hasPodman ? "Podman CLI found" : "Podman not found",
      recovery: probe.hasPodman
        ? (probe.podmanUp === false ? "Run: podman machine init && podman machine start" : null)
        : "Install Podman (podman machine) as an alternative to Docker, then re-run.",
    });
    add({
      id: "native",
      kind: "native",
      runtime: "native",
      label: "Native runner (no VM)",
      available: true,
      ready: true,
      detail: probe.hasAgentCli ? "Claude Code CLI found; runs tasks without a VM" : "No VM runtime; runner mode needs the Claude Code CLI on PATH",
      recovery: probe.hasAgentCli ? null : "Install Claude Code, set WINKIT_CLAUDE_BIN, or install Docker for the VM.",
    });
  } else if (os === "linux") {
    add({
      id: "docker",
      kind: "container",
      runtime: "docker",
      label: "Docker",
      available: !!probe.hasDocker,
      ready: !!probe.hasDocker && probe.dockerUp !== false,
      detail: probe.hasDocker ? "Docker CLI found" : "Docker not found",
      recovery: probe.hasDocker
        ? (probe.dockerUp === false ? "Start the Docker daemon (sudo systemctl start docker) and re-run." : null)
        : "Install Docker Engine (or Podman), then re-run the helper.",
    });
    add({
      id: "podman",
      kind: "container",
      runtime: "podman",
      label: "Podman",
      available: !!probe.hasPodman,
      ready: !!probe.hasPodman && probe.podmanUp !== false,
      detail: probe.hasPodman ? "Podman CLI found" : "Podman not found",
      recovery: probe.hasPodman ? (probe.podmanUp === false ? "Start Podman (systemctl start podman) and re-run." : null) : "Install Podman as an alternative to Docker, then re-run.",
    });
    add({
      id: "native",
      kind: "native",
      runtime: "native",
      label: "Native runner (no VM)",
      available: true,
      ready: true,
      detail: probe.hasAgentCli ? "Claude Code CLI found; runs tasks without a VM" : "No VM runtime; runner mode needs the Claude Code CLI on PATH",
      recovery: probe.hasAgentCli ? null : "Install Claude Code, set WINKIT_CLAUDE_BIN, or install Docker for the VM.",
    });
  } else if (os === "windows") {
    if (!probe.hasWsl) {
      errors.push({
        code: "WSL2_MISSING",
        message: "Windows needs WSL2 for the Winkit daemon (it runs on macOS/Linux).",
        recovery: "Run in an elevated terminal: wsl --install -d Ubuntu, reboot if asked, then re-run the helper.",
      });
    }
    add({
      id: "wsl2",
      kind: "wsl2",
      runtime: "docker",
      label: "WSL2 + Docker",
      available: !!probe.hasWsl && !!probe.hasDocker,
      ready: !!probe.hasWsl && !!probe.hasDocker && probe.dockerUp !== false,
      detail: !probe.hasWsl ? "WSL2 not found" : probe.hasDocker ? "WSL2 found with Docker Desktop integration" : "WSL2 found; Docker not found",
      recovery: !probe.hasWsl
        ? "Run: wsl --install -d Ubuntu"
        : !probe.hasDocker
          ? "Install Docker Desktop and enable Settings > Resources > WSL Integration, or install Docker inside WSL2."
          : (probe.dockerUp === false ? "Start Docker Desktop, then re-run inside WSL2." : null),
    });
    add({
      id: "native-win",
      kind: "native",
      runtime: "native",
      label: "Windows Ollama + WSL2 handoff (no VM)",
      available: !!probe.hasWsl,
      ready: !!probe.hasWsl,
      detail: probe.hasAgentCli ? "Native Ollama + model here; Winkit daemon/tasks in WSL2" : "Native Ollama + model here; Winkit daemon runs in WSL2 after handoff",
      recovery: probe.hasWsl ? null : "Run: wsl --install -d Ubuntu",
    });
  } else {
    errors.push({
      code: "UNSUPPORTED_OS",
      message: `Unsupported platform ${platform}; Winkit supports macOS, Linux and Windows (WSL2).`,
      recovery: "Use macOS, Linux or Windows with WSL2, or run the helper inside a supported OS.",
    });
  }

  // Container runtimes are preferred when a VM was requested; the native
  // runner is a fallback only if the caller accepts no VM or no container
  // runtime exists. Pick the first ready container, then the first
  // available container (startable), then native.
  const containers = candidates.filter((c) => c.kind !== "native");
  const native = candidates.find((c) => c.kind === "native") || null;
  const firstReady = containers.find((c) => c.available && c.ready);
  const firstAvailable = containers.find((c) => c.available);
  let selected = firstReady || firstAvailable || null;
  if (!selected && native && (native.available || !vm)) selected = native;

  if (!vm && native) {
    selected = native;
    warnings.push("VM disabled (--no-vm): running in native runner mode; tasks need the Claude Code CLI on PATH.");
  }
  if (vm && selected && selected.kind === "native") {
    warnings.push("No container runtime found: the VM is skipped and the helper records the size for first open once Docker/Podman is installed.");
  }
  if (vm && !selected) {
    const missing = containers.map((c) => c.id);
    errors.push({
      code: "NO_VM_RUNTIME",
      message: `No VM runtime is available on ${os} (checked: ${missing.join(", ") || "none"}).`,
      recovery: os === "windows"
        ? "Install WSL2 (wsl --install -d Ubuntu) and Docker Desktop, or re-run with --no-vm for native handoff."
        : "Install Docker Desktop / Colima / OrbStack (macOS) or Docker/Podman (Linux), or re-run with --no-vm for runner mode.",
    });
  }

  return {
    os,
    platform,
    vmRequested: vm,
    selected,
    candidates,
    errors,
    warnings,
    ok: errors.length === 0,
  };
}

/**
 * Clamp requested VM resources to what the host can honestly give.
 * Uses the same ceilings as the daemon's compute clamp: never more than the
 * host cores, never more than 70% of host RAM on macOS/Linux, minimums kept.
 */
export function clampRuntimeCaps({ requested = {}, host = {} } = {}) {
  const platform = host.platform || process.platform;
  const hostCores = Math.max(1, Math.floor(Number(host.cores) || 1));
  const hostMemGb = Number(host.memGb) || 0;
  const hostDiskGb = Number(host.diskFreeGb) || 0;
  const reserveGb = platform === "darwin" ? Math.max(2, Math.min(4, hostMemGb * 0.25)) : Math.max(1, Math.min(2, hostMemGb * 0.15));
  const memBudgetGb = hostMemGb > 0 ? Math.max(1, Math.floor((hostMemGb - reserveGb) * 0.7)) : 0;
  const diskBudgetGb = hostDiskGb > 0 ? Math.max(5, Math.floor(hostDiskGb * 0.6)) : 0;
  const notes = [];
  const pick = (name, value, dflt, max, min) => {
    const wanted = Number(value);
    if (!Number.isFinite(wanted) || wanted <= 0) return dflt;
    if (max > 0 && wanted > max) {
      notes.push(`${name} requested ${wanted} clamped to ${max} (host safe ceiling)`);
      return max;
    }
    return Math.max(min, wanted);
  };
  const caps = {
    cpus: pick("cpus", requested.cpus, Math.min(4, hostCores), hostCores, 1),
    memGb: pick("memGb", requested.memGb, Math.min(4, memBudgetGb || 4), memBudgetGb || 4, 1),
    diskGb: pick("diskGb", requested.diskGb, Math.min(20, diskBudgetGb || 20), diskBudgetGb || 20, 5),
    host: { platform, cores: hostCores, memGb: hostMemGb, diskFreeGb: hostDiskGb },
    notes,
  };
  return caps;
}

/**
 * Egress allowlist policy read from the environment. The same host list the
 * computer-session executor enforces with tinyproxy; for the workspace VM it
 * is recorded and surfaced in /runtime/status (honest: the workspace container
 * has normal Docker bridge egress; only computer sessions are proxy-filtered).
 */
export const DEFAULT_EGRESS_ALLOWLIST = Object.freeze([
  "github.com", "api.github.com", "raw.githubusercontent.com",
  "registry.npmjs.org", "pypi.org", "files.pythonhosted.org",
  "deb.debian.org", "security.debian.org",
  "openrouter.ai", "generativelanguage.googleapis.com",
  "api.groq.com", "api.cerebras.ai", "api.z.ai",
]);

const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export function parseEgressAllowlist(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[,\s]+/);
  const out = [];
  for (const h of list) {
    const host = String(h).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!host) continue;
    if (!HOST_RE.test(host)) throw new Error(`invalid egress allowlist host: ${h}`);
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

export function runtimeEgress(env = process.env) {
  const policy = String(env.WINKIT_RUNTIME_EGRESS || env.WINKIT_COMPUTER_EGRESS || "allowlist").trim().toLowerCase();
  if (!["none", "allowlist", "web", "open"].includes(policy)) throw new Error("WINKIT_RUNTIME_EGRESS must be none|allowlist|web|open");
  const raw = env.WINKIT_RUNTIME_EGRESS_ALLOWLIST ?? env.WINKIT_COMPUTER_EGRESS_ALLOWLIST;
  const allowlist = policy === "allowlist"
    ? parseEgressAllowlist(raw !== undefined && String(raw).trim() !== "" ? raw : DEFAULT_EGRESS_ALLOWLIST.join(","))
    : [];
  return {
    policy,
    allowlist,
    enforcedFor: policy === "allowlist" ? "computer-session containers (tinyproxy filter)" : policy === "web" ? "computer-session containers (public web only)" : "none",
    workspaceVm: policy === "allowlist"
      ? "recorded in /runtime/status; workspace VM keeps Docker bridge egress"
      : policy === "none" ? "workspace VM network set to none only when started with WINKIT_RUNTIME_EGRESS=none" : "open",
  };
}

export const RUNTIME_SNAPSHOT_FORMAT = "winkit-runtime-snapshot";
export const RUNTIME_SNAPSHOT_VERSION = 1;

/** Normalize a runtime snapshot manifest (stored at <prefix>/runtime/snapshot.json). */
export function buildRuntimeSnapshot({ workspaceId = "default", model = null, vm = null, compute = null, egress = null, persist = true, savedAt = new Date().toISOString() } = {}) {
  return {
    format: RUNTIME_SNAPSHOT_FORMAT,
    version: RUNTIME_SNAPSHOT_VERSION,
    savedAt,
    workspaceId: String(workspaceId || "default"),
    model: model ? String(model) : null,
    vm: vm && typeof vm === "object" ? { id: vm.id || null, cpus: Number(vm.cpus) || null, memGb: Number(vm.memGb) || null, diskGb: Number(vm.diskGb) || null } : null,
    compute: compute && typeof compute === "object" ? {
      cpus: Number(compute.cpus) || null,
      memGb: Number(compute.memGb) || null,
      diskGb: Number(compute.diskGb) || null,
    } : null,
    egress: egress && typeof egress === "object" ? { policy: egress.policy || null, allowlist: Array.isArray(egress.allowlist) ? egress.allowlist : [] } : null,
    persist: !!persist,
  };
}

/** Validate a snapshot read from disk before using it to resume. */
export function validateRuntimeSnapshot(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "snapshot is not an object" };
  if (raw.format !== RUNTIME_SNAPSHOT_FORMAT) return { ok: false, error: "not a winkit runtime snapshot" };
  if (raw.version !== RUNTIME_SNAPSHOT_VERSION) return { ok: false, error: `unsupported snapshot version ${raw.version}` };
  if (!raw.workspaceId || !/^[a-z0-9][a-z0-9_-]{1,47}$/.test(String(raw.workspaceId))) return { ok: false, error: "invalid workspaceId in snapshot" };
  if (raw.model != null && !/^[A-Za-z0-9][A-Za-z0-9._/-]*(:[A-Za-z0-9._-]+)?$/.test(String(raw.model))) return { ok: false, error: "invalid model in snapshot" };
  for (const key of ["vm", "compute"]) {
    const v = raw[key];
    if (v == null) continue;
    if (typeof v !== "object" || Array.isArray(v)) return { ok: false, error: `invalid ${key} in snapshot` };
    for (const [field, max] of [["cpus", 256], ["memGb", 4096], ["diskGb", 16384]]) {
      if (v[field] != null && !(Number.isFinite(Number(v[field])) && Number(v[field]) > 0 && Number(v[field]) <= max)) {
        return { ok: false, error: `invalid ${key}.${field} in snapshot` };
      }
    }
  }
  if (raw.egress != null && (typeof raw.egress !== "object" || Array.isArray(raw.egress))) return { ok: false, error: "invalid egress in snapshot" };
  return { ok: true };
}

/**
 * UI pill state. Pure inputs -> one honest status:
 *  - offline: daemon unreachable
 *  - blocked: a hard error (no runtime / VM failed) with recovery
 *  - setup:   daemon up, model or VM still coming up
 *  - ready:   VM running + Ollama online + chosen model pulled
 */
export function runtimePill({ daemonUp = false, vm = "off", ollamaOnline = false, modelPulled = false, runtime = null, error = null } = {}) {
  if (!daemonUp) {
    return { state: "offline", label: "Daemon offline", detail: error || "Local Winkit daemon is not reachable", recovery: "Run ~/.winkit/bin/winkit start (or re-run the helper) and check the logs." };
  }
  if (error) {
    return { state: "blocked", label: "Needs attention", detail: String(error), recovery: runtime?.selected?.recovery || runtime?.errors?.[0]?.recovery || "Open the logs under ~/.winkit/logs, fix the named step and re-run the helper." };
  }
  if (vm === "running" && ollamaOnline && modelPulled) {
    return { state: "ready", label: "Ready", detail: "VM running, local Ollama model loaded", recovery: null };
  }
  if (!ollamaOnline) {
    return { state: "setup", label: "Starting model", detail: "Ollama is not answering yet", recovery: "Wait for the model download to finish, or run: node scripts/helper.mjs (resumes the pull)." };
  }
  if (!modelPulled) {
    return { state: "setup", label: "Pulling model", detail: "Ollama is up; the selected model is not pulled yet", recovery: "Run: node scripts/helper.mjs (the pull resumes)." };
  }
  return { state: "setup", label: "Starting VM", detail: `VM is ${vm || "off"}`, recovery: "Open the web app and click Start, or run POST /vm/start." };
}
