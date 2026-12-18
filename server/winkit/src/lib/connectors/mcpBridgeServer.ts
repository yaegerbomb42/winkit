/**
 * Server-side half of the MCP bridge: bearer-token storage, the local daemon
 * client and the Winkit tool handlers.
 *
 * Boundaries:
 *  - The bridge is a local-install feature. In hosted mode it is unavailable,
 *    so the admin-only Oracle VPS compute is never reachable through it.
 *  - The daemon client only ever targets loopback (the local-pair exchange);
 *    no WINKIT_VPS_URL is consulted here.
 *  - Workspace ids are validated before they name a container or directory.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { workspaceMountDir } from "@/lib/catalog-security";
import { detectDevPorts } from "@/lib/preview";
import { hostedMode } from "@/lib/providers/probe";
import { exchangeLocalPairSecret, localDaemonPort, readLocalPairSecret } from "@/lib/server/local-pair";
import { listCustomSkills } from "@/lib/server/skills-store";
import { winkitHome, writePrivateFile } from "@/lib/server/vault";
import { STARTER_SKILLS } from "@/lib/skills";
import { BRIDGE_TOOL_DEFS, MCP_BRIDGE_TOKEN_FILE, redactSecretText, type McpTool, type McpToolResult } from "./mcpBridge";

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
export const BRIDGE_WORKSPACE_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const BRIDGE_CONTAINER_PREFIX = "winkit-vm-";

/** The bridge is for local installs: hosted deployments never expose it. */
export function bridgeAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return !hostedMode(env);
}

export function bridgeWorkspaceId(raw: unknown, fallback = "default"): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  return BRIDGE_WORKSPACE_RE.test(id) ? id : fallback;
}

/* ───────────── bearer token ───────────── */

export type McpBridgeToken = { token: string; createdAt: string; rotatedAt?: string };

export function bridgeTokenPath(home: string = winkitHome()): string {
  return path.join(home, MCP_BRIDGE_TOKEN_FILE);
}

export function readBridgeToken(home: string = winkitHome()): McpBridgeToken | null {
  try {
    const j = JSON.parse(fs.readFileSync(bridgeTokenPath(home), "utf8")) as Partial<McpBridgeToken>;
    if (typeof j.token !== "string" || !TOKEN_RE.test(j.token)) return null;
    return { token: j.token, createdAt: typeof j.createdAt === "string" ? j.createdAt : new Date(0).toISOString(), ...(typeof j.rotatedAt === "string" ? { rotatedAt: j.rotatedAt } : {}) };
  } catch {
    return null;
  }
}

function newToken(previous?: McpBridgeToken | null): McpBridgeToken {
  const now = new Date().toISOString();
  return {
    token: crypto.randomBytes(32).toString("base64url"),
    createdAt: previous?.createdAt ?? now,
    ...(previous ? { rotatedAt: now } : {}),
  };
}

/** Reads the token, creating one (0600) on first use. */
export function ensureBridgeToken(home: string = winkitHome()): McpBridgeToken {
  const existing = readBridgeToken(home);
  if (existing) return existing;
  const created = newToken(null);
  writePrivateFile(bridgeTokenPath(home), JSON.stringify(created, null, 2));
  return created;
}

export function rotateBridgeToken(home: string = winkitHome()): McpBridgeToken {
  const next = newToken(readBridgeToken(home));
  writePrivateFile(bridgeTokenPath(home), JSON.stringify(next, null, 2));
  return next;
}

/* ───────────── local daemon (loopback only) ───────────── */

export type LocalDaemonTarget = { base: string; token: string };

let cachedLocal: { target: LocalDaemonTarget; at: number } | null = null;
const LOCAL_TOKEN_CACHE_MS = 10 * 60_000;

/**
 * Exchanges the host-only local-pair secret for a scoped daemon session.
 * Returns null when the daemon is not running; never falls back to the VPS.
 */
export async function localDaemon(opts: { port?: number; now?: () => number; cacheMs?: number } = {}): Promise<LocalDaemonTarget | null> {
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? LOCAL_TOKEN_CACHE_MS;
  if (cachedLocal && now() - cachedLocal.at < cacheMs) return cachedLocal.target;
  const secret = readLocalPairSecret();
  if ("error" in secret) return null;
  const exchanged = await exchangeLocalPairSecret(secret.secret, opts.port ?? localDaemonPort());
  if ("error" in exchanged) return null;
  const target = { base: `http://127.0.0.1:${opts.port ?? localDaemonPort()}`, token: exchanged.token };
  cachedLocal = { target, at: now() };
  return target;
}

/** Clears the cached local daemon session (tests / after a 401). */
export function resetLocalDaemonCache(): void {
  cachedLocal = null;
}

export type DaemonReply = { ok: boolean; status: number; body: unknown; error?: string };

/** Workspace-scoped call against the local daemon, or a structured offline error. */
export async function localDaemonRequest(
  pathname: string,
  init: { method?: string; body?: unknown; workspaceId?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<DaemonReply> {
  const target = await localDaemon();
  if (!target) return { ok: false, status: 0, body: null, error: "Winkit daemon is not running on this machine" };
  const fetchImpl = init.fetchImpl ?? fetch;
  const rawTimeout = Number(init.timeoutMs ?? 30_000);
  const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(180_000, Math.max(1_000, rawTimeout)) : 30_000;
  try {
    const r = await fetchImpl(target.base + pathname, {
      method: init.method ?? "GET",
      headers: {
        authorization: "Bearer " + target.token,
        "content-type": "application/json",
        "x-winkit-workspace": bridgeWorkspaceId(init.workspaceId),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) resetLocalDaemonCache();
      return { ok: false, status: r.status, body, error: typeof (body as { error?: unknown })?.error === "string" ? redactSecretText((body as { error: string }).error, 300) || `daemon returned HTTP ${r.status}` : `daemon returned HTTP ${r.status}` };
    }
    return { ok: true, status: r.status, body };
  } catch {
    return { ok: false, status: 0, body: null, error: "Winkit daemon is unreachable" };
  }
}

/* ───────────── VM command execution ───────────── */

export type VmExecResult = {
  ok: boolean;
  workspaceId: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  error?: string;
};

/**
 * Runs a command in the workspace container as the unprivileged `winkit` user,
 * exactly like the daemon's own run path (docker exec -u winkit -w /workspace).
 */
export function vmExec(
  workspaceId: string,
  command: string,
  opts: { timeoutMs?: number; docker?: string; maxBytes?: number } = {},
): Promise<VmExecResult> {
  const ws = bridgeWorkspaceId(workspaceId, "");
  const base = { workspaceId: ws, exitCode: null as number | null, stdout: "", stderr: "", truncated: false };
  if (!ws) return Promise.resolve({ ...base, ok: false, error: "invalid workspace id" });
  if (typeof command !== "string") return Promise.resolve({ ...base, ok: false, error: "command must be a string" });
  const cmd = command;
  if (!cmd.trim()) return Promise.resolve({ ...base, ok: false, error: "command is required" });
  if (cmd.length > 8000) return Promise.resolve({ ...base, ok: false, error: "command is too long (max 8000 chars)" });
  const timeout = Math.min(300_000, Math.max(1_000, Number(opts.timeoutMs) || 60_000));
  const maxBuffer = Math.max(64 * 1024, opts.maxBytes ?? 1024 * 1024);
  return new Promise((resolve) => {
    execFile(
      opts.docker ?? "docker",
      ["exec", "-u", "winkit", "-w", "/workspace", BRIDGE_CONTAINER_PREFIX + ws, "sh", "-lc", cmd],
      { timeout, maxBuffer, encoding: "utf8" },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        const out = String(stdout ?? "");
        const errOut = String(stderr ?? "");
        const exitCode = e ? (typeof e.code === "number" ? e.code : null) : 0;
        const notFound = !!e && e.code === "ENOENT";
        resolve({
          ok: !e,
          ...base,
          exitCode,
          stdout: out,
          stderr: errOut,
          truncated: out.length + errOut.length >= maxBuffer,
          ...(e
            ? { error: notFound ? "docker is not available on this machine" : e.killed ? "command timed out after " + timeout + "ms" : "command exited with code " + (exitCode ?? "unknown") }
            : {}),
        });
      },
    );
  });
}

/* ───────────── workspace memory search ───────────── */

export type WorkspaceMemoryHit = { source: string; line: number; text: string; score: number };

const MEMORY_FILE_RE = /\.(md|markdown|txt|json|jsonl)$/i;

function flattenStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) flattenStrings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) flattenStrings(v, out);
}

/** Memory files larger than this are skipped; search never buffers unbounded reads. */
const MEMORY_MAX_FILE_BYTES = 4 * 1024 * 1024;

function memoryLines(file: string): string[] {
  let text = "";
  try {
    if (fs.statSync(file).size > MEMORY_MAX_FILE_BYTES) return [];
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  if (/\.jsonl?$/i.test(file)) {
    try {
      const flat: string[] = [];
      flattenStrings(JSON.parse(text), flat);
      return flat.flatMap((s) => s.split("\n"));
    } catch {
      /* fall through to raw lines */
    }
  }
  return text.split("\n");
}

function collectMemoryFiles(root: string, maxFiles: number): string[] {
  const out: string[] = [];
  let rootReal = "";
  try {
    rootReal = fs.realpathSync(root);
  } catch {
    return out;
  }
  const push = (file: string) => {
    if (out.length >= maxFiles) return;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MEMORY_MAX_FILE_BYTES) return;
      // A workspace-writable symlink must never lead the host-side search outside the workspace.
      const real = fs.realpathSync(file);
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return;
      out.push(file);
    } catch {
      /* missing or unreadable files are simply not collected */
    }
  };
  push(path.join(root, "WINKIT_MEMORY.md"));
  push(path.join(root, ".winkit", "stm.json"));
  const dirs = [path.join(root, ".winkit", "memory")];
  for (const dir of dirs) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= maxFiles) break;
      if (entry.isFile() && MEMORY_FILE_RE.test(entry.name)) push(path.join(dir, entry.name));
    }
  }
  return out;
}

/**
 * Searches the workspace's on-disk memory: long-term memory, the short-term
 * scratchpad and .winkit/memory notes. Pure read-only, capped in size.
 */
export function searchWorkspaceMemory(
  workspaceId: string,
  query: string,
  opts: { limit?: number; home?: string; maxFiles?: number; maxLineChars?: number } = {},
): { workspaceId: string; query: string; root: string; files: string[]; hits: WorkspaceMemoryHit[] } {
  const ws = bridgeWorkspaceId(workspaceId);
  const root = workspaceMountDir(ws, opts.home ?? winkitHome());
  const q = String(query ?? "").trim().slice(0, 500);
  const tokens = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  if (!q || !tokens.length) return { workspaceId: ws, query: q, root, files: [], hits: [] };
  const files = collectMemoryFiles(root, Math.max(1, opts.maxFiles ?? 40));
  const phrase = q.toLowerCase();
  const maxChars = Math.max(80, opts.maxLineChars ?? 500);
  const hits: WorkspaceMemoryHit[] = [];
  for (const file of files) {
    const lines = memoryLines(file);
    lines.forEach((raw, index) => {
      const line = raw.trim();
      if (!line) return;
      const lower = line.toLowerCase();
      let score = 0;
      for (const t of tokens) if (lower.includes(t)) score++;
      if (score && lower.includes(phrase)) score += 3;
      if (!score) return;
      hits.push({ source: path.relative(root, file).split(path.sep).join("/"), line: index + 1, text: line.length > maxChars ? line.slice(0, maxChars - 1) + "…" : line, score });
    });
  }
  hits.sort((a, b) => b.score - a.score || a.source.localeCompare(b.source) || a.line - b.line);
  return { workspaceId: ws, query: q, root, files: files.map((f) => path.relative(root, f).split(path.sep).join("/")), hits: hits.slice(0, Math.min(50, Math.max(1, opts.limit ?? 10))) };
}

/* ───────────── skills, preview, checkpoints ───────────── */

export type BridgeSkill = { id: string; name: string; description: string; source: "custom" | "starter"; tags: string[] };

export function bridgeSkillCatalog(workspaceId: string, home?: string): { workspaceId: string; skills: BridgeSkill[] } {
  const ws = bridgeWorkspaceId(workspaceId);
  const custom = listCustomSkills(ws, home).map((s) => ({ id: "skill:" + s.slug, name: s.name, description: s.description, source: "custom" as const, tags: s.tags }));
  const starters = STARTER_SKILLS.map((s) => ({ id: "starter:" + s.slug, name: s.name, description: s.description, source: "starter" as const, tags: s.tags }));
  return { workspaceId: ws, skills: [...custom, ...starters] };
}

export type BridgePreviewStatus = { available: boolean; workspaceId: string; ports: { port: number; label: string; known: boolean }[]; error?: string };

export async function bridgePreviewStatus(workspaceId: string): Promise<BridgePreviewStatus> {
  const ws = bridgeWorkspaceId(workspaceId);
  const r = await localDaemonRequest(`/workspaces/${encodeURIComponent(ws)}/preview/ports`, { workspaceId: ws });
  if (!r.ok) return { available: false, workspaceId: ws, ports: [], error: r.error ?? "preview unavailable" };
  const j = (r.body ?? {}) as { ports?: { port?: number }[]; unavailable?: string };
  if (j.unavailable) return { available: false, workspaceId: ws, ports: [], error: j.unavailable };
  const listening = (j.ports ?? []).map((p) => Number(p.port)).filter((p) => Number.isInteger(p));
  return { available: true, workspaceId: ws, ports: detectDevPorts(listening) };
}

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export async function bridgeCheckpointCreate(workspaceId: string): Promise<{ ok: boolean; workspaceId: string; snapshot?: unknown; error?: string }> {
  const ws = bridgeWorkspaceId(workspaceId);
  const r = await localDaemonRequest(`/workspaces/${encodeURIComponent(ws)}/workspace/checkpoint`, { method: "POST", body: {}, workspaceId: ws, timeoutMs: 60_000 });
  return r.ok ? { ok: true, workspaceId: ws, snapshot: r.body } : { ok: false, workspaceId: ws, error: r.error };
}

export async function bridgeCheckpointDiff(workspaceId: string, input: { from: string; to?: string; path?: string }): Promise<{ ok: boolean; workspaceId: string; diff?: unknown; error?: string }> {
  const ws = bridgeWorkspaceId(workspaceId);
  const from = String(input.from ?? "").trim();
  const to = String(input.to ?? "").trim();
  if (!SHA_RE.test(from)) return { ok: false, workspaceId: ws, error: "from must be a checkpoint sha" };
  if (to && !SHA_RE.test(to)) return { ok: false, workspaceId: ws, error: "to must be a checkpoint sha" };
  if (input.path !== undefined && String(input.path).length > 1024) return { ok: false, workspaceId: ws, error: "path is too long (max 1024 chars)" };
  const q = new URLSearchParams({ from });
  if (to) q.set("to", to);
  if (input.path) q.set("path", String(input.path));
  const r = await localDaemonRequest(`/workspaces/${encodeURIComponent(ws)}/workspace/diff?${q}`, { workspaceId: ws });
  return r.ok ? { ok: true, workspaceId: ws, diff: r.body } : { ok: false, workspaceId: ws, error: r.error };
}

export async function bridgeCheckpointRollback(workspaceId: string, targetSha: string): Promise<{ ok: boolean; workspaceId: string; result?: unknown; error?: string }> {
  const ws = bridgeWorkspaceId(workspaceId);
  const sha = String(targetSha ?? "").trim();
  if (!SHA_RE.test(sha)) return { ok: false, workspaceId: ws, error: "targetSha must be a checkpoint sha" };
  const r = await localDaemonRequest(`/workspaces/${encodeURIComponent(ws)}/workspace/rollback`, { method: "POST", body: { targetSha: sha }, workspaceId: ws, timeoutMs: 120_000 });
  return r.ok ? { ok: true, workspaceId: ws, result: r.body } : { ok: false, workspaceId: ws, error: r.error };
}

/* ───────────── tool wiring ───────────── */

function toolResult(value: unknown, isError = false): McpToolResult {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) };
}

/**
 * Maps the shared tool catalog to real handlers. `defaultWorkspaceId` comes
 * from the MCP request (URL or header); each call may override it.
 */
export function createWinkitBridgeTools(defaultWorkspaceId = "default"): McpTool[] {
  const def = (name: string) => BRIDGE_TOOL_DEFS.find((d) => d.name === name)!;
  const ws = (args: Record<string, unknown>) => bridgeWorkspaceId(args.workspaceId ?? defaultWorkspaceId);
  return [
    {
      definition: def("winkit_vm_exec"),
      handler: async (args) => {
        const r = await vmExec(ws(args), String(args.command ?? ""), { timeoutMs: Number(args.timeoutMs) || undefined });
        return toolResult(r, !r.ok);
      },
    },
    {
      definition: def("winkit_checkpoint_create"),
      handler: async (args) => {
        const r = await bridgeCheckpointCreate(ws(args));
        return toolResult(r, !r.ok);
      },
    },
    {
      definition: def("winkit_checkpoint_diff"),
      handler: async (args) => {
        const r = await bridgeCheckpointDiff(ws(args), { from: String(args.from ?? ""), to: args.to === undefined ? undefined : String(args.to), path: args.path === undefined ? undefined : String(args.path) });
        return toolResult(r, !r.ok);
      },
    },
    {
      definition: def("winkit_checkpoint_rollback"),
      handler: async (args) => {
        const r = await bridgeCheckpointRollback(ws(args), String(args.targetSha ?? ""));
        return toolResult(r, !r.ok);
      },
    },
    {
      definition: def("winkit_memory_search"),
      handler: async (args) => {
        const r = searchWorkspaceMemory(ws(args), String(args.query ?? ""), { limit: Number(args.limit) || undefined });
        return toolResult(r, false);
      },
    },
    {
      definition: def("winkit_preview_status"),
      handler: async (args) => {
        const r = await bridgePreviewStatus(ws(args));
        return toolResult(r, false);
      },
    },
    {
      definition: def("winkit_skill_catalog"),
      handler: async (args) => toolResult(bridgeSkillCatalog(ws(args)), false),
    },
  ];
}
