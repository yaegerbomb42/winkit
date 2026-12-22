import fs from "node:fs";
import path from "node:path";
import { workspaceMountDir } from "@/lib/catalog-security";
import { writeFileAtomicSync } from "./atomic-write";
import { parseSkillMd, renderSkillMd, validateSkillDraft, type SkillDef } from "@/lib/skills";

/**
 * Custom skills on disk: <workspace>/.winkit/skills/<slug>/SKILL.md — the
 * exact location the daemon's winkit-library MCP scans for workspace skills,
 * so saves here are discovered automatically.
 *
 * The skills dir is agent-writable, so it is untrusted registry input:
 * a planted symlink must never make the host read or write outside the
 * workspace, and registry growth is bounded (measured before these caps:
 * 301 planted skills listed as a 60MB response, a symlinked SKILL.md leaked
 * an outside file's body, and saving through a symlinked slug dir wrote
 * SKILL.md outside the workspace).
 */

const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;

/** Max custom skills per workspace (estimate; updates/renames still work at the cap). */
export const MAX_CUSTOM_SKILLS = 200;
/** Max SKILL.md bytes read into a list (estimate: bodyMax 20k + frontmatter headroom). */
export const MAX_SKILL_FILE_BYTES = 64 * 1024;
/** Max directory entries scanned per list/count (estimate), so a planted flood stays bounded. */
const MAX_SKILL_SCAN = 1000;

export function safeWorkspaceId(id: unknown): string {
  return typeof id === "string" && WORKSPACE_ID_RE.test(id) ? id : "default";
}

export function skillsDir(workspaceId: string, home?: string): string {
  return path.join(workspaceMountDir(safeWorkspaceId(workspaceId), home), ".winkit", "skills");
}

function lstatOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * True when an existing `.winkit` or `skills` component is a symlink or a
 * non-directory. Following it would move every read/write/delete in this
 * module outside the workspace. Missing components are fine (not yet created).
 */
function parentChainBlocked(workspaceId: string, home?: string): boolean {
  const root = workspaceMountDir(safeWorkspaceId(workspaceId), home);
  for (const rel of [".winkit", path.join(".winkit", "skills")]) {
    const st = lstatOrNull(path.join(root, rel));
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return true;
  }
  return false;
}

/** Slug directories in the skills dir, bounded scan; symlinks never count. */
function slugDirs(dir: string, stopAt = MAX_SKILL_SCAN): string[] {
  const out: string[] = [];
  let handle: fs.Dir | null = null;
  try {
    handle = fs.opendirSync(dir);
    let entry: fs.Dirent | null;
    while ((entry = handle.readSync()) !== null) {
      // Dirent.isDirectory() is false for a symlink to a directory.
      if (entry.isDirectory() && SLUG_RE.test(entry.name)) {
        out.push(entry.name);
        if (out.length >= stopAt) break;
      }
    }
  } catch {
    return [];
  } finally {
    try {
      handle?.closeSync();
    } catch (err) {
      console.warn("[skills] dir close failed:", err instanceof Error ? err.message : err);
    }
  }
  return out;
}

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** Reads one SKILL.md without following a symlink and without buffering oversized files. */
function readSkillFile(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) return null;
    return fs.readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (err) {
        console.warn("[skills] file close failed:", err instanceof Error ? err.message : err);
      }
    }
  }
}

export function listCustomSkills(workspaceId: string, home?: string): SkillDef[] {
  if (parentChainBlocked(workspaceId, home)) return [];
  const dir = skillsDir(workspaceId, home);
  const out: SkillDef[] = [];
  for (const slug of slugDirs(dir).sort()) {
    if (out.length >= MAX_CUSTOM_SKILLS) break;
    const text = readSkillFile(path.join(dir, slug, "SKILL.md"));
    if (text === null) continue; /* symlinked/oversized/unreadable: skip, never fail the list */
    out.push(parseSkillMd(slug, text));
  }
  return out;
}

export type SaveSkillResult = { ok: true; skill: SkillDef } | { ok: false; errors: string[] };

/**
 * Creates or updates a custom skill. When previousSlug differs from the new
 * slug (rename), the old directory is removed after the new one is written.
 */
export function saveCustomSkill(
  workspaceId: string,
  draft: unknown,
  opts: { previousSlug?: string; home?: string } = {},
): SaveSkillResult {
  const v = validateSkillDraft(draft);
  if (!v.ok) return v;
  const skill = v.skill;
  if (parentChainBlocked(workspaceId, opts.home))
    return { ok: false, errors: ["skills directory is a symlink or not a directory; refusing to write outside the workspace"] };
  const dir = skillsDir(workspaceId, opts.home);
  const target = path.join(dir, skill.slug);
  const existing = lstatOrNull(target);
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory()))
    return { ok: false, errors: [`skill "${skill.slug}" path is a symlink or not a directory; refusing to write through it`] };
  const previous =
    opts.previousSlug && opts.previousSlug !== skill.slug && SLUG_RE.test(opts.previousSlug)
      ? path.join(dir, opts.previousSlug)
      : null;
  const previousStat = previous ? lstatOrNull(previous) : null;
  const freesSlot = !!previousStat && previousStat.isDirectory() && !previousStat.isSymbolicLink();
  if (!existing && !freesSlot && slugDirs(dir, MAX_CUSTOM_SKILLS).length >= MAX_CUSTOM_SKILLS)
    return { ok: false, errors: [`custom skill limit is ${MAX_CUSTOM_SKILLS} per workspace; delete a skill before adding another`] };
  fs.mkdirSync(target, { recursive: true });
  // Re-check after mkdir: the path we are about to write into must be a real
  // directory, not a link planted between the check above and now.
  const created = lstatOrNull(target);
  if (!created || created.isSymbolicLink() || !created.isDirectory())
    return { ok: false, errors: [`skill "${skill.slug}" path is a symlink or not a directory; refusing to write through it`] };
  // Exclusive-create random temp: a planted "<file>.tmp-<pid>" symlink in
  // this agent-writable dir must not be followed out of the workspace.
  writeFileAtomicSync(path.join(target, "SKILL.md"), renderSkillMd(skill), { mode: 0o644 });
  if (previous && previousStat) removeSlugPath(previous, previousStat);
  return { ok: true, skill };
}

/** Removes a slug path: a symlink loses only the link, never its target. */
function removeSlugPath(target: string, st: fs.Stats): void {
  if (st.isSymbolicLink()) fs.unlinkSync(target);
  else fs.rmSync(target, { recursive: true, force: true });
}

export function deleteCustomSkill(workspaceId: string, slug: string, home?: string): boolean {
  if (!SLUG_RE.test(slug)) return false;
  if (parentChainBlocked(workspaceId, home)) return false;
  const target = path.join(skillsDir(workspaceId, home), slug);
  const st = lstatOrNull(target);
  if (!st) return false;
  removeSlugPath(target, st);
  return true;
}
