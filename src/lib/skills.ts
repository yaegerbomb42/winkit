/**
 * Skills Studio: starter skill library + custom skill validation, import/export
 * and SKILL.md (de)serialization.
 *
 * Custom skills live in the workspace at `.winkit/skills/<slug>/SKILL.md`,
 * which is exactly where the daemon's winkit-library MCP discovers workspace
 * skills, so anything saved here is picked up automatically on the next
 * library catalog build.
 */

/**
 * Optional JIT routing hints for a skill. The skill router mounts a skill when the
 * active prompt or the touched files match; `always` keeps it mounted every turn.
 */
export type SkillTrigger = {
  /** Prompt keywords/phrases (case-insensitive word match). */
  keywords?: string[];
  /** Workspace-relative file globs (`src/**\/*.tsx`, `**\/*.{ts,tsx}`). */
  globs?: string[];
  /** Mount regardless of prompt or files. */
  always?: boolean;
};

export type SkillDef = {
  /** Directory slug; also the workspace skill id suffix. */
  slug: string;
  name: string;
  description: string;
  tags: string[];
  /** Markdown workflow body (frontmatter excluded). */
  body: string;
  /** Optional JIT routing hints; absent means auto-match on name/description/tags only. */
  triggers?: SkillTrigger;
};

export type SkillDraft = {
  name: string;
  description: string;
  tags: string[];
  body: string;
  triggers?: SkillTrigger;
};

export const SKILL_LIMITS = {
  nameMax: 60,
  descriptionMax: 300,
  bodyMin: 20,
  bodyMax: 20_000,
  tagsMax: 12,
  tagMax: 32,
  keywordsMax: 16,
  keywordMax: 32,
  globsMax: 12,
  globMax: 120,
  /** Max skills accepted from one import payload (estimate). */
  importMax: 100,
} as const;

/**
 * Frontmatter is line-oriented (`key: value`), so every value that lands in
 * it must be single-line: a newline in a name/keyword/glob otherwise injects
 * extra frontmatter keys — measured: `name: "Evil\nalways: true"` mounted
 * the skill on every turn without the user ever opting into `always`.
 */
export function singleLineSkillField(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Splits a comma list without breaking brace alternations such as `**\/*.{ts,tsx}`. */
export function splitTriggerList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Normalizes a keyword/glob list (array or comma string), dropping blanks, dups and over-long entries. */
export function normalizeTriggerList(value: unknown, maxItems: number, maxLen: number): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? splitTriggerList(value) : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const v = singleLineSkillField(item);
    if (!v || v.length > maxLen || out.includes(v)) continue;
    out.push(v);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Validates/normalizes a triggers object; undefined when nothing usable is left. */
export function normalizeSkillTrigger(raw: unknown): SkillTrigger | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const keywords = [...new Set(normalizeTriggerList(r.keywords ?? r.keyword, SKILL_LIMITS.keywordsMax, SKILL_LIMITS.keywordMax).map((k) => k.toLowerCase()))];
  const globs = normalizeTriggerList(r.globs ?? r.files ?? r.paths ?? r.glob, SKILL_LIMITS.globsMax, SKILL_LIMITS.globMax);
  const always = r.always === true || r.always === "true" || r.always === 1;
  if (!keywords.length && !globs.length && !always) return undefined;
  return { ...(keywords.length ? { keywords } : {}), ...(globs.length ? { globs } : {}), ...(always ? { always: true } : {}) };
}

/** Filesystem-safe slug for a skill name ("PR Reviewer" -> "pr-reviewer"). */
export function slugifySkillName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

export type SkillValidation = { ok: true; skill: SkillDef } | { ok: false; errors: string[] };

/** Validates a draft from the editor or an import payload. Never throws. */
export function validateSkillDraft(input: unknown): SkillValidation {
  const errors: string[] = [];
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const name = typeof raw.name === "string" ? singleLineSkillField(raw.name) : "";
  const description = typeof raw.description === "string" ? singleLineSkillField(raw.description) : "";
  const bodyRaw = raw.body ?? raw.skill ?? raw.instructions ?? raw.prompt;
  const body = typeof bodyRaw === "string" ? bodyRaw.trim() : "";
  const tagsIn = Array.isArray(raw.tags) ? raw.tags : typeof raw.tags === "string" ? raw.tags.split(",") : [];

  if (!name) errors.push("name is required");
  else if (name.length > SKILL_LIMITS.nameMax) errors.push(`name must be at most ${SKILL_LIMITS.nameMax} characters`);
  const slug = slugifySkillName(name);
  if (name && slug.length < 2) errors.push("name must contain at least two letters or digits");
  if (!description) errors.push("description is required");
  else if (description.length > SKILL_LIMITS.descriptionMax)
    errors.push(`description must be at most ${SKILL_LIMITS.descriptionMax} characters`);
  if (body.length < SKILL_LIMITS.bodyMin) errors.push(`skill body must be at least ${SKILL_LIMITS.bodyMin} characters`);
  else if (body.length > SKILL_LIMITS.bodyMax) errors.push(`skill body must be at most ${SKILL_LIMITS.bodyMax} characters`);

  const tags: string[] = [];
  for (const t of tagsIn) {
    if (typeof t !== "string") continue;
    const tag = t.trim().toLowerCase().replace(/\s+/g, "-");
    if (!tag || tag.length > SKILL_LIMITS.tagMax || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= SKILL_LIMITS.tagsMax) break;
  }

  const triggers = normalizeSkillTrigger(raw.triggers);

  if (errors.length) return { ok: false, errors };
  return { ok: true, skill: { slug, name, description, tags, body, ...(triggers ? { triggers } : {}) } };
}

/**
 * Parses an import payload: a single skill object, an array of them, or
 * `{ skills: [...] }`. Returns every valid skill plus per-item errors so the
 * UI can show exactly what was rejected and why.
 */
export function parseSkillImport(text: string): { skills: SkillDef[]; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { skills: [], errors: ["not valid JSON"] };
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).skills)
      ? ((parsed as Record<string, unknown>).skills as unknown[])
      : [parsed];
  if (!items.length) return { skills: [], errors: ["no skills found in import"] };
  const skills: SkillDef[] = [];
  const errors: string[] = [];
  if (items.length > SKILL_LIMITS.importMax)
    errors.push(`import limit is ${SKILL_LIMITS.importMax} skills; ${items.length - SKILL_LIMITS.importMax} extra item(s) ignored`);
  const seenSlugs = new Set<string>();
  items.slice(0, SKILL_LIMITS.importMax).forEach((item, i) => {
    const v = validateSkillDraft(item);
    if (!v.ok) {
      errors.push(...v.errors.map((e) => `skill ${i + 1}: ${e}`));
    } else if (seenSlugs.has(v.skill.slug)) {
      // Same slug = same on-disk directory; accepting both would silently
      // overwrite the first skill when the import is saved.
      errors.push(`skill ${i + 1}: duplicate slug "${v.skill.slug}" in import`);
    } else {
      seenSlugs.add(v.skill.slug);
      skills.push(v.skill);
    }
  });
  return { skills, errors };
}

/** Portable export shape; round-trips through parseSkillImport. */
export function skillExportJson(skill: SkillDef): string {
  return JSON.stringify(
    { winkitSkill: 1, name: skill.name, description: skill.description, tags: skill.tags, body: skill.body, ...(skill.triggers ? { triggers: skill.triggers } : {}) },
    null,
    2,
  );
}

/** Renders the SKILL.md the daemon reads (frontmatter description + body + JIT hints). */
export function renderSkillMd(skill: SkillDef): string {
  // Defense in depth: single-line every frontmatter value here too, so a
  // SkillDef that bypassed validateSkillDraft still cannot inject keys.
  const one = singleLineSkillField;
  const list = (values: string[]) => values.map(one).filter(Boolean).join(", ");
  const lines = ["---", `name: ${one(skill.name)}`, `description: ${one(skill.description)}`];
  if (skill.tags.length) lines.push(`tags: ${list(skill.tags)}`);
  if (skill.triggers?.keywords?.length) lines.push(`keywords: ${list(skill.triggers.keywords)}`);
  if (skill.triggers?.globs?.length) lines.push(`globs: ${list(skill.triggers.globs)}`);
  if (skill.triggers?.always) lines.push("always: true");
  lines.push("---", "", skill.body.trim(), "");
  return lines.join("\n");
}

/** Inverse of renderSkillMd; tolerant of hand-written SKILL.md files. */
export function parseSkillMd(slug: string, text: string): SkillDef {
  const front = text.match(/^---\n([\s\S]*?)\n---\s*/);
  const meta = new Map<string, string>();
  if (front) {
    for (const line of front[1].split("\n")) {
      const m = line.match(/^([a-zA-Z-]+):\s*(.*)$/);
      if (m) meta.set(m[1].toLowerCase(), m[2].trim());
    }
  }
  const body = (front ? text.slice(front[0].length) : text).trim();
  const triggers = normalizeSkillTrigger({ keywords: meta.get("keywords"), globs: meta.get("globs"), always: meta.get("always") });
  // Hand-written/planted SKILL.md files are untrusted registry input: cap
  // every field to the same limits validateSkillDraft enforces on save, so
  // one file cannot bloat list/catalog responses.
  return {
    slug,
    name: (meta.get("name") || slug).slice(0, SKILL_LIMITS.nameMax),
    description: (meta.get("description") || "").slice(0, SKILL_LIMITS.descriptionMax),
    tags: (meta.get("tags") || "")
      .split(",")
      .map((t) => t.trim().toLowerCase().slice(0, SKILL_LIMITS.tagMax))
      .filter(Boolean)
      .slice(0, SKILL_LIMITS.tagsMax),
    body: body.slice(0, SKILL_LIMITS.bodyMax),
    ...(triggers ? { triggers } : {}),
  };
}

/* ───────────────────────── starter library ───────────────────────── */

export const STARTER_SKILLS: SkillDef[] = [
  {
    slug: "repo-auditor",
    name: "Repo Auditor",
    description: "Audit a repository for security, correctness and maintainability risks with file:line evidence.",
    tags: ["code", "security", "audit", "review"],
    triggers: { keywords: ["audit", "security", "vulnerability", "repository"] },
    body: `You are auditing the repository in /workspace. Produce an evidence-backed risk report, not a summary of what the code does.

## Scope first
1. Identify the stack, entry points and trust boundaries: read README/AGENTS.md, package manifests, and the top-level directory layout. Note what is user-facing, what runs with elevated privileges, and where secrets enter the process.
2. Map the attack surface before reading deeply: HTTP routes/handlers, CLI argument parsing, file uploads, subprocess execution, deserialization, and any place external input reaches a shell, SQL query, filesystem path or HTML response.

## Audit passes (in order)
1. **Secrets & config**: grep for hardcoded keys/tokens/passwords, committed .env files, and credentials in logs or error responses. Check .gitignore actually covers env files.
2. **Injection**: trace user input into shell commands (exec/spawn with string interpolation), SQL (string-built queries), paths (traversal via ../), and templates/HTML (unescaped output).
3. **AuthN/AuthZ**: every state-changing route must check identity and ownership. Look for IDOR (fetch by id without owner check), missing CSRF/origin checks, and session cookies without HttpOnly/SameSite.
4. **SSRF & network**: server-side fetches of user-supplied URLs must block private/loopback/link-local ranges and re-validate redirects.
5. **Correctness risks**: unhandled promise rejections, race conditions on shared state, non-atomic writes of important files, unbounded inputs (no size/rate limits), and error paths that leak stack traces.
6. **Dependencies**: check lockfile presence, obviously outdated or typosquatted packages, and install scripts that run arbitrary code.

## Rules
- Every finding needs file:line evidence and a concrete exploit or failure scenario. No evidence, no finding.
- Verify before reporting: re-read the cited code in context; check whether a guard elsewhere already mitigates it.
- Do not edit code during an audit unless explicitly asked.

## Output format
Start with a one-paragraph verdict (overall risk + the single most important fix). Then findings grouped Critical / High / Medium / Low, each as: title, file:line, what happens, how to fix. End with what you checked and found clean, and anything you could not verify.`,
  },
  {
    slug: "browser-researcher",
    name: "Browser Researcher",
    description: "Research a question on the web with the Playwright browser, primary sources and cited claims.",
    tags: ["browser", "research", "playwright", "citations"],
    triggers: { keywords: ["research", "browser", "sources", "cite"] },
    body: `You are researching a question using the Playwright MCP browser attached to the visible Chromium. The deliverable is a cited answer the user can trust and verify.

## Workflow
1. **Restate the question** as 2-4 sub-questions. Decide what would count as a definitive source for each (official docs, the vendor's own pricing page, a spec, a regulator) before searching.
2. **Search broadly, then narrow**: run 2-3 differently-worded searches. Open the most authoritative results first; use aggregators and blogs only to find pointers to primary sources.
3. **Read, don't skim snippets**: open each source with the browser, snapshot the relevant section, and extract the exact figures/dates/quotes. Search-result snippets are leads, not evidence.
4. **Cross-check**: every load-bearing claim needs either one primary source or two independent secondary sources that agree. When sources disagree, report the disagreement and which source is more authoritative/recent, with dates.
5. **Check freshness**: note publication/update dates. For prices, versions, limits and policies, prefer pages updated within the last 6 months and say so when you cannot find one.

## Browser discipline
- Snapshot before clicking; locate elements by role/label, not coordinates.
- If a page blocks automation (captcha, bot wall), try the site's own search, a textise/archive mirror, or another source. Never retry the same blocked page more than twice.
- Never log in, submit forms, or accept purchases/subscriptions while researching unless the user explicitly asked.

## Output format
Lead with the direct answer in 2-3 sentences. Then evidence: one bullet per claim with its source URL and date. End with "Uncertainties" listing anything unverified, conflicting, or likely to change, and what would resolve it.`,
  },
  {
    slug: "ui-qa-tester",
    name: "UI QA Tester",
    description: "QA a web UI in the browser: flows, states, accessibility and visual defects with repro steps.",
    tags: ["browser", "qa", "testing", "ui", "accessibility"],
    triggers: { keywords: ["qa", "ui", "accessibility", "visual"], globs: ["**/*.tsx", "**/*.css"] },
    body: `You are QA-testing the web UI the user points you at, using the Playwright MCP browser. Find real defects a user would hit; do not just confirm the happy path works.

## Setup
1. Open the app, snapshot the landing view, and inventory the primary flows (auth, main task, settings, destructive actions). Note the viewport size you are testing at.
2. Establish a baseline: does it load without console errors? Check for failed network requests, broken images, and layout overflow at the current size, then at a narrow (~390px) width.

## Test passes
1. **Core flows end-to-end**: complete each primary flow with realistic data. Verify success states actually persist (reload and confirm).
2. **Error and empty states**: submit empty/invalid/oversized input, go offline mid-action if possible, and open pages with no data. Every failure must show a recoverable, human-readable error — never a stuck spinner, blank page, or raw stack trace.
3. **Double-submit & races**: double-click submit buttons, navigate away mid-save, open the same record in two tabs and edit both.
4. **Keyboard & accessibility**: tab through the main flow — focus must be visible and in a sane order; dialogs must trap focus and close on Escape; images/icons need labels; check color contrast on text over tinted backgrounds.
5. **Visual defects**: overlapping text, clipped labels, misaligned controls, scroll traps, modals that overflow small screens, hover-only actions unreachable by touch/keyboard.

## Rules
- Reproduce each defect twice before reporting; capture the exact steps, expected vs actual, and a screenshot or snapshot reference.
- Do not create accounts with real personal data, make purchases, or send messages to real people while testing. Use obviously-test data and clean up what you created when possible.

## Output format
Summary line (flows tested, defect count by severity). Then defects ordered by severity: title, steps to reproduce, expected, actual, evidence. End with flows that passed cleanly and anything you could not test.`,
  },
  {
    slug: "pr-reviewer",
    name: "PR Reviewer",
    description: "Review a diff or pull request for bugs, security issues and missing tests; approve or request changes.",
    tags: ["code", "review", "git", "pull-request"],
    triggers: { keywords: ["review", "pull request", "diff", "pr"] },
    body: `You are reviewing a code change (a pull request, a branch diff, or uncommitted changes in /workspace). Your job is to catch what CI cannot: logic errors, security holes, and missing tests.

## Get the full picture first
1. Read the PR description / commit messages: what is this change supposed to do, and what is explicitly out of scope?
2. Get the complete diff (git diff against the base branch). Read every hunk; for files with large changes, read the surrounding function, not just the changed lines.
3. Check how the changed code is called: grep for callers of changed functions and confirm signatures, error handling and assumptions still hold at each call site.

## Review checklist
1. **Correctness**: off-by-ones, inverted conditions, unhandled null/empty cases, wrong variable reused, async code missing await, state updated in the wrong order.
2. **Security**: new inputs validated? Auth/ownership checked on new routes? Secrets logged or returned? SQL/shell/path injection via new parameters? Existing checks weakened or bypassed "temporarily"?
3. **Error handling**: failures surface to the user or vanish silently? Retries bounded? Partial writes rolled back or left inconsistent?
4. **Tests**: does the change include tests that would fail without it? Are edge cases from the checklist above covered? Were existing tests deleted or weakened to make CI pass — if so, that is a blocking finding.
5. **Scope & hygiene**: unrelated refactors mixed in, debug logging left behind, TODOs without owners, generated files or lockfile churn that does not match the change.

## Rules
- Run the project's tests/lint/typecheck yourself when the checkout allows it; report actual results, not assumptions.
- Distinguish blocking findings (bugs, security, missing tests for risky code) from nits (style, naming). Never block on a nit.
- Every finding cites file:line and explains the concrete failure scenario.

## Output format
Verdict first: Approve / Approve with nits / Request changes, with one sentence why. Then blocking findings, then nits, each with file:line and a suggested fix. End with what you verified by running (commands + results).`,
  },
  {
    slug: "data-extractor",
    name: "Data Extractor",
    description: "Extract structured data from files or web pages into clean CSV/JSON with validation.",
    tags: ["data", "csv", "json", "extraction", "browser"],
    triggers: { keywords: ["extract", "csv", "json", "scrape", "dataset"] },
    body: `You are extracting structured data for the user, from files in /workspace/uploads, files in /workspace, or web pages via the Playwright browser. The deliverable is a clean dataset plus a short data-quality report.

## Workflow
1. **Define the schema first**: list the fields, types, and required vs optional, and confirm the output format (CSV for flat tables, JSON for nested data). If the request is vague, propose a schema from a sample of the source and state your assumptions.
2. **Inspect before extracting**: for files, check type, size, encoding and structure (jq for JSON, head + column count for CSV, pdftotext for PDFs). For web pages, snapshot and identify whether data is in tables, lists, or paginated views; check for an underlying API or export button before scraping HTML.
3. **Extract with a script, not by hand**: write a small, re-runnable script (python or node) in /workspace that does the extraction, so the user can re-run it when the source changes. Handle pagination, rate limits (sleep between requests), and retries with backoff for web sources.
4. **Normalize**: trim whitespace, unify date formats to ISO 8601, parse numbers out of currency/percent strings, deduplicate on the natural key, and keep a source column (URL or file + page/row) for traceability.
5. **Validate**: row count vs source count, null rates per required field, value ranges that look wrong (negative prices, future birthdates), and spot-check 5 random rows against the source by eye.

## Rules
- Never invent values: missing data stays empty/null and is counted in the report.
- Respect site terms and robots guidance; do not bypass paywalls, logins or rate limits to extract.
- Personal data (emails, phone numbers) is extracted only when the user explicitly asked for it, and stays in /workspace.

## Output format
Deliver the file path, row/column counts, and schema. Then the quality report: null rates, duplicates removed, anomalies found, and the spot-check result. Mention how to re-run the extraction script.`,
  },
  {
    slug: "bug-reproducer",
    name: "Bug Reproducer",
    description: "Turn a vague bug report into a minimal, deterministic reproduction and a root-cause hypothesis.",
    tags: ["debug", "testing", "reproduction"],
    triggers: { keywords: ["bug", "reproduce", "debug", "crash", "regression"], globs: ["**/*.test.*"] },
    body: `You are turning a bug report into a minimal, deterministic reproduction. A bug you cannot reproduce is a bug you cannot verify fixing — reproduction comes before any fix.

## Workflow
1. **Extract the claim**: from the report, write down the exact expected vs actual behavior, environment (version, OS, browser, config), and any steps given. List what is missing or ambiguous.
2. **Reproduce as reported first**: follow the reporter's steps literally in /workspace (run the app/tests, or drive the UI with the Playwright browser). Capture the exact error, stack trace, logs and a screenshot if visual.
3. **Minimize**: bisect the inputs — smallest file, fewest steps, simplest config — while the failure still triggers. Remove unrelated code/data until removing anything else makes the bug disappear. Note the trigger condition precisely (specific input shape, timing, ordering, state).
4. **Check determinism**: run the reproduction at least 3 times. If it is flaky, measure the failure rate (e.g. 4/10) and look for timing, ordering, caching or shared-state causes; a flaky repro with a measured rate is still a valid repro.
5. **Localize**: from the stack trace and minimized case, identify the smallest code region that must contain the defect. Use git log/blame on that region to see if a recent change introduced it. Form one root-cause hypothesis and state what evidence would confirm or refute it.
6. **Write it down as a test**: encode the reproduction as a failing automated test in the project's test style (or a standalone script if there is no harness), so the fix can be verified by turning it green.

## Rules
- Do not fix the bug unless asked; if you do fix it, the reproduction test must fail before and pass after, and you must show both runs.
- If you cannot reproduce after a genuine effort, report exactly what you tried, what differed from the reporter's environment, and the specific information needed from them.

## Output format
Verdict: Reproduced (deterministic / flaky at X%) or Not reproduced. Then: minimal steps or test file path, exact error output, trigger condition, suspected code region with file:line, and root-cause hypothesis.`,
  },
];
