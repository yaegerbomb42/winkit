/**
 * Fork-from-checkpoint engine (CHRONOS).
 *
 * A fork creates a brand-new child session whose visible history is the parent's
 * history up to the chosen timeline step, linked by parentSessionId +
 * forkedFromStep, with its own workspace id (its own checkpoint lineage). The
 * parent session's rows and checkpoints are only ever read.
 *
 * Workspace state: shadow-git snapshots live in the daemon/VM (see
 * checkpointSummary.ts), so — exactly like rollback authorization — the app
 * server resolves the target sha from the persisted checkpoint record and
 * returns a restore instruction for the executor that owns the shadow repo.
 * Where the shadow repo is directly accessible (tests, local tooling),
 * GitShadowStore materializes the exact tree into the child's workspace
 * directory without touching the parent's tree.
 */
import { branchPlan, branchTitle } from "./sessionHistory";
import type { SessionBundle, StoredContext } from "./storage";
import {
  buildFrames,
  effectiveCheckpointRef,
  parseStepDiff,
  stepSnapshot,
  summarizeStepDiff,
  type StepDiff,
  type TimelineFrame,
} from "./timeline";

export type ForkOptions = {
  newPrompt?: string;
  /** Uniqueness nonce so repeated forks at the same step get distinct workspaces. */
  workspaceNonce?: string;
  /** Provider profile id or provider name override for the child's next run. */
  providerOverride?: string;
  modelOverride?: string;
  title?: string;
};

export type ForkPlan = {
  parentSessionId: string;
  /** Parent workspace id (source of the restore snapshot; read-only). */
  parentWorkspaceId: string;
  forkedFromStep: number;
  /** Shadow-git snapshot the child workspace must be restored to (from the record, never the caller). */
  targetSha: string | null;
  title: string;
  /** Child's own workspace — never the parent's, so checkpoint lineages diverge. */
  workspaceId: string;
  providerProfileId: string | null;
  providerOverride: string | null;
  modelOverride: string | null;
  prompt: string;
  runId: string;
  /** History copied into the child (parent rows are not mutated). */
  events: { runId: string; seq: number; kind: string; payload: unknown; origin?: { runId: string; seq: number } }[];
  contexts: Omit<StoredContext, "id" | "sessionId">[];
  checkpoints: { label: string; gitRef: string | null; seq: number | null }[];
  droppedEvents: number;
  frame: TimelineFrame;
};

const WORKSPACE_ID_OK = /^[a-z0-9][a-z0-9_-]{1,47}$/;

/** Deterministic child workspace id derived from parent + step + target. */
export function forkWorkspaceId(parentWorkspaceId: string, stepIndex: number, targetSha: string | null, nonce?: string): string {
  const base = (parentWorkspaceId || "default").toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/^[^a-z0-9]+/, "") || "default";
  const cleanNonce = nonce ? "-" + nonce.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) : "";
  const suffix = `-fork-${stepIndex}${targetSha ? "-" + targetSha.slice(0, 8) : ""}${cleanNonce}`;
  const id = (base.slice(0, 48 - suffix.length) + suffix).slice(0, 48);
  return WORKSPACE_ID_OK.test(id) ? id : "fork-" + stepIndex;
}

/**
 * Plans a fork at a timeline step. Returns null when the step does not exist.
 * Pure: reads the bundle, mutates nothing.
 */
export function planFork(
  bundle: Pick<SessionBundle, "session" | "runs" | "events" | "contexts" | "checkpoints">,
  stepIndex: number,
  opts: ForkOptions & { newRunId: string },
): ForkPlan | null {
  const frames = buildFrames(
    bundle.runs.map((r) => ({ id: r.id, prompt: r.prompt, status: r.status, startedAt: r.startedAt, endedAt: r.endedAt })),
    bundle.events.map((e) => ({ runId: e.runId, seq: e.seq, kind: e.kind, payload: e.payload })),
  );
  const snap = stepSnapshot(frames, stepIndex);
  if (!snap) return null;
  const frame = snap.frame;
  // History cut: everything up to the frame's persisted event (prompt frames cut
  // at the start of their run). branchPlan owns the copy semantics.
  const branch = branchPlan(bundle, {
    newRunId: opts.newRunId,
    fromRunId: frame.runId,
    fromSeq: frame.seq ?? 0,
  });
  const targetSha = snap.checkpointRef;
  return {
    parentSessionId: bundle.session.id,
    parentWorkspaceId: bundle.session.workspaceId,
    forkedFromStep: stepIndex,
    targetSha,
    title: (opts.title?.trim() || branchTitle(bundle.session.title)).slice(0, 200),
    workspaceId: forkWorkspaceId(bundle.session.workspaceId, stepIndex, targetSha, opts.workspaceNonce),
    providerProfileId: bundle.session.providerProfileId,
    providerOverride: opts.providerOverride?.trim() || null,
    modelOverride: opts.modelOverride?.trim() || null,
    prompt:
      opts.newPrompt?.trim() ||
      `Forked from step ${stepIndex} of "${bundle.session.title}"` +
        (targetSha ? ` · workspace restored to checkpoint ${targetSha.slice(0, 12)}` : ""),
    runId: opts.newRunId,
    events: branch.events.map((e) => ({ runId: opts.newRunId, seq: e.seq, kind: e.kind, payload: e.payload, ...(e.origin ? { origin: e.origin } : {}) })),
    contexts: branch.contexts.map((c) => ({ kind: c.kind, label: c.label, source: c.source })),
    checkpoints: branch.checkpoints,
    droppedEvents: branch.dropped,
    frame,
  };
}

/** The fork lineage event persisted as the child session's first frame. */
export function forkEventPayload(plan: ForkPlan): Record<string, unknown> {
  return {
    type: "winkit",
    event: "fork",
    parentSessionId: plan.parentSessionId,
    forkedFromStep: plan.forkedFromStep,
    targetSha: plan.targetSha,
    workspaceId: plan.workspaceId,
    providerOverride: plan.providerOverride,
    modelOverride: plan.modelOverride,
    text: `Forked from step ${plan.forkedFromStep}`,
  };
}

export type ForkRestoreInstruction = {
  /** Shadow-git sha to materialize (from the server-side record, never the caller). */
  targetSha: string;
  /** Child workspace that receives the tree. */
  workspaceId: string;
  /** Parent workspace whose shadow repo holds targetSha (read-only source). */
  parentWorkspaceId: string;
};

/**
 * Daemon restore instruction for a fork — the exact input the daemon's
 * POST /workspace/fork-restore needs. Null when the fork has no checkpoint to
 * restore. The sha always comes from the persisted record (plan/checkpoint
 * rows), never from the client.
 */
export function forkRestoreInstruction(
  fork: Pick<ForkResult, "targetSha" | "workspaceId" | "parentWorkspaceId">,
): ForkRestoreInstruction | null {
  if (!fork.targetSha || !fork.workspaceId || !fork.parentWorkspaceId) return null;
  return { targetSha: fork.targetSha, workspaceId: fork.workspaceId, parentWorkspaceId: fork.parentWorkspaceId };
}

/** Request body for the daemon's POST /workspace/fork-restore. */
export function forkRestoreBody(instruction: ForkRestoreInstruction): ForkRestoreInstruction {
  return { targetSha: instruction.targetSha, workspaceId: instruction.workspaceId, parentWorkspaceId: instruction.parentWorkspaceId };
}

export type HistoricalPreview = {
  stepIndex: number;
  frame: TimelineFrame;
  checkpointRef: string | null;
  /** Diff from the previous checkpoint state to this step's state, when known. */
  diff: StepDiff | null;
  /** File tree at this step's checkpoint, when a shadow-git provider is available. */
  tree: string[] | null;
};

export type ShadowProvider = {
  diff(fromSha: string, toSha: string): Promise<{ files: StepDiff["files"]; unifiedDiff: string | null }>;
  listTree?(sha: string): Promise<string[]>;
};

/**
 * Non-destructive preview of a past step: frame + checkpoint ref + read-only
 * diff/tree. Never writes to any workspace.
 */
export async function previewHistoricalState(
  frames: readonly TimelineFrame[],
  stepIndex: number,
  shadow?: ShadowProvider,
): Promise<HistoricalPreview | null> {
  const snap = stepSnapshot(frames, stepIndex);
  if (!snap) return null;
  const ref = snap.checkpointRef;
  let diff: StepDiff | null = null;
  let tree: string[] | null = null;
  if (ref) {
    // Previous distinct checkpoint state before this step.
    let prevRef: string | null = null;
    for (let i = stepIndex - 1; i >= 0; i--) {
      const r = effectiveCheckpointRef(frames, i);
      if (r && r !== ref) { prevRef = r; break; }
    }
    const frame = snap.frame;
    diff = {
      fromStep: Math.max(0, stepIndex - 1),
      toStep: stepIndex,
      fromSha: prevRef ?? frame.preSha,
      toSha: ref,
      summary: null,
      files: [],
      unifiedDiff: null,
      daemonDiffPath: prevRef ? `/workspace/diff?from=${prevRef}&to=${ref}` : null,
    };
    if (shadow && diff.fromSha && diff.fromSha !== ref) {
      const d = await shadow.diff(diff.fromSha, ref);
      diff.files = d.files;
      diff.unifiedDiff = d.unifiedDiff;
      diff.summary = summarizeStepDiff(d.files);
    } else if (frame.kind === "checkpoint" && frame.filesChanged !== null) {
      diff.summary = {
        filesChanged: frame.filesChanged, added: null, modified: null, deleted: null,
        insertions: frame.insertions ?? 0, deletions: frame.deletions ?? 0,
      };
    }
    if (shadow?.listTree) tree = await shadow.listTree(ref);
  }
  return { stepIndex, frame: snap.frame, checkpointRef: ref, diff, tree };
}

export type ForkDeps = {
  loadBundle(sessionId: string): Promise<Pick<SessionBundle, "session" | "runs" | "events" | "contexts" | "checkpoints"> | null>;
  /** Persists the child session/run/history; returns the new session id. */
  createChild(plan: ForkPlan): Promise<{ sessionId: string }>;
  /**
   * Optional workspace restore executor (daemon or GitShadowStore). When absent,
   * the restore instruction is returned for the caller that owns the shadow repo.
   */
  restore?(plan: ForkPlan & { sessionId: string }): Promise<{ restored?: boolean; filesRestored?: number }>;
  newRunId(): string;
};

export type ForkResult = {
  sessionId: string;
  parentSessionId: string;
  parentWorkspaceId: string;
  forkedFromStep: number;
  targetSha: string | null;
  workspaceId: string;
  title: string;
  prompt: string;
  providerOverride: string | null;
  modelOverride: string | null;
  restore: { status: "restored" | "pending-daemon" | "no-checkpoint"; filesRestored?: number };
};

/**
 * Forks a session at a timeline step. The parent bundle is read-only throughout;
 * the child gets copied history, its own workspace id, and a restore of the
 * exact checkpoint state at that step (executed here when a restore dep is
 * supplied, otherwise returned as a pending-daemon instruction).
 */
export async function forkSessionAtStep(
  sessionId: string,
  stepIndex: number,
  opts: ForkOptions,
  deps: ForkDeps,
): Promise<ForkResult | null> {
  const bundle = await deps.loadBundle(sessionId);
  if (!bundle) return null;
  const plan = planFork(bundle, stepIndex, { ...opts, newRunId: deps.newRunId() });
  if (!plan) return null;
  const { sessionId: childId } = await deps.createChild(plan);
  let restore: ForkResult["restore"];
  if (!plan.targetSha) restore = { status: "no-checkpoint" };
  else if (deps.restore) {
    const r = await deps.restore({ ...plan, sessionId: childId });
    restore = { status: r.restored ?? r.filesRestored !== undefined ? "restored" : "pending-daemon", filesRestored: r.filesRestored };
  } else restore = { status: "pending-daemon" };
  return {
    sessionId: childId,
    parentSessionId: plan.parentSessionId,
    parentWorkspaceId: plan.parentWorkspaceId,
    forkedFromStep: plan.forkedFromStep,
    targetSha: plan.targetSha,
    workspaceId: plan.workspaceId,
    title: plan.title,
    prompt: plan.prompt,
    providerOverride: plan.providerOverride,
    modelOverride: plan.modelOverride,
    restore,
  };
}

/* ── direct shadow-git access (local tooling / tests) ── */

const SHA_RE = /^[0-9a-f]{7,64}$/i;
const MAX_MATERIALIZE_FILES = 10_000;
const MAX_MATERIALIZE_BYTES = 256 * 1024 * 1024;

/**
 * Read/materialize access to a daemon shadow repo (bare git dir holding
 * refs/winkit/checkpoints). Node-only: imports are dynamic so browser bundles
 * that import the pure helpers above never pull in node builtins.
 */
export class GitShadowStore implements ShadowProvider {
  private gitDir: string;
  constructor(gitDir: string) {
    this.gitDir = gitDir;
  }

  private async git(args: string[], opts: { maxBuffer?: number } = {}): Promise<Buffer> {
    const { execFile } = await import("node:child_process");
    return new Promise((resolve, reject) => {
      execFile(
        "git",
        ["--git-dir=" + this.gitDir, "-c", "core.hooksPath=/dev/null", ...args],
        { encoding: "buffer", maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } },
        (err: Error | null, stdout: Buffer) => (err ? reject(err) : resolve(stdout)),
      );
    });
  }

  private async resolveSha(sha: string): Promise<string> {
    if (!SHA_RE.test(sha)) throw new Error("invalid checkpoint sha");
    const out = (await this.git(["rev-parse", "--verify", "-q", sha + "^{commit}"])).toString("utf8").trim();
    if (!out) throw new Error("unknown checkpoint " + sha);
    // Only commits reachable from the checkpoint ref may be addressed (daemon rule).
    await this.git(["merge-base", "--is-ancestor", out, "refs/winkit/checkpoints"]).catch(() => {
      throw new Error("unknown checkpoint " + sha);
    });
    return out;
  }

  async listTree(sha: string): Promise<string[]> {
    const commit = await this.resolveSha(sha);
    const out = (await this.git(["ls-tree", "-r", "--name-only", "-z", commit])).toString("utf8");
    return out.split("\0").filter(Boolean).sort();
  }

  async diff(fromSha: string, toSha: string): Promise<{ files: StepDiff["files"]; unifiedDiff: string | null }> {
    const from = await this.resolveSha(fromSha);
    const to = await this.resolveSha(toSha);
    const patch = (await this.git(["diff", "--no-renames", "--no-color", "-U3", from, to])).toString("utf8");
    return { files: parseStepDiff(patch), unifiedDiff: patch };
  }

  /**
   * Materializes the exact tree at `sha` into `destDir` (created if needed).
   * Refuses path traversal and symlinks; never touches the parent work tree.
   * A pre-existing symlink anywhere in the destination (itself, any ancestor
   * dir of a checkpoint file, or the target file) refuses the materialize
   * instead of writing through it outside destDir — mirrors the daemon's
   * ShadowCheckpointEngine.forkRestoreInto (O_NOFOLLOW open + real-parent
   * re-verification after mkdir).
   */
  async materialize(sha: string, destDir: string): Promise<{ filesRestored: number }> {
    const commit = await this.resolveSha(sha);
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dest = path.resolve(destDir);
    try {
      if (fs.lstatSync(dest).isSymbolicLink()) throw new Error("checkpoint path escapes destination through symlink: " + dest);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("checkpoint path escapes")) throw e;
      if (!(e as NodeJS.ErrnoException)?.code || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    fs.mkdirSync(dest, { recursive: true });
    const destReal = fs.realpathSync(dest);
    const listing = (await this.git(["ls-tree", "-r", "-z", commit])).toString("utf8").split("\0").filter(Boolean);
    if (listing.length > MAX_MATERIALIZE_FILES) throw new Error("checkpoint tree too large to materialize");
    let filesRestored = 0;
    let bytes = 0;
    for (const entry of listing) {
      const m = entry.match(/^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/);
      if (!m) continue;
      const [, mode, type, blob, rel] = m;
      if (type !== "blob" || mode === "120000") continue; // skip symlinks/submodules
      const abs = path.resolve(dest, rel);
      if (abs !== dest && !abs.startsWith(dest + path.sep)) throw new Error("checkpoint path escapes destination: " + rel);
      // Refuse pre-existing symlink components between dest and the file
      // (and a symlinked/non-regular final path) before any write.
      const parts = path.relative(dest, abs).split(path.sep).filter(Boolean);
      let cur = dest;
      for (const part of parts.slice(0, -1)) {
        cur = path.join(cur, part);
        let st;
        try { st = fs.lstatSync(cur); } catch { break; }
        if (st.isSymbolicLink()) throw new Error("checkpoint path escapes destination through symlink: " + rel);
        if (!st.isDirectory()) throw new Error("checkpoint path escapes destination (non-directory in the way): " + rel);
      }
      try {
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink()) throw new Error("checkpoint path escapes destination through symlink: " + rel);
        if (!st.isFile()) throw new Error("checkpoint path escapes destination (not a regular file): " + rel);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("checkpoint path escapes")) throw e;
        if (!(e as NodeJS.ErrnoException)?.code || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      const content = await this.git(["cat-file", "blob", blob]);
      bytes += content.length;
      if (bytes > MAX_MATERIALIZE_BYTES) throw new Error("checkpoint tree too large to materialize");
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      // Re-verify the real parent directory after mkdir against symlinks
      // swapped in mid-materialize.
      const parentReal = fs.realpathSync(path.dirname(abs));
      const expectedParent = path.join(destReal, path.relative(dest, path.dirname(abs)));
      if (parentReal !== expectedParent) throw new Error("checkpoint path escapes destination through symlink: " + rel);
      const writeMode = mode === "100755" ? 0o755 : 0o644;
      let fd: number;
      try {
        fd = fs.openSync(abs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), writeMode);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ELOOP") throw new Error("checkpoint path escapes destination through symlink: " + rel);
        throw e;
      }
      try {
        fs.writeFileSync(fd, content);
        fs.fchmodSync(fd, writeMode);
      } finally {
        fs.closeSync(fd);
      }
      filesRestored++;
    }
    return { filesRestored };
  }
}
