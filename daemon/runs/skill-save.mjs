// Skill save/rerun: a successful trajectory's prompt becomes a reusable,
// parameterized workspace skill (.winkit/skills/<slug>/SKILL.md — the exact
// location existing library discovery scans), rerunnable through the queue.
//
// Parity slice (docs/COMPETITOR-PARITY.md: skills from successful runs).
// Secrets are scrubbed before save (shared redactor); saving never silently
// overwrites an existing skill; rerun params are typed (required/default,
// unknown rejected) and a skill cannot widen tool permissions — it is only
// a prompt template entering the same queue/approval path as any run.
import fs from "node:fs";
import path from "node:path";
import { redactString } from "../../shared/redact.mjs";

export class SkillError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const PARAM_RE = /^[a-z][a-z0-9_]{0,39}$/;
const PROMPT_MAX = 20_000;

export function skillSlug(name) {
  const slug = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return SLUG_RE.test(slug) ? slug : null;
}

function skillsDir(workDir) {
  return path.join(workDir, ".winkit", "skills");
}

function normalizeParams(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new SkillError("params must be an array");
  const seen = new Set();
  return input.slice(0, 32).map((p) => {
    const name = String((p && p.name) || "");
    if (!PARAM_RE.test(name)) throw new SkillError("invalid param name: " + name);
    if (seen.has(name)) throw new SkillError("duplicate param: " + name);
    seen.add(name);
    return {
      name,
      required: !!(p && p.required),
      default: p && p.default !== undefined && p.default !== null ? String(p.default).slice(0, 2000) : null,
    };
  });
}

function readMeta(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "skill.json"), "utf8"));
    return meta && typeof meta === "object" ? meta : null;
  } catch { return null; }
}

export function saveSkill(workDir, input = {}) {
  const slug = skillSlug(input.name);
  if (!slug) throw new SkillError("name must slugify to [a-z0-9-]{2,60}");
  const rawPrompt = String(input.prompt || "").trim();
  if (!rawPrompt) throw new SkillError("prompt is required (or a runId with a prompt to save)");
  if (rawPrompt.length > PROMPT_MAX) throw new SkillError("prompt too long");
  const params = normalizeParams(input.params);
  // Every {{placeholder}} must be a declared param, and vice versa is fine.
  for (const m of rawPrompt.matchAll(/\{\{([a-z][a-z0-9_]*)\}\}/g)) {
    if (!params.some((p) => p.name === m[1])) throw new SkillError("undeclared param in prompt: " + m[1]);
  }
  const description = String(input.description || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const prompt = redactString(rawPrompt);
  const scrubbed = prompt === rawPrompt ? 0 : (prompt.match(/\[redacted\]/g) || []).length;
  const dir = path.join(skillsDir(workDir), slug);
  if (fs.existsSync(path.join(dir, "SKILL.md")) && input.overwrite !== true) {
    throw new SkillError("skill already exists: " + slug + " (pass overwrite:true to replace)", 409);
  }
  // Refuse symlinked components: a planted link must not redirect the write.
  for (const rel of [".winkit", path.join(".winkit", "skills"), path.join(".winkit", "skills", slug)]) {
    let st = null;
    try { st = fs.lstatSync(path.join(workDir, rel)); } catch { st = null; }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new SkillError("skills path is not a plain directory", 409);
  }
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    slug, name: String(input.name).slice(0, 120), description, params,
    sourceRunId: typeof input.sourceRunId === "string" && input.sourceRunId ? input.sourceRunId.slice(0, 128) : null,
    savedAt: new Date().toISOString(), version: 1,
  };
  const md = ["---", "name: " + slug, "description: " + (description || meta.name), "---", "", prompt, ""].join("\n");
  const writeAtomic = (file, text) => {
    const tmp = file + "." + process.pid + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o644);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  };
  writeAtomic(path.join(dir, "SKILL.md"), md);
  writeAtomic(path.join(dir, "skill.json"), JSON.stringify(meta, null, 2));
  return { ...meta, scrubbed, path: ".winkit/skills/" + slug + "/SKILL.md" };
}

export function listSavedSkills(workDir) {
  let names = [];
  try { names = fs.readdirSync(skillsDir(workDir)); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    if (!SLUG_RE.test(name)) continue;
    const meta = readMeta(path.join(skillsDir(workDir), name));
    if (meta && meta.slug === name) out.push(meta);
  }
  return out.slice(0, 200);
}

export function renderSkillPrompt(workDir, slug, values = {}) {
  if (!SLUG_RE.test(String(slug || ""))) throw new SkillError("invalid skill slug");
  const dir = path.join(skillsDir(workDir), slug);
  const meta = readMeta(dir);
  let text = null;
  try { text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"); } catch { text = null; }
  if (!meta || text === null) throw new SkillError("skill not found: " + slug, 404);
  const front = text.match(/^---\n[\s\S]*?\n---\s*/);
  const prompt = (front ? text.slice(front[0].length) : text).trim();
  const vals = values && typeof values === "object" ? values : {};
  for (const key of Object.keys(vals)) {
    if (!meta.params.some((p) => p.name === key)) throw new SkillError("unknown param: " + key);
  }
  return prompt.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (_, name) => {
    const spec = meta.params.find((p) => p.name === name);
    const v = vals[name] !== undefined && vals[name] !== null && vals[name] !== "" ? String(vals[name]) : spec?.default;
    if (v === null || v === undefined || v === "") {
      if (spec?.required) throw new SkillError("missing required param: " + name);
      return "";
    }
    return v.slice(0, 4000);
  }).slice(0, PROMPT_MAX);
}
