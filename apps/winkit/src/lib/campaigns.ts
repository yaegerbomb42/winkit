import { formatErrorForLog } from "@/lib/errorInfo";
/**
 * Growth & Campaign Studio engine.
 *
 * Pure, isomorphic marketing machinery shared by the API routes, the browser
 * studio and the tests:
 *
 * - repo-grounded product briefs (README / package.json, never invented features)
 * - three genuinely distinct positioning angles
 * - channel-native launch assets (landing, HN, PH, X, Reddit, Discord, demo video)
 * - a strict anti-hype A/B rubric with concrete hook fixes
 * - per-campaign quota + rate-limit guardrails
 * - the Draft -> Reviewed -> Approved -> Exported approval state machine
 * - human-approved Markdown / JSON launch bundles
 *
 * Nothing here talks to a provider, reads a secret or posts anywhere: the API
 * layer owns quota-checked model calls and the human owns every approval.
 */

/* ───────────────────────── shared helpers ───────────────────────── */

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

const oneLine = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();

const clip = (s: string, max: number) => {
  const t = oneLine(s);
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(0, max - 1));
  return cut.replace(/\s+\S*$/, "") + "…";
};

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : s.trim() + ".");

const STOPWORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "your", "you", "into", "over", "without", "than", "then", "when", "what", "where", "which", "while", "will", "have", "has", "its", "it's", "not", "but", "all", "any", "can", "just", "more", "most", "one", "our", "out", "own", "per", "via", "was", "were", "are", "been", "being", "they", "them", "their", "there", "here", "each", "every", "also", "using", "used", "use", "runs", "run", "built"]);

function keywords(text: string): string[] {
  return oneLine(text)
    .toLowerCase()
    .split(/[^a-z0-9+.#]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
}

/** Crude stem so "routes"/"router" and "models"/"model" still match. */
function stem(word: string): string {
  const s = word.replace(/(ing|ers?|ed|es|s)$/, "");
  return s.length >= 4 ? s : word;
}

function tokenSet(text: string): Set<string> {
  return new Set(keywords(text));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

function emptyIfBlank<T>(value: T | undefined | null, fallback: T): T {
  return value === undefined || value === null ? fallback : value;
}

/* ───────────────────────── product brief ───────────────────────── */

export type Tone = "technical" | "friendly" | "bold" | "understated";
export const TONES: Tone[] = ["technical", "friendly", "bold", "understated"];
export const TONE_INFO: { id: Tone; label: string; blurb: string }[] = [
  { id: "technical", label: "Technical", blurb: "Precise, evidence-first, no marketing gloss." },
  { id: "friendly", label: "Friendly", blurb: "Warm and plain-spoken, like a good README." },
  { id: "bold", label: "Bold", blurb: "Confident claims, but still backed by the brief." },
  { id: "understated", label: "Understated", blurb: "Quiet, HN-native, lets the work speak." },
];

export type BriefSource = "readme" | "package.json" | "user";

export type BriefClaim = {
  /** The capability as a short, quotable phrase. */
  text: string;
  source: BriefSource;
  /** Where the claim came from (heading, package field, user brief). */
  evidence: string;
};

export type ProductBrief = {
  name: string;
  tagline: string;
  audience: string;
  tone: Tone;
  capabilities: BriefClaim[];
};

export type RepoBriefInput = {
  readme?: string;
  packageJson?: string;
  name?: string;
  audience?: string;
  tone?: Tone;
};

export type BriefExtraction = { brief: ProductBrief; warnings: string[] };

const MAX_BRIEF_CAPABILITIES = 12;
const MAX_CLAIM_CHARS = 180;

function parsePackageJson(raw: string | undefined): { name?: string; description?: string; scripts: string[]; dependencies: string[] } {
  const out: { name?: string; description?: string; scripts: string[]; dependencies: string[] } = { scripts: [], dependencies: [] };
  if (!raw || !raw.trim()) return out;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    if (typeof j.name === "string" && j.name.trim()) out.name = j.name.trim().replace(/^@[^/]+\//, "");
    if (typeof j.description === "string" && j.description.trim()) out.description = oneLine(j.description);
    if (j.scripts && typeof j.scripts === "object") out.scripts = Object.keys(j.scripts as Record<string, unknown>).slice(0, 12);
    if (j.dependencies && typeof j.dependencies === "object") out.dependencies = Object.keys(j.dependencies as Record<string, unknown>).slice(0, 30);
  } catch (e) {
    console.warn("[b3:parsePackageJson]", formatErrorForLog(e));
    /* a malformed package.json contributes nothing rather than guessing */
  }
  return out;
}

type MdSection = { heading: string; level: number; lines: string[] };
type ParsedReadme = { title: string; intro: string[]; sections: MdSection[] };

function parseReadme(raw: string): ParsedReadme {
  const lines = String(raw ?? "").split(/\r?\n/);
  let title = "";
  const intro: string[] = [];
  const sections: MdSection[] = [];
  let current: MdSection | null = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = !inFence ? line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/) : null;
    if (heading) {
      const level = heading[1].length;
      const text = oneLine(heading[2]);
      if (level === 1 && !title) {
        title = text;
        current = null;
        continue;
      }
      current = { heading: text, level, lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else if (!title || sections.length === 0) intro.push(line);
  }
  return { title, intro, sections };
}

const FEATURE_HEADING = /features?|capabilit|what (it|you) (does|can|get)|highlights?|includes?|how it works|why (it|you)|overview|main things|the good stuff|core/i;
const SKIP_HEADING = /install|getting started|usage|license|contribut|security|code of conduct|changelog|credits|acknowledg|roadmap|faq|support|contact|sponsor|star history|screenshots?/i;
const SKIP_CLAIM = /^(license|contributing|security|code of conduct|changelog|acknowledg)/i;
const BADGE = /shields\.io|badge|img\.shields|travis|codecov|github\.com\/.*\/actions|discord\.gg|npmjs\.com\/package/i;

function cleanMarkdownLine(line: string): string {
  let s = line.trim();
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replace(/[`*_~]/g, "");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/[.;:,\s]+$/, "");
  return s;
}

function readmeBullets(parsed: ParsedReadme): { text: string; evidence: string }[] {
  const wanted = parsed.sections.filter((s) => FEATURE_HEADING.test(s.heading) && !SKIP_HEADING.test(s.heading));
  const pools = wanted.length ? wanted : parsed.sections.filter((s) => !SKIP_HEADING.test(s.heading));
  const out: { text: string; evidence: string }[] = [];
  for (const section of pools) {
    for (const line of section.lines) {
      const m = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
      if (!m) continue;
      const text = cleanMarkdownLine(m[1]);
      if (!text || text.length < 3 || BADGE.test(text) || SKIP_CLAIM.test(text)) continue;
      out.push({ text: clip(text, MAX_CLAIM_CHARS), evidence: `README “${section.heading}”` });
    }
    if (out.length >= MAX_BRIEF_CAPABILITIES) break;
  }
  return out;
}

function readmeIntro(parsed: ParsedReadme): string {
  const parts: string[] = [];
  for (const line of parsed.intro) {
    const t = cleanMarkdownLine(line);
    if (!t || BADGE.test(line) || /^\[!\[/.test(line)) continue;
    if (/^[-*+]\s/.test(line)) continue;
    parts.push(t);
    if (parts.join(" ").length > 240) break;
  }
  return clip(parts.join(" "), 240);
}

/**
 * Extracts a product brief from a README and/or package.json. Every capability
 * keeps its source + evidence; nothing is inferred beyond what the files say.
 */
export function briefFromRepo(input: RepoBriefInput = {}): BriefExtraction {
  const warnings: string[] = [];
  const pkg = parsePackageJson(input.packageJson);
  const parsed = parseReadme(input.readme ?? "");
  if (!input.readme?.trim()) warnings.push("No README text supplied: capabilities fall back to package.json only.");
  if (!input.packageJson?.trim()) warnings.push("No package.json supplied: project name and workflows may be missing.");

  const claims: BriefClaim[] = [];
  const seen = new Set<string>();
  const push = (text: string, source: BriefSource, evidence: string) => {
    const clean = clip(text, MAX_CLAIM_CHARS);
    const key = clean.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!clean || key.length < 3 || seen.has(key) || claims.length >= MAX_BRIEF_CAPABILITIES) return;
    seen.add(key);
    claims.push({ text: clean, source, evidence });
  };

  for (const b of readmeBullets(parsed)) push(b.text, "readme", b.evidence);
  if (pkg.scripts.length) push(`npm workflows: ${pkg.scripts.slice(0, 8).join(", ")}`, "package.json", "package.json scripts");
  if (pkg.dependencies.length) push(`Built with ${pkg.dependencies.slice(0, 8).join(", ")}${pkg.dependencies.length > 8 ? ", …" : ""}`, "package.json", "package.json dependencies");

  const intro = readmeIntro(parsed);
  const name = oneLine(input.name ?? "") || pkg.name || parsed.title.replace(/\s+[–|-]\s+.*$/, "") || "Untitled project";
  const tagline = clip(pkg.description || intro || claims[0]?.text || "", 240);
  if (!claims.length && tagline) {
    push(tagline, pkg.description ? "package.json" : "readme", pkg.description ? "package.json description" : "README intro");
    warnings.push("No feature bullets found: the brief only has the project tagline. Add a Features section for sharper assets.");
  }
  if (claims.length < 2) warnings.push("Thin brief: fewer than two grounded capabilities. Assets will be cautious on purpose.");

  const audience = oneLine(input.audience ?? "") || "developers and technical teams";
  const tone = TONES.includes(input.tone as Tone) ? (input.tone as Tone) : "technical";
  return { brief: { name: clip(name, 80), tagline, audience, tone, capabilities: claims }, warnings };
}

/** Defensive normalizer for briefs arriving over the API. */
export function normalizeBrief(input: unknown): ProductBrief {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rawCaps = Array.isArray(b.capabilities) ? b.capabilities : [];
  const capabilities: BriefClaim[] = [];
  const seen = new Set<string>();
  for (const c of rawCaps.slice(0, 24)) {
    const rec = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const text = clip(typeof c === "string" ? c : typeof rec.text === "string" ? rec.text : "", MAX_CLAIM_CHARS);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const source = rec.source === "readme" || rec.source === "package.json" ? rec.source : "user";
    capabilities.push({ text, source, evidence: clip(typeof rec.evidence === "string" ? rec.evidence : "user-provided brief", 160) });
  }
  const name = clip(typeof b.name === "string" ? b.name : "", 80) || "Untitled project";
  const tagline = clip(typeof b.tagline === "string" ? b.tagline : "", 240);
  const audience = clip(typeof b.audience === "string" ? b.audience : "", 160) || "developers and technical teams";
  const tone = TONES.includes(b.tone as Tone) ? (b.tone as Tone) : "technical";
  if (!capabilities.length && tagline) capabilities.push({ text: tagline, source: "user", evidence: "brief tagline" });
  return { name, tagline, audience, tone, capabilities: capabilities.slice(0, MAX_BRIEF_CAPABILITIES) };
}

/** Every grounded phrase the rubric is allowed to treat as verified. */
export function briefEvidenceText(brief: ProductBrief): string {
  return [brief.name, brief.tagline, ...brief.capabilities.map((c) => c.text)].join("\n").toLowerCase();
}

/* ───────────────────────── positioning angles ───────────────────────── */

export type AngleId = "developer-technical" | "speed-roi" | "story-problem-first";

export type AngleInfo = { id: AngleId; label: string; short: string; blurb: string };
export const ANGLE_INFO: AngleInfo[] = [
  { id: "developer-technical", label: "Developer-Technical", short: "Dev", blurb: "Architecture, implementation details and honest edges." },
  { id: "speed-roi", label: "Speed / ROI", short: "Speed", blurb: "What the user gets to skip and what that unlocks." },
  { id: "story-problem-first", label: "Story / Problem-First", short: "Story", blurb: "The problem, the failed shortcuts, and why this exists." },
];

export type Angle = {
  id: AngleId;
  label: string;
  audience: string;
  hook: string;
  thesis: string;
  proof: string[];
  tone: Tone;
};

const DEV_PATTERNS = [/api|sdk|cli|typescript|mcp|git|local|daemon|router|plugin|extension|protocol|server|database|test|headless|agent|model/i];
const SPEED_PATTERNS = [/fast|instant|preview|build|deploy|auto|parallel|queue|stream|cache|one[- ]click|zero[- ]config|hot|quick|ship/i];
const STORY_PATTERNS = [/local|private|without|no |never|human|approv|safe|guard|memory|context|you |your |own /i];

function rankCapabilities(brief: ProductBrief, patterns: RegExp[]): string[] {
  const caps = brief.capabilities.map((c) => c.text);
  return caps
    .map((text, index) => ({ text, index, score: patterns.reduce((n, re) => n + (re.test(text) ? 2 : 0), 0) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((x) => x.text);
}

function firstCapability(brief: ProductBrief, patterns: RegExp[] = []): string {
  return rankCapabilities(brief, patterns)[0] || brief.tagline || brief.name;
}

/**
 * Three positioning angles with deliberately different openings, proof sets and
 * readers. Narrative framing may infer a pain ("provider juggling"), but every
 * capability mentioned is copied from the brief.
 */
export function generateAngles(brief: ProductBrief): Angle[] {
  const dev = rankCapabilities(brief, DEV_PATTERNS);
  const speed = rankCapabilities(brief, SPEED_PATTERNS);
  const story = rankCapabilities(brief, STORY_PATTERNS);
  const cap = (list: string[], i: number) => list[i] ?? brief.capabilities[i]?.text ?? (brief.tagline || brief.name);
  const proof = (list: string[]) => [...new Set(list.slice(0, 3).map((s) => clip(s, 140)))];
  const support = (cap1: string) => (brief.capabilities.length > 1 ? ` It already handles ${lowerFirst(cap1)}.` : "");

  return [
    {
      id: "developer-technical",
      label: "Developer-Technical",
      audience: "engineers evaluating the architecture",
      hook: `Under the hood of ${brief.name}: ${lowerFirst(cap(dev, 0))}.`,
      thesis: `A technical walkthrough of ${brief.name} for ${brief.audience}: what it does, how it routes work, and where it stops.${support(cap(dev, 1))}`,
      proof: proof(dev),
      tone: brief.tone === "bold" ? "technical" : brief.tone,
    },
    {
      id: "speed-roi",
      label: "Speed / ROI",
      audience: "builders shipping under deadline",
      hook: `${brief.name} handles ${lowerFirst(cap(speed, 0))} so you can ship the rest.`,
      thesis: `Less wiring, more shipping: ${brief.name} covers the parts that usually eat the week.${support(cap(speed, 1))}`,
      proof: proof(speed),
      tone: brief.tone === "understated" ? "technical" : brief.tone,
    },
    {
      id: "story-problem-first",
      label: "Story / Problem-First",
      audience: "teams who hit the problem the hard way",
      hook: `I built ${brief.name} because ${lowerFirst(clip(brief.tagline || cap(story, 0), 150)).replace(/[.!?]+$/, "")}.`,
      thesis: `The honest version for ${brief.audience}: the problem, the shortcuts that did not stick, and the small tool that finally fit.${support(cap(story, 1))}`,
      proof: proof(story),
      tone: brief.tone === "bold" ? "friendly" : brief.tone,
    },
  ];
}

/** Token overlap of two angles (0..1); the generator targets well under 0.5. */
export function angleSimilarity(a: Angle, b: Angle): number {
  return round1(jaccard(tokenSet(`${a.hook} ${a.thesis}`), tokenSet(`${b.hook} ${b.thesis}`)) * 100) / 100;
}

export function anglesAreDistinct(angles: Angle[], maxSimilarity = 0.5): boolean {
  for (let i = 0; i < angles.length; i++) for (let j = i + 1; j < angles.length; j++) if (angleSimilarity(angles[i], angles[j]) > maxSimilarity) return false;
  return true;
}

/* ───────────────────────── provider angle drafts ───────────────────────── */

/**
 * Prompt for a free/low-cost model. It is deliberately narrow: the model may
 * only re-angle the grounded capabilities, never add product facts.
 */
export function buildAnglePrompt(brief: ProductBrief): string {
  return [
    `Product: ${brief.name}`,
    `Audience: ${brief.audience}`,
    `Tone: ${brief.tone}`,
    `One-liner: ${brief.tagline || "(none)"}`,
    `Grounded capabilities (the ONLY allowed product facts):`,
    ...brief.capabilities.map((c, i) => `${i + 1}. ${c.text}`),
    ``,
    `Write 3 genuinely distinct positioning angles, one per id:`,
    `- "developer-technical": architecture-first, for engineers evaluating the implementation.`,
    `- "speed-roi": outcome-first, for builders shipping under deadline.`,
    `- "story-problem-first": first-person problem story, for people who hit the pain.`,
    ``,
    `Return ONLY a JSON array, no prose:`,
    `[{"id":"developer-technical","hook":"...","thesis":"...","proof":["..."]}, {"id":"speed-roi",...}, {"id":"story-problem-first",...}]`,
    ``,
    `Rules:`,
    `- hook <= 140 characters, thesis <= 220 characters.`,
    `- proof has 2-3 entries, each copied verbatim from the grounded capabilities above.`,
    `- never invent numbers, benchmarks, users, prices, integrations or features.`,
    `- no hype words (revolutionary, seamless, game-changing, 10x, supercharge, unleash).`,
  ].join("\n");
}

export type ParsedAngles = { angles: Angle[]; rejected: string[] };

function jsonArray(text: string): unknown[] {
  const raw = String(text ?? "");
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const j = JSON.parse(raw.slice(start, end + 1));
      if (Array.isArray(j)) return j;
    } catch (e) { console.warn("[b3:jsonArray]", formatErrorForLog(e)); }
  }
  const objStart = raw.indexOf("{");
  const objEnd = raw.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) {
    try {
      const j = JSON.parse(raw.slice(objStart, objEnd + 1)) as Record<string, unknown>;
      if (Array.isArray(j.angles)) return j.angles;
    } catch (e) { console.warn("[b3:jsonArray]", formatErrorForLog(e)); }
  }
  return [];
}

/** Snaps a model's proof line to an exact brief capability, or drops it. */
function groundProof(proof: unknown, brief: ProductBrief): string[] {
  const lines = Array.isArray(proof) ? proof.filter((p): p is string => typeof p === "string") : [];
  const out: string[] = [];
  for (const line of lines) {
    const match = brief.capabilities.find((c) => capabilityMentioned(line, c.text));
    if (match && !out.includes(match.text)) out.push(match.text);
  }
  return out;
}

/**
 * Validates provider output against the brief. Anything invented is rejected
 * and the caller falls back to the deterministic angle of the same id.
 */
export function parseAngleDrafts(text: string, brief: ProductBrief): ParsedAngles {
  const template = new Map(generateAngles(brief).map((a) => [a.id, a]));
  const angles: Angle[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const item of jsonArray(text)) {
    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const id = ANGLE_INFO.find((a) => a.id === rec.id)?.id;
    if (!id) {
      rejected.push("unknown angle id");
      continue;
    }
    if (seen.has(id)) {
      rejected.push(`duplicate ${id}`);
      continue;
    }
    const base = template.get(id);
    if (!base) continue;
    const hook = clip(typeof rec.hook === "string" ? rec.hook : "", 160);
    const thesis = clip(typeof rec.thesis === "string" ? rec.thesis : "", 260);
    const proof = groundProof(rec.proof, brief);
    if (!hook || !thesis) {
      rejected.push(`${id}: empty hook/thesis`);
      continue;
    }
    if (!proof.length) rejected.push(`${id}: proof had no grounded capability`);
    seen.add(id);
    angles.push({ ...base, hook, thesis, proof: proof.length ? proof : base.proof });
  }
  return { angles, rejected };
}

/** Keeps the canonical id order and fills any missing draft from the template. */
export function mergeAngles(template: Angle[], parsed: Angle[]): Angle[] {
  const by = new Map(parsed.map((a) => [a.id, a]));
  return ANGLE_INFO.map((info) => by.get(info.id) ?? template.find((a) => a.id === info.id)).filter((a): a is Angle => !!a);
}

/* ───────────────────────── channel-native assets ───────────────────────── */

export type ChannelId = "landing-page" | "show-hn" | "product-hunt" | "x-thread" | "reddit" | "discord" | "demo-video";

export type ChannelInfo = { id: ChannelId; label: string; short: string; blurb: string; format: "markdown" | "text" };
export const CHANNEL_INFO: ChannelInfo[] = [
  { id: "landing-page", label: "Landing Page", short: "Landing", blurb: "Hero, subhead, sections and CTA.", format: "markdown" },
  { id: "show-hn", label: "Show HN", short: "HN", blurb: "Plain-spoken launch post for Hacker News.", format: "text" },
  { id: "product-hunt", label: "Product Hunt", short: "PH", blurb: "Tagline, description, maker comment, topics.", format: "markdown" },
  { id: "x-thread", label: "X / Twitter", short: "X", blurb: "A six-post thread, each under 280 characters.", format: "text" },
  { id: "reddit", label: "Reddit deep-dive", short: "Reddit", blurb: "Technical write-up with honest tradeoffs.", format: "markdown" },
  { id: "discord", label: "Discord / Slack", short: "Chat", blurb: "Short community announcement.", format: "markdown" },
  { id: "demo-video", label: "Demo video", short: "Video", blurb: "Timestamped 45-second script.", format: "markdown" },
];

export const CHANNEL_IDS: ChannelId[] = CHANNEL_INFO.map((c) => c.id);
export const channelInfo = (id: ChannelId): ChannelInfo => CHANNEL_INFO.find((c) => c.id === id) ?? CHANNEL_INFO[0];

export type ChannelAsset = {
  channel: ChannelId;
  angleId: AngleId;
  title: string;
  body: string;
  format: "markdown" | "text";
};

function capAt(brief: ProductBrief, i: number): string {
  const caps = brief.capabilities.map((c) => c.text);
  if (!caps.length) return brief.tagline || brief.name;
  return caps[((i % caps.length) + caps.length) % caps.length];
}

function shortPitch(brief: ProductBrief): string {
  return clip((brief.tagline || capAt(brief, 0)).replace(/[.!?]+$/, ""), 90);
}

function bullets(items: string[]): string {
  return items.map((t) => `- ${t}`).join("\n");
}

function tweet(text: string): string {
  const t = oneLine(text);
  return t.length <= 280 ? t : t.slice(0, 277).replace(/\s+\S*$/, "") + "…";
}

function phTagline(brief: ProductBrief, angle: Angle): string {
  const base = brief.tagline || capAt(brief, 0);
  const t = base.replace(/[.!?]+$/, "");
  return clip(t.length <= 60 ? t : `${brief.name}: ${shortPitch(brief)}`, 60);
}

function phTopics(brief: ProductBrief): string[] {
  const text = briefEvidenceText(brief);
  const topics: string[] = [];
  if (/developer|api|sdk|cli|mcp|git|code|typescript/.test(text)) topics.push("Developer Tools");
  if (/\bai\b|model|llm|agent|prompt|inference/.test(text)) topics.push("Artificial Intelligence");
  if (/workflow|productivity|automat|schedul|queue/.test(text)) topics.push("Productivity");
  if (/design|ui|frontend|browser/.test(text)) topics.push("Design Tools");
  if (/database|storage|memory|context/.test(text)) topics.push("Data & Analytics");
  return [...new Set(topics)].slice(0, 3).length ? [...new Set(topics)].slice(0, 3) : ["Developer Tools"];
}

function threadPosts(brief: ProductBrief, angle: Angle): string[] {
  const c0 = capAt(brief, 0);
  const c1 = capAt(brief, 1);
  const c2 = capAt(brief, 2);
  return [
    angle.hook,
    `The context: ${brief.tagline || c0}`,
    `What it does:\n• ${c0}\n• ${c1}`,
    `Why it is different: ${c2}`,
    `The honest bit: it is early, the surface is small, and the docs are the source of truth. Ask me anything.`,
    `Repo, docs and a runnable demo: [links]`,
  ].map(tweet);
}

/**
 * One channel-native asset for an angle. Every product statement is sourced
 * from the brief; narrative slots that need a human (links, limitations) are
 * explicit bracketed placeholders rather than invented facts.
 */
export function generateChannelAsset(brief: ProductBrief, angle: Angle, channel: ChannelId): ChannelAsset {
  const name = brief.name;
  const tagline = brief.tagline || capAt(brief, 0);
  const c0 = capAt(brief, 0);
  const c1 = capAt(brief, 1);
  const c2 = capAt(brief, 2);
  const proof = angle.proof.length ? angle.proof : [c0];
  const format = channelInfo(channel).format;

  if (channel === "landing-page") {
    return {
      channel,
      angleId: angle.id,
      title: `${name} — landing page`,
      format,
      body: [
        `# ${name}`,
        ``,
        `## ${angle.hook.replace(/\.$/, "")}`,
        ``,
        tagline,
        ``,
        `### ${clip(c0, 70)}`,
        `${sentence(c0)} Built for ${brief.audience}.`,
        ``,
        `### ${clip(c1, 70)}`,
        `${sentence(c1)} No extra glue required.`,
        ``,
        `### ${clip(c2, 70)}`,
        `${sentence(c2)} Start with the workflow you already have.`,
        ``,
        `[Primary CTA] · [Read the docs] · [See the source]`,
        ``,
        `> Draft note: replace bracketed CTAs with real links before publishing.`,
      ].join("\n"),
    };
  }

  if (channel === "show-hn") {
    return {
      channel,
      angleId: angle.id,
      title: clip(`Show HN: ${name} – ${shortPitch(brief)}`, 80),
      format,
      body: [
        `Hi HN,`,
        ``,
        `I built ${name}: ${tagline}`,
        ``,
        `What it does:`,
        bullets(proof),
        ``,
        `How it works, honestly:`,
        `${sentence(c0)} ${brief.capabilities.length > 1 ? sentence(c1) : ""}`.trim(),
        ``,
        `Why I built it:`,
        angle.thesis,
        ``,
        `It is early. The repo is at [repo link] and the docs are at [docs link]. I would especially like feedback on [specific technical question].`,
        ``,
        `Happy to answer anything about the implementation.`,
      ].join("\n"),
    };
  }

  if (channel === "product-hunt") {
    return {
      channel,
      angleId: angle.id,
      title: `${name} — Product Hunt launch kit`,
      format,
      body: [
        `**Tagline (≤60):** ${phTagline(brief, angle)}`,
        ``,
        `**Description:**`,
        `${name} helps ${brief.audience} ${lowerFirst(clip(tagline, 140)).replace(/[.!?]+$/, "")}.`,
        ``,
        `What is inside:`,
        bullets(proof),
        ``,
        `**Maker comment:**`,
        `Hi Product Hunt 👋 I built ${name} because ${lowerFirst(clip(tagline || c0, 150)).replace(/[.!?]+$/, "")}. ${angle.thesis}`,
        `It is early, it is honest software, and I am here all day for questions.`,
        ``,
        `**Topics:** ${phTopics(brief).join(" · ")}`,
        ``,
        `**First comment:** What would you want it to do next? [link]`,
      ].join("\n"),
    };
  }

  if (channel === "x-thread") {
    return {
      channel,
      angleId: angle.id,
      title: `${name} — X thread`,
      format,
      body: threadPosts(brief, angle).join("\n\n---\n\n"),
    };
  }

  if (channel === "reddit") {
    return {
      channel,
      angleId: angle.id,
      title: `${name}: what I built and what I learned`,
      format,
      body: [
        `# ${name} — technical deep-dive`,
        ``,
        `**TL;DR:** ${tagline}`,
        ``,
        `## The problem I kept hitting`,
        angle.thesis,
        ``,
        `## What it actually does`,
        bullets(proof),
        ``,
        `## How it works`,
        `${sentence(c0)} ${brief.capabilities.length > 1 ? sentence(c1) : ""}`.trim(),
        ``,
        `## Where it stops (honest section)`,
        `- [Add the real limitation before posting]`,
        `- [Add what you deliberately did not build]`,
        ``,
        `## What I want feedback on`,
        `- [Specific design or architecture question]`,
        `- Is the workflow understandable from the README alone?`,
        ``,
        `Repo: [link]. No waitlist, no email capture.`,
      ].join("\n"),
    };
  }

  if (channel === "discord") {
    return {
      channel,
      angleId: angle.id,
      title: `${name} — community announcement`,
      format,
      body: [
        `**${name}** is ready for early testing 🧪`,
        ``,
        tagline,
        ``,
        `What is in it:`,
        bullets(proof.slice(0, 3)),
        ``,
        `Try it: [link]`,
        `Feedback: [thread/channel] · Bugs: [issue link]`,
        ``,
        `Short version: ${angle.hook}`,
      ].join("\n"),
    };
  }

  return {
    channel: "demo-video",
    angleId: angle.id,
    title: `${name} in 45 seconds`,
    format,
    body: [
      `**Format:** 45s screen recording with voice-over (VO) and on-screen text.`,
      ``,
      `**0:00–0:06 · HOOK**`,
      `VO: ${angle.hook}`,
      `Screen: product name + the first capability in action.`,
      ``,
      `**0:06–0:18 · PROBLEM**`,
      `VO: ${angle.thesis}`,
      `Screen: the messy before-state, clearly labeled as a mock-up if it is one.`,
      ``,
      `**0:18–0:32 · DEMO**`,
      `VO: Watch it ${lowerFirst(clip(c0, 80)).replace(/[.!?]+$/, "")}.`,
      `Screen: one real end-to-end run. ${brief.capabilities.length > 1 ? `Then ${lowerFirst(clip(c1, 70)).replace(/[.!?]+$/, "")}.` : ""}`,
      ``,
      `**0:32–0:40 · PROOF**`,
      `VO: ${proof[0] ? sentence(proof[0]) : sentence(c0)}`,
      `Screen: the result, not a dashboard.`,
      ``,
      `**0:40–0:45 · CTA**`,
      `VO: Try ${name} at [link]. Docs at [docs link].`,
      `Screen: wordmark + one URL.`,
    ].join("\n"),
  };
}

export function generateChannelAssets(brief: ProductBrief, angle: Angle, channels: ChannelId[] = CHANNEL_IDS): ChannelAsset[] {
  const wanted = new Set(channels);
  return CHANNEL_IDS.filter((c) => wanted.has(c)).map((c) => generateChannelAsset(brief, angle, c));
}

/* ───────────────────────── anti-hype rubric ───────────────────────── */

export type HypeTerm = { term: string; weight: number; why: string };

/** Terms that make a reader stop believing you. Matched case-insensitively. */
export const HYPE_TERMS: HypeTerm[] = [
  { term: "revolutionary", weight: 3, why: "Claims a revolution instead of showing a behavior." },
  { term: "game[- ]?chang(?:er|ing)", weight: 3, why: "Empty category language; say what changed." },
  { term: "groundbreaking", weight: 3, why: "Unearned superlative." },
  { term: "seamless(?:ly)?", weight: 2, why: "Says nothing about what the user does." },
  { term: "effortless(?:ly)?", weight: 2, why: "Contradicted the moment anything fails." },
  { term: "unleash(?:es|ed|ing)?", weight: 3, why: "Marketing verb with no mechanism." },
  { term: "supercharg(?:e|es|ed|ing)", weight: 3, why: "Marketing verb with no mechanism." },
  { term: "cutting[- ]edge", weight: 2, why: "Undated and unfalsifiable." },
  { term: "world[- ]class", weight: 2, why: "Award language, not evidence." },
  { term: "best[- ]in[- ]class", weight: 2, why: "Comparative with no comparison." },
  { term: "next[- ]gen(?:eration)?", weight: 2, why: "Time-stamped vapor; name the version." },
  { term: "disrupt(?:s|ed|ing|ive)?", weight: 3, why: "Investor shorthand, not a user benefit." },
  { term: "magic(?:al)?", weight: 2, why: "Hides the mechanism the reader wants." },
  { term: "ai[- ]powered", weight: 1, why: "Generic AI framing; name the model behavior instead." },
  { term: "10x", weight: 3, why: "Multiplier without a measurement." },
  { term: "blazing(?:ly)? fast", weight: 2, why: "Speed claim without a number." },
  { term: "robust", weight: 1, why: "Filler adjective; describe the failure mode instead." },
  { term: "leverage", weight: 1, why: "Corporate verb; use the plain one." },
  { term: "synerg(?:y|ies)", weight: 3, why: "Nobody knows what it means." },
  { term: "empower(?:s|ed|ing)?", weight: 2, why: "Hides who does what." },
  { term: "elevate", weight: 2, why: "Vertical metaphor, horizontal meaning." },
  { term: "reimagine", weight: 3, why: "Implies a redesign nobody can inspect." },
  { term: "the future of", weight: 2, why: "Dates badly and says nothing now." },
  { term: "meet your new", weight: 2, why: "Ad framing; lead with the job instead." },
  { term: "revolutionize", weight: 3, why: "Same problem as revolutionary." },
];

export const JARGON_TERMS: string[] = [
  "paradigm", "orchestration layer", "end-to-end solution", "holistic", "innovative", "state-of-the-art", "frictionless", "turnkey", "ecosystem play", "vertical integration", "ideate", "low-hanging fruit", "north star", "moat", "flywheel", "hyper-growth", "single pane of glass", "best of breed", "mission-critical", "enterprise-grade", "solutioneering", "value-add",
];

const VAGUE_TERMS: RegExp[] = [/\bsolutions?\b/i, /\bplatform for\b/i, /\bhelps you\b/i, /\bthings\b/i, /\bstuff\b/i, /\bvarious\b/i, /\betc\.?\b/i, /\band more\b/i, /\bsomething for everyone\b/i];

function matches(text: string, source: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b(?:${source})\\b`, "gi");
  for (const m of text.matchAll(re)) if (m[0]) out.push(m[0]);
  return out;
}

function excerptAround(text: string, needle: string, span = 70): string {
  const i = text.toLowerCase().indexOf(needle.toLowerCase());
  if (i < 0) return clip(needle, span);
  const start = Math.max(0, i - Math.floor((span - needle.length) / 2));
  return clip(text.slice(start, start + span), span);
}

type ClaimPattern = { label: string; re: RegExp };

const CLAIM_PATTERNS: ClaimPattern[] = [
  { label: "percentage", re: /\b\d+(?:\.\d+)?\s*%/g },
  { label: "multiplier", re: /\b\d+(?:\.\d+)?\s*x\b/gi },
  { label: "speed claim", re: /\b(?:in|under|within|saves?|cuts?|less than)\s+\d+(?:\.\d+)?\s*(?:ms|milliseconds?|seconds?|secs?|minutes?|mins?|hours?)\b/gi },
  { label: "price", re: /\$\s?\d[\d,]*(?:\.\d+)?/g },
  { label: "superlative", re: /\b(?:fastest|quickest|cheapest|world'?s (?:first|best|fastest)|#1|number one|best[- ]in[- ]class|guaranteed|instantly|zero[- ]effort|never fails?)\b/gi },
  { label: "traction", re: /\b\d[\d,]*\+?\s+(?:users|customers|developers|teams|stars|downloads)\b/gi },
];

export type UnverifiedClaim = { label: string; claim: string; excerpt: string };

function unverifiedClaims(text: string, evidence: string): UnverifiedClaim[] {
  const out: UnverifiedClaim[] = [];
  const seen = new Set<string>();
  for (const p of CLAIM_PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const claim = oneLine(m[0]);
      if (!claim) continue;
      const key = p.label + ":" + claim.toLowerCase();
      if (seen.has(key)) continue;
      const nums = claim.match(/\d+(?:\.\d+)?/g) ?? [];
      const verified = nums.length ? nums.every((n) => evidence.includes(n)) : evidence.includes(claim.toLowerCase().replace(/#/g, ""));
      if (verified) continue;
      seen.add(key);
      out.push({ label: p.label, claim, excerpt: excerptAround(text, claim) });
    }
  }
  return out;
}

function capabilityMentioned(text: string, capability: string): boolean {
  const t = text.toLowerCase();
  const c = capability.toLowerCase();
  if (c.length >= 8 && t.includes(c)) return true;
  const words = keywords(c);
  if (!words.length) return t.includes(c);
  const hits = words.filter((w) => t.includes(w) || t.includes(stem(w))).length;
  return hits >= Math.min(2, words.length);
}

export type RubricDimension = "specificity" | "evidence" | "hook" | "clarity" | "audienceFit" | "integrity";
export const RUBRIC_DIMENSIONS: { id: RubricDimension; label: string; blurb: string }[] = [
  { id: "specificity", label: "Specificity", blurb: "Names the product and real capabilities." },
  { id: "evidence", label: "Evidence", blurb: "Claims trace back to the brief." },
  { id: "hook", label: "Hook", blurb: "The first line earns the second." },
  { id: "clarity", label: "Clarity", blurb: "Plain words, short sentences, no jargon soup." },
  { id: "audienceFit", label: "Audience fit", blurb: "Right depth and shape for the channel." },
  { id: "integrity", label: "Integrity", blurb: "No hype, no unverified numbers." },
];

export type RubricIssueKind = "hype" | "unverified-claim" | "jargon" | "vague" | "hook" | "clarity";

export type RubricIssue = {
  kind: RubricIssueKind;
  excerpt: string;
  why: string;
  fix: string;
  severity: 1 | 2 | 3;
};

export type RubricStats = {
  words: number;
  sentences: number;
  capabilitiesMentioned: number;
  hypeHits: number;
  unverifiedClaims: number;
  jargonHits: number;
};

export type RubricResult = {
  total: number;
  grade: "A" | "B" | "C" | "D";
  pass: boolean;
  dimensions: Record<RubricDimension, number>;
  issues: RubricIssue[];
  hookSuggestions: string[];
  stats: RubricStats;
};

export type RubricOptions = { channel?: ChannelId };

function firstMeaningfulLine(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^[-*_]{3,}$/.test(l));
  return (line ?? "").replace(/^#+\s*/, "").replace(/^\*\*|\*\*$/g, "");
}

function hookSuggestions(brief: ProductBrief, result: RubricResult): string[] {
  const c0 = capAt(brief, 0);
  const c1 = capAt(brief, 1);
  const out: string[] = [`${brief.name}: ${c0}.`];
  const hype = result.issues.find((i) => i.kind === "hype");
  const claim = result.issues.find((i) => i.kind === "unverified-claim");
  if (hype) out.push(`Cut “${hype.excerpt}” and show the behavior instead: ${c0}.`);
  if (claim) out.push(`Replace “${claim.excerpt}” with a number you can defend, or delete it.`);
  if (!claim && !hype) out.push(`What ${brief.name} actually does: ${lowerFirst(c0)}.`);
  if (brief.capabilities.length > 1) out.push(`${c1} is the whole pitch for ${brief.name}.`);
  return [...new Set(out.map((s) => clip(s, 180)))].slice(0, 4);
}

/**
 * Strict anti-hype score. Hype words and unverified numbers cost the most; the
 * only claims treated as verified are ones literally present in the brief.
 */
export function scoreAgainstRubric(text: string, brief: ProductBrief, opts: RubricOptions = {}): RubricResult {
  const body = String(text ?? "");
  const channel = opts.channel;
  const evidence = briefEvidenceText(brief);
  const lower = body.toLowerCase();
  const issues: RubricIssue[] = [];
  const seenIssue = new Set<string>();
  const addIssue = (i: RubricIssue) => {
    const key = i.kind + ":" + i.excerpt.toLowerCase();
    if (seenIssue.has(key)) return;
    seenIssue.add(key);
    issues.push(i);
  };

  let hypeHits = 0;
  for (const h of HYPE_TERMS) {
    const found = matches(body, h.term);
    if (!found.length) continue;
    hypeHits += found.length;
    addIssue({ kind: "hype", excerpt: excerptAround(body, found[0]), why: h.why, fix: `Delete “${found[0]}” or replace it with the concrete behavior it was standing in for.`, severity: h.weight >= 3 ? 2 : 1 });
  }

  let jargonHits = 0;
  for (const term of JARGON_TERMS) {
    if (jargonHits >= 6) break;
    if (!lower.includes(term)) continue;
    jargonHits++;
    addIssue({ kind: "jargon", excerpt: excerptAround(body, term), why: "Insider vocabulary that hides the actual job.", fix: "Say it in the words a new user would use.", severity: 1 });
  }

  let vagueHits = 0;
  for (const re of VAGUE_TERMS) {
    const m = body.match(re);
    if (!m) continue;
    vagueHits++;
    addIssue({ kind: "vague", excerpt: excerptAround(body, m[0]), why: "A placeholder phrase where a specific noun should be.", fix: "Name the thing, the user, or the action.", severity: 1 });
  }

  const claims = unverifiedClaims(body, evidence);
  for (const c of claims) {
    addIssue({ kind: "unverified-claim", excerpt: c.excerpt, why: `Unverified ${c.label}: “${c.claim}” is not in the brief.`, fix: "Back it with a measurement from the repo, or remove it.", severity: 3 });
  }

  const caps = brief.capabilities.map((c) => c.text);
  const mentioned = caps.filter((c) => capabilityMentioned(body, c));
  const nameMentioned = lower.includes(brief.name.toLowerCase());

  /* hook */
  const first = firstMeaningfulLine(body);
  let hook = 70;
  const firstLen = first.length;
  if (firstLen < 12) hook -= 20;
  else if (firstLen < 25) hook -= 8;
  else if (firstLen > 200) hook -= 18;
  else if (firstLen > 140) hook -= 8;
  if (/^(introducing|announcing|we'?re (excited|thrilled|happy)|meet |say hello|the future of|imagine )/i.test(first)) {
    hook -= 25;
    addIssue({ kind: "hook", excerpt: clip(first, 90), why: "Generic announcement opener; the reader has seen it a thousand times.", fix: "Open with the specific capability or the problem, not the announcement.", severity: 2 });
  }
  const firstHype = HYPE_TERMS.some((h) => matches(first, h.term).length > 0);
  const firstClaims = unverifiedClaims(first, evidence);
  if (firstHype) hook -= 10;
  if (firstClaims.length) hook -= 12;
  if (nameMentioned && first.toLowerCase().includes(brief.name.toLowerCase())) hook += 8;
  if (mentioned.some((c) => keywords(c).some((w) => first.toLowerCase().includes(w)))) hook += 6;
  if (/\?$/.test(first)) hook += 4;
  if (firstLen >= 25 && firstLen <= 140 && !firstHype) hook += 5;
  hook = clamp(hook);

  /* specificity */
  const specificity = clamp(100 - vagueHits * 8 - (nameMentioned ? 0 : 18) - Math.max(0, 2 - mentioned.length) * 15);

  /* evidence */
  const evidenceScore = clamp(40 + mentioned.length * 15 + (mentioned.length >= 3 ? 10 : 0) - claims.length * 12 - hypeHits * 4);

  /* clarity */
  const sentences = body.split(/[.!?]+(?:\s|$)/).map((s) => s.trim()).filter(Boolean);
  const words = body.split(/\s+/).filter(Boolean);
  const avgSentence = sentences.length ? words.length / sentences.length : words.length;
  let clarity = 100;
  if (avgSentence > 30) clarity -= 12;
  else if (avgSentence > 24) clarity -= 6;
  if (words.length > 40 && avgSentence < 6) clarity -= 4;
  clarity -= Math.min(20, jargonHits * 5);
  clarity -= Math.min(12, vagueHits * 4);
  clarity -= Math.min(12, hypeHits * 3);
  if (body.length > 2400 && !/(^|\n)#{1,3}\s/m.test(body)) clarity -= 8;
  if (/(^|\n)(?:#{1,3}\s|[-*]\s)/m.test(body)) clarity += 5;
  const allCaps = words.filter((w) => w.length > 3 && /^[A-Z]{4,}$/.test(w)).length;
  if (allCaps > 2) clarity -= 6;
  const bangs = (body.match(/!/g) ?? []).length;
  if (bangs > 2) clarity -= 4;
  clarity = clamp(clarity);

  /* audience fit */
  let audience = 75;
  if (channel === "show-hn" || channel === "reddit") {
    audience = 50 + Math.min(30, mentioned.length * 10) + (/(^|\n)```/.test(body) ? 8 : 0) - hypeHits * 6 - claims.length * 6;
    if (/\b(buy now|sign up today|limited time|waitlist)\b/i.test(body)) audience -= 12;
  } else if (channel === "landing-page") {
    audience = 70 + (/\b(start|try|get|open|read the docs)\b/i.test(body) ? 12 : -8) + (brief.tagline ? 6 : 0) - jargonHits * 4 - hypeHits * 4;
  } else if (channel === "x-thread") {
    const posts = body.split(/\n\s*---\s*\n/).map((p) => p.trim()).filter(Boolean);
    const over = posts.filter((p) => p.length > 280).length;
    audience = 80 - over * 15 + (avgSentence <= 18 ? 10 : -8) - hypeHits * 5;
  } else if (channel === "product-hunt") {
    const tag = body.match(/tagline[^:]*:\s*(.*)/i)?.[1]?.trim() ?? "";
    audience = 70 + (tag && tag.length <= 60 ? 10 : tag ? -8 : 0) + (/\b(i|we) built\b/i.test(body) ? 8 : 0) - hypeHits * 4;
  } else if (channel === "discord") {
    audience = 72 + (/\b(try|feedback|if you|channel|thread)\b/i.test(body) ? 10 : 0) - (body.length > 1200 ? 12 : 0) - hypeHits * 4;
  } else if (channel === "demo-video") {
    audience = 70 + (/\b\d:\d{2}\b/.test(body) ? 10 : -10) + (/\bVO:/i.test(body) ? 6 : 0) + (/\bHOOK\b/i.test(body) ? 4 : -8) - hypeHits * 3;
  }
  audience = clamp(audience);

  const integrity = clamp(100 - hypeHits * 7 - claims.length * 16);

  const dims: Record<RubricDimension, number> = {
    specificity: Math.round(specificity),
    evidence: Math.round(evidenceScore),
    hook: Math.round(hook),
    clarity: Math.round(clarity),
    audienceFit: Math.round(audience),
    integrity: Math.round(integrity),
  };
  const total = Math.round(dims.specificity * 0.18 + dims.evidence * 0.22 + dims.hook * 0.2 + dims.clarity * 0.14 + dims.audienceFit * 0.12 + dims.integrity * 0.14);
  const grade: RubricResult["grade"] = total >= 85 ? "A" : total >= 70 ? "B" : total >= 55 ? "C" : "D";
  const base: RubricResult = {
    total,
    grade,
    pass: total >= 70 && dims.integrity >= 55,
    dimensions: dims,
    issues: issues.slice(0, 12),
    hookSuggestions: [],
    stats: { words: words.length, sentences: sentences.length, capabilitiesMentioned: mentioned.length, hypeHits, unverifiedClaims: claims.length, jargonHits },
  };
  base.hookSuggestions = hookSuggestions(brief, base);
  return base;
}

export type ScoredVariant = { id: string; text: string; rubric: RubricResult; rank: number };

/** Scores several candidate assets and ranks the best hook/evidence tradeoff. */
export function rankVariants(variants: { id: string; text: string }[], brief: ProductBrief, opts: RubricOptions = {}): ScoredVariant[] {
  return variants
    .map((v) => ({ ...v, rubric: scoreAgainstRubric(v.text, brief, opts) }))
    .sort((a, b) => b.rubric.total - a.rubric.total || b.rubric.dimensions.evidence - a.rubric.dimensions.evidence || b.rubric.dimensions.hook - a.rubric.dimensions.hook)
    .map((v, i) => ({ ...v, rank: i + 1 }));
}

/* ───────────────────────── quota & rate guardrails ───────────────────────── */

export type RateLimit = { requests: number; windowMs: number };

export type QuotaConfig = {
  /** Hard lifetime token ceiling for one campaign. */
  maxTokens: number;
  /** Hard lifetime request ceiling for one campaign. */
  maxRequests: number;
  /** Optional sliding-window request limit (per minute by default). */
  rateLimit?: RateLimit;
};

export const DEFAULT_QUOTA: QuotaConfig = { maxTokens: 150_000, maxRequests: 80, rateLimit: { requests: 12, windowMs: 60_000 } };

export type QuotaEvent = { at: number; requests: number; tokens: number };
export type QuotaUsage = { requests: number; tokens: number; events: QuotaEvent[] };

export type QuotaRequest = { tokens?: number; requests?: number };

export type QuotaDecision =
  | { allowed: true; tokens: number; requests: number; remaining: { tokens: number; requests: number; rate: number } }
  | { allowed: false; reason: "token-cap" | "request-cap" | "rate-limit"; message: string; retryAfterMs?: number; remaining: { tokens: number; requests: number; rate: number } };

export type QuotaSnapshot = {
  tokensUsed: number;
  tokensRemaining: number;
  requestsUsed: number;
  requestsRemaining: number;
  rateUsed: number;
  rateRemaining: number;
  rateResetsAt: number | null;
  maxTokens: number;
  maxRequests: number;
};

const MAX_QUOTA_EVENTS = 500;
const EVENT_RETENTION_MS = 24 * 60 * 60_000;

const nonNegInt = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

export function emptyUsage(): QuotaUsage {
  return { requests: 0, tokens: 0, events: [] };
}

export function normalizeQuota(input: unknown): QuotaConfig {
  const q = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rl = (q.rateLimit && typeof q.rateLimit === "object" ? q.rateLimit : {}) as Record<string, unknown>;
  const rateRequests = nonNegInt(rl.requests, DEFAULT_QUOTA.rateLimit?.requests ?? 12);
  const rateWindow = nonNegInt(rl.windowMs, DEFAULT_QUOTA.rateLimit?.windowMs ?? 60_000);
  return {
    maxTokens: nonNegInt(q.maxTokens, DEFAULT_QUOTA.maxTokens),
    maxRequests: nonNegInt(q.maxRequests, DEFAULT_QUOTA.maxRequests),
    rateLimit: rateRequests > 0 && rateWindow > 0 ? { requests: rateRequests, windowMs: rateWindow } : undefined,
  };
}

/** Rough token estimate for budgeting before a call (≈4 chars/token). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(String(text ?? "").length / 4));
}

function rateWindowEvents(usage: QuotaUsage, windowMs: number, now: number): QuotaEvent[] {
  return usage.events.filter((e) => Number.isFinite(e.at) && e.at > now - windowMs);
}

/** Hard-cap then sliding-window check. Never allows a request past the ceiling. */
export function checkQuota(usage: QuotaUsage, config: QuotaConfig, request: QuotaRequest = {}, now = Date.now()): QuotaDecision {
  const tokens = Math.max(0, nonNegInt(request.tokens, 0));
  const requests = Math.max(0, nonNegInt(request.requests, 1));
  const cfg = normalizeQuota(config);
  const events = cfg.rateLimit ? rateWindowEvents(usage, cfg.rateLimit.windowMs, now) : [];
  const rateUsed = events.reduce((n, e) => n + Math.max(0, e.requests), 0);
  const remaining = {
    tokens: Math.max(0, cfg.maxTokens - usage.tokens),
    requests: Math.max(0, cfg.maxRequests - usage.requests),
    rate: cfg.rateLimit ? Math.max(0, cfg.rateLimit.requests - rateUsed) : Infinity,
  };
  if (usage.tokens + tokens > cfg.maxTokens) {
    return { allowed: false, reason: "token-cap", message: `Token quota reached: ${usage.tokens}/${cfg.maxTokens}. Raise the cap or export what you have.`, remaining };
  }
  if (usage.requests + requests > cfg.maxRequests) {
    return { allowed: false, reason: "request-cap", message: `Request quota reached: ${usage.requests}/${cfg.maxRequests}.`, remaining };
  }
  if (cfg.rateLimit && rateUsed + requests > cfg.rateLimit.requests) {
    const oldest = events.reduce((min, e) => Math.min(min, e.at), now);
    const retryAfterMs = Math.max(0, oldest + cfg.rateLimit.windowMs - now);
    return { allowed: false, reason: "rate-limit", message: `Rate limit: ${rateUsed}/${cfg.rateLimit.requests} requests in the last ${Math.round(cfg.rateLimit.windowMs / 1000)}s.`, retryAfterMs, remaining };
  }
  return { allowed: true, tokens, requests, remaining };
}

/** Records a completed call. Lifetime totals are never pruned; the event log is. */
export function recordUsage(usage: QuotaUsage, event: Partial<QuotaEvent>, now = Date.now()): QuotaUsage {
  const at = typeof event.at === "number" && Number.isFinite(event.at) ? event.at : now;
  const requests = Math.max(0, nonNegInt(event.requests, 1));
  const tokens = Math.max(0, nonNegInt(event.tokens, 0));
  if (!requests && !tokens) return usage;
  const events = [...usage.events, { at, requests, tokens }].filter((e) => e.at > now - EVENT_RETENTION_MS).slice(-MAX_QUOTA_EVENTS);
  return { requests: usage.requests + requests, tokens: usage.tokens + tokens, events };
}

export function quotaSnapshot(usage: QuotaUsage, config: QuotaConfig, now = Date.now()): QuotaSnapshot {
  const cfg = normalizeQuota(config);
  const events = cfg.rateLimit ? rateWindowEvents(usage, cfg.rateLimit.windowMs, now) : [];
  const rateUsed = events.reduce((n, e) => n + Math.max(0, e.requests), 0);
  const oldest = events.reduce((min, e) => Math.min(min, e.at), now);
  return {
    tokensUsed: usage.tokens,
    tokensRemaining: Math.max(0, cfg.maxTokens - usage.tokens),
    requestsUsed: usage.requests,
    requestsRemaining: Math.max(0, cfg.maxRequests - usage.requests),
    rateUsed,
    rateRemaining: cfg.rateLimit ? Math.max(0, cfg.rateLimit.requests - rateUsed) : 0,
    rateResetsAt: cfg.rateLimit && events.length ? oldest + cfg.rateLimit.windowMs : null,
    maxTokens: cfg.maxTokens,
    maxRequests: cfg.maxRequests,
  };
}

/* ───────────────────────── approval state machine ───────────────────────── */

export type AssetState = "draft" | "reviewed" | "approved" | "exported";
export type AssetAction = "review" | "approve" | "reject" | "edit" | "export";

export const ASSET_STATES: AssetState[] = ["draft", "reviewed", "approved", "exported"];
export const ASSET_ACTIONS: AssetAction[] = ["review", "approve", "reject", "edit", "export"];

export const ASSET_STATE_INFO: Record<AssetState, { label: string; blurb: string; tone: string }> = {
  draft: { label: "Draft", blurb: "Generated, unreviewed.", tone: "neutral" },
  reviewed: { label: "Reviewed", blurb: "A human read it; not approved yet.", tone: "info" },
  approved: { label: "Approved", blurb: "Cleared for export, never auto-posted.", tone: "good" },
  exported: { label: "Exported", blurb: "Included in a launch bundle; locked.", tone: "accent" },
};

/** The only legal moves. Anything not in this table is rejected by the engine. */
export const ASSET_TRANSITIONS: Record<AssetAction, Partial<Record<AssetState, AssetState>>> = {
  review: { draft: "reviewed" },
  approve: { reviewed: "approved" },
  reject: { reviewed: "draft", approved: "draft" },
  edit: { draft: "draft", reviewed: "draft", approved: "draft" },
  export: { approved: "exported" },
};

export type ApprovalEvent = { action: AssetAction; from: AssetState; to: AssetState; at: number; actor?: string; note?: string };

export type AssetRecord = {
  id: string;
  channel: ChannelId;
  angleId: AngleId;
  title: string;
  body: string;
  format: "markdown" | "text";
  state: AssetState;
  createdAt: number;
  updatedAt: number;
  history: ApprovalEvent[];
};

export type TransitionOptions = { at?: number; actor?: string; note?: string; patch?: { title?: string; body?: string } };

export type TransitionResult = { ok: true; asset: AssetRecord } | { ok: false; error: string; asset: AssetRecord };

export function allowedActions(state: AssetState): AssetAction[] {
  return ASSET_ACTIONS.filter((a) => ASSET_TRANSITIONS[a][state] !== undefined);
}

/**
 * Applies one human action. Exported assets are immutable; editing anything
 * invalidates its review by returning it to draft. There is no path from
 * approved to a published external account: export only produces a bundle.
 */
export function transitionAsset(asset: AssetRecord, action: AssetAction, opts: TransitionOptions = {}): TransitionResult {
  const at = opts.at ?? Date.now();
  const next = ASSET_TRANSITIONS[action]?.[asset.state];
  if (next === undefined) {
    const reason =
      asset.state === "exported"
        ? "Exported assets are locked. Generate a new revision instead."
        : action === "approve"
          ? "Only a reviewed asset can be approved."
          : action === "export"
            ? "Only an approved asset can be exported."
            : `Cannot ${action} an asset in state ${asset.state}.`;
    return { ok: false, error: reason, asset };
  }
  const patch = action === "edit" ? opts.patch : undefined;
  if (action === "edit" && !patch) return { ok: false, error: "Edit needs new title or body content.", asset };
  const title = typeof patch?.title === "string" && patch.title.trim() ? clip(patch.title, 200) : asset.title;
  const body = typeof patch?.body === "string" && patch.body.trim() ? patch.body : asset.body;
  const changed = title !== asset.title || body !== asset.body;
  if (action === "edit" && !changed) return { ok: false, error: "Edit did not change the asset.", asset };
  const updated: AssetRecord = {
    ...asset,
    title,
    body,
    state: next,
    updatedAt: at,
    history: [...asset.history, { action, from: asset.state, to: next, at, actor: clip(opts.actor ?? "human", 80), note: opts.note ? clip(opts.note, 500) : undefined }],
  };
  return { ok: true, asset: updated };
}

/* ───────────────────────── campaign assembly ───────────────────────── */

export type ScoredAngle = Angle & { rubric: RubricResult; rank: number };

export type CampaignAsset = AssetRecord & { rubric: RubricResult };

export type CampaignStatus = "drafting" | "critiquing" | "ready" | "exported";

export type Campaign = {
  id: string;
  name: string;
  brief: ProductBrief;
  angles: ScoredAngle[];
  assets: CampaignAsset[];
  quota: QuotaConfig;
  usage: QuotaUsage;
  status: CampaignStatus;
  createdAt: number;
  updatedAt: number;
  exportedAt: number | null;
};

export type CreateCampaignInput = {
  brief: ProductBrief;
  quota?: Partial<QuotaConfig>;
  id?: string;
  now?: number;
};

function stableHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function angleText(a: Angle): string {
  return [a.hook, a.thesis, ...a.proof].join("\n");
}

export function scoreAngles(brief: ProductBrief, angles: Angle[] = generateAngles(brief)): ScoredAngle[] {
  return angles
    .map((a) => ({ ...a, rubric: scoreAgainstRubric(angleText(a), brief) }))
    .sort((a, b) => b.rubric.total - a.rubric.total || a.id.localeCompare(b.id))
    .map((a, i) => ({ ...a, rank: i + 1 }));
}

export function createCampaign(input: CreateCampaignInput): Campaign {
  const now = input.now ?? Date.now();
  const brief = normalizeBrief(input.brief);
  const quota = normalizeQuota({ ...DEFAULT_QUOTA, ...(input.quota ?? {}) });
  const id = input.id || `cmp_${now.toString(36)}_${stableHash(brief.name + brief.tagline)}`;
  return { id, name: brief.name, brief, angles: [], assets: [], quota, usage: emptyUsage(), status: "drafting", createdAt: now, updatedAt: now, exportedAt: null };
}

export type GenerateCampaignOptions = {
  channels?: ChannelId[];
  angleIds?: AngleId[];
  now?: number;
};

/** Builds scored angles and one asset per angle × channel, all in draft. */
export function generateCampaignContent(briefInput: ProductBrief, opts: GenerateCampaignOptions = {}): { angles: ScoredAngle[]; assets: CampaignAsset[] } {
  const brief = normalizeBrief(briefInput);
  const now = opts.now ?? Date.now();
  const angleIds = opts.angleIds?.length ? new Set(opts.angleIds) : null;
  const angles = generateAngles(brief).filter((a) => !angleIds || angleIds.has(a.id));
  const scored = scoreAngles(brief, angles.length ? angles : generateAngles(brief));
  const channels = opts.channels?.length ? CHANNEL_IDS.filter((c) => new Set(opts.channels).has(c)) : CHANNEL_IDS;
  const assets: CampaignAsset[] = [];
  for (const angle of scored) {
    for (const generated of generateChannelAssets(brief, angle, channels)) {
      const rubric = scoreAgainstRubric(generated.body, brief, { channel: generated.channel });
      assets.push({
        id: `${angle.id}:${generated.channel}`,
        channel: generated.channel,
        angleId: angle.id,
        title: generated.title,
        body: generated.body,
        format: generated.format,
        state: "draft",
        createdAt: now,
        updatedAt: now,
        history: [],
        rubric,
      });
    }
  }
  return { angles: scored, assets };
}

/** Re-runs the rubric over every asset (after a brief or body edit). */
export function rescoreCampaign(campaign: Campaign): Campaign {
  const assets = campaign.assets.map((a) => ({ ...a, rubric: scoreAgainstRubric(a.body, campaign.brief, { channel: a.channel }) }));
  const angles = scoreAngles(campaign.brief, campaign.angles);
  return { ...campaign, assets, angles, updatedAt: Date.now() };
}

export type CampaignSummary = {
  status: CampaignStatus;
  assets: number;
  byState: Record<AssetState, number>;
  channels: number;
  bestAngle: { id: AngleId; label: string; score: number } | null;
  averageScore: number;
  quota: QuotaSnapshot;
  approvedOrExported: number;
};

export function campaignStatus(campaign: Pick<Campaign, "assets" | "exportedAt">): CampaignStatus {
  if (campaign.exportedAt) return "exported";
  if (campaign.assets.some((a) => a.state === "approved" || a.state === "exported")) return "ready";
  if (campaign.assets.length) return "critiquing";
  return "drafting";
}

export function campaignSummary(campaign: Campaign, now = Date.now()): CampaignSummary {
  const byState: Record<AssetState, number> = { draft: 0, reviewed: 0, approved: 0, exported: 0 };
  for (const a of campaign.assets) byState[a.state]++;
  const best = campaign.angles[0];
  return {
    status: campaignStatus(campaign),
    assets: campaign.assets.length,
    byState,
    channels: new Set(campaign.assets.map((a) => a.channel)).size,
    bestAngle: best ? { id: best.id, label: best.label, score: best.rubric.total } : null,
    averageScore: campaign.assets.length ? Math.round(campaign.assets.reduce((n, a) => n + a.rubric.total, 0) / campaign.assets.length) : 0,
    quota: quotaSnapshot(campaign.usage, campaign.quota, now),
    approvedOrExported: byState.approved + byState.exported,
  };
}

export function approvedAssets(campaign: Campaign): CampaignAsset[] {
  return campaign.assets.filter((a) => a.state === "approved" || a.state === "exported");
}

/** Explicit human export action: approved assets become exported and locked. */
export function markCampaignExported(campaign: Campaign, at = Date.now()): Campaign {
  let assets = campaign.assets;
  for (const a of campaign.assets) {
    if (a.state !== "approved") continue;
    const res = transitionAsset(a, "export", { at, actor: "human" });
    if (res.ok) assets = assets.map((x) => (x.id === a.id ? { ...(res.asset as CampaignAsset), rubric: a.rubric } : x));
  }
  const next: Campaign = { ...campaign, assets, exportedAt: at, updatedAt: at };
  return { ...next, status: campaignStatus(next) };
}

/* ───────────────────────── export bundles ───────────────────────── */

export type ExportFormat = "markdown" | "json";
export type ExportOptions = { includeUnapproved?: boolean; exportedAt?: number };

export type ExportBundle = {
  format: ExportFormat;
  filename: string;
  mime: string;
  content: string;
  included: string[];
  excluded: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const slug = (s: string) => oneLine(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "campaign";

function exportable(campaign: Campaign, opts: ExportOptions): CampaignAsset[] {
  return opts.includeUnapproved ? campaign.assets : approvedAssets(campaign);
}

export function exportMarkdown(campaign: Campaign, opts: ExportOptions = {}): string {
  const at = opts.exportedAt ?? Date.now();
  const assets = exportable(campaign, opts);
  const excluded = campaign.assets.length - assets.length;
  const lines: string[] = [
    `# ${campaign.name} — Launch Bundle`,
    ``,
    `> Winkit Campaign Studio · exported ${iso(at)} · campaign \`${campaign.id}\``,
    ``,
    `**One-liner:** ${campaign.brief.tagline || "—"}`,
    ``,
    `**Audience:** ${campaign.brief.audience} · **Tone:** ${campaign.brief.tone} · **Status:** ${campaignStatus(campaign)}`,
    ``,
    `## Brief`,
    ``,
    `| Capability | Source |`,
    `| --- | --- |`,
    ...campaign.brief.capabilities.map((c) => `| ${c.text.replace(/\|/g, "\\|")} | ${c.source} |`),
    ``,
    `## Positioning angles`,
    ``,
  ];
  if (!campaign.angles.length) lines.push(`_No angles generated yet._`, ``);
  for (const a of campaign.angles) {
    lines.push(`### ${a.rank}. ${a.label} — ${a.rubric.grade} · ${a.rubric.total}/100`, ``, `**Hook:** ${a.hook}`, ``, `**Thesis:** ${a.thesis}`, ``, `**Proof:**`, ...a.proof.map((p) => `- ${p}`), ``);
  }
  lines.push(`## Channel assets ${opts.includeUnapproved ? "(all states)" : "(human-approved only)"}`, ``);
  if (!assets.length) lines.push(`_Nothing approved yet. Review and approve assets in Campaign Studio before exporting._`, ``);
  for (const a of assets) {
    lines.push(`### ${channelInfo(a.channel).label} · ${a.title}`, ``, `\`${a.state}\` · angle \`${a.angleId}\` · rubric ${a.rubric.total}/100 (${a.rubric.grade})`, ``, a.body, ``, `---`, ``);
  }
  if (excluded > 0) lines.push(`_${excluded} asset${excluded === 1 ? "" : "s"} left out: not approved. Nothing is ever posted automatically._`, ``);
  return lines.join("\n");
}

export function exportJson(campaign: Campaign, opts: ExportOptions = {}): string {
  const at = opts.exportedAt ?? Date.now();
  const assets = exportable(campaign, opts);
  const excludedByState: Record<AssetState, number> = { draft: 0, reviewed: 0, approved: 0, exported: 0 };
  for (const a of campaign.assets) if (!assets.some((x) => x.id === a.id)) excludedByState[a.state]++;
  const payload = {
    format: "winkit.campaign.launch-bundle",
    version: 1,
    exportedAt: iso(at),
    campaign: { id: campaign.id, name: campaign.name, status: campaignStatus(campaign), createdAt: iso(campaign.createdAt), updatedAt: iso(campaign.updatedAt), exportedAt: campaign.exportedAt ? iso(campaign.exportedAt) : null },
    brief: campaign.brief,
    angles: campaign.angles.map((a) => ({
      rank: a.rank,
      id: a.id,
      label: a.label,
      audience: a.audience,
      hook: a.hook,
      thesis: a.thesis,
      proof: a.proof,
      rubric: { total: a.rubric.total, grade: a.rubric.grade, pass: a.rubric.pass, dimensions: a.rubric.dimensions, issues: a.rubric.issues, hookSuggestions: a.rubric.hookSuggestions },
    })),
    assets: assets.map((a) => ({
      id: a.id,
      channel: a.channel,
      channelLabel: channelInfo(a.channel).label,
      angleId: a.angleId,
      title: a.title,
      format: a.format,
      state: a.state,
      body: a.body,
      rubric: { total: a.rubric.total, grade: a.rubric.grade, pass: a.rubric.pass, dimensions: a.rubric.dimensions, issues: a.rubric.issues, hookSuggestions: a.rubric.hookSuggestions },
      history: a.history,
    })),
    quota: { config: campaign.quota, usage: campaign.usage, snapshot: quotaSnapshot(campaign.usage, campaign.quota, at) },
    excluded: { total: campaign.assets.length - assets.length, byState: excludedByState },
    safety: { humanApprovedOnly: !opts.includeUnapproved, autoPosted: false },
  };
  return JSON.stringify(payload, null, 2);
}

export function exportBundle(campaign: Campaign, format: ExportFormat, opts: ExportOptions = {}): ExportBundle {
  const at = opts.exportedAt ?? Date.now();
  const assets = exportable(campaign, opts);
  return {
    format,
    filename: `${slug(campaign.name)}-launch.${format === "json" ? "json" : "md"}`,
    mime: format === "json" ? "application/json" : "text/markdown",
    content: format === "json" ? exportJson(campaign, { ...opts, exportedAt: at }) : exportMarkdown(campaign, { ...opts, exportedAt: at }),
    included: assets.map((a) => a.id),
    excluded: campaign.assets.length - assets.length,
  };
}
