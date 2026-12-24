// PR-native loop: clone -> branch -> queued change run -> approval-gated
// push + PR create -> CI status -> done/ci_failed/uncertain.
//
// Parity slice (docs/COMPETITOR-PARITY.md: Devin-shape PR loop). The state
// machine advances one step per call with injected exec/enqueue/approval
// deps (route layer supplies real git/gh + queue + approvals). Push and PR
// creation NEVER happen before an approved approval; an ambiguous failure
// after push started marks the job UNCERTAIN and it never auto re-acts —
// a human reconciles whether the PR exists. Terminal states are sticky.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class PrLoopError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
export const PR_LOOP_TERMINAL = Object.freeze(["done", "ci_failed", "uncertain", "failed"]);

export class PrLoopStore {
  constructor(file, workRoot) {
    this.file = file;
    this.workRoot = workRoot;
    this.jobs = [];
    let raw = null;
    try { raw = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.jobs)) throw new PrLoopError("invalid pr-loop store; refusing overwrite", 500);
      this.jobs = parsed.jobs;
      // A job mid-push at daemon death: outcome unknown -> UNCERTAIN.
      let changed = false;
      for (const j of this.jobs) {
        if (j.status === "pushing" || j.status === "cloning") {
          j.status = "uncertain";
          j.error = "daemon stopped during " + (j.status === "pushing" ? "push/PR create" : "clone") + "; outcome unknown, reconcile manually";
          changed = true;
        }
      }
      if (changed) this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + "." + process.pid + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ version: 1, jobs: this.jobs })); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file);
  }

  create(input = {}) {
    const repo = String(input.repo || "");
    if (!REPO_RE.test(repo) || repo.includes("..")) throw new PrLoopError("repo must be owner/name");
    const task = String(input.task || "").trim();
    if (!task) throw new PrLoopError("task is required");
    if (task.length > 8000) throw new PrLoopError("task too long");
    const workspaceId = String(input.workspaceId || "");
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(workspaceId)) throw new PrLoopError("invalid workspace id");
    const base = String(input.base || "main");
    if (!BRANCH_RE.test(base) || base.includes("..")) throw new PrLoopError("invalid base branch");
    const branch = input.branch ? String(input.branch) : "winkit/" + task.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) + "-" + crypto.randomBytes(3).toString("hex");
    if (!BRANCH_RE.test(branch) || branch.includes("..") || branch === base) throw new PrLoopError("invalid branch");
    const job = {
      id: "pr-" + crypto.randomBytes(8).toString("hex"),
      workspaceId, repo, base, branch, task,
      status: "created", queueId: null, prUrl: null, ci: null, error: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), history: [],
    };
    this.jobs.push(job);
    this.save();
    return job;
  }

  get(workspaceId, id) {
    return this.jobs.find((j) => j.id === id && j.workspaceId === workspaceId) || null;
  }

  list(workspaceId) {
    return this.jobs.filter((j) => j.workspaceId === workspaceId).slice(-50).reverse();
  }

  checkoutDir(job) {
    return path.join(this.workRoot, job.workspaceId, "pr-loop", job.id, "repo");
  }

  transition(job, status, note = "") {
    job.status = status;
    job.updatedAt = new Date().toISOString();
    job.history.push({ at: job.updatedAt, status, note: String(note).slice(0, 300) });
    this.save();
    return job;
  }

  /** Advance one step. deps: {exec(cmd,args,{cwd}), enqueue(prompt,job), queueStatus(queueId), approvalApproved(job)} */
  async advance(id, deps) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new PrLoopError("pr-loop job not found", 404);
    if (PR_LOOP_TERMINAL.includes(job.status)) return job;
    const dir = this.checkoutDir(job);
    try {
      if (job.status === "created") {
        this.transition(job, "cloning");
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        await deps.exec("git", ["clone", "--depth", "50", "--branch", job.base, "https://github.com/" + job.repo + ".git", dir], {});
        await deps.exec("git", ["checkout", "-b", job.branch], { cwd: dir });
        const item = await deps.enqueue(
          "Implement this task in the checkout at " + dir + " (branch " + job.branch + " of " + job.repo + "). " +
          "Run the repo's tests. Do NOT push, do NOT open a PR, do NOT commit — leave changes in the working tree for review.\n\nTask: " + job.task,
          job,
        );
        job.queueId = item && item.id ? String(item.id) : null;
        return this.transition(job, "changing", "change run queued " + (job.queueId || ""));
      }
      if (job.status === "changing") {
        const q = await deps.queueStatus(job.queueId);
        if (q === "done") return this.transition(job, "awaiting_approval", "change run finished; push/PR needs approval");
        if (q === "failed" || q === "cancelled" || q === "stopped") {
          job.error = "change run " + q;
          return this.transition(job, "failed", job.error);
        }
        return job; // still queued/running
      }
      if (job.status === "awaiting_approval") {
        if (!(await deps.approvalApproved(job))) return job;
        this.transition(job, "pushing");
        const status = await deps.exec("git", ["status", "--porcelain"], { cwd: dir });
        if (!String(status.stdout || "").trim()) {
          job.error = "change run left no diff; nothing to PR";
          return this.transition(job, "failed", job.error);
        }
        await deps.exec("git", ["add", "-A"], { cwd: dir });
        await deps.exec("git", ["-c", "user.name=Winkit", "-c", "user.email=winkit@localhost", "commit", "-m", job.task.slice(0, 72)], { cwd: dir });
        await deps.exec("git", ["push", "-u", "origin", job.branch], { cwd: dir });
        const created = await deps.exec("gh", ["pr", "create", "--repo", job.repo, "--base", job.base, "--head", job.branch,
          "--title", job.task.slice(0, 72), "--body", "Opened by Winkit PR loop job " + job.id + ".\n\nTask: " + job.task], { cwd: dir });
        const url = String(created.stdout || "").match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/);
        if (!url) throw new Error("gh pr create returned no PR URL");
        job.prUrl = url[0];
        return this.transition(job, "ci_pending", job.prUrl);
      }
      if (job.status === "ci_pending") {
        const checks = await deps.exec("gh", ["pr", "checks", job.prUrl, "--json", "name,state"], { cwd: dir });
        let rows = [];
        try { rows = JSON.parse(String(checks.stdout || "[]")); } catch { rows = []; }
        const states = rows.map((r) => String(r.state || "").toUpperCase());
        if (states.some((s) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT"].includes(s))) {
          job.ci = { state: "fail", checks: rows.length };
          return this.transition(job, "ci_failed", "CI failed");
        }
        if (states.length && states.every((s) => ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(s))) {
          job.ci = { state: "pass", checks: rows.length };
          return this.transition(job, "done", "CI green");
        }
        job.ci = { state: "pending", checks: rows.length };
        this.save();
        return job;
      }
      return job;
    } catch (e) {
      // Failure after the push step began is ambiguous (PR may exist).
      if (job.status === "pushing") {
        job.error = "push/PR outcome unknown: " + String((e && e.message) || e).slice(0, 300);
        return this.transition(job, "uncertain", job.error);
      }
      job.error = String((e && e.message) || e).slice(0, 300);
      return this.transition(job, "failed", job.error);
    }
  }
}
