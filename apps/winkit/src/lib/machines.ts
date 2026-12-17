"use client";

/**
 * BYO-Compute machine fleet — saved daemon profiles ("MacBook", "Home Linux",
 * "Hetzner VPS"), the Connect Your Machine wizard state machine, and the
 * reachability/status shaping behind the fleet badges.
 *
 * A machine profile is just a named daemon endpoint. Switching machines writes
 * daemonUrl/daemonToken into the existing settings store (the same place the
 * single-daemon flow has always kept them), so every existing daemon call,
 * compute-mode route, and pairing flow keeps working unchanged. The stored
 * token is the scoped session token issued by /auth/pair — never a pairing
 * code, never a provider key.
 */

export type MachineOs = "macos" | "linux" | "vps";

export type MachineProfile = {
  id: string;
  name: string;
  os: MachineOs;
  daemonUrl: string;
  /** Scoped session token from /auth/pair (same storage class as settings.daemonToken). */
  daemonToken: string;
  createdAt: number;
  lastSeenAt: number | null;
};

export type MachineFleet = { machines: MachineProfile[]; activeId: string | null };

export const FLEET_KEY = "winkit.machines.v1";
export const DEFAULT_DAEMON_URL = "http://127.0.0.1:7777";
export const MAX_MACHINES = 12;

const OS_LABEL: Record<MachineOs, string> = { macos: "macOS", linux: "Linux", vps: "VPS" };
export const machineOsLabel = (os: MachineOs) => OS_LABEL[os] ?? os;

/* ───────────────────────── profile model ───────────────────────── */

export function normalizeDaemonUrl(raw: string): string | null {
  const trimmed = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

export function validateMachineInput(input: { name?: unknown; os?: unknown; daemonUrl?: unknown }): { name: string; os: MachineOs; daemonUrl: string } | { error: string } {
  const name = String(input.name ?? "").trim().slice(0, 48);
  if (!name) return { error: "Give the machine a name." };
  const os = input.os === "linux" || input.os === "vps" ? input.os : "macos";
  const daemonUrl = normalizeDaemonUrl(String(input.daemonUrl ?? ""));
  if (!daemonUrl) return { error: "Daemon URL must look like http://host:7777." };
  return { name, os, daemonUrl };
}

let idCounter = 0;
export function newMachineId(now = Date.now()): string {
  idCounter += 1;
  return `m-${now.toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 0xffff).toString(36)}`;
}

export function emptyFleet(): MachineFleet {
  return { machines: [], activeId: null };
}

function sanitizeProfile(raw: unknown): MachineProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const v = validateMachineInput({ name: r.name, os: r.os, daemonUrl: r.daemonUrl });
  if ("error" in v) return null;
  if (typeof r.id !== "string" || !r.id) return null;
  return {
    id: r.id,
    name: v.name,
    os: v.os,
    daemonUrl: v.daemonUrl,
    daemonToken: typeof r.daemonToken === "string" ? r.daemonToken : "",
    createdAt: typeof r.createdAt === "number" ? r.createdAt : 0,
    lastSeenAt: typeof r.lastSeenAt === "number" ? r.lastSeenAt : null,
  };
}

export function parseFleet(raw: string | null | undefined): MachineFleet {
  if (!raw) return emptyFleet();
  try {
    const j = JSON.parse(raw) as { machines?: unknown; activeId?: unknown };
    const machines = (Array.isArray(j.machines) ? j.machines : []).map(sanitizeProfile).filter((m): m is MachineProfile => !!m).slice(0, MAX_MACHINES);
    const activeId = typeof j.activeId === "string" && machines.some((m) => m.id === j.activeId) ? j.activeId : machines[0]?.id ?? null;
    return { machines, activeId };
  } catch {
    return emptyFleet();
  }
}

export function serializeFleet(fleet: MachineFleet): string {
  return JSON.stringify({ machines: fleet.machines.slice(0, MAX_MACHINES), activeId: fleet.activeId });
}

/** Add or update-by-id; a second profile for the same daemon URL replaces the first. */
export function upsertMachine(fleet: MachineFleet, profile: MachineProfile): MachineFleet {
  const rest = fleet.machines.filter((m) => m.id !== profile.id && m.daemonUrl !== profile.daemonUrl);
  const machines = [...rest, profile].slice(-MAX_MACHINES);
  return { machines, activeId: fleet.activeId && machines.some((m) => m.id === fleet.activeId) ? fleet.activeId : profile.id };
}

export function renameMachine(fleet: MachineFleet, id: string, name: string): MachineFleet {
  const trimmed = name.trim().slice(0, 48);
  if (!trimmed) return fleet;
  return { ...fleet, machines: fleet.machines.map((m) => (m.id === id ? { ...m, name: trimmed } : m)) };
}

export function removeMachine(fleet: MachineFleet, id: string): MachineFleet {
  const machines = fleet.machines.filter((m) => m.id !== id);
  return { machines, activeId: fleet.activeId === id ? machines[0]?.id ?? null : fleet.activeId };
}

export function setActiveMachine(fleet: MachineFleet, id: string): MachineFleet {
  if (!fleet.machines.some((m) => m.id === id)) return fleet;
  return { ...fleet, activeId: id };
}

export const activeMachine = (fleet: MachineFleet): MachineProfile | null => fleet.machines.find((m) => m.id === fleet.activeId) ?? null;

/* ───────────────────────── storage ───────────────────────── */

export type FleetStorage = { get: () => string | null; set: (v: string) => void };

const browserStorage: FleetStorage = {
  get: () => {
    try {
      return window.localStorage.getItem(FLEET_KEY);
    } catch {
      return null;
    }
  },
  set: (v) => {
    try {
      window.localStorage.setItem(FLEET_KEY, v);
    } catch {}
  },
};

let cache: MachineFleet | null = null;
const listeners = new Set<() => void>();

export function loadFleet(storage: FleetStorage = browserStorage): MachineFleet {
  if (storage === browserStorage && cache) return cache;
  const fleet = parseFleet(storage.get());
  if (storage === browserStorage) cache = fleet;
  return fleet;
}

export function saveFleet(fleet: MachineFleet, storage: FleetStorage = browserStorage): MachineFleet {
  storage.set(serializeFleet(fleet));
  if (storage === browserStorage) {
    cache = fleet;
    listeners.forEach((l) => l());
  }
  return fleet;
}

export function subscribeFleet(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/* ───────────────────────── setup command ───────────────────────── */

export const WINKIT_REPO = "https://github.com/yaegerbomb42/yaegerbomb42.github.io";
export const WINKIT_REF = "winkit-source";
export const WINKIT_INSTALL_URL = `https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/${WINKIT_REF}/scripts/install.sh`;

/**
 * The real one-command setup: the install script checks Node, installs under
 * ~/.winkit, starts the daemon (and the web app) and pairs this browser. On a
 * VPS only a headless runner is needed, so it passes --runner and prints the
 * pairing link to paste back here.
 */
export function setupCommand(os: MachineOs): string {
  if (os === "vps") return `curl -fsSL ${WINKIT_INSTALL_URL} | bash -s -- --runner`;
  return `curl -fsSL ${WINKIT_INSTALL_URL} | bash`;
}

export function setupHint(os: MachineOs): string {
  if (os === "vps")
    return "Run this on the VPS. It installs a headless runner under ~/.winkit (no VM, no Docker needed), starts it, and prints a pairing link (/#pair=…): paste it below. Keep the daemon reachable (SSH tunnel or reverse proxy) and point the daemon URL at it.";
  if (os === "linux")
    return "Run this on the Linux box. It installs Winkit under ~/.winkit, starts the daemon and web app, and pairs this browser automatically. Docker is optional — only the computer-use VM needs it.";
  return "Run this on the Mac. It installs Winkit under ~/.winkit, starts the daemon and web app, and pairs this browser automatically. Docker/Colima is optional and only starts when you use the computer-use VM.";
}

// Version skew between the browser bundle and the daemon it talks to.
export { parseVersion, versionSkew } from "../../shared/version.mjs";
export type { VersionSkew, VersionSkewLevel } from "../../shared/version.mjs";

/** Extract a pairing code from a pasted /#pair=<code> link or a bare code. */
export function extractPairCode(raw: string): string {
  const s = String(raw ?? "").trim();
  const m = s.match(/#pair=([A-Za-z0-9._~-]+)/);
  return m ? m[1] : s;
}

/* ───────────────────────── reachability + status ───────────────────────── */

export type Reachability = {
  daemon: "ok" | "unreachable" | "auth";
  docker: "ok" | "down" | "unknown";
  paired: boolean;
  error?: string;
};

/** Shape a /state probe result (or its failure) into wizard check rows. Pure. */
export function shapeReachability(input: {
  fetchError?: string;
  status?: number;
  state?: { docker?: boolean; dockerError?: string; dockerRuntime?: { status?: string; error?: string } | null } | null;
  hasToken: boolean;
}): Reachability {
  if (input.fetchError || input.status === undefined || input.status === 0) {
    return { daemon: "unreachable", docker: "unknown", paired: false, error: input.fetchError || "daemon unreachable" };
  }
  if (input.status === 401 || input.status === 403) {
    return { daemon: "auth", docker: "unknown", paired: false, error: "daemon reachable, pairing required" };
  }
  if (input.status < 200 || input.status >= 300 || !input.state) {
    return { daemon: "unreachable", docker: "unknown", paired: false, error: `daemon answered ${input.status}` };
  }
  const rt = input.state.dockerRuntime;
  const dockerUp = input.state.docker === true || rt?.status === "running";
  return {
    daemon: "ok",
    docker: dockerUp ? "ok" : "down",
    paired: input.hasToken,
    error: dockerUp ? undefined : rt?.error || input.state.dockerError || "Docker is not running on that machine yet",
  };
}

export type MachineStatus = {
  link: "online" | "offline" | "auth";
  vm: string;
  hostCores: number | null;
  hostMemGb: number | null;
  hostCpuPct: number | null;
  hostMemUsedPct: number | null;
  vmCpuPct: number | null;
  vmMemGb: number | null;
  docker: boolean;
};

/** Fleet badge data from a daemon /state payload. Nulls where the daemon doesn't expose a metric. */
export function shapeMachineStatus(state: {
  vm?: string;
  docker?: boolean;
  host?: { cores?: number; cpu?: number; memUsed?: number; memTotal?: number };
  vmStats?: { cpu?: number; memUsed?: number; memLimit?: number };
} | null | undefined): MachineStatus {
  if (!state) return { link: "offline", vm: "off", hostCores: null, hostMemGb: null, hostCpuPct: null, hostMemUsedPct: null, vmCpuPct: null, vmMemGb: null, docker: false };
  const host = state.host ?? {};
  const vmStats = state.vmStats ?? {};
  const pct = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
  return {
    link: "online",
    vm: typeof state.vm === "string" ? state.vm : "off",
    hostCores: typeof host.cores === "number" ? host.cores : null,
    hostMemGb: typeof host.memTotal === "number" && host.memTotal > 0 ? Math.round((host.memTotal / 1024 ** 3) * 10) / 10 : null,
    hostCpuPct: pct(host.cpu),
    hostMemUsedPct: typeof host.memUsed === "number" && typeof host.memTotal === "number" && host.memTotal > 0 ? pct((host.memUsed / host.memTotal) * 100) : null,
    vmCpuPct: pct(vmStats.cpu),
    vmMemGb: typeof vmStats.memUsed === "number" && vmStats.memUsed > 0 ? Math.round((vmStats.memUsed / 1024 ** 3) * 100) / 100 : null,
    docker: state.docker === true,
  };
}

/* ───────────────────────── wizard state machine ───────────────────────── */

export type WizardStep = "os" | "command" | "checking" | "pair" | "name" | "done" | "error";

export type WizardState = {
  step: WizardStep;
  os: MachineOs;
  daemonUrl: string;
  checks: Reachability | null;
  error: string;
};

export const initialWizard = (os: MachineOs = "macos"): WizardState => ({
  step: "os",
  os,
  daemonUrl: DEFAULT_DAEMON_URL,
  checks: null,
  error: "",
});

export type WizardEvent =
  | { type: "choose-os"; os: MachineOs }
  | { type: "set-url"; daemonUrl: string }
  | { type: "copied" }
  | { type: "check" }
  | { type: "check-result"; checks: Reachability }
  | { type: "paired" }
  | { type: "saved" }
  | { type: "fail"; error: string }
  | { type: "retry" }
  | { type: "back" };

export function wizardReduce(state: WizardState, ev: WizardEvent): WizardState {
  switch (ev.type) {
    case "choose-os":
      return { ...state, os: ev.os, step: "command", error: "" };
    case "set-url":
      return { ...state, daemonUrl: ev.daemonUrl };
    case "copied":
      return state.step === "command" ? { ...state, step: "checking", error: "" } : state;
    case "check":
      return { ...state, step: "checking", error: "" };
    case "check-result": {
      if (ev.checks.daemon === "ok") return { ...state, checks: ev.checks, step: ev.checks.paired ? "name" : "pair", error: "" };
      if (ev.checks.daemon === "auth") return { ...state, checks: ev.checks, step: "pair", error: "" };
      return { ...state, checks: ev.checks, step: "error", error: ev.checks.error || "Could not reach the daemon. Is the setup command still running?" };
    }
    case "paired":
      return { ...state, step: "name", error: "" };
    case "saved":
      return { ...state, step: "done", error: "" };
    case "fail":
      return { ...state, step: "error", error: ev.error };
    case "retry":
      return { ...state, step: "command", error: "" };
    case "back":
      return { ...state, step: state.step === "name" || state.step === "pair" ? "checking" : state.step === "checking" || state.step === "error" ? "command" : "os", error: "" };
    default:
      return state;
  }
}
