/**
 * 54-statusview.ts — WINKIT canonical status vocabulary, TypeScript port
 * (STATUSVIEW PORT BUILDER-54). Faithful port of sprint/18-statusview.mjs:
 * same input/output shapes, tone vocabulary, precedence ladder and stale
 * rules. `deriveStatus` returns EXACTLY the .mjs shape — parity is proven
 * by sprint/54-statusview.parity.mjs (deepStrictEqual over the 16-case
 * 18-statusview matrix). Merge target: src/lib/statusView.ts
 * (see sprint/54-statuspatch.md).
 *
 * This is the P0-1/P0-2 core from sprint/03-design.md: ONE mapper behind
 * TopBar, Telemetry, VmScreen and the radar, with stale≠idle, approvals
 * outranking ok, downstream last-known capping, missing→unknown.
 *
 * ── Mapping: real src shapes today → this port ───────────────────────────
 * Grepped call sites (2026-12, post-41 tree): TopBar local `status()` +
 * local `Tone = "on"|"warn"|"off"`; Telemetry local `STATUS` record;
 * VmScreen `live`/`working` derivations; `useDaemon` in src/lib/daemon.ts
 * (sole consumer: Workspace). Mapping/d divergences:
 *
 *   existing name/shape                 → here
 *   ─────────────────────────────────────────────────────────────────────
 *   Tone ("on"|"warn"|"off", TopBar)    → StatusTone (ok|warn|danger|idle|
 *                                        unknown); `Tone` alias exported.
 *                                        on≈ok, warn≈warn, off≈idle|unknown
 *                                        (danger has no old equivalent).
 *   Link ("unpaired"|"offline"|"auth"|  → daemon signal (adapter in
 *     "online", daemon.ts)               Patch B): online→reachable:true;
 *                                        offline→reachable:false+age;
 *                                        auth→reachable:false,auth:true;
 *                                        unpaired→NO canonical equivalent
 *                                        (divergence: canonical reads
 *                                        unknown; Patch B TopBar keeps its
 *                                        "Connect compute" special case).
 *   DaemonState.t (epoch ms)            → lastSeenMs is an AGE (ms since
 *                                        last good poll), not epoch — the
 *                                        .mjs contract, kept for purity.
 *                                        Patch B useDaemon supplies the age.
 *   DaemonState.docker/dockerRuntime    → docker signal; status
 *                                        "unavailable" (real type) maps to
 *                                        tone unknown in the port — Patch B
 *                                        adapter translates it to "down".
 *   DaemonState.vm / .build             → vm {state, detail}
 *   DaemonState.context.usedPct         → context.pct (direct)
 *   DaemonState.diskQuota.usedPct /     → disk.freePct (adapter computes
 *     vmStats.diskUsed/diskTotal         100−used; port also accepts
 *                                        usedPct directly, as the .mjs did)
 *   HitlStatus.approvals (VmScreen)     → approvals.pending (count of
 *                                        status==="pending"; lifting that
 *                                        poll out of VmScreen is follow-up)
 *   PreviewPort[] (/api/preview/ports)  → preview {port, ports}
 *   MachineStatus + fleet profile       → machines[] {id,name,link,vm}
 *     (machines.ts: shapeMachineStatus    (id/name come from the profile,
 *      has no id/name)                    not from MachineStatus)
 *   useAgent().running (boolean) +      → agent {running, runState,
 *     entry tags; RunStatus (daemon run   lastTool}; runState extends the
 *     lifecycle)                          real RunStatus with thinking /
 *                                        waiting-approval / human-control
 *                                        (Patch C derives it from entries)
 *
 * Canonical contract: pure, no DOM/clock/I/O, no input mutation.
 * Tone vocabulary is exactly ok|warn|danger|idle|unknown.
 * Unknown-input boundary: every signal field is narrowed through
 * `num`/`str`/`word`/`clampPct` (typed `unknown` in, validated out) —
 * no `any` anywhere in this file.
 */

export type StatusTone = "ok" | "warn" | "danger" | "idle" | "unknown";

/** @deprecated alias matching TopBar's pre-existing local `Tone` name. */
export type Tone = StatusTone;

export type StatusActionId =
  | "start-vm"
  | "settings:compute"
  | "reconnect"
  | "resume-agent"
  | "focus:log"
  | "focus:approvals"
  | "preview:live"
  | "inspector:context";

export type StatusNode = {
  id: string;
  label: string;
  tone: StatusTone;
  detail: string;
  action: StatusActionId;
  core?: boolean;
};

export type StatusPill = {
  tone: StatusTone;
  label: string;
  detail: string;
  dot: StatusTone;
};

export type StatusView = {
  pill: StatusPill;
  nodes: StatusNode[];
  headline: string;
  sweep: boolean;
  stale: boolean;
};

export type DaemonSignalInput = {
  reachable?: boolean | null;
  /** AGE in ms of the last successful poll (now − lastGoodAt); null = never. */
  lastSeenMs?: number | null;
  auth?: boolean;
};

export type DockerSignalInput =
  | boolean
  | string
  | {
      status?: string | null;
      state?: string | null;
      provider?: string | null;
      error?: string | null;
      running?: boolean;
    }
  | null
  | undefined;

export type VmSignalInput =
  | string
  | {
      state?: string | null;
      status?: string | null;
      detail?: string | null;
      /** DaemonState.build — accepted as alias for detail, as in the .mjs. */
      build?: string | null;
    }
  | null
  | undefined;

export type AgentRunState =
  | "running"
  | "thinking"
  | "waiting-approval"
  | "human-control"
  | "paused"
  | "idle"
  | "completed"
  | "error"
  | "stopped";

export type AgentSignalInput = {
  running?: boolean | null;
  runState?: AgentRunState | string | null;
  state?: string | null;
  lastTool?: string | null;
  last_tool?: string | null;
} | null | undefined;

export type MachineSignalInput = {
  id?: string | null;
  name?: string | null;
  link?: string | null;
  vm?: string | null;
  state?: string | null;
};

export type StatusSignals = {
  daemon?: DaemonSignalInput | null;
  docker?: DockerSignalInput;
  vm?: VmSignalInput;
  agent?: AgentSignalInput;
  approvals?: { pending?: number | null } | null;
  preview?: { port?: number | null; ports?: readonly number[] | null; error?: string | null } | null;
  context?: { pct?: number | null } | null;
  disk?: {
    freePct?: number | null;
    usedPct?: number | null;
    exceeded?: boolean;
    paused?: boolean;
  } | null;
  machines?: readonly MachineSignalInput[] | null;
};

export const OFFLINE_AFTER_MS = 30_000;
export const CONTEXT_WARN_PCT = 70;
export const CONTEXT_DANGER_PCT = 90;
export const DISK_FREE_WARN_PCT = 20;
export const DISK_FREE_DANGER_PCT = 5;
export const MAX_MACHINE_NODES = 6;

const TONES: ReadonlySet<string> = new Set(["ok", "warn", "danger", "idle", "unknown"]);

/** 3000 → "3s" · 90000 → "1m 30s" · 3661000 → "1h 1m" · null/NaN → null */
export function formatAge(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/* ── boundary helpers: unknown in, validated primitives out ──────────────── */

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;
const word = (v: unknown): string | null => {
  const s = str(v);
  return s ? s.toLowerCase() : null;
};
const clampPct = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.min(100, Math.round(n)));
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/* ── signal normalisers (tolerant reads, as in the .mjs) ─────────────────── */

type DaemonKind = "online" | "stale" | "offline" | "auth" | "unknown";
type DaemonSignal = { kind: DaemonKind; ageMs: number | null; auth: boolean };

function daemonSignal(input: StatusSignals): DaemonSignal {
  const d: unknown = input.daemon;
  if (!isRecord(d)) return { kind: "unknown", ageMs: null, auth: false };
  const ageMs = num(d["lastSeenMs"]);
  const auth = d["auth"] === true;
  if (d["reachable"] === true) return { kind: "online", ageMs, auth };
  if (d["reachable"] === false) {
    if (auth) return { kind: "auth", ageMs, auth };
    if (ageMs !== null && ageMs <= OFFLINE_AFTER_MS) return { kind: "stale", ageMs, auth };
    return { kind: "offline", ageMs, auth };
  }
  return { kind: "unknown", ageMs, auth };
}

type DockerSignal = { status: string | null; provider: string | null; error: string | null };

function dockerSignal(input: StatusSignals): DockerSignal {
  const d: unknown = input.docker;
  if (d === true) return { status: "running", provider: null, error: null };
  if (d === false) return { status: "stopped", provider: null, error: null };
  if (typeof d === "string") return { status: word(d), provider: null, error: null };
  if (isRecord(d)) {
    const statusWord = word(d["status"] ?? d["state"]);
    return {
      status: statusWord ?? (d["running"] === true ? "running" : d["running"] === false ? "stopped" : null),
      provider: str(d["provider"]),
      error: str(d["error"]),
    };
  }
  return { status: null, provider: null, error: null };
}

type VmSignal = { state: string | null; detail: string | null };

function vmSignal(input: StatusSignals): VmSignal {
  const v: unknown = input.vm;
  if (typeof v === "string") return { state: word(v), detail: null };
  if (isRecord(v)) return { state: word(v["state"] ?? v["status"]), detail: str(v["detail"] ?? v["build"]) };
  return { state: null, detail: null };
}

type AgentSignal = { running: boolean | null; runState: string | null; lastTool: string | null };

function agentSignal(input: StatusSignals): AgentSignal {
  const a: unknown = input.agent;
  if (!isRecord(a)) return { running: null, runState: null, lastTool: null };
  return {
    running: typeof a["running"] === "boolean" ? a["running"] : null,
    runState: word(a["runState"] ?? a["state"]),
    lastTool: str(a["lastTool"] ?? a["last_tool"]),
  };
}

type PreviewSignal = { port: number | null; count: number | null; error: string | null; known: boolean };

function previewSignal(input: StatusSignals): PreviewSignal {
  const p: unknown = input.preview;
  if (!isRecord(p)) return { port: null, count: null, error: null, known: false };
  const portsRaw: unknown = p["ports"];
  const ports: number[] = Array.isArray(portsRaw)
    ? portsRaw.map((x: unknown) => num(x)).filter((n: number | null): n is number => n !== null)
    : [];
  const port = num(p["port"]) ?? ports[0] ?? null;
  return { port, count: port !== null ? Math.max(1, ports.length) : 0, error: str(p["error"]), known: true };
}

/* ── the mapper ───────────────────────────────────────────────────────────── */

/**
 * deriveStatus(signals) → { pill, nodes, headline, sweep, stale }
 * Pure: same input → same output, no Date/Math.random, no mutation of input.
 */
export function deriveStatus(input: StatusSignals | null | undefined): StatusView {
  const sig: StatusSignals = input && typeof input === "object" ? input : {};
  const daemon = daemonSignal(sig);
  const docker = dockerSignal(sig);
  const vm = vmSignal(sig);
  const agent = agentSignal(sig);
  const preview = previewSignal(sig);
  const approvalsPending = num(sig.approvals?.pending);
  const diskUsed = num(sig.disk?.usedPct);
  const diskFree = clampPct(sig.disk?.freePct ?? (diskUsed !== null ? 100 - diskUsed : null));
  const contextPct = clampPct(sig.context?.pct);
  const diskBad = sig.disk?.exceeded === true || sig.disk?.paused === true;

  const daemonDown = daemon.kind === "stale" || daemon.kind === "offline" || daemon.kind === "auth";
  const daemonAge = formatAge(daemon.ageMs);

  /* Downstream nodes report last-known values honestly while daemon is down:
     a would-be "ok" becomes "unknown" — fresh-looking green is a lie (rule 2). */
  const cap = (tone: StatusTone, detail: string): { tone: StatusTone; detail: string } => {
    if (!daemonDown) return { tone, detail };
    return { tone: tone === "ok" ? "unknown" : tone, detail: detail ? `Last known · ${detail}` : "Last known state" };
  };
  const node = (
    id: string, label: string, tone: StatusTone, detail: string,
    action: StatusActionId, extra: { core?: boolean } = {},
  ): StatusNode => ({
    id, label, tone: TONES.has(tone) ? tone : "unknown", detail, action, ...extra,
  });

  /* ── nodes, fixed order ─────────────────────────────────────────────── */

  const vmWord: string | null = vm.state === "off" || vm.state === "stopped" ? "off" : vm.state;
  const vmToneMap: Record<string, StatusTone> = {
    running: "ok", paused: "warn", building: "warn", starting: "warn", off: "idle", error: "danger",
  };
  const vmCapped = cap(vmToneMap[vmWord ?? ""] ?? "unknown",
    vm.detail ?? (vmWord === "running" ? "Linux VM is up" : vmWord === "paused" ? "VM is paused" :
      vmWord === "building" || vmWord === "starting" ? "VM is coming up" : vmWord === "error" ? "VM failed to start" :
      vmWord === "off" ? "Daemon is reachable, VM is stopped" : "No VM signal yet"));
  const vmNode = node(
    "vm",
    vm.state ? `VM · ${vmWord}` : "VM · unknown",
    vmCapped.tone, vmCapped.detail,
    vmWord === "off" ? "start-vm" : "settings:compute",
    { core: true },
  );

  const daemonNode = node("daemon",
    daemon.kind === "online" ? "Daemon · online" :
    daemon.kind === "auth" ? "Daemon · re-pair" :
    daemon.kind === "stale" ? `Daemon · stale ${daemonAge ? "· " + daemonAge : ""}`.trimEnd() :
    daemon.kind === "offline" ? `Daemon · offline${daemonAge ? " · " + daemonAge : ""}` :
    "Daemon · unknown",
    daemon.kind === "online" ? "ok" : daemon.kind === "stale" || daemon.kind === "auth" ? "warn" :
    daemon.kind === "offline" ? "danger" : "unknown",
    daemon.kind === "online" ? "Polling normally" :
    daemon.kind === "auth" ? "Pairing token was rejected — re-pair to reconnect" :
    daemon.kind === "stale" ? `No answer for ${daemonAge ?? "a while"} — showing last known state` :
    daemon.kind === "offline" ? `No answer${daemonAge ? " for " + daemonAge : ""} — last known state may be outdated` :
    "No poll result yet",
    daemon.kind === "online" ? "settings:compute" : "reconnect");

  const dockerCapped = cap(
    docker.status === "running" ? "ok" : docker.status === "starting" ? "warn" :
    docker.status === "stopped" || docker.status === "down" ? "danger" : "unknown",
    docker.error ?? (docker.status === "running" ? "Container runtime ready" :
      docker.status === "starting" ? "Runtime is starting" :
      docker.status === "stopped" || docker.status === "down" ? "Container runtime is not running" : "No runtime signal yet"));
  const dockerNode = node("docker",
    `Docker · ${docker.status ?? "unknown"}${docker.provider ? ` (${docker.provider})` : ""}`,
    dockerCapped.tone, dockerCapped.detail, "settings:compute");

  const runState: string | null = agent.runState;
  const agentRunning = agent.running === true || runState === "running" || runState === "thinking";
  const agentTone: StatusTone = runState === "error" ? "danger" :
    runState === "human-control" || runState === "waiting-approval" || runState === "paused" ? "warn" :
    agentRunning ? "ok" :
    agent.running === false || ["idle", "completed", "stopped"].includes(runState ?? "") ? "idle" : "unknown";
  const agentCapped = cap(agentTone,
    runState === "human-control" ? "You have the desktop — resume the agent when ready" :
    runState === "waiting-approval" ? "The agent is waiting for your approval" :
    runState === "paused" ? "Run is paused" :
    runState === "error" ? "The last run ended in an error" :
    agentRunning ? (agent.lastTool ? `Last step: ${agent.lastTool}` : "Agent is working") :
    agentTone === "idle" ? "Agent is idle" : "No agent signal yet");
  const agentNode = node("agent",
    runState === "human-control" ? "Agent · your control" :
    runState === "thinking" ? "Agent · thinking" :
    runState === "waiting-approval" ? "Agent · waiting" :
    agentRunning ? "Agent · running" :
    agentTone === "idle" ? "Agent · idle" :
    agentTone === "danger" ? "Agent · error" :
    agentTone === "warn" ? "Agent · paused" : "Agent · unknown",
    agentCapped.tone, agentCapped.detail,
    runState === "human-control" ? "resume-agent" : "focus:log");

  const approvalsNode = node("approvals",
    approvalsPending === null ? "Approvals · unknown" :
    approvalsPending > 0 ? `Approvals · ${approvalsPending} pending` : "Approvals · clear",
    approvalsPending === null ? "unknown" : approvalsPending > 0 ? "warn" : "ok",
    approvalsPending === null ? "No HITL signal yet" :
    approvalsPending > 0 ? (approvalsPending === 1 ? "1 tool call needs your decision" : `${approvalsPending} tool calls need your decision`) :
    "No pending approvals",
    "focus:approvals");

  const previewCapped = cap(
    preview.error ? "warn" : preview.port !== null ? "ok" : preview.known ? "idle" : "unknown",
    preview.error ?? (preview.port !== null ? `Dev server on :${preview.port} — open Live Preview` :
      preview.known ? "No dev server detected yet" : "No preview signal yet"));
  const previewNode = node("preview",
    preview.port !== null ? `Preview · :${preview.port}` : preview.error ? "Preview · error" :
    preview.known ? "Preview · none" : "Preview · unknown",
    previewCapped.tone, previewCapped.detail, "preview:live");

  const contextCapped = cap(
    contextPct === null ? "unknown" : contextPct > CONTEXT_DANGER_PCT ? "danger" : contextPct >= CONTEXT_WARN_PCT ? "warn" : "ok",
    contextPct === null ? "No context signal yet" :
    contextPct > CONTEXT_DANGER_PCT ? `${contextPct}% of turn budget — compaction imminent` :
    contextPct >= CONTEXT_WARN_PCT ? `${contextPct}% of turn budget — approaching compaction` :
    `${contextPct}% of turn budget used`);
  const contextNode = node("context",
    contextPct === null ? "Context · unknown" : `Context · ${contextPct}%`,
    contextCapped.tone, contextCapped.detail, "inspector:context");

  const diskTone: StatusTone = diskBad ? "danger" : diskFree === null ? "unknown" : diskFree <= DISK_FREE_DANGER_PCT ? "danger" :
    diskFree < DISK_FREE_WARN_PCT ? "warn" : "ok";
  const diskCapped = cap(diskTone,
    diskBad ? "Disk quota exceeded — VM is paused" :
    diskFree === null ? "No disk signal yet" :
    diskFree <= DISK_FREE_DANGER_PCT ? `Only ${diskFree}% disk free` :
    diskFree < DISK_FREE_WARN_PCT ? `${diskFree}% disk free — running low` :
    `${diskFree}% disk free`);
  const diskNode = node("disk",
    diskBad ? "Disk · quota" : diskFree === null ? "Disk · unknown" : `Disk · ${diskFree}% free`,
    diskCapped.tone, diskCapped.detail, "settings:compute");

  const nodes: StatusNode[] = [vmNode, daemonNode, dockerNode, agentNode, approvalsNode, previewNode, contextNode, diskNode];

  /* Outer ring: paired machines (fleet). Overflow collapses to one +n node. */
  const machines: MachineSignalInput[] = Array.isArray(sig.machines)
    ? sig.machines.filter((m: MachineSignalInput) => !!m && typeof m === "object")
    : [];
  machines.slice(0, MAX_MACHINE_NODES).forEach((m, i) => {
    const link = word(m.link) ?? "unknown";
    const mvm = word(m.vm ?? m.state);
    const tone: StatusTone = link === "online" ? (mvm === "running" ? "ok" : mvm === "error" ? "danger" : "warn") :
      link === "auth" ? "warn" : link === "offline" ? "idle" : "unknown";
    nodes.push(node(`machine:${str(m.id) ?? i}`,
      str(m.name) ?? `Machine ${i + 1}`,
      tone,
      link === "online" ? (mvm ? `Online · VM ${mvm === "off" || mvm === "stopped" ? "off" : mvm}` : "Online") :
      link === "auth" ? "Reachable — pairing expired" : link === "offline" ? "Not reachable" : "No signal yet",
      "settings:compute"));
  });
  if (machines.length > MAX_MACHINE_NODES) {
    nodes.push(node("machine:+n", `+${machines.length - MAX_MACHINE_NODES} more`, "idle",
      `${machines.length} machines paired — showing the first ${MAX_MACHINE_NODES}`, "settings:compute"));
  }

  /* ── pill + headline: one precedence ladder, first match wins ────────── */
  const vmPhrase =
    vmWord === "running" ? "VM running" : vmWord === "paused" ? "VM paused" :
    vmWord === "building" || vmWord === "starting" ? `VM ${vmWord}` : vmWord === "off" ? "VM off" :
    vmWord === "error" ? "VM error" : "VM unknown";
  const pill = (tone: StatusTone, label: string, detail: string, headline: string) =>
    ({ tone, label, detail, dot: tone, headline });
  type PillChoice = ReturnType<typeof pill>;

  let choice: PillChoice;
  if (daemon.kind === "offline") {
    choice = pill("danger", `Daemon offline${daemonAge ? " · " + daemonAge : ""}`, "Last known state may be outdated",
      `Daemon offline${daemonAge ? ` for ${daemonAge}` : ""} — showing last known state (${vmPhrase.toLowerCase()}).`);
  } else if (daemon.kind === "auth") {
    choice = pill("warn", "Daemon · re-pair", "Pairing token was rejected",
      "Daemon reachable, but this browser needs re-pairing.");
  } else if (daemon.kind === "stale") {
    choice = pill("warn", `Daemon stale · ${daemonAge ?? "?"}`, "Showing last known state",
      `Daemon stale (${daemonAge ?? "unknown age"}) — showing last known state (${vmPhrase.toLowerCase()}).`);
  } else if (approvalsPending !== null && approvalsPending > 0) {
    /* Rule 3: pending approvals outrank ok/paused/building. */
    choice = pill("warn",
      `Approval needed · ${approvalsPending} pending`,
      approvalsPending === 1 ? "1 tool call needs your decision" : `${approvalsPending} tool calls need your decision`,
      `${vmPhrase}, but ${approvalsPending === 1 ? "an approval needs" : `${approvalsPending} approvals need`} you.`);
  } else if (vmWord === "error") {
    choice = pill("danger", "VM failed to start", vm.detail ?? "The desktop container didn't come up",
      "VM failed to start — retry, or check disk and Docker in Compute settings.");
  } else if (diskTone === "danger") {
    choice = pill("danger", diskBad ? "Disk quota full" : `Disk low · ${diskFree}% free`, diskNode.detail,
      "Disk is full — free space or raise the quota before the next run.");
  } else if (contextPct !== null && contextPct > CONTEXT_DANGER_PCT) {
    choice = pill("danger", `Context nearly full · ${contextPct}%`, contextNode.detail,
      "Context is nearly full — the next turn will compact older history.");
  } else if (runState === "human-control") {
    choice = pill("warn", "You have control", "Resume the agent when ready",
      "Human control: the agent is paused and waiting for you to resume it.");
  } else if (runState === "waiting-approval") {
    choice = pill("warn", "Agent waiting", "Waiting for your approval",
      "The agent is waiting for your approval before continuing.");
  } else if (vmWord === "building" || vmWord === "starting") {
    choice = pill("warn", `VM ${vmWord}`, vm.detail ?? "Coming up…",
      `VM ${vmWord} — the desktop will appear when it's ready.`);
  } else if (vmWord === "paused") {
    choice = pill("warn", "VM paused", "Desktop is paused",
      "VM paused — resume it from the stage or Compute settings.");
  } else if (runState === "error") {
    choice = pill("danger", "Agent error", agentNode.detail,
      "The last agent run ended in an error — see the log for the cause.");
  } else if (runState === "paused") {
    choice = pill("warn", "Agent paused", "Run is paused",
      "Agent paused — resume from the composer or log.");
  } else if ((docker.status === "stopped" || docker.status === "down") && vmWord !== "off" && vmWord !== null) {
    choice = pill("danger", "Docker down", docker.error ?? "Container runtime is not running",
      "Docker is down, so the VM can't run — start the runtime in Compute settings.");
  } else if (contextPct !== null && contextPct >= CONTEXT_WARN_PCT) {
    choice = pill("warn", `Context high · ${contextPct}%`, contextNode.detail,
      `Context is at ${contextPct}% — approvals aside, compaction is approaching.`);
  } else if (diskTone === "warn") {
    choice = pill("warn", `Disk low · ${diskFree}% free`, diskNode.detail,
      `Disk is running low (${diskFree}% free) — watch quota on long runs.`);
  } else if (docker.status === "starting") {
    choice = pill("warn", "Docker starting", "Container runtime is starting",
      "Docker is starting — the VM can boot once the runtime is ready.");
  } else if ((docker.status === "stopped" || docker.status === "down") && daemon.kind === "online") {
    choice = pill("warn", "Docker down", docker.error ?? "Container runtime is not running",
      "Daemon is up but Docker is down — start the runtime to boot the VM.");
  } else if (agentRunning) {
    choice = pill("ok", "Agent running", agent.lastTool ? `Last step: ${agent.lastTool}` : vmPhrase,
      `${vmPhrase}; the agent is working${agent.lastTool ? ` — ${agent.lastTool}` : ""}.`);
  } else if (vmWord === "running") {
    choice = pill("ok", "VM running", docker.provider ? `Docker · ${docker.provider}` : "Desktop is up",
      "VM running and idle — ready for the next task.");
  } else if (vmWord === "off") {
    /* Known-off is idle — but only because the daemon *said so* (rule 1). */
    choice = pill("idle", "VM off", daemon.kind === "online" ? "Daemon reachable" : "Daemon silent",
      "VM off — start it from the stage when ready.");
  } else if (daemon.kind === "online" && docker.status === "running") {
    choice = pill("unknown", "Status unknown", "No VM signal yet",
      "Daemon and Docker are up, but the VM hasn't reported yet.");
  } else {
    /* Rule 4: no usable signals → unknown, never ok/idle. */
    choice = pill("unknown", "Status unknown", "Waiting for the first daemon poll",
      "Status unknown — waiting for the first daemon poll.");
  }

  const sweep = !daemonDown && (vmWord === "building" || vmWord === "starting" || agentRunning);
  return {
    pill: { tone: choice.tone, label: choice.label, detail: choice.detail, dot: choice.dot },
    nodes,
    headline: choice.headline,
    sweep,
    stale: daemonDown,
  };
}

/** Aliases for call-site ergonomics; deriveStatus is the canonical name. */
export const statusView: typeof deriveStatus = deriveStatus;
export const buildStatusView: typeof deriveStatus = deriveStatus;
