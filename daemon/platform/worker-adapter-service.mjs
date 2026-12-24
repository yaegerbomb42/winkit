// Step 99 — backend worker adapters: supervised external coding-agent
// workers (OpenCode, Goose, Codex, Aider) as a deterministic library
// core: frozen adapter descriptors, shell-free launch plans, output
// normalization into trajectory events, a conformance checklist, and
// a deadline supervisor with honest UNCERTAIN semantics.
//
// Gap this closes (measured on origin/main 7188a9d9): grep over
// server/winkit — workerAdapter 0, worker-adapter 0, Goose 0,
// OpenCode 1 (a comment in daemon/runs/local-first.mjs saying an
// opencode-dispatch plugin is NOT assumed), Aider 3 (a citation in
// daemon/runs/repo-map.mjs). Existing adapter-conformance/app-adapters
// cover app/provider adapters, not external coding-agent worker
// supervision; this composes with them, it does not duplicate them.
// Nothing could describe how an external worker would be launched
// without a shell, what env/secrets it may see, how its output maps
// to the trajectory, or what happens when it blows its deadline with
// a tool call in flight. That contract layer is this module.
//
// Design: deterministic, in-memory, injected clock, fail-closed.
// Launch plans are argv ARRAYS — there is no shell anywhere in this
// module, so prompt shell metacharacters are inert data. Plans carry
// env key NAMES and vault keyRefs only, never secret values; secret-
// shaped env keys, env values, and keyRefs are refused outright.
// cwd must resolve inside the caller's workspaceRoot (".." segments
// refused, prefix-sibling roots refused). Deadlines are required and
// bounded — no unbounded worker. Output parsing never throws on
// garbage: malformed/oversized/dropped lines are counted, text is
// bounded and redacted via shared/redact.mjs. The supervisor assigns
// monotonic per-session seq, dedupes clientEventId, keeps an exact
// totalEvents behind a bounded ring, and treats terminal states as
// absorbing. Deadline/cancel/signal with a tool call in flight is
// UNCERTAIN (the tool may have acted; never auto-re-act). Exit 0 is
// CompletedUnverified, explicitly NOT Verified — verification is a
// separate pass this module does not fake.
//
// Honest limits: library-only, in-memory, unwired, unpersisted. NO
// process is spawned here and no binary is probed: descriptor argv
// templates and licenses are declared metadata (opencode MIT;
// goose/codex/aider Apache-2.0), not verified against installed
// versions — wiring must conformance-check and version-probe the
// real binary before first launch, inject vault secrets at spawn
// time (never through the plan), and enforce plan.sandbox with a
// real sandbox (this core only declares the profile). cwd containment
// is lexical: symlink resolution is the spawner's job. Capacity
// overflow fails closed (refused + counted). CALLER CONTRACT:
// workspaceRoot must come from the authenticated session's workspace,
// never the request body; keyRefs must reference the caller's own
// vault entries, one key per provider.
import path from "node:path";
import { redactString, isSecretKey } from "../../shared/redact.mjs";

export const WORKER_ADAPTER_LIMITS = Object.freeze({
  maxPromptChars: 100_000,
  minDeadlineMs: 1_000,
  maxDeadlineMs: 4 * 60 * 60 * 1000,
  maxModelChars: 128,
  maxEnvKeys: 32,
  maxKeyRefs: 16,
  maxPathChars: 4096,
  maxLineChars: 8192,
  maxEventTextChars: 2000,
  maxEventsPerParse: 1000,
  maxRetainedEvents: 1000,
  maxDedupeIds: 100_000,
  maxSessions: 256,
  maxClientEventIdChars: 128,
});

export class WorkerAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = "WorkerAdapterError";
    this.code = code;
  }
}

const ENV_ALLOWLIST = Object.freeze([
  "CI", "HOME", "LANG", "LC_ALL", "NO_COLOR", "PATH", "TERM", "TMPDIR",
]);
const ENV_ALLOW_SET = new Set(ENV_ALLOWLIST);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9._-]*$/;
const VAULT_REF_RE = /^vault:\/\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SECRET_VALUE_RES = [
  /sk-ant-|sk-proj-|sk-\w{20,}/,
  /ghp_\w{20,}|gho_\w{20,}|github_pat_\w{20,}/,
  /xox[bap]-[A-Za-z0-9-]{10,}/,
  /AKIA[0-9A-Z]{16}|AIza[\w-]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /Bearer\s+[\w.-]{16,}/,
];
const hasSecretValue = (value) => SECRET_VALUE_RES.some((re) => re.test(value));
const EVENT_TYPES = new Set(
  ["message", "tool_call", "tool_result", "error", "usage", "unknown"]);

function descriptor(d) {
  return Object.freeze({
    ...d,
    argvTemplate: Object.freeze([...d.argvTemplate]),
    capabilities: Object.freeze([...d.capabilities]),
    envAllowlist: ENV_ALLOWLIST,
    deadlineRequired: true,
    secretDelivery: "vault-ref",
    sandbox: Object.freeze({
      network: "deny-default", writable: "cwd-only", shell: false,
    }),
  });
}

const DESCRIPTORS = Object.freeze([
  descriptor({
    id: "opencode", displayName: "OpenCode", binary: "opencode",
    license: "MIT", argvTemplate: ["run", "--format", "json", "{prompt}"],
    modelFlag: "--model", promptDelivery: "argv", outputFormat: "jsonl",
    capabilities: ["edit", "bash", "json-events"],
  }),
  descriptor({
    id: "goose", displayName: "Goose", binary: "goose",
    license: "Apache-2.0", argvTemplate: ["run", "--no-session", "-t", "{prompt}"],
    modelFlag: "--model", promptDelivery: "argv", outputFormat: "text",
    capabilities: ["edit", "bash", "mcp"],
  }),
  descriptor({
    id: "codex", displayName: "Codex", binary: "codex",
    license: "Apache-2.0", argvTemplate: ["exec", "--json", "{prompt}"],
    modelFlag: "--model", promptDelivery: "argv", outputFormat: "jsonl",
    capabilities: ["edit", "bash", "json-events"],
  }),
  descriptor({
    id: "aider", displayName: "Aider", binary: "aider",
    license: "Apache-2.0",
    argvTemplate: ["--yes-always", "--no-auto-commits", "--message", "{prompt}"],
    modelFlag: "--model", promptDelivery: "argv", outputFormat: "text",
    capabilities: ["edit", "git-aware"],
  }),
]);
const BY_ID = new Map(DESCRIPTORS.map((d) => [d.id, d]));

export function listWorkerAdapters() { return DESCRIPTORS; }
export function getWorkerAdapter(id) { return BY_ID.get(id) ?? null; }

function fail(code, message) { throw new WorkerAdapterError(code, message); }

function checkedAbsPath(value, label) {
  if (typeof value !== "string" || !value || value.length > WORKER_ADAPTER_LIMITS.maxPathChars
      || value.includes("\0") || !path.isAbsolute(value)) {
    fail("INVALID_PATH", `${label} must be a bounded absolute path`);
  }
  if (value.split(path.sep).includes("..")) {
    fail("CWD_OUTSIDE_WORKSPACE", `${label} must not contain .. segments`);
  }
  return path.resolve(value);
}

function checkedPrompt(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()
      || prompt.length > WORKER_ADAPTER_LIMITS.maxPromptChars || prompt.includes("\0")) {
    fail("INVALID_PROMPT", "prompt must be non-empty and bounded");
  }
  if (hasSecretValue(prompt)) {
    fail("SECRET_VALUE_REFUSED", "prompt contains a secret-shaped value");
  }
}

function checkedDeadline(deadlineMs) {
  if (!Number.isInteger(deadlineMs)
      || deadlineMs < WORKER_ADAPTER_LIMITS.minDeadlineMs
      || deadlineMs > WORKER_ADAPTER_LIMITS.maxDeadlineMs) {
    fail("INVALID_DEADLINE", "deadlineMs is required and must be within bounds");
  }
}

function checkedCwd(workspaceRoot, cwd) {
  const root = checkedAbsPath(workspaceRoot, "workspaceRoot");
  const dir = checkedAbsPath(cwd, "cwd");
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    fail("CWD_OUTSIDE_WORKSPACE", "cwd must resolve inside workspaceRoot");
  }
  return { root, dir };
}

function checkedModel(model) {
  if (model !== undefined
      && (typeof model !== "string" || model.length > WORKER_ADAPTER_LIMITS.maxModelChars
        || !MODEL_RE.test(model) || hasSecretValue(model))) {
    fail("INVALID_MODEL", "model id failed charset validation");
  }
}

function checkedEnvKeys(env) {
  const envKeys = [];
  if (env === undefined) return envKeys;
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    fail("INVALID_ENV", "env must be an object of name -> value");
  }
  const names = Object.keys(env);
  if (names.length > WORKER_ADAPTER_LIMITS.maxEnvKeys) {
    fail("INVALID_ENV", "too many env keys");
  }
  for (const name of names) {
    if (isSecretKey(name)) fail("SECRET_ENV_REFUSED", `secret env key refused: ${name}`);
    if (!ENV_ALLOW_SET.has(name)) fail("ENV_NOT_ALLOWLISTED", `env key not allowlisted: ${name}`);
    const value = env[name];
    if (typeof value !== "string" || value.includes("\0")) {
      fail("INVALID_ENV", `env value must be a string: ${name}`);
    }
    if (hasSecretValue(value)) {
      fail("SECRET_VALUE_REFUSED", `secret-shaped env value refused: ${name}`);
    }
    envKeys.push(name);
  }
  return envKeys.sort((a, b) => a.localeCompare(b));
}

function checkedKeyRefs(keyRefs) {
  const refs = [];
  if (keyRefs === undefined) return refs;
  if (!Array.isArray(keyRefs) || keyRefs.length > WORKER_ADAPTER_LIMITS.maxKeyRefs) {
    fail("INVALID_KEY_REF", "keyRefs must be a bounded array");
  }
  const seenProviders = new Set();
  for (const ref of keyRefs) {
    if (!ref || typeof ref.provider !== "string" || !PROVIDER_RE.test(ref.provider)
        || typeof ref.vaultRef !== "string" || !VAULT_REF_RE.test(ref.vaultRef)
        || hasSecretValue(ref.vaultRef)) {
      fail("INVALID_KEY_REF", "keyRef must be {provider, vaultRef: vault://...}");
    }
    if (seenProviders.has(ref.provider)) {
      fail("DUPLICATE_PROVIDER_KEY", `one key per provider: ${ref.provider}`);
    }
    seenProviders.add(ref.provider);
    refs.push(Object.freeze({ provider: ref.provider, vaultRef: ref.vaultRef }));
  }
  return refs;
}

function buildArgv(d, prompt, model) {
  const argv = [d.binary];
  for (const part of d.argvTemplate) {
    if (part === "{prompt}") {
      if (model !== undefined) argv.push(d.modelFlag, model);
      if (d.promptDelivery === "argv") argv.push(prompt);
    } else {
      argv.push(part);
    }
  }
  return argv;
}

export function buildLaunchPlan(input) {
  const {
    adapterId, prompt, workspaceRoot, cwd, deadlineMs, model, env, keyRefs,
  } = input ?? {};
  const d = BY_ID.get(adapterId);
  if (!d) fail("UNKNOWN_ADAPTER", `unknown worker adapter: ${String(adapterId)}`);
  checkedPrompt(prompt);
  checkedDeadline(deadlineMs);
  const { root, dir } = checkedCwd(workspaceRoot, cwd);
  checkedModel(model);
  const envKeys = checkedEnvKeys(env);
  const refs = checkedKeyRefs(keyRefs);
  return Object.freeze({
    adapterId: d.id,
    argv: Object.freeze(buildArgv(d, prompt, model)),
    shell: false,
    stdinPrompt: d.promptDelivery === "stdin",
    cwd: dir,
    workspaceRoot: root,
    deadlineMs,
    model: model ?? null,
    envKeys: Object.freeze(envKeys),
    keyRefs: Object.freeze(refs),
    sandbox: Object.freeze({
      network: "deny-default", writableRoot: dir, shell: false,
    }),
  });
}

function boundedText(value) {
  const text = redactString(typeof value === "string" ? value : "");
  return text.length > WORKER_ADAPTER_LIMITS.maxEventTextChars
    ? text.slice(0, WORKER_ADAPTER_LIMITS.maxEventTextChars) : text;
}

function jsonlEvent(obj) {
  const rawType = String(obj?.type ?? "").toLowerCase();
  const textOf = (...vals) => {
    for (const v of vals) if (typeof v === "string" && v) return v;
    return "";
  };
  if (["tool_call", "tool_use", "function_call", "tool"].includes(rawType)) {
    return {
      type: "tool_call",
      toolCallId: textOf(obj.id, obj.toolCallId, obj.callId) || null,
      text: boundedText(textOf(obj.name, obj.tool, obj.part?.tool)),
    };
  }
  if (["tool_result", "tool_output", "function_result"].includes(rawType)) {
    return {
      type: "tool_result",
      toolCallId: textOf(obj.toolCallId, obj.id, obj.callId) || null,
      text: boundedText(textOf(obj.output, obj.text, obj.content, obj.part?.output)),
    };
  }
  if (rawType === "error" || obj?.error) {
    return {
      type: "error", toolCallId: null,
      text: boundedText(textOf(obj.error?.message, obj.error, obj.message, obj.text)),
    };
  }
  if (["usage", "step_finish", "turn.completed", "token_count"].includes(rawType)
      || obj?.tokens || obj?.usage) {
    const u = obj.tokens ?? obj.usage ?? {};
    return {
      type: "usage", toolCallId: null,
      text: boundedText(`input=${Number(u.input ?? u.input_tokens) || 0} output=${Number(u.output ?? u.output_tokens) || 0}`),
    };
  }
  if (["text", "message", "assistant", "item.completed"].includes(rawType)
      || typeof obj?.text === "string" || typeof obj?.part?.text === "string") {
    return {
      type: "message", toolCallId: null,
      text: boundedText(textOf(obj.text, obj.part?.text, obj.message, obj.content)),
    };
  }
  return { type: "unknown", toolCallId: null, text: boundedText(rawType) };
}

function lineEvent(d, body, counts) {
  if (d.outputFormat === "jsonl") {
    try {
      return jsonlEvent(JSON.parse(body));
    } catch {
      counts.malformed += 1;
      return { type: "unknown", toolCallId: null, text: boundedText(body) };
    }
  }
  const type = /^\s*(error|fatal)[:\s]/i.test(body) ? "error" : "message";
  return { type, toolCallId: null, text: boundedText(body) };
}

export function parseWorkerOutput(adapterId, text) {
  const d = BY_ID.get(adapterId);
  if (!d) fail("UNKNOWN_ADAPTER", `unknown worker adapter: ${String(adapterId)}`);
  const counts = { malformed: 0, truncated: 0, dropped: 0, totalLines: 0 };
  const events = [];
  const raw = typeof text === "string" ? text : "";
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    counts.totalLines += 1;
    let body = line;
    if (body.length > WORKER_ADAPTER_LIMITS.maxLineChars) {
      counts.truncated += 1;
      body = body.slice(0, WORKER_ADAPTER_LIMITS.maxLineChars);
    }
    if (events.length >= WORKER_ADAPTER_LIMITS.maxEventsPerParse) {
      counts.dropped += 1;
      continue;
    }
    events.push(Object.freeze({ seq: events.length, ...lineEvent(d, body, counts) }));
  }
  return Object.freeze({ events: Object.freeze(events), counts: Object.freeze(counts) });
}

const SHELL_TOKENS = new Set([";", "&&", "||", "|", ">", ">>", "<", "`", "$("]);
const SPDX_RE = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;

export function checkAdapterConformance(descriptor) {
  const d = descriptor && typeof descriptor === "object" ? descriptor : {};
  const argvOk = Array.isArray(d.argvTemplate) && d.argvTemplate.length > 0
    && d.argvTemplate.every((p) => typeof p === "string" && p && !SHELL_TOKENS.has(p)
      && !p.includes("$(") && !p.includes("`"))
    && typeof d.binary === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(d.binary);
  const checks = [
    { id: "argv-array-no-shell", pass: argvOk,
      detail: argvOk ? "argv array, bare binary, no shell tokens" : "argv must be a string array with a bare binary name" },
    { id: "deadline-required", pass: d.deadlineRequired === true,
      detail: d.deadlineRequired === true ? "deadline required" : "unbounded workers refused" },
    { id: "env-allowlist",
      pass: Array.isArray(d.envAllowlist) && d.envAllowlist.length > 0
        && d.envAllowlist.every((k) => ENV_ALLOW_SET.has(k) && !isSecretKey(k)),
      detail: "env keys must come from the shared allowlist" },
    { id: "secret-ref-only", pass: d.secretDelivery === "vault-ref",
      detail: d.secretDelivery === "vault-ref" ? "secrets by vault ref only" : "secret values must never ride the plan/env" },
    { id: "output-parser-known", pass: ["jsonl", "text"].includes(d.outputFormat),
      detail: `outputFormat=${String(d.outputFormat)}` },
    { id: "license-declared",
      pass: typeof d.license === "string" && SPDX_RE.test(d.license),
      detail: `license=${String(d.license ?? "")}` },
    { id: "sandbox-profile",
      pass: d.sandbox?.network === "deny-default" && d.sandbox?.shell === false,
      detail: "network deny-default, no shell" },
  ];
  return Object.freeze({
    pass: checks.every((c) => c.pass),
    checks: Object.freeze(checks.map((c) => Object.freeze(c))),
  });
}

const TERMINAL = new Set(["CompletedUnverified", "Failed", "Uncertain", "Cancelled"]);
const NOT_FOUND = Object.freeze({ ok: false, error: "NOT_FOUND" });

function trackInFlight(session, type, toolCallId) {
  if (type === "tool_call") {
    if (toolCallId) session.inFlight.add(toolCallId);
    else session.inFlightAnonymous += 1;
  } else if (type === "tool_result") {
    if (toolCallId) session.inFlight.delete(toolCallId);
    else if (session.inFlightAnonymous > 0) session.inFlightAnonymous -= 1;
  }
}

function isDuplicateEvent(session, raw) {
  const clientEventId = typeof raw?.clientEventId === "string"
    && raw.clientEventId.length <= WORKER_ADAPTER_LIMITS.maxClientEventIdChars
    ? raw.clientEventId : null;
  if (!clientEventId) return false;
  if (session.seenClientIds.has(clientEventId)) return true;
  if (session.seenClientIds.size < WORKER_ADAPTER_LIMITS.maxDedupeIds) {
    session.seenClientIds.add(clientEventId);
  }
  return false;
}

function acceptEvent(session, raw) {
  const type = EVENT_TYPES.has(raw?.type) ? raw.type : "unknown";
  const toolCallId = typeof raw?.toolCallId === "string" && raw.toolCallId
    ? raw.toolCallId.slice(0, WORKER_ADAPTER_LIMITS.maxClientEventIdChars) : null;
  trackInFlight(session, type, toolCallId);
  session.events.push(Object.freeze({
    seq: session.nextSeq++, type, toolCallId,
    text: boundedText(raw?.text),
  }));
  if (session.events.length > WORKER_ADAPTER_LIMITS.maxRetainedEvents) {
    session.events.splice(
      0, session.events.length - WORKER_ADAPTER_LIMITS.maxRetainedEvents);
  }
  session.totalEvents += 1;
}

export function createWorkerSupervisor({ now = Date.now, maxSessions } = {}) {
  const cap = Number.isInteger(maxSessions) && maxSessions > 0
    ? Math.min(maxSessions, WORKER_ADAPTER_LIMITS.maxSessions)
    : WORKER_ADAPTER_LIMITS.maxSessions;
  const sessions = new Map();
  const counters = {
    capacityRefusals: 0, planRefusals: 0, terminalRefusals: 0,
    duplicateEvents: 0, invalidFinishes: 0,
  };
  let nextId = 1;

  function settle(session, state, reason) {
    session.state = state;
    session.reason = reason;
    session.endedAt = now();
    return { ok: true, id: session.id, state, reason };
  }

  return Object.freeze({
    startSession(plan) {
      const valid = plan && typeof plan === "object"
        && BY_ID.has(plan.adapterId)
        && Array.isArray(plan.argv) && plan.argv.length > 0
        && plan.argv.every((p) => typeof p === "string")
        && plan.shell !== true
        && Number.isInteger(plan.deadlineMs)
        && plan.deadlineMs >= WORKER_ADAPTER_LIMITS.minDeadlineMs
        && plan.deadlineMs <= WORKER_ADAPTER_LIMITS.maxDeadlineMs;
      if (!valid) {
        counters.planRefusals += 1;
        fail("INVALID_PLAN", "plan must come from buildLaunchPlan");
      }
      if (sessions.size >= cap) {
        counters.capacityRefusals += 1;
        fail("CAPACITY_EXCEEDED", "worker session capacity reached");
      }
      const startedAt = now();
      const session = {
        id: `worker-session-${nextId++}`,
        adapterId: plan.adapterId,
        state: "Running",
        reason: null,
        startedAt,
        deadlineAt: startedAt + plan.deadlineMs,
        lastHeartbeatAt: startedAt,
        endedAt: null,
        events: [],
        totalEvents: 0,
        duplicateEvents: 0,
        nextSeq: 0,
        seenClientIds: new Set(),
        inFlight: new Set(),
        inFlightAnonymous: 0,
      };
      sessions.set(session.id, session);
      return { ok: true, id: session.id, state: session.state, deadlineAt: session.deadlineAt };
    },

    ingestEvents(id, events) {
      const session = sessions.get(id);
      if (!session) return NOT_FOUND;
      if (TERMINAL.has(session.state)) {
        counters.terminalRefusals += 1;
        return { ok: false, error: "TERMINAL", state: session.state };
      }
      let accepted = 0;
      let duplicates = 0;
      for (const raw of Array.isArray(events) ? events : []) {
        if (isDuplicateEvent(session, raw)) {
          duplicates += 1;
          session.duplicateEvents += 1;
          counters.duplicateEvents += 1;
          continue;
        }
        acceptEvent(session, raw);
        accepted += 1;
      }
      return { ok: true, accepted, duplicates, totalEvents: session.totalEvents };
    },

    heartbeat(id) {
      const session = sessions.get(id);
      if (!session) return NOT_FOUND;
      if (TERMINAL.has(session.state)) {
        counters.terminalRefusals += 1;
        return { ok: false, error: "TERMINAL", state: session.state };
      }
      session.lastHeartbeatAt = now();
      return { ok: true, id, lastHeartbeatAt: session.lastHeartbeatAt };
    },

    tick() {
      const t = now();
      const expired = [];
      for (const session of sessions.values()) {
        if (session.state !== "Running" || t <= session.deadlineAt) continue;
        const inFlight = session.inFlight.size + session.inFlightAnonymous;
        expired.push(inFlight > 0
          ? settle(session, "Uncertain", "deadline-tool-in-flight")
          : settle(session, "Failed", "deadline"));
      }
      return expired;
    },

    finish(id, { exitCode, signal } = {}) {
      const session = sessions.get(id);
      if (!session) return NOT_FOUND;
      if (TERMINAL.has(session.state)) {
        counters.terminalRefusals += 1;
        return { ok: false, error: "TERMINAL", state: session.state };
      }
      if (typeof signal === "string" && signal) {
        return settle(session, "Uncertain", `signal:${signal.slice(0, 32)}`);
      }
      if (Number.isInteger(exitCode)) {
        return exitCode === 0
          ? settle(session, "CompletedUnverified", "exit-0-unverified")
          : settle(session, "Failed", `exit-${exitCode}`);
      }
      counters.invalidFinishes += 1;
      return { ok: false, error: "INVALID_FINISH" };
    },

    cancel(id) {
      const session = sessions.get(id);
      if (!session) return NOT_FOUND;
      if (TERMINAL.has(session.state)) {
        return { ok: true, id, state: session.state, reason: session.reason };
      }
      const inFlight = session.inFlight.size + session.inFlightAnonymous;
      return inFlight > 0
        ? settle(session, "Uncertain", "cancel-tool-in-flight")
        : settle(session, "Cancelled", "cancelled");
    },

    getSession(id) {
      const session = sessions.get(id);
      if (!session) return NOT_FOUND;
      return {
        ok: true,
        session: {
          id: session.id,
          adapterId: session.adapterId,
          state: session.state,
          reason: session.reason,
          startedAt: session.startedAt,
          deadlineAt: session.deadlineAt,
          lastHeartbeatAt: session.lastHeartbeatAt,
          endedAt: session.endedAt,
          totalEvents: session.totalEvents,
          retainedEvents: session.events.length,
          droppedEvents: session.totalEvents - session.events.length,
          duplicateEvents: session.duplicateEvents,
          inFlightToolCalls: session.inFlight.size + session.inFlightAnonymous,
          events: [...session.events],
        },
      };
    },

    counts() {
      return { sessions: sessions.size, ...counters };
    },
  });
}
