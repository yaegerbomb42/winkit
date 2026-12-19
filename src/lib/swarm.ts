/**
 * Multi-model parallel worktree swarm coordinator.
 *
 * Server-side machinery (git worktrees, state persistence, diff/spec-lock
 * checks, verification gate, merge sequencing) plus the pure planning logic
 * shared with tests. The browser panel dispatches lane runs through the
 * existing daemon detached-run machinery; this module owns everything that
 * must be enforced host-side before code can merge.
 *
 * Lane worktrees live at <workspace>/.winkit/swarm/<runId>/<laneId> on
 * branches swarm/<runId>/<laneId>. State is persisted beside them in
 * state.json so a page reload (or app restart) recovers the swimlanes.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectVerifyCommands,
  diffEscapesScope,
  findScopeOverlaps,
  gateCompletionDecision,
  normalizeMaxRetries,
  normalizeScopePath,
  packageRepairPrompt,
  runVerificationGate,
  type ScopeOverlap,
  type VerifyCommand,
  type VerifyGateResult,
} from "./verifyGate";
import { dependencyClosedEligibility, isCommitSha, type IntegrationAttempt } from "./swarmIntegration";

export type SwarmModel = { profileId?: string | null; providerLabel: string; model: string };
export type SwarmLaneKind = "implementation" | "review";
export type SwarmLaneStatus =
  | "queued"
  | "running"
  | "paused"
  | "cancelled"
  | "done"
  | "failed"
  | "blocked-by-gate"
  | "merged";

export type SwarmLanePlan = {
  id: string;
  title: string;
  brief: string;
  scope: string[];
  model: SwarmModel;
  dependsOn: string[];
  kind: SwarmLaneKind;
};

export type SwarmDiffSummary = {
  files: string[];
  insertions: number;
  deletions: number;
  dirty: boolean;
};

export type SwarmLane = SwarmLanePlan & {
  status: SwarmLaneStatus;
  branch: string;
  worktreeRel: string;
  daemonRunId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  elapsedMs: number;
  diff: SwarmDiffSummary;
  gate: VerifyGateResult | null;
  repairAttempts: number;
  repairPrompt: string | null;
  scopeEscapes: string[];
  commitSha: string | null;
  error: string | null;
  mergedAt: string | null;
};

export type SwarmRunStatus = "planned" | "running" | "blocked" | "partial" | "merged" | "cancelled";

export type SwarmMergeReport = {
  merged: string[];
  blocked: { laneId: string; reason: string }[];
  conflictLaneId: string | null;
  integration?: IntegrationAttempt | null;
  message: string;
  at: string;
};

export type SwarmRun = {
  id: string;
  owner: string;
  workspaceId: string;
  goal: string;
  targetBranch: string;
  baseSha: string;
  status: SwarmRunStatus;
  maxVerifyRetries: number;
  lanes: SwarmLane[];
  overlaps: ScopeOverlap[];
  mergeReport: SwarmMergeReport | null;
  createdAt: string;
  updatedAt: string;
};

export class SwarmError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const RUN_ID_RE = /^[a-z0-9][a-z0-9-]{5,47}$/;
const LANE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const IGNORED_DIFF_PREFIXES = [".winkit/swarm/", "node_modules/", ".next/"];

export const isSwarmRunId = (id: unknown): id is string => typeof id === "string" && RUN_ID_RE.test(id);
export const isSwarmLaneId = (id: unknown): id is string => typeof id === "string" && LANE_ID_RE.test(id);

export function slugifyLaneId(value: string, fallback: string): string {
  const slug = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return LANE_ID_RE.test(slug) ? slug : fallback;
}

/** Host directory for a workspace id; mirrors the daemon's legacy-default fallback. */
export function swarmWorkspaceRoot(workspaceId: string, home = process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit")): string {
  if (!WORKSPACE_ID_RE.test(workspaceId)) throw new SwarmError(400, "invalid workspace id");
  const root = path.join(home, "workspaces", workspaceId);
  if (workspaceId === "default" && !fs.existsSync(root) && fs.existsSync(path.join(home, "workspace"))) {
    return path.join(home, "workspace");
  }
  return root;
}

/* ───────────────────────── planning / partitioning ───────────────────────── */

const cleanText = (value: unknown, max: number): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function normalizeSwarmModel(input: unknown, fallback: SwarmModel): SwarmModel {
  const m = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  return {
    profileId: typeof m.profileId === "string" && m.profileId ? m.profileId.slice(0, 128) : fallback.profileId ?? null,
    providerLabel: cleanText(m.providerLabel, 80) || fallback.providerLabel,
    model: cleanText(m.model, 160) || fallback.model,
  };
}

/** Sanitizes one ownership scope glob; returns null for anything unsafe or meaningless. */
export function sanitizeScope(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const scope = normalizeScopePath(value);
  if (!scope || scope.startsWith("/") || scope.split("/").includes("..")) return null;
  if (scope === ".git" || scope.startsWith(".git/")) return null;
  if (scope === ".winkit/swarm" || scope.startsWith(".winkit/swarm/")) return null;
  if (/[\0\\]/.test(scope)) return null;
  return scope.slice(0, 240);
}

export function normalizeLanePlans(input: unknown, defaults: { implementation: SwarmModel; review: SwarmModel }): SwarmLanePlan[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > 4) {
    throw new SwarmError(400, "a swarm plan needs 2–4 lanes");
  }
  const used = new Set<string>();
  const lanes = input.map((raw, i) => {
    const lane = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const baseId = slugifyLaneId(typeof lane.id === "string" ? lane.id : typeof lane.title === "string" ? lane.title : "", `lane-${i + 1}`);
    let id = baseId;
    for (let n = 2; used.has(id); n++) {
      if (n > 99) throw new SwarmError(400, `too many lanes named "${baseId}"`);
      const suffix = `-${n}`;
      id = `${baseId.slice(0, 32 - suffix.length).replace(/-+$/, "")}${suffix}`;
    }
    used.add(id);
    const kind: SwarmLaneKind = lane.kind === "review" ? "review" : "implementation";
    const scope = [...new Set((Array.isArray(lane.scope) ? lane.scope : []).map(sanitizeScope).filter((s): s is string => !!s))].slice(0, 24);
    if (!scope.length) throw new SwarmError(400, `lane "${id}" needs at least one file-ownership scope`);
    return {
      id,
      title: cleanText(lane.title, 120) || `Lane ${i + 1}`,
      brief: String(lane.brief ?? "").trim().slice(0, 4000),
      scope,
      model: normalizeSwarmModel(lane.model, kind === "review" ? defaults.review : defaults.implementation),
      dependsOn: [...new Set((Array.isArray(lane.dependsOn) ? lane.dependsOn : []).filter((d): d is string => typeof d === "string"))],
      kind,
    } satisfies SwarmLanePlan;
  });
  for (const lane of lanes) {
    for (const dep of lane.dependsOn) {
      if (dep === lane.id) throw new SwarmError(400, `lane "${lane.id}" depends on itself`);
      if (!used.has(dep)) throw new SwarmError(400, `lane "${lane.id}" depends on unknown lane "${dep}"`);
    }
  }
  // Cycle check via the same topological walk merge sequencing uses.
  topologicalLaneOrder(lanes);
  return lanes;
}

/**
 * Deterministic goal decomposition into 2–4 ownership-partitioned lanes.
 * Cheap/implementation models take the build lanes; the strong model takes
 * the review/integration lane, which depends on every implementation lane.
 * The panel lets the user edit titles, scopes, and models before launch.
 */
export function planSwarmGoal(
  goal: string,
  opts: { laneCount?: number; implementation: SwarmModel; review: SwarmModel },
): SwarmLanePlan[] {
  const cleanGoal = String(goal || "").trim().slice(0, 4000);
  if (!cleanGoal) throw new SwarmError(400, "a swarm goal is required");
  const count = Math.min(4, Math.max(2, Math.floor(Number(opts.laneCount) || 3)));
  const impl = (id: string, title: string, scope: string[], focus: string): SwarmLanePlan => ({
    id,
    title,
    brief: `${focus}\n\nGoal: ${cleanGoal}\nStay inside your file-ownership boundary (${scope.join(", ")}). Run the repo's verification commands before finishing.`,
    scope,
    model: opts.implementation,
    dependsOn: [],
    kind: "implementation",
  });
  const review = (dependsOn: string[]): SwarmLanePlan => ({
    id: "review",
    title: "Review & integration",
    brief:
      `Review the implementation lanes' diffs against the goal, add or repair tests, and flag spec-lock or correctness problems. ` +
      `Inspect sibling branches with git diff against the base commit; do not rewrite their implementation files.\n\nGoal: ${cleanGoal}`,
    scope: ["tests/**", "docs/**"],
    model: opts.review,
    dependsOn,
    kind: "review",
  });
  if (count === 2) {
    return [
      impl("core", "Core implementation", ["src/**", "public/**"], "Implement the goal end to end in the application code."),
      review(["core"]),
    ];
  }
  if (count === 3) {
    return [
      impl("core", "Core & API", ["src/lib/**", "src/app/api/**", "public/**"], "Implement the core logic and API surface for the goal."),
      impl("ui", "UI & experience", ["src/components/**", "src/app/page.tsx", "src/app/layout.tsx", "src/app/globals.css"], "Implement the user-facing experience for the goal. Do not edit src/app/api/** (owned by the core lane)."),
      review(["core", "ui"]),
    ];
  }
  return [
    impl("core", "Core logic", ["src/lib/**"], "Implement the core logic for the goal."),
    impl("api", "API surface", ["src/app/api/**", "public/**"], "Implement the API/daemon surface for the goal."),
    impl("ui", "UI & experience", ["src/components/**", "src/app/page.tsx", "src/app/layout.tsx", "src/app/globals.css"], "Implement the user-facing experience. Do not edit src/app/api/** (owned by the API lane)."),
    review(["core", "api", "ui"]),
  ];
}

/** Dependency-first lane order; throws on a dependency cycle. */
export function topologicalLaneOrder(lanes: readonly { id: string; dependsOn: readonly string[] }[]): string[] {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  const order: string[] = [];
  const visit = (id: string) => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new SwarmError(400, `lane dependency cycle at "${id}"`);
    const lane = byId.get(id);
    if (!lane) return;
    visiting.add(id);
    for (const dep of lane.dependsOn) visit(dep);
    visiting.delete(id);
    done.add(id);
    order.push(id);
  };
  for (const lane of lanes) visit(lane.id);
  return order;
}

export type MergePlan = {
  order: string[];
  blockers: { laneId: string; reason: string }[];
  actualOverlaps: { file: string; lanes: string[] }[];
};

/**
 * Merge-order safety: only gate-passed done lanes merge, dependencies first,
 * and any actual file overlap between mergeable lanes blocks the whole merge
 * (spec-lock) rather than letting git sort it out silently.
 */
export function planMerge(lanes: readonly SwarmLane[]): MergePlan {
  const blockers: { laneId: string; reason: string }[] = [];
  const eligible = new Set<string>();
  for (const lane of lanes) {
    if (lane.status === "merged") continue;
    if (lane.status !== "done") {
      blockers.push({ laneId: lane.id, reason: `lane is ${lane.status}, not done` });
      continue;
    }
    const decision = gateCompletionDecision(lane.gate);
    if (!decision.canComplete) {
      blockers.push({ laneId: lane.id, reason: decision.reason });
      continue;
    }
    if (lane.scopeEscapes.length) {
      blockers.push({ laneId: lane.id, reason: `diff escapes ownership scope: ${lane.scopeEscapes.join(", ")}` });
      continue;
    }
    if (!lane.commitSha) {
      blockers.push({ laneId: lane.id, reason: "no verified commit SHA bound to the gate result" });
      continue;
    }
    eligible.add(lane.id);
  }
  // Dependency closure in topological order: a failed ancestor blocks every
  // downstream dependent regardless of input array order.
  const closure = dependencyClosedEligibility(lanes, eligible, topologicalLaneOrder(lanes));
  blockers.push(...closure.blockers);
  eligible.clear();
  for (const id of closure.order) eligible.add(id);
  const byFile = new Map<string, string[]>();
  for (const lane of lanes) {
    if (!eligible.has(lane.id)) continue;
    for (const file of lane.diff.files) byFile.set(file, [...(byFile.get(file) ?? []), lane.id]);
  }
  const actualOverlaps = [...byFile.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([file, ids]) => ({ file, lanes: ids }))
    .sort((a, b) => a.file.localeCompare(b.file));
  if (actualOverlaps.length) {
    for (const overlap of actualOverlaps) {
      for (const laneId of overlap.lanes) {
        if (eligible.has(laneId)) blockers.push({ laneId, reason: `actual diff overlap on ${overlap.file} with ${overlap.lanes.filter((x) => x !== laneId).join(", ")}` });
      }
    }
    return { order: [], blockers, actualOverlaps };
  }
  const order = topologicalLaneOrder(lanes).filter((id) => eligible.has(id));
  return { order, blockers, actualOverlaps };
}

/* ───────────────────────── host coordinator ───────────────────────── */

export type SwarmExecResult = { exitCode: number | null; stdout: string; stderr: string };
export type SwarmExec = (command: string, args: string[], cwd: string, timeoutMs?: number) => Promise<SwarmExecResult>;

const verificationEnvironment = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const count = Number(env.GIT_CONFIG_COUNT);
  const safeDirectories = Number.isSafeInteger(count) && count > 0
    ? Object.keys(env)
        .flatMap((name) => {
          const match = /^GIT_CONFIG_KEY_(\d+)$/i.exec(name);
          if (!match) return [];
          const index = Number(match[1]);
          const value = env[`GIT_CONFIG_VALUE_${match[1]}`];
          return index < count && env[name]?.toLowerCase() === "safe.directory" && value !== undefined ? [{ index, value }] : [];
        })
        .sort((a, b) => a.index - b.index)
        .map(({ value }) => value)
    : [];
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_/i.test(key) || /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) delete env[key];
  }
  if (safeDirectories.length) {
    env.GIT_CONFIG_COUNT = String(safeDirectories.length);
    safeDirectories.forEach((value, index) => {
      env[`GIT_CONFIG_KEY_${index}`] = "safe.directory";
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
  }
  return env;
};

/**
 * Private-copy fallback for lane provisioning: copies the workspace install
 * into a lane as real files (never symlinks, never hardlinks). Injectable so
 * tests can force the bounded-install fallback; the default is Node's own
 * recursive copy, which does not depend on platform cp flag compatibility.
 */
export type SwarmCopyModules = (src: string, dst: string) => Promise<boolean>;

export const defaultCopyModules: SwarmCopyModules = async (src, dst) => {
  try {
    await fs.promises.cp(src, dst, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    return fs.existsSync(dst);
  } catch {
    return false;
  }
};

const defaultExec: SwarmExec = (command, args, cwd, timeoutMs = 120_000) =>
  new Promise((resolve) => {
    // Verification commands run repo code: strip credential-shaped env vars so
    // a check script can never read host tokens out of the app server process.
    // Keep only safe.directory from indexed Git config; entries can otherwise
    // carry credential headers or helpers into repo-controlled checks.
    const env = verificationEnvironment();
    execFile(command, args, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : err ? null : 0;
      resolve({ exitCode: code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

const nowIso = () => new Date().toISOString();
const emptyDiff = (): SwarmDiffSummary => ({ files: [], insertions: 0, deletions: 0, dirty: false });

export class SwarmCoordinator {
  readonly root: string;
  private exec: SwarmExec;
  private copyModules: SwarmCopyModules;
  /** Shared across coordinator instances in this process, keyed root+run. */
  private static locks = new Map<string, Promise<unknown>>();

  constructor(root: string, opts: { exec?: SwarmExec; copyModules?: SwarmCopyModules } = {}) {
    this.root = path.resolve(root);
    this.exec = opts.exec ?? defaultExec;
    this.copyModules = opts.copyModules ?? defaultCopyModules;
  }

  private swarmDir(runId: string): string {
    if (!isSwarmRunId(runId)) throw new SwarmError(400, "invalid swarm run id");
    const dir = path.resolve(this.root, ".winkit", "swarm", runId);
    if (!dir.startsWith(path.resolve(this.root, ".winkit", "swarm") + path.sep)) throw new SwarmError(400, "invalid swarm path");
    return dir;
  }

  private stateFile(runId: string): string {
    return path.join(this.swarmDir(runId), "state.json");
  }

  private async git(args: string[], cwd = this.root, timeoutMs?: number): Promise<SwarmExecResult> {
    return this.exec("git", args, cwd, timeoutMs);
  }

  private async gitOk(args: string[], cwd = this.root): Promise<string> {
    const r = await this.git(args, cwd);
    if (r.exitCode !== 0) throw new SwarmError(409, `git ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}`);
    return r.stdout.trim();
  }

  /** Serializes mutations per run so concurrent API calls cannot corrupt state. */
  private async withLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const key = `${this.root}\0${runId}`;
    const prior = SwarmCoordinator.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const chained = prior.then(() => gate);
    SwarmCoordinator.locks.set(key, chained);
    await prior.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      // Release the lock entry when nobody queued behind us.
      if (SwarmCoordinator.locks.get(key) === chained) SwarmCoordinator.locks.delete(key);
    }
  }

  private save(run: SwarmRun): SwarmRun {
    run.updatedAt = nowIso();
    const file = this.stateFile(run.id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(run, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return run;
  }

  load(runId: string, owner?: string): SwarmRun {
    let raw: string;
    try {
      raw = fs.readFileSync(this.stateFile(runId), "utf8");
    } catch {
      throw new SwarmError(404, "swarm run not found");
    }
    const run = JSON.parse(raw) as SwarmRun;
    if (owner !== undefined && run.owner !== owner) throw new SwarmError(404, "swarm run not found");
    return run;
  }

  list(owner: string): SwarmRun[] {
    const base = path.join(this.root, ".winkit", "swarm");
    let names: string[] = [];
    try {
      names = fs.readdirSync(base).filter(isSwarmRunId);
    } catch {
      return [];
    }
    return names
      .map((id) => {
        try {
          return this.load(id, owner);
        } catch {
          return null;
        }
      })
      .filter((r): r is SwarmRun => !!r)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20);
  }

  private async assertGitWorkspace(): Promise<{ branch: string; head: string }> {
    if (!fs.existsSync(this.root)) throw new SwarmError(409, "workspace directory does not exist on this host");
    const top = await this.git(["rev-parse", "--show-toplevel"]);
    if (top.exitCode !== 0) throw new SwarmError(409, "workspace is not a git repository; swarm worktrees need a repo with at least one commit");
    // Compare canonical paths: git reports the physical toplevel, while the
    // workspace may be addressed through a symlink (macOS /var → /private/var,
    // a linked checkout, a mounted volume). A lexical compare rejects a valid repo.
    const topDir = top.stdout.trim();
    let sameRoot = false;
    try {
      sameRoot = fs.realpathSync(topDir) === fs.realpathSync(this.root);
    } catch {
      sameRoot = path.resolve(topDir) === this.root;
    }
    if (!sameRoot) {
      throw new SwarmError(409, "workspace root is not the git repository root");
    }
    const head = await this.git(["rev-parse", "HEAD"]);
    if (head.exitCode !== 0) throw new SwarmError(409, "workspace repo has no commits yet");
    const branch = (await this.gitOk(["branch", "--show-current"])) || "HEAD";
    return { branch, head: head.stdout.trim() };
  }

  private async dirtyFiles(cwd = this.root): Promise<string[]> {
    const r = await this.git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], cwd);
    if (r.exitCode !== 0) {
      throw new SwarmError(409, `git status failed in ${cwd}: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
    }
    const files: string[] = [];
    const entries = r.stdout.split("\0").filter(Boolean);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const status = entry.slice(0, 2);
      let file = entry.slice(3);
      if ((status.includes("R") || status.includes("C")) && entries[i + 1]) {
        file = entries[++i]; // rename target follows the source in -z mode order is target\0source; keep both visible
        files.push(normalizeScopePath(entry.slice(3)));
      }
      files.push(normalizeScopePath(file));
    }
    return [...new Set(files.filter(Boolean))].filter(
      (f) => !IGNORED_DIFF_PREFIXES.some((p) => f === p.slice(0, -1) || f.startsWith(p)),
    );
  }

  async create(input: {
    owner: string;
    workspaceId: string;
    goal: string;
    lanes: SwarmLanePlan[];
    targetBranch?: string;
    maxVerifyRetries?: unknown;
  }): Promise<SwarmRun> {
    const { branch, head } = await this.assertGitWorkspace();
    const targetBranch = cleanText(input.targetBranch, 120) || branch;
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(targetBranch) || targetBranch.includes("..")) {
      throw new SwarmError(400, "invalid target branch");
    }
    const dirty = await this.dirtyFiles();
    if (dirty.length) {
      throw new SwarmError(409, `workspace has uncommitted changes (${dirty.slice(0, 8).join(", ")}); commit or stash before starting a swarm so lanes branch from a known base`);
    }
    const runId = "swarm-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
    const run: SwarmRun = {
      id: runId,
      owner: input.owner,
      workspaceId: input.workspaceId,
      goal: String(input.goal || "").trim().slice(0, 4000),
      targetBranch,
      baseSha: head,
      status: "planned",
      maxVerifyRetries: normalizeMaxRetries(input.maxVerifyRetries),
      lanes: input.lanes.map((plan) => ({
        ...plan,
        status: "queued" as SwarmLaneStatus,
        branch: `swarm/${runId}/${plan.id}`,
        worktreeRel: `.winkit/swarm/${runId}/${plan.id}`,
        daemonRunId: null,
        startedAt: null,
        finishedAt: null,
        elapsedMs: 0,
        diff: emptyDiff(),
        gate: null,
        repairAttempts: 0,
        repairPrompt: null,
        scopeEscapes: [],
        commitSha: null,
        error: null,
        mergedAt: null,
      })),
      overlaps: findScopeOverlaps(input.lanes),
      mergeReport: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    fs.mkdirSync(this.swarmDir(runId), { recursive: true, mode: 0o700 });
    const created: SwarmLane[] = [];
    try {
      for (const lane of run.lanes) {
        const worktree = path.join(this.root, lane.worktreeRel);
        await this.gitOk(["worktree", "add", "-b", lane.branch, worktree, head]);
        created.push(lane);
      }
    } catch (e) {
      for (const lane of created) {
        await this.git(["worktree", "remove", "--force", path.join(this.root, lane.worktreeRel)]).catch(() => null);
        await this.git(["branch", "-D", lane.branch]).catch(() => null);
      }
      throw e;
    }
    return this.save(run);
  }

  private lane(run: SwarmRun, laneId: string): SwarmLane {
    if (!isSwarmLaneId(laneId)) throw new SwarmError(400, "invalid lane id");
    const lane = run.lanes.find((l) => l.id === laneId);
    if (!lane) throw new SwarmError(404, "lane not found");
    return lane;
  }

  private laneDir(lane: SwarmLane): string {
    const dir = path.resolve(this.root, lane.worktreeRel);
    if (!dir.startsWith(path.resolve(this.root, ".winkit", "swarm") + path.sep)) throw new SwarmError(400, "invalid lane path");
    return dir;
  }

  /** Recomputes a lane's diff summary against the swarm base commit. */
  async refreshDiff(run: SwarmRun, lane: SwarmLane): Promise<SwarmDiffSummary> {
    const dir = this.laneDir(lane);
    if (!fs.existsSync(dir)) {
      lane.diff = emptyDiff();
      return lane.diff;
    }
    const committed = await this.git(["diff", "--name-only", "-z", `${run.baseSha}...HEAD`], dir);
    if (committed.exitCode !== 0) {
      throw new SwarmError(409, `git diff failed for lane "${lane.id}": ${(committed.stderr || committed.stdout).trim().slice(0, 400)}`);
    }
    const committedFiles = committed.stdout.split("\0").map(normalizeScopePath).filter(Boolean);
    const dirty = await this.dirtyFiles(dir);
    const files = [...new Set([...committedFiles, ...dirty])].sort();
    const numstat = await this.git(["diff", "--numstat", run.baseSha], dir);
    let insertions = 0;
    let deletions = 0;
    for (const line of numstat.stdout.split("\n")) {
      const [add, del] = line.split("\t");
      insertions += Number(add) || 0;
      deletions += Number(del) || 0;
    }
    // Untracked files are invisible to git diff; count their lines (capped).
    const untracked = await this.git(["ls-files", "--others", "--exclude-standard", "-z"], dir);
    for (const file of untracked.stdout.split("\0").map(normalizeScopePath).filter(Boolean)) {
      if (IGNORED_DIFF_PREFIXES.some((p) => file.startsWith(p))) continue;
      try {
        const full = path.join(dir, file);
        const stat = fs.statSync(full);
        if (!stat.isFile() || stat.size > 1024 * 1024) continue;
        const text = fs.readFileSync(full, "utf8");
        if (!text.includes("\0")) insertions += text.split("\n").length;
      } catch {}
    }
    lane.diff = { files, insertions, deletions, dirty: dirty.length > 0 };
    lane.scopeEscapes = diffEscapesScope(files, lane.scope);
    return lane.diff;
  }

  async refresh(runId: string, owner: string): Promise<SwarmRun> {
    return this.withLock(runId, async () => {
      const run = this.load(runId, owner);
      for (const lane of run.lanes) {
        if (lane.status !== "merged") await this.refreshDiff(run, lane);
        if (lane.status === "running" && lane.startedAt) {
          lane.elapsedMs = Math.max(lane.elapsedMs, Date.now() - Date.parse(lane.startedAt));
        }
      }
      return this.save(run);
    });
  }

  /** Records a daemon dispatch (or a repair dispatch) for a lane. */
  async recordDispatch(runId: string, owner: string, laneId: string, daemonRunId: string | null, repair = false): Promise<SwarmRun> {
    return this.withLock(runId, async () => {
      const run = this.load(runId, owner);
      const lane = this.lane(run, laneId);
      if (lane.status === "merged" || lane.status === "cancelled") throw new SwarmError(409, `lane is ${lane.status}`);
      if (repair) {
        if (lane.repairAttempts >= run.maxVerifyRetries) throw new SwarmError(409, "auto-repair retry budget exhausted");
        lane.repairAttempts++;
        lane.repairPrompt = null; // consumed by this dispatch
      }
      lane.status = "running";
      lane.daemonRunId = daemonRunId;
      lane.startedAt = nowIso();
      lane.finishedAt = null;
      lane.error = null;
      run.status = "running";
      return this.save(run);
    });
  }

  async setLaneState(
    runId: string,
    owner: string,
    laneId: string,
    status: "paused" | "cancelled" | "queued" | "failed",
    error?: string,
  ): Promise<SwarmRun> {
    return this.withLock(runId, async () => {
      const run = this.load(runId, owner);
      const lane = this.lane(run, laneId);
      if (lane.status === "merged") throw new SwarmError(409, "lane already merged");
      if (lane.startedAt && lane.status === "running") {
        lane.elapsedMs += Math.max(0, Date.now() - Date.parse(lane.startedAt));
      }
      lane.status = status;
      lane.daemonRunId = status === "queued" ? lane.daemonRunId : null;
      lane.finishedAt = status === "queued" ? null : nowIso();
      lane.error = error ? String(error).slice(0, 1000) : null;
      // A cancelled lane keeps its worktree for inspection but not its
      // provisioned dependencies (they may be a full hardlinked install).
      if (status === "cancelled") this.removeLaneModules(this.laneDir(lane));
      await this.refreshDiff(run, lane);
      return this.save(run);
    });
  }

  /**
   * Materializes dependencies inside a lane worktree. A symlink to the
   * workspace install is not enough: Next 16 Turbopack refuses dependencies
   * whose real path is outside the lane root. Order: copy-on-write clone
   * (APFS clonefile / Linux reflink) → Node-native private copy → bounded
   * install. Never a hardlink: shared inodes would let a lane build mutate the
   * workspace install. The Node-native copy keeps provisioning working on
   * hosts whose cp rejects the clone/reflink flags: external cp is only the
   * fast path, never a correctness dependency.
   *
   * An existing tree is reused only when it is non-empty and not older than
   * the lane's lockfile; otherwise it is a partial/stale tree and is rebuilt.
   * Completeness markers like node_modules/.package-lock.json are package-
   * manager specific, so mtime+emptiness is the portable signal.
   */
  private async provisionLaneModules(laneDir: string): Promise<void> {
    const laneModules = path.join(laneDir, "node_modules");
    const lockfile = this.laneLockfile(laneDir);
    try {
      const stat = fs.lstatSync(laneModules);
      if (stat.isSymbolicLink()) fs.unlinkSync(laneModules); // migrate lanes from the symlink era
      else if (fs.readdirSync(laneModules).length > 0 && !(lockfile && fs.statSync(lockfile).mtimeMs > stat.mtimeMs)) return;
      else this.removeLaneModules(laneDir); // empty, or stale against a newer lockfile
    } catch {}
    const rootModules = path.join(this.root, "node_modules");
    if (fs.existsSync(rootModules)) {
      const clone = process.platform === "darwin" ? ["-c", "-R"] : ["-a", "--reflink=auto"];
      if ((await this.exec("cp", [...clone, rootModules, laneModules], laneDir, 120_000)).exitCode === 0 && fs.existsSync(laneModules)) return;
      this.removeLaneModules(laneDir);
      // Node-native private copy: no external binary, real files only (never a
      // symlink or hardlink), so a lane build can never mutate the workspace
      // install through a shared inode.
      if (await this.copyModules(rootModules, laneModules)) return;
      this.removeLaneModules(laneDir);
    }
    // Bounded install fallback. Lockfile-backed only: a bare manifest install
    // would generate a lockfile and dirty the lane's spec-locked diff.
    const install = this.laneInstallCommand(laneDir);
    if (install) await this.exec(install[0], install.slice(1), laneDir, 5 * 60_000);
  }

  /** The lane's package-manager lockfile, if it declares one. */
  private laneLockfile(dir: string): string | null {
    for (const name of ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return file;
    }
    return null;
  }

  /** Lockfile-appropriate install command, or null without a reproducible lockfile. */
  private laneInstallCommand(dir: string): string[] | null {
    const has = (name: string) => fs.existsSync(path.join(dir, name));
    if (has("pnpm-lock.yaml")) return ["pnpm", "install", "--frozen-lockfile"];
    if (has("yarn.lock")) return ["yarn", "install", "--frozen-lockfile"];
    if (has("bun.lockb") || has("bun.lock")) return ["bun", "install", "--frozen-lockfile"];
    if (has("package-lock.json")) return ["npm", "ci", "--no-audit", "--no-fund"];
    return null;
  }

  /** Removes a lane's provisioned dependencies (a real tree, or a symlink from older lanes). */
  private removeLaneModules(laneDir: string): void {
    const modules = path.join(laneDir, "node_modules");
    try {
      const stat = fs.lstatSync(modules);
      if (stat.isSymbolicLink()) fs.unlinkSync(modules);
      else if (stat.isDirectory()) fs.rmSync(modules, { recursive: true, force: true, maxRetries: 2 });
    } catch {}
  }

  private detectLaneCommands(dir: string): VerifyCommand[] {
    const read = (name: string) => {
      try {
        return fs.readFileSync(path.join(dir, name), "utf8");
      } catch {
        return null;
      }
    };
    const lockfiles = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"].filter((f) =>
      fs.existsSync(path.join(dir, f)),
    );
    return detectVerifyCommands({
      packageJson: read("package.json"),
      makefile: read("Makefile") ?? read("makefile"),
      pyproject: read("pyproject.toml"),
      lockfiles,
    });
  }

  /**
   * Lane completion: spec-lock check → commit inside the lane branch →
   * verification gate in the lane worktree. A gate failure packages a bounded
   * auto-repair prompt and leaves the lane blocked-by-gate; it can never be
   * marked done (or merged) on a red gate.
   */
  async completeLane(runId: string, owner: string, laneId: string): Promise<SwarmRun> {
    return this.withLock(runId, async () => {
      const run = this.load(runId, owner);
      const lane = this.lane(run, laneId);
      if (lane.status === "merged" || lane.status === "cancelled") throw new SwarmError(409, `lane is ${lane.status}`);
      const dir = this.laneDir(lane);
      if (!fs.existsSync(dir)) throw new SwarmError(409, "lane worktree is missing");
      if (lane.startedAt && lane.status === "running") {
        lane.elapsedMs += Math.max(0, Date.now() - Date.parse(lane.startedAt));
      }
      lane.daemonRunId = null;
      await this.refreshDiff(run, lane);
      if (lane.scopeEscapes.length) {
        lane.status = "blocked-by-gate";
        lane.error = `spec-lock: diff escapes ownership scope (${lane.scopeEscapes.join(", ")})`;
        lane.finishedAt = nowIso();
        run.status = "blocked";
        return this.save(run);
      }
      // Commit whatever the worker produced inside its boundary. An exclude
      // pathspec for an already-ignored directory makes git add fail, so only
      // exclude dirs that exist and are NOT ignored (ignored ones are skipped).
      const excludes: string[] = [];
      for (const name of ["node_modules", ".next"]) {
        const exists = fs.existsSync(path.join(dir, name));
        const ignored = exists && (await this.git(["check-ignore", "-q", name], dir)).exitCode === 0;
        if (!ignored) excludes.push(`:!${name}`);
      }
      await this.gitOk(["add", "-A", "--", ".", ...excludes], dir);
      const staged = await this.git(["diff", "--cached", "--name-only", "-z"], dir);
      const stagedFiles = staged.stdout.split("\0").map(normalizeScopePath).filter(Boolean);
      const stagedEscapes = diffEscapesScope(stagedFiles, lane.scope);
      if (stagedEscapes.length) {
        await this.git(["reset", "-q"], dir);
        lane.status = "blocked-by-gate";
        lane.scopeEscapes = stagedEscapes;
        lane.error = `spec-lock: staged files escape ownership scope (${stagedEscapes.join(", ")})`;
        lane.finishedAt = nowIso();
        run.status = "blocked";
        return this.save(run);
      }
      if (stagedFiles.length) {
        await this.gitOk(
          ["-c", "user.name=Winkit Swarm", "-c", "user.email=swarm@winkit.local", "commit", "-q", "-m", `swarm(${lane.id}): ${lane.title}`],
          dir,
        );
      }
      lane.commitSha = await this.gitOk(["rev-parse", "HEAD"], dir);
      await this.refreshDiff(run, lane);

      // Worktrees don't carry node_modules; materialize the workspace's install
      // INSIDE the lane so build tools never resolve dependencies outside the
      // lane root. Dependencies are excluded from diffs.
      await this.provisionLaneModules(dir);
      const commands = this.detectLaneCommands(dir);
      const gate = await runVerificationGate({
        cwd: dir,
        commands,
        exec: (command, args, cwd) => this.exec(command, args, cwd, 10 * 60_000),
        goal: run.goal,
        laneTitle: lane.title,
        scope: lane.scope,
        maxRetries: run.maxVerifyRetries,
      });
      lane.gate = gate;
      lane.finishedAt = nowIso();
      // Gate evidence binds to the exact commit it ran against. If the gate
      // (or anything else) advanced HEAD or left the tree dirty, the result
      // no longer describes lane.commitSha and cannot complete the lane.
      const headAfterGate = await this.git(["rev-parse", "HEAD"], dir);
      const dirtyAfterGate = await this.dirtyFiles(dir);
      if (headAfterGate.exitCode !== 0 || headAfterGate.stdout.trim() !== lane.commitSha || dirtyAfterGate.length) {
        lane.status = "blocked-by-gate";
        lane.error =
          headAfterGate.stdout.trim() !== lane.commitSha
            ? `lane HEAD moved during verification (${lane.commitSha} → ${headAfterGate.stdout.trim() || "unknown"}); gate evidence invalidated`
            : `verification left the lane dirty (${dirtyAfterGate.slice(0, 8).join(", ")}); gate evidence does not cover uncommitted changes`;
        lane.repairPrompt = null;
        run.status = "blocked";
        await this.refreshDiff(run, lane);
        return this.save(run);
      }
      const decision = gateCompletionDecision(gate);
      if (decision.canComplete) {
        lane.status = "done";
        lane.error = null;
        lane.repairPrompt = null;
      } else {
        lane.status = "blocked-by-gate";
        lane.repairPrompt =
          gate.repairPrompt ??
          (gate.failure
            ? packageRepairPrompt({
                goal: run.goal,
                laneTitle: lane.title,
                scope: lane.scope,
                failure: gate.failure,
                attempt: Math.min(lane.repairAttempts + 1, Math.max(1, run.maxVerifyRetries)),
                maxRetries: run.maxVerifyRetries,
              })
            : null);
        lane.error =
          lane.repairAttempts >= run.maxVerifyRetries
            ? `verification gate failed and auto-repair budget (${run.maxVerifyRetries}) is exhausted`
            : `verification gate failed: ${gate.failure ? gate.failure.command.label : "unknown check"}`;
        run.status = "blocked";
      }
      if (run.lanes.every((l) => l.status === "done" || l.status === "merged")) run.status = "running";
      return this.save(run);
    });
  }

  /**
   * SHA-bound integrated merge: revalidate every candidate lane (worktree
   * HEAD must equal the gate-verified commitSha, tree clean), combine the
   * verified SHAs in dependency order inside a coordinator-owned integration
   * worktree created from the target HEAD, run the full verification gate on
   * the combined result, and update the target only if the gate passes and
   * the target identity is unchanged. Conflict/gate failure preserves every
   * lane and leaves the target untouched. Merged worktrees/branches deleted.
   */
  async merge(runId: string, owner: string): Promise<SwarmRun> {
    return this.withLock(runId, async () => {
      const run = this.load(runId, owner);
      for (const lane of run.lanes) if (lane.status !== "merged") await this.refreshDiff(run, lane);
      // Revalidate verified-SHA binding before planning: a lane whose HEAD
      // advanced or whose tree went dirty after its gate is not mergeable.
      const invalid = new Map<string, string>();
      for (const lane of run.lanes) {
        if (lane.status !== "done") continue;
        const dir = this.laneDir(lane);
        if (!fs.existsSync(dir)) {
          invalid.set(lane.id, "lane worktree is missing");
          continue;
        }
        const head = await this.git(["rev-parse", "HEAD"], dir);
        if (head.exitCode !== 0) invalid.set(lane.id, "git inspection failed for lane worktree");
        else if (head.stdout.trim() !== lane.commitSha)
          invalid.set(lane.id, `lane HEAD ${head.stdout.trim().slice(0, 12)} != gate-verified ${String(lane.commitSha).slice(0, 12)}`);
        else if (lane.diff.dirty) invalid.set(lane.id, "lane worktree is dirty after verification");
      }
      const plannable = run.lanes.map((l) =>
        invalid.has(l.id) ? { ...l, status: "blocked-by-gate" as SwarmLaneStatus, error: invalid.get(l.id)! } : l,
      );
      const plan = planMerge(plannable);
      const report: SwarmMergeReport = {
        merged: [],
        blocked: [
          ...[...invalid.entries()].map(([laneId, reason]) => ({ laneId, reason })),
          ...plan.blockers.filter((b) => !invalid.has(b.laneId)),
        ],
        conflictLaneId: null,
        integration: null,
        message: "",
        at: nowIso(),
      };
      const finish = () => {
        run.mergeReport = report;
        run.status = run.lanes.every((l) => l.status === "merged")
          ? "merged"
          : report.merged.length
            ? "partial"
            : "blocked";
        return this.save(run);
      };
      if (!plan.order.length) {
        report.message = plan.actualOverlaps.length
          ? "merge blocked: actual diff overlap between lanes (spec-lock)"
          : "no gate-passed lanes are ready to merge";
        return finish();
      }
      const { branch, head: targetSha } = await this.assertGitWorkspace();
      if (branch !== run.targetBranch) {
        report.message = `workspace is on "${branch}", not target "${run.targetBranch}"; switch branches before merging`;
        run.mergeReport = report;
        return this.save(run);
      }
      const dirty = await this.dirtyFiles();
      if (dirty.length) {
        report.message = `workspace has uncommitted changes (${dirty.slice(0, 8).join(", ")}); commit or stash before merging`;
        run.mergeReport = report;
        return this.save(run);
      }
      const laneShas = plan.order.map((id) => ({ laneId: id, sha: this.lane(run, id).commitSha! }));
      const stamp = crypto.randomBytes(3).toString("hex");
      const integrationBranch = `swarm/${run.id}/integration-${stamp}`;
      const integrationDir = path.join(this.swarmDir(run.id), `integration-${stamp}`);
      const attempt: IntegrationAttempt = {
        targetSha,
        laneShas,
        worktree: integrationDir,
        branch: integrationBranch,
        outcome: "error",
        detail: "",
      };
      report.integration = attempt;
      const cleanupIntegration = async () => {
        this.removeLaneModules(integrationDir);
        await this.git(["worktree", "remove", "--force", integrationDir]).catch(() => null);
        await this.git(["branch", "-D", integrationBranch]).catch(() => null);
      };
      try {
        await this.gitOk(["worktree", "add", "-b", integrationBranch, integrationDir, targetSha]);
        for (const { laneId, sha } of laneShas) {
          if (!isCommitSha(sha)) throw new SwarmError(409, `lane "${laneId}" verified SHA is malformed`);
          const lane = this.lane(run, laneId);
          const result = await this.git(
            ["-c", "user.name=Winkit Swarm", "-c", "user.email=swarm@winkit.local", "merge", "--no-ff", "-m", `merge swarm lane ${lane.id}: ${lane.title}`, sha],
            integrationDir,
            120_000,
          );
          if (result.exitCode !== 0) {
            await this.git(["merge", "--abort"], integrationDir).catch(() => null);
            attempt.outcome = "conflict";
            attempt.detail = (result.stdout + "\n" + result.stderr).trim().slice(0, 1000);
            report.conflictLaneId = laneId;
            report.message = `integration conflict in lane "${laneId}"; target untouched, all lanes preserved`;
            lane.error = attempt.detail;
            return finish();
          }
        }
        await this.provisionLaneModules(integrationDir);
        const gate = await runVerificationGate({
          cwd: integrationDir,
          commands: this.detectLaneCommands(integrationDir),
          exec: (command, args, cwd) => this.exec(command, args, cwd, 10 * 60_000),
          goal: run.goal,
          laneTitle: "swarm integration",
          scope: ["**"],
          maxRetries: 0,
        });
        if (!gateCompletionDecision(gate).canComplete) {
          attempt.outcome = "gate-failed";
          attempt.detail = gate.failure
            ? `combined gate failed: ${gate.failure.command.label}\n${gate.failure.trace}`.slice(0, 1000)
            : `combined gate status ${gate.status}`;
          report.message = "integration gate failed on the combined result; target untouched, all lanes preserved";
          return finish();
        }
        // Target must still be exactly where integration started.
        const now = await this.assertGitWorkspace();
        const dirtyNow = await this.dirtyFiles();
        if (now.branch !== run.targetBranch || now.head !== targetSha || dirtyNow.length) {
          attempt.outcome = "target-moved";
          attempt.detail = `target moved during integration (${targetSha.slice(0, 12)} → ${now.head.slice(0, 12)} on ${now.branch})`;
          report.message = "target branch moved during integration; nothing merged, lanes preserved";
          return finish();
        }
        const ff = await this.git(["merge", "--ff-only", integrationBranch], this.root, 120_000);
        if (ff.exitCode !== 0) {
          attempt.outcome = "error";
          attempt.detail = (ff.stdout + "\n" + ff.stderr).trim().slice(0, 1000);
          report.message = "fast-forward of verified integration failed; lanes preserved";
          return finish();
        }
        attempt.outcome = "merged";
        attempt.detail = `combined gate ${gate.status}; ${laneShas.length} verified lane SHA(s) integrated`;
        for (const { laneId } of laneShas) {
          const lane = this.lane(run, laneId);
          lane.status = "merged";
          lane.mergedAt = nowIso();
          lane.error = null;
          report.merged.push(laneId);
          const dir = this.laneDir(lane);
          this.removeLaneModules(dir);
          await this.git(["worktree", "remove", "--force", dir]).catch(() => null);
          await this.git(["branch", "-d", lane.branch]).catch(() => null);
        }
        report.message = `merged ${report.merged.length} lane${report.merged.length === 1 ? "" : "s"} into ${run.targetBranch} (integration gate ${gate.status})`;
        return finish();
      } finally {
        await cleanupIntegration();
      }
    });
  }

  /** Verification gate against the workspace root (autonomous completion path). */
  async verifyWorkspace(goal: string): Promise<VerifyGateResult> {
    const commands = this.detectLaneCommands(this.root);
    return runVerificationGate({
      cwd: this.root,
      commands,
      exec: (command, args, cwd) => this.exec(command, args, cwd, 10 * 60_000),
      goal,
      laneTitle: "autonomous run",
      scope: ["**"],
      maxRetries: 0,
    });
  }
}
