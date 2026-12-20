/* Task template catalog (sprint lane: templates / scheduling / notify).
 * Pure module: no Node imports, no I/O, no globals mutated — safe to import
 * from the daemon, from tests, or to copy into a browser bundle.
 *
 * A template is data:
 *   { id, title, category, description, prompt, variables, defaultPreset,
 *     defaultBudgetMs, providerHints, expectedOutput, tags }
 * `prompt` contains {{variable}} placeholders. Every placeholder must be
 * declared in `variables` ({ name, label, required, default?, placeholder? })
 * and every declared variable must appear in the prompt — validateTemplate
 * enforces both directions so a typo cannot ship silently.
 */

export const TEMPLATE_CATEGORIES = Object.freeze([
  "research", "monitoring", "coding", "content", "briefing", "ops",
]);

/* Budget presets mirror the site's run-for presets (index.html PRESETS). */
export const TEMPLATE_PRESETS = Object.freeze(["10m", "30m", "1h", "4h", "12h", "24h", "until-done"]);

const MIN = 60_000;

function tpl(t) {
  for (const v of t.variables) Object.freeze(v);
  Object.freeze(t.variables);
  Object.freeze(t.providerHints.preferred);
  Object.freeze(t.providerHints);
  Object.freeze(t.tags);
  return Object.freeze(t);
}

export const TEMPLATES = Object.freeze([
  tpl({
    id: "research-report",
    title: "Research report",
    category: "research",
    description: "A sourced, structured report on one question, with uncertainty called out.",
    prompt:
      "Research {{topic}} and write a report that answers: {{question}}. " +
      "Structure it as: short answer first, then the evidence for and against, " +
      "then what is still unknown. Cite a source for every factual claim and " +
      "say plainly where sources disagree or where you could not verify something. " +
      "Audience: {{audience}}. Keep it under {{max_words}} words.",
    variables: [
      { name: "topic", label: "Topic", required: true, placeholder: "e.g. solid-state batteries for EVs" },
      { name: "question", label: "Question to answer", required: true, placeholder: "e.g. are they shipping in production cars before 2028?" },
      { name: "audience", label: "Audience", required: false, default: "a smart non-specialist" },
      { name: "max_words", label: "Max words", required: false, default: "1200" },
    ],
    defaultPreset: "1h",
    defaultBudgetMs: 60 * MIN,
    providerHints: { preferred: ["large-context", "reasoning"], notes: "Long context helps; a tiny router model tends to produce unsourced filler." },
    expectedOutput: "A markdown report: short answer, evidence for/against with citations, open unknowns.",
    tags: ["report", "citations", "analysis"],
  }),
  tpl({
    id: "monitoring-watch",
    title: "Monitoring watch",
    category: "monitoring",
    description: "Check a source on a schedule and report only what changed.",
    prompt:
      "Check {{source}} for changes since the last check. Report only what is new " +
      "or different about {{watch_for}}; if nothing material changed, say exactly " +
      "that in one line. For each change give: what changed, when, and why it might " +
      "matter. Do not repeat background that has not changed. Alert threshold: {{threshold}}.",
    variables: [
      { name: "source", label: "Source to check", required: true, placeholder: "URL, feed, repo, or page name" },
      { name: "watch_for", label: "What to watch for", required: true, placeholder: "e.g. pricing or plan changes" },
      { name: "threshold", label: "Alert threshold", required: false, default: "anything a user of the source would want to know the same day" },
    ],
    defaultPreset: "10m",
    defaultBudgetMs: 10 * MIN,
    providerHints: { preferred: ["fast", "cheap"], notes: "Short, frequent checks: prefer a fast model over a deep one." },
    expectedOutput: "Either a one-line 'no material change' or a short list of changes with dates and impact.",
    tags: ["watch", "diff", "alert", "recurring"],
  }),
  tpl({
    id: "overnight-coding",
    title: "Overnight coding",
    category: "coding",
    description: "A long unattended coding run with tests and an honest handoff note.",
    prompt:
      "Work on {{repo_or_project}}: {{goal}}. Constraints: {{constraints}}. " +
      "Work in small verified steps: reproduce or measure first, change one thing, " +
      "run the relevant tests, and record the real exit codes. Never claim a test " +
      "passed without running it. If you get blocked, write down exactly where and " +
      "what you tried instead of guessing. Finish with a handoff note: what changed, " +
      "what was verified (with counts), and what remains unverified.",
    variables: [
      { name: "repo_or_project", label: "Repo or project", required: true, placeholder: "path or repo name" },
      { name: "goal", label: "Goal", required: true, placeholder: "e.g. fix the flaky checkout tests" },
      { name: "constraints", label: "Constraints", required: false, default: "no new dependencies, no secrets in commits, keep the diff reviewable" },
    ],
    defaultPreset: "12h",
    defaultBudgetMs: 12 * 60 * MIN,
    providerHints: { preferred: ["coding", "reasoning", "large-context"], notes: "Use the strongest coding model available; grunt models stall on multi-file work." },
    expectedOutput: "Code changes plus a handoff note: diff summary, test counts with exit codes, unverified tail.",
    tags: ["code", "long-run", "tests", "handoff"],
  }),
  tpl({
    id: "content-pipeline",
    title: "Content pipeline",
    category: "content",
    description: "Turn raw material into a batch of publishable drafts in one voice.",
    prompt:
      "Turn this material into {{count}} pieces of {{format}} about {{topic}}: {{material}}. " +
      "Voice: {{voice}}. Each piece must stand alone, open with a concrete hook (no " +
      "generic throat-clearing), and end with one clear next step for the reader. " +
      "Flag any claim in the material you could not verify instead of repeating it as fact.",
    variables: [
      { name: "material", label: "Source material", required: true, placeholder: "paste notes, links, or a transcript" },
      { name: "topic", label: "Topic", required: true },
      { name: "format", label: "Format", required: false, default: "short posts" },
      { name: "count", label: "How many", required: false, default: "5" },
      { name: "voice", label: "Voice", required: false, default: "plain, specific, no hype" },
    ],
    defaultPreset: "30m",
    defaultBudgetMs: 30 * MIN,
    providerHints: { preferred: ["writing", "large-context"], notes: "Context size matters more than reasoning depth when the material is long." },
    expectedOutput: "The requested number of standalone drafts, plus a list of unverified claims found in the material.",
    tags: ["writing", "drafts", "batch"],
  }),
  tpl({
    id: "daily-brief",
    title: "Daily brief",
    category: "briefing",
    description: "A short morning brief: what matters today, in priority order.",
    prompt:
      "Write today's brief for {{who}}. Cover: {{topics}}. Lead with the three things " +
      "that most affect today's decisions, each in two sentences or fewer, then a " +
      "short 'also worth knowing' list. Date every item, drop anything older than " +
      "{{freshness}}, and say when a topic has no news instead of padding it.",
    variables: [
      { name: "who", label: "Brief for", required: false, default: "me" },
      { name: "topics", label: "Topics", required: true, placeholder: "e.g. my industry, local weather, two named competitors" },
      { name: "freshness", label: "Freshness window", required: false, default: "24 hours" },
    ],
    defaultPreset: "10m",
    defaultBudgetMs: 10 * MIN,
    providerHints: { preferred: ["fast"], notes: "A brief that arrives late is useless; prefer speed and keep the budget short." },
    expectedOutput: "Top-3 items with dates, then a short also-worth-knowing list; empty topics named as empty.",
    tags: ["brief", "morning", "recurring", "digest"],
  }),
  tpl({
    id: "competitor-watch",
    title: "Competitor watch",
    category: "monitoring",
    description: "Track named competitors' moves and what they imply for you.",
    prompt:
      "Check what {{competitors}} have shipped, announced, or changed since the last " +
      "check, focusing on {{focus}}. For each move: what happened, the date, the " +
      "source, and one sentence on what it implies for {{our_position}}. Separate " +
      "confirmed facts from rumours, and end with the single move most worth reacting to — or say none is.",
    variables: [
      { name: "competitors", label: "Competitors", required: true, placeholder: "names or URLs, comma-separated" },
      { name: "focus", label: "Focus", required: false, default: "product, pricing, and positioning" },
      { name: "our_position", label: "Our position", required: false, default: "us" },
    ],
    defaultPreset: "30m",
    defaultBudgetMs: 30 * MIN,
    providerHints: { preferred: ["reasoning", "large-context"], notes: "The implication sentence is the value; a weak model just lists press releases." },
    expectedOutput: "Dated, sourced competitor moves with implications, facts separated from rumours, one recommended reaction or none.",
    tags: ["competitors", "watch", "recurring", "strategy"],
  }),
  tpl({
    id: "inbox-calendar-digest",
    title: "Inbox & calendar digest",
    category: "briefing",
    description: "Summarise unread mail and upcoming events into actions, not a dump.",
    prompt:
      "Digest my inbox and calendar for {{window}}. Group mail into: needs a reply " +
      "(with a one-line suggested reply each), needs a decision, and FYI only. List " +
      "calendar events with times and flag conflicts or events needing preparation. " +
      "Never invent a sender, time, or commitment that is not in the source data; " +
      "if a source is unreachable, say so instead of summarising from memory.",
    variables: [
      { name: "window", label: "Window", required: false, default: "today and tomorrow" },
    ],
    defaultPreset: "10m",
    defaultBudgetMs: 10 * MIN,
    providerHints: { preferred: ["fast", "large-context"], notes: "Needs connector access to mail/calendar; without it the run must say so, not improvise." },
    expectedOutput: "Reply/decision/FYI groups with suggested replies, plus events with conflicts and prep flags.",
    tags: ["email", "calendar", "digest", "recurring"],
  }),
  tpl({
    id: "data-cleanup",
    title: "Data cleanup",
    category: "ops",
    description: "Clean a dataset with a before/after audit trail, never silent edits.",
    prompt:
      "Clean {{dataset}}: {{goal}}. Rules: {{rules}}. Before changing anything, " +
      "profile the data (row count, columns, obvious defects with counts). Apply " +
      "changes in a copy, never in place, and produce an audit log of every change " +
      "class with before/after counts. Rows you cannot fix confidently go to a " +
      "quarantine list with the reason — do not guess values into existence.",
    variables: [
      { name: "dataset", label: "Dataset", required: true, placeholder: "file path or description" },
      { name: "goal", label: "Cleanup goal", required: true, placeholder: "e.g. dedupe customers and normalise dates to ISO" },
      { name: "rules", label: "Rules", required: false, default: "no silent deletions; keep originals recoverable" },
    ],
    defaultPreset: "1h",
    defaultBudgetMs: 60 * MIN,
    providerHints: { preferred: ["coding", "reasoning"], notes: "Scriptable work: a coding model that writes and runs a script beats hand-editing rows." },
    expectedOutput: "Cleaned copy, profile summary, per-change audit log with counts, quarantine list with reasons.",
    tags: ["data", "cleanup", "audit"],
  }),
]);

const VAR_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Placeholder names in a prompt, in first-appearance order, de-duplicated. */
export function extractVariables(prompt) {
  const seen = [];
  for (const m of String(prompt ?? "").matchAll(VAR_RE)) {
    if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Structural validation. Returns { ok, errors } — never throws. */
export function validateTemplate(t) {
  const errors = [];
  if (!t || typeof t !== "object") return { ok: false, errors: ["template must be an object"] };
  if (!ID_RE.test(String(t.id ?? ""))) errors.push("id must be kebab-case");
  if (!String(t.title ?? "").trim()) errors.push("title is required");
  if (!TEMPLATE_CATEGORIES.includes(t.category)) errors.push(`category must be one of ${TEMPLATE_CATEGORIES.join(", ")}`);
  if (!String(t.prompt ?? "").trim()) errors.push("prompt is required");
  if (!String(t.expectedOutput ?? "").trim()) errors.push("expectedOutput is required");
  if (t.defaultPreset != null && !TEMPLATE_PRESETS.includes(t.defaultPreset)) {
    errors.push(`defaultPreset must be one of ${TEMPLATE_PRESETS.join(", ")}`);
  }
  if (t.defaultBudgetMs != null && !(Number.isFinite(t.defaultBudgetMs) && t.defaultBudgetMs > 0)) {
    errors.push("defaultBudgetMs must be a positive number");
  }
  if (!Array.isArray(t.variables)) {
    errors.push("variables must be an array");
  } else {
    const declared = new Set();
    for (const v of t.variables) {
      if (!v || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(String(v.name ?? ""))) {
        errors.push(`variable name invalid: ${v?.name}`);
        continue;
      }
      if (declared.has(v.name)) errors.push(`duplicate variable: ${v.name}`);
      declared.add(v.name);
      if (!String(v.label ?? "").trim()) errors.push(`variable ${v.name} needs a label`);
      if (v.required && v.default != null && String(v.default).trim() !== "") {
        errors.push(`variable ${v.name} is required but has a default`);
      }
    }
    for (const name of extractVariables(t.prompt)) {
      if (!declared.has(name)) errors.push(`prompt uses undeclared variable: ${name}`);
    }
    for (const name of declared) {
      if (!extractVariables(t.prompt).includes(name)) errors.push(`declared variable not used in prompt: ${name}`);
    }
  }
  if (t.providerHints != null) {
    if (typeof t.providerHints !== "object" || !Array.isArray(t.providerHints.preferred)) {
      errors.push("providerHints.preferred must be an array");
    }
  }
  if (t.tags != null && !Array.isArray(t.tags)) errors.push("tags must be an array");
  return { ok: errors.length === 0, errors };
}

/** Validate a whole catalog, including id uniqueness. */
export function validateCatalog(list = TEMPLATES) {
  const errors = [];
  const ids = new Set();
  for (const t of list) {
    const r = validateTemplate(t);
    for (const e of r.errors) errors.push(`${t?.id ?? "?"}: ${e}`);
    if (ids.has(t?.id)) errors.push(`duplicate template id: ${t.id}`);
    ids.add(t?.id);
  }
  return { ok: errors.length === 0, errors };
}

export function getTemplate(id, list = TEMPLATES) {
  return list.find((t) => t.id === id) ?? null;
}

function haystack(t) {
  return [t.id, t.title, t.category, t.description, t.expectedOutput, ...(t.tags ?? [])]
    .join(" ").toLowerCase();
}

/** Free-text search: every whitespace-separated term must match somewhere. */
export function searchTemplates(query, list = TEMPLATES) {
  const terms = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...list];
  return list.filter((t) => terms.every((term) => haystack(t).includes(term)));
}

/** Filter by category / tag / query / budget ceiling, combined with AND. */
export function filterTemplates({ category = null, tag = null, query = null, maxBudgetMs = null } = {}, list = TEMPLATES) {
  let out = query ? searchTemplates(query, list) : [...list];
  if (category) out = out.filter((t) => t.category === category);
  if (tag) out = out.filter((t) => (t.tags ?? []).includes(tag));
  if (maxBudgetMs != null) out = out.filter((t) => (t.defaultBudgetMs ?? Infinity) <= maxBudgetMs);
  return out;
}

export function listTemplates(list = TEMPLATES) {
  return [...list];
}

export class MissingVariablesError extends Error {
  constructor(templateId, missing) {
    super(`template ${templateId} is missing required variable(s): ${missing.join(", ")}`);
    this.name = "MissingVariablesError";
    this.code = "MISSING_VARIABLES";
    this.templateId = templateId;
    this.missing = missing;
  }
}

/**
 * Render a template (by id or object) with variable values.
 * Defaults fill optional variables; a required variable that is absent,
 * null, or blank throws MissingVariablesError listing every missing name.
 * Unknown extra values are ignored but reported in `unused`.
 * Returns { templateId, title, prompt, used, unused, defaultPreset, defaultBudgetMs }.
 */
export function renderTemplate(idOrTemplate, vars = {}, list = TEMPLATES) {
  const t = typeof idOrTemplate === "string" ? getTemplate(idOrTemplate, list) : idOrTemplate;
  if (!t) throw new Error(`unknown template: ${idOrTemplate}`);
  const check = validateTemplate(t);
  if (!check.ok) throw new Error(`invalid template ${t.id}: ${check.errors.join("; ")}`);
  const values = vars && typeof vars === "object" ? vars : {};
  const missing = [];
  // Null-prototype + own-property reads: "constructor"/"toString" are legal
  // variable names, and on plain objects they resolve through
  // Object.prototype — a missing required variable rendered the native
  // function source into the prompt instead of throwing.
  const resolved = Object.create(null);
  for (const v of t.variables) {
    const raw = Object.hasOwn(values, v.name) ? values[v.name] : undefined;
    const text = raw == null ? "" : String(raw).trim();
    if (text) resolved[v.name] = text;
    else if (v.default != null && String(v.default).trim()) resolved[v.name] = String(v.default).trim();
    else if (v.required) missing.push(v.name);
    else resolved[v.name] = "";
  }
  if (missing.length) throw new MissingVariablesError(t.id, missing);
  const prompt = t.prompt.replace(VAR_RE, (_, name) => (Object.hasOwn(resolved, name) ? resolved[name] : ""));
  const declared = new Set(t.variables.map((v) => v.name));
  return {
    templateId: t.id,
    title: t.title,
    prompt,
    used: { ...resolved },
    unused: Object.keys(values).filter((k) => !declared.has(k)),
    defaultPreset: t.defaultPreset ?? null,
    defaultBudgetMs: t.defaultBudgetMs ?? null,
    providerHints: t.providerHints ?? { preferred: [] },
    expectedOutput: t.expectedOutput,
  };
}
