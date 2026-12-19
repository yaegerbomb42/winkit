// Repo-root resolution and filesystem walks shared by the e2e smoke suite.
// Zero dependencies: Node built-ins only.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// tests/e2e/lib/repo.mjs -> ../../.. = repo root, regardless of process cwd.
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const APPS_DIR = join(REPO_ROOT, "apps");

/** Absolute path -> repo-relative POSIX path ("apps/winkit/index.html"). */
export function toRelPosix(absPath) {
  return relative(REPO_ROOT, absPath).split(sep).join("/");
}

/** True if the path exists (file, directory, or symlink to either). */
export function pathExists(absPath) {
  return existsSync(absPath);
}

export function readText(absPath) {
  return readFileSync(absPath, "utf8");
}

/**
 * Recursively list files under `rootAbs`. Skips `skipDirNames` directories
 * (node_modules, .git) and follows symlinked directories with a visited-set
 * guard. Returns absolute paths sorted by repo-relative POSIX path.
 */
export function walkFiles(rootAbs, { skipDirNames = new Set(["node_modules", ".git"]) } = {}) {
  const out = [];
  const visited = new Set();
  const visit = (dir) => {
    let real;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirNames.has(entry.name)) visit(full);
      } else if (entry.isFile()) {
        out.push(full);
      } else if (entry.isSymbolicLink()) {
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          if (!skipDirNames.has(entry.name)) visit(full);
        } else if (st.isFile()) {
          out.push(full);
        }
      }
    }
  };
  visit(rootAbs);
  out.sort((a, b) => toRelPosix(a).localeCompare(toRelPosix(b)));
  return out;
}

/** Top-level app directories: apps/<slug> (absolute paths, sorted). */
export function listAppDirs() {
  if (!existsSync(APPS_DIR)) return [];
  return readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(APPS_DIR, e.name))
    .sort((a, b) => toRelPosix(a).localeCompare(toRelPosix(b)));
}

/** Every *.html file under apps/, recursively (absolute paths, sorted). */
export function listAppHtmlFiles() {
  if (!existsSync(APPS_DIR)) return [];
  return walkFiles(APPS_DIR).filter((f) => f.toLowerCase().endsWith(".html"));
}

export { join, resolve, dirname, sep };
