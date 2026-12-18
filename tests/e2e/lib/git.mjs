// Repository file listing for the secrets scan.
// Primary source: `git ls-files` (tracked files). Also includes untracked,
// non-ignored files (`git ls-files --others --exclude-standard`) so a
// just-created scratch secret file is caught before it can be committed.
// If git is unavailable, falls back to a filesystem walk excluding .git and
// node_modules. Paths are repo-relative POSIX strings.
import { spawnSync } from "node:child_process";
import { REPO_ROOT, walkFiles, toRelPosix } from "./repo.mjs";

function gitLsFiles(extraArgs) {
  const res = spawnSync("git", ["ls-files", "-z", ...extraArgs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error || res.status !== 0 || typeof res.stdout !== "string") return null;
  return res.stdout.split("\0").filter(Boolean);
}

/**
 * @returns {{ files: string[], source: string }}
 *   files: sorted, de-duplicated repo-relative POSIX paths.
 *   source: "git" or "walk" (fallback), for failure messages/diagnostics.
 */
export function listRepoFiles() {
  const tracked = gitLsFiles([]);
  if (tracked !== null) {
    const untracked = gitLsFiles(["--others", "--exclude-standard"]) ?? [];
    const files = [...new Set([...tracked, ...untracked])].sort();
    return { files, source: "git" };
  }
  const files = walkFiles(REPO_ROOT).map((abs) => toRelPosix(abs));
  return { files, source: "walk" };
}
