/**
 * Shadow checkpoints under refs/agent/ckpt/<run>/<n> in a SEPARATE git dir.
 * Never touches the user's index, branches or stash, and never runs
 * `git clean` or `git reset`: rollback restores tracked content and removes only
 * the files that appeared after the chosen checkpoint. A pre-rollback
 * checkpoint is taken first, so a rollback is itself reversible.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const EXCLUDE = ["node_modules/", ".next/", ".winkit/", "dist/", ".env", ".env.*", "*.pem", "*.key"];

export function createShadowGit({ workTree, gitDir, runId }) {
  if (!RUN_ID.test(runId || "")) throw new Error("invalid runId");
  const root = path.resolve(workTree);
  const git = (args, extraEnv = {}) => new Promise((resolve, reject) => {
    execFile("git", ["-c", "core.autocrlf=false", "-c", "core.quotepath=false", ...args], {
      cwd: root,
      maxBuffer: 1 << 27,
      timeout: 60_000,
      env: {
        ...process.env, GIT_DIR: path.resolve(gitDir), GIT_WORK_TREE: root,
        GIT_AUTHOR_NAME: "winkit", GIT_AUTHOR_EMAIL: "agent@winkit.local",
        GIT_COMMITTER_NAME: "winkit", GIT_COMMITTER_EMAIL: "agent@winkit.local",
        ...extraEnv,
      },
    }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(String(stdout))));
  });
  let count = 0;
  let ready = null;
  const init = () => (ready ||= (async () => {
    if (!fs.existsSync(path.join(gitDir, "HEAD"))) {
      fs.mkdirSync(gitDir, { recursive: true, mode: 0o700 });
      await git(["init", "-q"]);
    }
    fs.mkdirSync(path.join(gitDir, "info"), { recursive: true });
    fs.writeFileSync(path.join(gitDir, "info", "exclude"), EXCLUDE.join("\n") + "\n");
    // Continue numbering after a restart instead of overwriting earlier refs.
    const refs = await git(["for-each-ref", "--format=%(refname)", `refs/agent/ckpt/${runId}/`]);
    count = refs.split("\n").filter(Boolean).reduce((max, r) => Math.max(max, Number(r.split("/").pop()) || 0), count);
  })());
  // Serialize: every operation shares the shadow index.
  let chain = Promise.resolve();
  const locked = (fn) => (chain = chain.then(fn, fn));

  const snapshotNow = async (label) => {
    await init();
    await git(["add", "-A", "--", "."]);
    const tree = (await git(["write-tree"])).trim();
    const sha = (await git(["commit-tree", tree, "-m", String(label || "checkpoint").slice(0, 200)])).trim();
    const ref = `refs/agent/ckpt/${runId}/${++count}`;
    await git(["update-ref", ref, sha]);
    return { ref, sha };
  };

  return {
    snapshot: (label) => locked(() => snapshotNow(label)),
    list: () => locked(async () => {
      await init();
      const out = await git(["for-each-ref", "--format=%(refname) %(objectname)", `refs/agent/ckpt/${runId}/`]);
      return out.split("\n").filter(Boolean).map((l) => { const [ref, sha] = l.split(" "); return { ref, sha }; })
        .sort((a, b) => Number(a.ref.split("/").pop()) - Number(b.ref.split("/").pop()));
    }),
    rollback: (ref) => locked(async () => {
      await init();
      if (!String(ref).startsWith(`refs/agent/ckpt/${runId}/`)) throw new Error("ref is not a checkpoint of this run");
      const target = (await git(["rev-parse", "--verify", `${ref}^{commit}`])).trim();
      const before = await snapshotNow("pre-rollback");
      const added = (await git(["diff", "--name-only", "-z", "--no-renames", "--diff-filter=A", target, before.sha])).split("\0").filter(Boolean);
      for (const rel of added) {
        const abs = path.resolve(root, rel);
        if (!abs.startsWith(root + path.sep)) continue;
        fs.rmSync(abs, { force: true });
        // Drop directories that the removal left empty.
        for (let dir = path.dirname(abs); dir !== root; dir = path.dirname(dir)) {
          try { fs.rmdirSync(dir); } catch { break; }
        }
      }
      await git(["read-tree", target]);
      await git(["checkout-index", "-a", "-f"]);
      return { restored: ref, removed: added, undo: before.ref };
    }),
  };
}
