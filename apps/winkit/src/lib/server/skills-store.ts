import fs from "node:fs";
import path from "node:path";
import { workspaceMountDir } from "@/lib/catalog-security";
import { parseSkillMd, renderSkillMd, validateSkillDraft, type SkillDef } from "@/lib/skills";

/**
 * Custom skills on disk: <workspace>/.winkit/skills/<slug>/SKILL.md — the
 * exact location the daemon's winkit-library MCP scans for workspace skills,
 * so saves here are discovered automatically.
 */

const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;

export function safeWorkspaceId(id: unknown): string {
  return typeof id === "string" && WORKSPACE_ID_RE.test(id) ? id : "default";
}

export function skillsDir(workspaceId: string, home?: string): string {
  return path.join(workspaceMountDir(safeWorkspaceId(workspaceId), home), ".winkit", "skills");
}

export function listCustomSkills(workspaceId: string, home?: string): SkillDef[] {
  const dir = skillsDir(workspaceId, home);
  let names: string[] = [];
  try {
    names = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && SLUG_RE.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
  const out: SkillDef[] = [];
  for (const slug of names.sort()) {
    try {
      out.push(parseSkillMd(slug, fs.readFileSync(path.join(dir, slug, "SKILL.md"), "utf8")));
    } catch {
      /* unreadable skill dir: skip, never fail the whole list */
    }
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
  const dir = skillsDir(workspaceId, opts.home);
  const target = path.join(dir, skill.slug);
  fs.mkdirSync(target, { recursive: true });
  const file = path.join(target, "SKILL.md");
  const tmp = file + ".tmp-" + process.pid;
  try {
    fs.writeFileSync(tmp, renderSkillMd(skill), { mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("winkit: could not remove temp file " + tmp + ":", cleanup);
      }
    }
    throw e;
  }
  if (opts.previousSlug && opts.previousSlug !== skill.slug && SLUG_RE.test(opts.previousSlug)) {
    fs.rmSync(path.join(dir, opts.previousSlug), { recursive: true, force: true });
  }
  return { ok: true, skill };
}

export function deleteCustomSkill(workspaceId: string, slug: string, home?: string): boolean {
  if (!SLUG_RE.test(slug)) return false;
  const target = path.join(skillsDir(workspaceId, home), slug);
  if (!fs.existsSync(target)) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}
