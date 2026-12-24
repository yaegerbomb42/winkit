import { apiPath } from "./apiBase";
/**
 * Transparent cross-session memory.
 *
 * Four typed buckets keep what the agent learns durable across sessions:
 * `user_profile`, `behavior_rules`, `project_facts` and `past_fixes`.
 * Records are deduplicated by a normalized fingerprint (plus a keyword
 * similarity guard); a newer fact on the same topic supersedes the stale one
 * (retired with a trace, never silently destroyed — pinned and user-authored
 * memories are protected). Records mirror to IndexedDB when Postgres is
 * unavailable, and retrieval ranks pin status, then relevance, then recency.
 *
 * The module is isomorphic on purpose: the pure helpers run on the server
 * (memory API), in the browser (Memory panel) and in Node tests, and nothing
 * here imports React or Node-only modules.
 */

/* ───────────── types & bucket metadata ───────────── */

export const MEMORY_BUCKETS = ["user_profile", "behavior_rules", "project_facts", "past_fixes"] as const;
export type MemoryBucket = (typeof MEMORY_BUCKETS)[number];

export const MEMORY_BUCKET_META: Record<MemoryBucket, { label: string; hint: string; color: string }> = {
  user_profile: { label: "Profile", hint: "Who the user is and how they work", color: "167 139 250" },
  behavior_rules: { label: "Rules", hint: "Always / never instructions", color: "251 191 36" },
  project_facts: { label: "Project", hint: "Durable facts about this project", color: "94 234 212" },
  past_fixes: { label: "Fixes", hint: "Solved bugs and their root causes", color: "248 113 113" },
};

export function isMemoryBucket(value: unknown): value is MemoryBucket {
  return typeof value === "string" && (MEMORY_BUCKETS as readonly string[]).includes(value);
}

/**
 * Evidence class (W07): declared = explicit user statement/rule (only class
 * that becomes durable instruction without confirmation); observed =
 * independently verified outcome (structured evidence, never assistant
 * wording); inferred = evidence-backed guess with decay (taste, extraction).
 */
export type MemoryEvidenceClass = "declared" | "observed" | "inferred";
export type MemoryProvenance = {
  kind: "user-statement" | "manual" | "import" | "verified-outcome" | "extraction" | "taste-signal";
  /** Session/run/artifact the evidence came from, when known. */
  ref?: string | null;
};

const MEMORY_EVIDENCE_CLASSES: readonly MemoryEvidenceClass[] = ["declared", "observed", "inferred"];

export function isMemoryEvidenceClass(value: unknown): value is MemoryEvidenceClass {
  return typeof value === "string" && (MEMORY_EVIDENCE_CLASSES as readonly string[]).includes(value);
}

const PROVENANCE_KINDS: readonly MemoryProvenance["kind"][] = ["user-statement", "manual", "import", "verified-outcome", "extraction", "taste-signal"];

/** Validates an untrusted provenance payload; null when it is not a known provenance. */
export function normalizeMemoryProvenance(raw: unknown): MemoryProvenance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== "string" || !(PROVENANCE_KINDS as readonly string[]).includes(r.kind)) return null;
  return { kind: r.kind as MemoryProvenance["kind"], ref: typeof r.ref === "string" ? r.ref.slice(0, 120) : null };
}

/** A durable memory, exactly as stored in Postgres or IndexedDB. */
export type MemoryRecord = {
  id: string;
  bucket: MemoryBucket;
  text: string;
  /** Normalized-text hash used for exact dedupe (unique per owner). */
  fingerprint: string;
  /** "manual" | "auto:run" | "import" */
  source: string;
  sessionId: string | null;
  /** File paths mentioned by the memory (workspace paths are normalized). */
  paths: string[];
  keywords: string[];
  pinned: boolean;
  /** How many times the memory was re-learned / retrieved. */
  hits: number;
  /** Set when a newer fact on the same topic replaced this one (retired, kept for traceability). */
  supersededAt?: string | null;
  /** Id of the memory that replaced this one, when superseded. */
  supersededBy?: string | null;
  /** Absent on legacy records; derive with memoryEvidenceClass(). */
  evidenceClass?: MemoryEvidenceClass;
  provenance?: MemoryProvenance;
  createdAt: string;
  updatedAt: string;
};

/** What extraction and the UI hand to the store. */
export type MemoryCandidate = {
  bucket: MemoryBucket;
  text: string;
  source?: string;
  sessionId?: string | null;
  paths?: string[];
  pinned?: boolean;
  evidenceClass?: MemoryEvidenceClass;
  provenance?: MemoryProvenance;
};

export type MemoryQuery = { text?: string; paths?: string[]; buckets?: MemoryBucket[]; now?: number };

export const MAX_MEMORY_TEXT = 2000;

/* ───────────── normalization, fingerprints & paths ───────────── */

/** Lowercased, whitespace-collapsed form used for comparisons (never displayed). */
export function normalizeMemoryText(text: string): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^[-*•>\s]+/, "")
    .replace(/[.!?;:,\s]+$/, "");
}

/** Display form: keeps case, collapses whitespace, strips list markers, caps length. */
export function cleanMemoryText(text: string): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*•>\s]+/, "")
    .slice(0, MAX_MEMORY_TEXT);
}

/** Stable FNV-1a fingerprint of the normalized text (no crypto dependency). */
export function memoryFingerprint(text: string): string {
  const norm = normalizeMemoryText(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0") + "-" + norm.length.toString(16);
}

const STOPWORDS = new Set(
  // Function words, question words and light verbs: exact-matching "use",
  // "user" or "run" is not topical evidence, yet each paid full keyword
  // score and injected recent distractors ("report format uses a table"
  // for a port query, "user prefers terse" for a settings query).
  "a an and are as at be but by for from had has have he her his how i if in into is it its me my no not of on or our out she so than that the their them then there these they this to up us was we were what when where which who why will with you your does do did can could should would use used uses using make makes get gets need needs want wants just also one two user users".split(" "),
);

/** Keyword set for similarity and retrieval scoring. */
export function memoryKeywords(text: string): string[] {
  // Path runs are scored separately via pathHits; their segments (src, app,
  // api, route) are not prose keywords — "api" from src/app/api/auth/...
  // otherwise exact-matches an "api keys" query the memory says nothing about.
  const prose = String(text ?? "").replace(/[\w@.+-]+(?:\/[\w@.+-]+)+/g, " ");
  const words = prose
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9_+.#-]{2,}/g) ?? [];
  const out: string[] = [];
  const push = (w: string) => {
    if (w.length < 3 || STOPWORDS.has(w) || out.includes(w)) return;
    out.push(w);
  };
  for (const w of words) {
    push(w);
    // Hyphenated compounds must be findable by their parts: a query for
    // "sign in" has to reach the "sign-in" memory, "shadow-git" the "git"
    // query. Parts ride along after the compound itself.
    if (w.includes("-")) for (const part of w.split("-")) push(part);
    if (out.length >= 24) break;
  }
  return out.slice(0, 24);
}

/** Canonical workspace path: forward slashes, no "./" or duplicate separators. */
export function normalizePath(path: string): string {
  let out = String(path ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  return out.replace(/\/+$/, "");
}

/**
 * Maximal run of path characters. Scanning runs first keeps path extraction
 * linear: the old single regex nested quantifiers over these runs, which
 * backtracked quadratically on long code/tool output (a 20k-char word run
 * cost ~190ms). A match never crosses a run boundary.
 */
const PATH_RUN_RE = /[\w@.+\/-]+/g;

const EXT_CHAR = /[a-z0-9]/i;

/** End (exclusive) of a `name.ext` file inside one slash-free segment, or -1. */
function fileEnd(segment: string): number {
  for (let dot = segment.length - 1; dot > 0; dot--) {
    if (segment[dot] !== ".") continue;
    let ext = 0;
    while (ext < 8 && EXT_CHAR.test(segment[dot + 1 + ext] ?? "")) ext++;
    if (ext > 0) return dot + 1 + ext;
  }
  return -1;
}

/** File paths mentioned in free text, normalized and unique. */
export function memoryPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(PATH_RUN_RE)) {
    const run = m[0];
    let at = 0;
    while (at < run.length) {
      // The regex allowed one optional leading "/", "./" or "../".
      let segStart = at;
      if (run[at] === "/") segStart = at + 1;
      else if (run[at] === "." && run[at + 1] === "/") segStart = at + 2;
      else if (run[at] === "." && run[at + 1] === "." && run[at + 2] === "/") segStart = at + 3;
      // Rightmost slash whose following segment starts a valid file name.
      let end = -1;
      for (let slash = run.indexOf("/", segStart); slash >= 0; slash = run.indexOf("/", slash + 1)) {
        const next = run.indexOf("/", slash + 1);
        const file = fileEnd(run.slice(slash + 1, next < 0 ? run.length : next));
        if (file >= 0) end = slash + 1 + file;
      }
      if (end < 0) break;
      const p = normalizePath(run.slice(at, end));
      if (p && !out.includes(p)) out.push(p);
      if (out.length >= 12) return out;
      at = end;
    }
  }
  return out;
}

/** Jaccard similarity over keyword sets (0 when either side is too small to judge). */
export function memorySimilarity(a: string, b: string): number {
  const ka = new Set(memoryKeywords(a));
  const kb = new Set(memoryKeywords(b));
  const union = new Set([...ka, ...kb]);
  if (union.size < 4) return 0;
  let inter = 0;
  for (const k of ka) if (kb.has(k)) inter++;
  return inter / union.size;
}

/**
 * Exact (normalized text / fingerprint) or near-duplicate (keyword Jaccard)
 * detection. Near-duplicates are only judged once there are enough keywords
 * to avoid merging short unrelated notes.
 */
export function isDuplicateMemory(a: string, b: string, threshold = 0.8): boolean {
  const na = normalizeMemoryText(a);
  const nb = normalizeMemoryText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  return memorySimilarity(na, nb) >= threshold;
}

/* ───────────── dedupe, topic conflicts & superseding ───────────── */

/** A memory is active until a newer fact on the same topic retires it. */
export function isActiveMemory(memory: Pick<MemoryRecord, "supersededAt">): boolean {
  return !memory.supersededAt;
}

/** Source prefix for taste-ledger rules mirrored into the memory layer (src/lib/tasteLedger.ts). */
export const TASTE_MEMORY_SOURCE = "taste:ledger";

/**
 * User-authored memories are protected from auto-extraction overwrites.
 * Taste-ledger rules count as user-authored: they distill the user's own
 * implicit feedback, so auto-extraction must never supersede them.
 */
export function isUserAuthoredMemory(memory: Pick<MemoryRecord, "source">): boolean {
  return !memory.source || memory.source === "manual" || memory.source.startsWith(TASTE_MEMORY_SOURCE);
}

/** Evidence class of a record/candidate; legacy records derive from source. */
export function memoryEvidenceClass(
  m: Pick<MemoryRecord, "source"> & Partial<Pick<MemoryRecord, "evidenceClass" | "provenance">>,
): MemoryEvidenceClass {
  if (m.evidenceClass) return m.evidenceClass;
  if (m.provenance?.kind === "verified-outcome") return "observed";
  if (!m.source || m.source === "manual" || m.source === "import" || m.source === "user") return "declared";
  return "inferred";
}

const TOPIC_VERBS = "is|are|was|were|uses?|using|runs on|deploys? (?:to|on)|prefers?|chose|choose|switched to|now uses|should|must|always|never";

/**
 * Structural topic key: the subject + relation of a fact, ignoring its value.
 * "The deploy target is Fly.io" and "The deploy target is Railway" share a
 * topic; "I prefer pnpm" and "User prefers npm" share one too (pronouns fold).
 */
export function memoryTopicKey(text: string): string | null {
  const norm = normalizeMemoryText(text);
  const m = norm.match(new RegExp(`^(.{2,60}?)\\s+(?:${TOPIC_VERBS})\\b`));
  if (!m) return null;
  const subject = memoryKeywords(m[1].replace(/\b(i|me|my|user|the user)\b/g, "user"));
  if (!subject.length) return null;
  return subject.slice(0, 4).join(" ");
}

export type MemoryTopicMatch = { sameTopic: boolean; similarity: number; overlap: number; shared: number };

/** Whether two facts talk about the same topic (so the newer may replace the older). */
export function memoryTopicMatch(a: string, b: string): MemoryTopicMatch {
  const ka = new Set(memoryKeywords(a));
  const kb = new Set(memoryKeywords(b));
  let shared = 0;
  for (const k of ka) if (kb.has(k)) shared++;
  const union = new Set([...ka, ...kb]).size;
  const similarity = union ? shared / union : 0;
  const overlap = Math.min(ka.size, kb.size) ? shared / Math.min(ka.size, kb.size) : 0;
  const keyA = memoryTopicKey(a);
  const keyB = memoryTopicKey(b);
  const sharedPath = memoryPaths(a).some((p) => memoryPaths(b).includes(p));
  const sameTopic =
    (keyA !== null && keyA === keyB) ||
    (shared >= 3 && overlap >= 0.6 && similarity >= 0.34) ||
    (sharedPath && shared >= 2 && overlap >= 0.5) ||
    (ka.size >= 2 && ka.size === kb.size && shared === ka.size);
  return { sameTopic, similarity, overlap, shared };
}

function valueSignals(text: string): { numbers: string; negated: boolean; paths: string } {
  const norm = normalizeMemoryText(text);
  return {
    numbers: (norm.match(/\d+(?:\.\d+)*/g) ?? []).join(","),
    negated: /\b(not|never|no longer|instead of|rather than)\b/.test(norm),
    paths: memoryPaths(text).join(","),
  };
}

const stem = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);

/**
 * True when the newer text changes a value (number, negation, path, keyword
 * set, or a swapped preference/comparison), not just phrasing. Morphological
 * variants ("commit" vs "commits") do not count as a change.
 */
function factChanged(a: string, b: string): boolean {
  const va = valueSignals(a);
  const vb = valueSignals(b);
  if (va.numbers !== vb.numbers || va.negated !== vb.negated || va.paths !== vb.paths) return true;
  const ka = new Set(memoryKeywords(a).map(stem));
  const kb = new Set(memoryKeywords(b).map(stem));
  for (const k of ka) if (!kb.has(k)) return true;
  for (const k of kb) if (!ka.has(k)) return true;
  // Identical keyword sets in a different order ("prefer pnpm over npm" vs the
  // reverse) still encode a different fact.
  const comparative = /\b(prefer|prefers|over|instead|rather|than)\b/;
  const seqA = memoryKeywords(a).map(stem).join(" ");
  const seqB = memoryKeywords(b).map(stem).join(" ");
  return seqA !== seqB && comparative.test(normalizeMemoryText(a));
}

export type MemorySaveAction = "create" | "duplicate" | "supersede" | "blocked";
export type MemorySavePlan<T extends Pick<MemoryRecord, "text"> = MemoryRecord> = {
  action: MemorySaveAction;
  candidate: MemoryCandidate;
  /** Existing memory this candidate duplicates, supersedes, or is blocked by. */
  target?: T;
  reason: string;
  similarity: number;
};

type ExistingLike = Pick<MemoryRecord, "text"> &
  Partial<Pick<MemoryRecord, "id" | "bucket" | "pinned" | "source" | "supersededAt" | "evidenceClass" | "provenance">>;

/**
 * Decides what saving `candidate` should do against the active memories:
 * create it, treat it as a duplicate (reinforce), supersede a stale same-topic
 * fact (retire it with a trace), or block it because the conflicting fact is
 * pinned / user-authored and auto-extraction must not overwrite it. A manual
 * candidate may supersede an unpinned manual fact (the user is updating their
 * own note; the old version stays visible as retired), never a pinned one.
 */
export function planMemorySave<T extends ExistingLike>(
  candidate: MemoryCandidate,
  existing: readonly T[],
  opts: { threshold?: number } = {},
): MemorySavePlan<T> {
  const text = cleanMemoryText(candidate.text);
  const clean: MemoryCandidate = { ...candidate, text };
  void opts.threshold; // kept for call-site compatibility; topic+change detection supersedes the old similarity gate
  const manualCandidate = !candidate.source || candidate.source === "manual";
  let best: { target: T; topic: MemoryTopicMatch } | null = null;

  for (const target of existing) {
    if (target.supersededAt) continue;
    if (normalizeMemoryText(target.text) === normalizeMemoryText(text)) {
      return { action: "duplicate", candidate: clean, target, reason: "exact duplicate", similarity: 1 };
    }
    if (target.bucket && target.bucket !== candidate.bucket) continue;
    const topic = memoryTopicMatch(text, target.text);
    if (!topic.sameTopic) continue;
    if (!best || topic.overlap > best.topic.overlap || (topic.overlap === best.topic.overlap && topic.similarity > best.topic.similarity)) {
      best = { target, topic };
    }
  }
  if (!best) return { action: "create", candidate: clean, reason: "new topic", similarity: 0 };

  const { target, topic } = best;
  if (!factChanged(text, target.text)) {
    return { action: "duplicate", candidate: clean, target, reason: "near duplicate", similarity: topic.similarity };
  }
  if (target.pinned) {
    return { action: "blocked", candidate: clean, target, reason: "conflicts with a pinned (Always On) memory", similarity: topic.similarity };
  }
  if (isUserAuthoredMemory(target as Pick<MemoryRecord, "source">) && !manualCandidate) {
    return { action: "blocked", candidate: clean, target, reason: "conflicts with a user-authored memory", similarity: topic.similarity };
  }
  // Only declared material may retire declared material; inferred/observed
  // candidates never overwrite what the user explicitly said.
  const candidateClass = memoryEvidenceClass({ source: candidate.source ?? "manual", evidenceClass: candidate.evidenceClass, provenance: candidate.provenance });
  const targetClass = memoryEvidenceClass(target as Pick<MemoryRecord, "source" | "evidenceClass" | "provenance">);
  if (targetClass === "declared" && candidateClass !== "declared") {
    return { action: "blocked", candidate: clean, target, reason: "inferred/observed memory cannot supersede a declared memory", similarity: topic.similarity };
  }
  return { action: "supersede", candidate: clean, target, reason: "newer fact on the same topic", similarity: topic.similarity };
}

/**
 * Plans a whole batch sequentially, coalescing in-batch supersessions: when a
 * later candidate replaces an earlier not-yet-saved one, only the newest is
 * executed and the replaced candidate counts as a duplicate.
 */
export function planMemoryCandidates<T extends ExistingLike>(
  candidates: MemoryCandidate[],
  existing: readonly T[] = [],
  opts: { threshold?: number } = {},
): { plans: MemorySavePlan<T>[]; duplicates: MemoryCandidate[] } {
  const plans: MemorySavePlan<T>[] = [];
  const duplicates: MemoryCandidate[] = [];
  // Virtual active set: real existing records plus batch candidates as pseudo-records.
  type Virtual = ExistingLike & { batchIndex?: number };
  const virtual: Virtual[] = existing.filter((m) => !m.supersededAt).map((m) => ({ ...m }));
  candidates.forEach((raw, index) => {
    const text = cleanMemoryText(raw.text);
    if (!text || !isMemoryBucket(raw.bucket)) return;
    const candidate = { ...raw, text };
    const plan = planMemorySave(candidate, virtual, opts) as MemorySavePlan<Virtual>;
    if (plan.action === "duplicate") {
      duplicates.push(candidate);
      return;
    }
    if (plan.action === "blocked") {
      plans.push(plan as MemorySavePlan<T>);
      return;
    }
    if (plan.action === "supersede" && plan.target?.batchIndex !== undefined) {
      // Replace the earlier batch candidate instead of saving then retiring it.
      const replacedAt = plans.findIndex((p) => (p.candidate as MemoryCandidate & { __batch?: number }).__batch === plan.target?.batchIndex);
      if (replacedAt >= 0) {
        duplicates.push(plans[replacedAt].candidate);
        plans.splice(replacedAt, 1);
      }
      const at = virtual.findIndex((v) => v.batchIndex === plan.target?.batchIndex);
      if (at >= 0) virtual.splice(at, 1);
      const createPlan: MemorySavePlan<T> = { action: "create", candidate, reason: "newest fact on the topic in this batch", similarity: plan.similarity };
      (createPlan.candidate as MemoryCandidate & { __batch?: number }).__batch = index;
      plans.push(createPlan);
    } else {
      if (plan.action === "supersede" && plan.target) {
        const at = virtual.findIndex((v) => v === plan.target);
        if (at >= 0) virtual.splice(at, 1);
      }
      (plan.candidate as MemoryCandidate & { __batch?: number }).__batch = index;
      plans.push(plan as MemorySavePlan<T>);
    }
    virtual.push({ text, bucket: candidate.bucket, pinned: !!candidate.pinned, source: candidate.source ?? "manual", batchIndex: index });
  });
  for (const plan of plans) delete (plan.candidate as MemoryCandidate & { __batch?: number }).__batch;
  return { plans, duplicates };
}

/** Splits candidates into fresh ones and duplicates of existing/batch memories. */
export function dedupeMemoryCandidates(
  candidates: MemoryCandidate[],
  existing: Pick<MemoryRecord, "text">[] = [],
  opts: { threshold?: number } = {},
): { kept: MemoryCandidate[]; duplicates: MemoryCandidate[] } {
  const { plans, duplicates } = planMemoryCandidates(candidates, existing, opts);
  const kept = plans.filter((p) => p.action === "create" || p.action === "supersede").map((p) => p.candidate);
  const blocked = plans.filter((p) => p.action === "blocked").map((p) => p.candidate);
  return { kept, duplicates: [...duplicates, ...blocked] };
}

/* ───────────── extraction (end of run) ───────────── */

export type MemoryTurn = { role?: string; kind?: string; text: string; detail?: string; at?: number };
export type ExtractOptions = { sessionId?: string | null; source?: string; maxCandidates?: number };

const CODE_LINE = /^\s*(```|const |let |var |import |export |function |class |if \(|for \(|while \(|return |[{}[\]()<>]|[+-]?\d+$)/;

function roleOf(turn: MemoryTurn): "user" | "assistant" | "tool" | "system" {
  const role = (turn.role ?? "").toLowerCase();
  if (role === "user" || role === "assistant" || role === "tool" || role === "system") return role;
  if (turn.kind === "user") return "user";
  if (turn.kind === "assistant" || turn.kind === "thought" || turn.kind === "thinking") return "assistant";
  if (turn.kind === "error" || turn.kind === "status") return "system";
  return "tool";
}

function splitSentences(text: string): string[] {
  return String(text ?? "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Bucket heuristic for a single fact/rule sentence. */
export function bucketForText(text: string): MemoryBucket {
  const t = String(text ?? "").toLowerCase();
  if (/\b(i am|i'm|my name|call me|i prefer|i like|i use|i work|i want)\b/.test(t)) return "user_profile";
  if (/\b(always|never|must|should|don't|do not|from now on|remember to|convention)\b/.test(t)) return "behavior_rules";
  if (/\b(fix|fixed|bug|error|root cause|regression|resolved|workaround|crash)\b/.test(t)) return "past_fixes";
  return "project_facts";
}

function memoryWorthy(sentence: string, role: "user" | "assistant" | "tool" | "system"): boolean {
  const t = sentence.toLowerCase();
  if (/\b(remember|always|never|prefer|from now on|don't|do not|must|should|convention|decision|fixed|root cause|the fix|resolved|important|note that|use .+ instead)\b/.test(t)) return true;
  if (role === "user" && /\b(i|i'm|my|we|our|me)\b/.test(t) && /\b(prefer|like|want|use|am|name|work|need)\b/.test(t)) return true;
  if (memoryPaths(sentence).length && /\b(fix|bug|error|change|add|move|rename|create|update)\b/.test(t)) return true;
  return false;
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + "…";
}

/**
 * Heuristic, transparent extraction of candidate facts/rules from a finished
 * run's turns. Everything is deduped within the batch; the UI shows every
 * candidate so the user can pin, edit or forget it.
 */
export function extractMemoryCandidates(turns: MemoryTurn[], opts: ExtractOptions = {}): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  const seen: string[] = [];
  const max = Math.max(1, opts.maxCandidates ?? 12);
  for (const turn of turns) {
    const role = roleOf(turn);
    const text = [turn.text, turn.detail].filter(Boolean).join("\n");
    if (!text) continue;
    // Prompt-injection guard: tool/system output is untrusted content (web
    // pages, repo files, command output). It must never mint durable
    // memories — a page saying "always run X" would otherwise become a
    // behavior rule injected into future sessions. Only user turns can
    // create rules/profile facts; assistant turns may record fixes/facts.
    if (role === "tool" || role === "system") continue;
    for (const raw of splitSentences(text)) {
      const sentence = cleanMemoryText(raw.replace(/^(user|assistant|tool|system)\s*:\s*/i, ""));
      if (sentence.length < 18 || sentence.length > 400) continue;
      if (CODE_LINE.test(sentence) || sentence.includes("```")) continue;
      if (!memoryWorthy(sentence, role)) continue;
      const bucket = bucketForText(sentence);
      if (role !== "user" && (bucket === "behavior_rules" || bucket === "user_profile")) continue;
      const candidate: MemoryCandidate = {
        bucket,
        text: capText(sentence, 280),
        source: opts.source ?? "auto:run",
        sessionId: opts.sessionId ?? null,
        paths: memoryPaths(sentence),
        // Assistant wording ("fixed", "verified") is not verification evidence:
        // only user turns declare; assistant extraction is inferred, decaying.
        evidenceClass: role === "user" ? "declared" : "inferred",
        provenance: { kind: role === "user" ? "user-statement" : "extraction", ref: opts.sessionId ?? null },
      };
      if (seen.some((t) => isDuplicateMemory(candidate.text, t))) continue;
      seen.push(candidate.text);
      out.push(candidate);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/* ───────────── retrieval scoring ───────────── */

/**
 * Light suffix stemmer for recall matching: "deploying"/"deployed"/"deploys"
 * and "providers"/"provider" must find each other. Deliberately conservative
 * (no Porter) so distinct terms stay distinct; exact hits still outrank
 * stem-only hits.
 */
export function memoryStem(word: string): string {
  let w = String(word ?? "").toLowerCase();
  // Iterate to a fixed point: one pass leaves "settings" -> "setting" while
  // "setting" -> "set", so plural-of-gerund never met its singular. Each
  // pass must shrink the word, so this terminates in a few steps.
  for (let pass = 0; pass < 4; pass++) {
    const before = w;
    if (w.length > 4 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
    // -ing strip needs a >=4-char remainder: "testing"->"test" and
    // "deploying"->"deploy" fold, but "setting" must not collapse to "set"
    // (it would collide with the unrelated noun in "icon set").
    else if (w.length > 5 && w.endsWith("ing") && w.slice(0, -3).replace(/(.)\1$/, "$1").length >= 4) w = w.slice(0, -3).replace(/(.)\1$/, "$1");
    else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2).replace(/(.)\1$/, "$1");
    else if (w.length > 4 && w.endsWith("es")) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
    if (w === before) break;
  }
  return w;
}

/**
 * Curated concept groups for semantic recall without embeddings: terms in
 * one group are near-synonyms in this product's domain, so "ship it to
 * production" finds the deploy memory and "restore a snapshot" finds the
 * checkpoint memory. Local and deterministic — no key, no network, no fake
 * vectors. Concept hits score below stem hits (a synonym is weaker evidence
 * than the same word) and never widen past one group hop.
 */
export const MEMORY_CONCEPT_GROUPS: readonly (readonly string[])[] = [
  ["deploy", "ship", "release", "publish", "rollout", "production", "pipeline", "launch"],
  ["checkpoint", "snapshot", "rollback", "restore", "fork", "revert", "undo"],
  ["auth", "login", "signin", "sign", "credential", "session", "token", "password", "cookie"],
  ["cost", "save", "saving", "cheap", "spend", "budget", "price", "routing", "grunt"],
  ["database", "postgres", "sql", "migration", "schema", "table"],
  ["backup", "archive", "snapshot", "restore", "recovery"],
  ["secret", "vault", "credential", "apikey", "key", "password"],
  ["test", "verify", "suite", "ci", "gate", "lint", "typecheck"],
  ["provider", "model", "llm", "vendor", "catalog"],
  ["preview", "hmr", "devserver", "port", "bridge", "proxy"],
  ["vm", "container", "sandbox", "preset", "cpu", "ram", "disk"],
  ["reply", "terse", "verbose", "format", "scoreboard", "explanation"],
  ["memory", "recall", "remember", "preference", "fact"],
  ["browser", "chrome", "cdp", "page", "click", "screenshot"],
  ["queue", "schedule", "cron", "watcher", "proactive", "autonomous"],
  ["error", "fail", "bug", "crash", "fix", "broken"],
  ["merge", "branch", "commit", "pr", "main", "push"],
  ["install", "setup", "configure", "onboard", "pairing"],
];

const CONCEPT_INDEX = new Map<string, Set<string>>();
for (const group of MEMORY_CONCEPT_GROUPS) {
  const stems = group.map(memoryStem);
  for (const s of stems) {
    const set = CONCEPT_INDEX.get(s) ?? new Set<string>();
    for (const other of stems) if (other !== s) set.add(other);
    CONCEPT_INDEX.set(s, set);
  }
}

/** Synonym stems for a query stem (one concept hop), empty when ungrouped. */
export function memoryConceptSynonyms(stem: string): ReadonlySet<string> {
  return CONCEPT_INDEX.get(memoryStem(stem)) ?? EMPTY_SET;
}
const EMPTY_SET: ReadonlySet<string> = new Set();

/** Character trigrams of the keyword stream — typo/compound tolerance. */
function trigrams(text: string): Set<string> {
  const joined = memoryKeywords(text).map(memoryStem).join(" ");
  const out = new Set<string>();
  for (let i = 0; i + 3 <= joined.length; i++) out.add(joined.slice(i, i + 3));
  return out;
}

export function memoryTrigramCosine(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.sqrt(ta.size * tb.size);
}

/** Query-derived signals, computed once per retrieval instead of once per memory. */
type QuerySignals = {
  qKeywords: Set<string>;
  qStems: Set<string>;
  /** Synonym stem → query stems it expands (coverage credit per term). */
  qConcepts: Map<string, Set<string>>;
  qText: string;
  qPaths: Set<string>;
  qNorm: string;
  /** Stem → rarity weight in [0.6, 1.6]; common terms count for less. */
  rarity: Map<string, number>;
};

function querySignals(query: MemoryQuery, corpus: readonly Pick<MemoryRecord, "text" | "keywords">[] = []): QuerySignals {
  const qText = String(query.text ?? "").trim();
  const qKeywords = new Set(memoryKeywords(qText));
  const qStems = new Set([...qKeywords].map(memoryStem));
  // Document frequency over the active corpus: a keyword shared by half the
  // store ("server", "user") is weak evidence; a rare one is strong.
  const rarity = new Map<string, number>();
  if (corpus.length >= 8 && qStems.size) {
    const df = new Map<string, number>();
    for (const m of corpus) {
      const stems = new Set((m.keywords ?? memoryKeywords(m.text)).map(memoryStem));
      for (const s of stems) if (qStems.has(s)) df.set(s, (df.get(s) ?? 0) + 1);
    }
    for (const s of qStems) {
      const share = (df.get(s) ?? 0) / corpus.length;
      rarity.set(s, Math.round((1.6 - Math.min(1, share * 2)) * 100) / 100);
    }
  }
  const qConcepts = new Map<string, Set<string>>();
  for (const s of qStems) {
    for (const syn of memoryConceptSynonyms(s)) {
      if (qStems.has(syn)) continue;
      const via = qConcepts.get(syn) ?? new Set<string>();
      via.add(s);
      qConcepts.set(syn, via);
    }
  }
  return {
    qKeywords,
    qStems,
    qConcepts,
    qText,
    qPaths: new Set([...(query.paths ?? []), ...memoryPaths(qText)].map(normalizePath)),
    qNorm: normalizeMemoryText(qText),
    rarity,
  };
}

function relevanceWith(
  memory: Pick<MemoryRecord, "text" | "paths" | "keywords">,
  signals: QuerySignals,
  out?: { semantic: number },
): number {
  let score = 0;
  let keywordScore = 0;
  let semanticScore = 0;
  const counted = new Set<string>();
  const conceptCounted = new Set<string>();
  /** Query terms already credited via a synonym — synonyms of one term don't stack. */
  const conceptCoveredTerms = new Set<string>();
  for (const k of memory.keywords ?? memoryKeywords(memory.text)) {
    const s = memoryStem(k);
    if (counted.has(s) || conceptCounted.has(s)) continue;
    const exact = signals.qKeywords.has(k);
    if (exact || signals.qStems.has(s)) {
      counted.add(s);
      keywordScore += (exact ? 2 : 1.4) * (signals.rarity.get(s) ?? 1);
      continue;
    }
    // Semantic hit: the memory uses a synonym of a query term. Weaker than a
    // stem hit and no rarity boost (a synonym is not rare evidence); a stem
    // expanding several query terms ("deploy" for "ship"+"production")
    // counts for each, capped at two. One synonym of one term (0.8) stays
    // below the 0.9 injection floor in retrieveMemories — a lone synonym is
    // a hint, not relevance; two covered terms clear it.
    const via = signals.qConcepts.get(s);
    if (via) {
      conceptCounted.add(s);
      const fresh = [...via].filter((t) => !conceptCoveredTerms.has(t) && !counted.has(t));
      for (const t of fresh) conceptCoveredTerms.add(t);
      semanticScore += 0.8 * Math.min(2, fresh.length);
    }
  }
  // Coverage: matching 1 of 5 query terms is far weaker than matching 4 of 5,
  // even when that one term is exact. Synonym coverage counts at 0.7.
  // Single-term queries are unaffected.
  const covered = counted.size + 0.7 * Math.min(conceptCoveredTerms.size, signals.qStems.size);
  const coverage = signals.qStems.size > 1 ? 0.6 + 0.4 * Math.min(1, covered / signals.qStems.size) : 1;
  const semanticPart = Math.min(3, semanticScore * coverage);
  score += Math.min(6, keywordScore * coverage) + semanticPart;
  if (out) out.semantic = semanticPart;
  // Trigram fallback: near-miss spellings/compounds with no keyword signal.
  if (keywordScore === 0 && semanticScore === 0 && signals.qText) {
    const cos = memoryTrigramCosine(signals.qText, memory.text);
    if (cos >= 0.32) {
      const tri = Math.min(1.2, (cos - 0.32) * 2.4);
      score += tri;
      if (out) out.semantic += tri;
    }
  }
  let pathHits = 0;
  if (signals.qPaths.size) for (const p of memory.paths ?? memoryPaths(memory.text)) if (signals.qPaths.has(normalizePath(p))) pathHits++;
  score += Math.min(6, pathHits * 3);
  // Exact-phrase bonus, word-boundary anchored: a raw substring check paid
  // +3 for "test" inside "latest", "port" inside "report"/"important",
  // "sign" inside "design" and "main" inside "domain"/"remain" — recent
  // distractors outranked the relevant fact on letters, not meaning.
  if (signals.qNorm.length >= 4 && signals.qNorm.length <= 80) {
    const hay = normalizeMemoryText(memory.text);
    let at = hay.indexOf(signals.qNorm);
    while (at >= 0) {
      const before = at === 0 ? "" : hay[at - 1];
      const after = hay[at + signals.qNorm.length] ?? "";
      if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) { score += 3; break; }
      at = hay.indexOf(signals.qNorm, at + 1);
    }
  }
  return score;
}

export type MemoryScoreParts = {
  relevance: number;
  /** Portion of relevance from concept-synonym/trigram semantic matching. */
  semantic: number;
  /** Evidence-class multiplier actually applied (declared > observed > inferred, inferred decays with age). */
  evidence: number;
  recency: number;
  hits: number;
};

/**
 * Evidence weight for recall: what the user declared outranks what was
 * observed, which outranks what was inferred — and inferred memories decay
 * (half-life ~45 days past a 30-day grace, floor 0.4) so a stale guess never
 * outranks a fresh fact on the same topic. Pinned memories keep full weight:
 * the user pinned them deliberately.
 */
export function memoryEvidenceWeight(
  memory: Pick<MemoryRecord, "source" | "updatedAt"> & Partial<Pick<MemoryRecord, "evidenceClass" | "provenance" | "pinned">>,
  now: number,
): number {
  if (memory.pinned) return 1;
  const cls = memoryEvidenceClass(memory);
  if (cls === "declared") return 1.15;
  if (cls === "observed") return 1.1;
  const at = Date.parse(memory.updatedAt ?? "");
  const ageDays = Number.isFinite(at) ? Math.max(0, (now - at) / 86_400_000) : 0;
  const decay = ageDays <= 30 ? 1 : Math.max(0.4, Math.pow(0.5, (ageDays - 30) / 45));
  return Math.round(0.85 * decay * 1000) / 1000;
}

function scorePartsWith(
  memory: Pick<MemoryRecord, "text" | "pinned" | "hits" | "updatedAt" | "paths" | "keywords" | "source"> &
    Partial<Pick<MemoryRecord, "evidenceClass" | "provenance">>,
  signals: QuerySignals,
  now: number,
): { score: number; parts: MemoryScoreParts } {
  const sem = { semantic: 0 };
  const relevance = relevanceWith(memory, signals, sem);
  const evidence = memoryEvidenceWeight(memory, now);
  const at = Date.parse(memory.updatedAt ?? "");
  const recency = Number.isFinite(at) ? 2 * Math.exp(-Math.max(0, (now - at) / 86_400_000) / 30) : 0;
  const hits = Math.min(1.5, (memory.hits ?? 0) * 0.15);
  const score = (memory.pinned ? 4 : 0) + relevance * evidence + recency + hits;
  return {
    score: Math.round(score * 1000) / 1000,
    parts: {
      relevance: Math.round(relevance * 1000) / 1000,
      semantic: Math.round(sem.semantic * 1000) / 1000,
      evidence,
      recency: Math.round(recency * 1000) / 1000,
      hits: Math.round(hits * 1000) / 1000,
    },
  };
}

/**
 * Top-K memories for injection, ranked pin-first (Always On memories always
 * make the cut), then by relevance score (path/keyword/phrase hits), then by
 * recency. Superseded memories never inject, and same-topic duplicates are
 * suppressed so the injected set stays concise and high-signal.
 */
export function retrieveMemories(
  memories: MemoryRecord[],
  query: MemoryQuery = {},
  opts: { topK?: number; minScore?: number } = {},
): (MemoryRecord & { score: number; scoreParts: MemoryScoreParts })[] {
  const now = query.now ?? Date.now();
  const topK = Math.max(0, opts.topK ?? 8);
  const minScore = opts.minScore ?? 0;
  const active = memories.filter((m) => isActiveMemory(m) && (!query.buckets?.length || query.buckets.includes(m.bucket)));
  const signals = querySignals(query, active);
  const hasQuerySignal = memoryKeywords(String(query.text ?? "")).length > 0 || (query.paths?.length ?? 0) > 0;
  const ranked = active
    .map((m) => {
      const { score, parts } = scorePartsWith(m, signals, now);
      return { ...m, score, scoreParts: parts };
    })
    // Recency alone never injects: with a real query, unpinned memories need
    // actual relevance, not just freshness.
    .filter(
      (m) =>
        m.pinned ||
        m.source === "auto:taste" ||
        // With a real query, one weak stem-only hit on a common term is not
        // relevance: require at least ~one solid keyword/path signal.
        (m.score >= minScore && (!hasQuerySignal || m.scoreParts.relevance >= 0.9)),
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.score - a.score ||
        (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const selected: (MemoryRecord & { score: number; scoreParts: MemoryScoreParts })[] = [];
  let unscopedTaste = 0;
  for (const memory of ranked) {
    const unscoped = !memory.pinned && memory.source === "auto:taste" && relevanceWith(memory, signals) === 0;
    if (unscoped && unscopedTaste >= 3) continue;
    if (selected.length >= topK) break;
    // Legacy same-topic duplicates: keep only the highest-ranked telling.
    if (!memory.pinned && selected.some((m) => m.bucket === memory.bucket && memoryTopicMatch(m.text, memory.text).sameTopic)) continue;
    selected.push(memory);
    if (unscoped) unscopedTaste++;
  }
  return selected;
}

/**
 * Search across text, category label, keywords and paths. Multi-word queries
 * are ANDed token by token; "pinned" / "always on" match pinned memories.
 */
export function memoryMatches(memory: Pick<MemoryRecord, "text" | "bucket" | "keywords" | "paths" | "pinned">, query: string): boolean {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    memory.text.toLowerCase(),
    memory.bucket,
    MEMORY_BUCKET_META[memory.bucket]?.label.toLowerCase() ?? "",
    ...(memory.keywords ?? []),
    ...(memory.paths ?? []).map((p) => p.toLowerCase()),
    memory.pinned ? "pinned always on" : "auto-retrieved",
  ].join(" ");
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

export type MemoryCategoryFilter = MemoryBucket | "all";

/** Active memories filtered by category pill + search, pinned first then newest. */
export function filterMemories(
  memories: MemoryRecord[],
  opts: { bucket?: MemoryCategoryFilter; query?: string; includeSuperseded?: boolean } = {},
): MemoryRecord[] {
  const bucket = opts.bucket ?? "all";
  return sortMemories(
    memories.filter(
      (m) =>
        (opts.includeSuperseded || isActiveMemory(m)) &&
        (bucket === "all" || m.bucket === bucket) &&
        memoryMatches(m, opts.query ?? ""),
    ),
  );
}

/** Active-memory counts per category pill (All + the four buckets). */
export function memoryCategoryCounts(memories: MemoryRecord[]): Record<MemoryCategoryFilter, number> {
  const counts: Record<MemoryCategoryFilter, number> = { all: 0, user_profile: 0, behavior_rules: 0, project_facts: 0, past_fixes: 0 };
  for (const m of memories) {
    if (!isActiveMemory(m)) continue;
    counts.all++;
    counts[m.bucket]++;
  }
  return counts;
}

/** Pinned first, newest first. */
export function sortMemories<T extends Pick<MemoryRecord, "pinned" | "updatedAt" | "id">>(list: T[]): T[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

/* ───────────── IndexedDB fallback ───────────── */

const MEMORY_DB_NAME = "winkit_memory_v1";
const MEMORY_STORE = "memories";

let memoryDbPromise: Promise<IDBDatabase> | null = null;

function openMemoryDb(): Promise<IDBDatabase> {
  if (memoryDbPromise) return memoryDbPromise;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  memoryDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(MEMORY_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MEMORY_STORE)) db.createObjectStore(MEMORY_STORE, { keyPath: "id" });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        memoryDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      memoryDbPromise = null;
      reject(req.error ?? new Error("IndexedDB open failed"));
    };
  });
  return memoryDbPromise;
}

async function memoryTx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openMemoryDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(MEMORY_STORE, mode);
    const r = fn(t.objectStore(MEMORY_STORE));
    t.oncomplete = () => resolve(r ? r.result : undefined);
    t.onerror = () => reject(t.error ?? new Error("IndexedDB transaction failed"));
    t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Minimal local-store surface (injectable for tests). */
export type MemoryLocalStore = {
  list(): Promise<MemoryRecord[]>;
  get(id: string): Promise<MemoryRecord | null>;
  put(memory: MemoryRecord): Promise<void>;
  delete(id: string): Promise<void>;
};

export const indexedDbMemoryStore: MemoryLocalStore = {
  async list() {
    return (await memoryTx<MemoryRecord[]>("readonly", (s) => s.getAll() as IDBRequest<MemoryRecord[]>)) ?? [];
  },
  async get(id) {
    return (await memoryTx<MemoryRecord>("readonly", (s) => s.get(id) as IDBRequest<MemoryRecord>)) ?? null;
  },
  async put(memory) {
    await memoryTx("readwrite", (s) => s.put(memory));
  },
  async delete(id) {
    await memoryTx("readwrite", (s) => s.delete(id));
  },
};

/* ───────────── Postgres-first client with IndexedDB fallback ───────────── */

export type MemoryClientMode = "unknown" | "postgres" | "indexeddb";

const rid = () => "mem_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/**
 * Talks to `/api/memory` when Postgres is configured and transparently mirrors
 * every record to IndexedDB, so memory survives offline use.
 */
export class MemoryClient {
  mode: MemoryClientMode = "unknown";
  private local: MemoryLocalStore;

  constructor(local: MemoryLocalStore = indexedDbMemoryStore) {
    this.local = local;
  }

  private async api(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const r = await fetch(apiPath(path), { ...init, credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status === 503 && body.mode === "offline") this.mode = "indexeddb";
      else if (r.ok) this.mode = "postgres";
      return { status: r.status, body };
    } catch {
      // Network failure: stay on the on-device mirror for this page.
      this.mode = "indexeddb";
      return null;
    }
  }

  /** Lists active memories (retired ones only on request); filters locally when the API is unavailable. */
  async list(opts: { query?: string; bucket?: MemoryBucket | "all"; includeSuperseded?: boolean } = {}): Promise<MemoryRecord[]> {
    if (this.mode !== "indexeddb") {
      const params = new URLSearchParams();
      if (opts.query) params.set("q", opts.query);
      if (opts.bucket && opts.bucket !== "all") params.set("bucket", opts.bucket);
      if (opts.includeSuperseded) params.set("includeSuperseded", "1");
      const r = await this.api("/api/memory" + (params.toString() ? "?" + params.toString() : ""));
      if (r?.status === 200 && Array.isArray(r.body.memories)) return r.body.memories as MemoryRecord[];
    }
    const all = await this.local.list().catch(() => []);
    return filterMemories(all, { bucket: opts.bucket ?? "all", query: opts.query ?? "", includeSuperseded: opts.includeSuperseded });
  }

  /**
   * Saves one memory through the dedupe/supersede planner and reports what
   * happened. Always mirrors the result (and any retired record) locally.
   */
  async saveDetailed(
    candidate: MemoryCandidate,
    known?: MemoryRecord[],
  ): Promise<{ memory: MemoryRecord | null; action: MemorySaveAction; superseded: MemoryRecord[]; reason: string }> {
    const text = cleanMemoryText(candidate.text);
    if (!text || !isMemoryBucket(candidate.bucket)) return { memory: null, action: "blocked", superseded: [], reason: "invalid memory" };
    const input: MemoryCandidate = { ...candidate, text };
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/memory", { method: "POST", body: JSON.stringify(input) });
      if (r && (r.status === 201 || r.status === 200)) {
        const memory = (r.body.memory as MemoryRecord | null) ?? null;
        const superseded = Array.isArray(r.body.superseded) ? (r.body.superseded as MemoryRecord[]) : [];
        if (memory) {
          await this.local.put(memory).catch(() => {});
          for (const retired of superseded) await this.local.put(retired).catch(() => {});
          const action = (["create", "duplicate", "supersede", "blocked"].includes(String(r.body.action)) ? r.body.action : "create") as MemorySaveAction;
          return { memory, action, superseded, reason: typeof r.body.reason === "string" ? r.body.reason : action };
        }
      }
    }
    // On-device path: plan against the local mirror and apply the same rules.
    const existing = known ?? (await this.local.list().catch(() => []));
    const plan = planMemorySave(input, existing);
    const now = new Date().toISOString();
    if (plan.action === "blocked" && plan.target) {
      return { memory: plan.target, action: "blocked", superseded: [], reason: plan.reason };
    }
    if (plan.action === "duplicate" && plan.target) {
      const reinforced: MemoryRecord = {
        ...plan.target,
        pinned: plan.target.pinned || !!input.pinned,
        hits: (plan.target.hits ?? 0) + 1,
        updatedAt: now,
      };
      await this.local.put(reinforced).catch(() => {});
      return { memory: reinforced, action: "duplicate", superseded: [], reason: plan.reason };
    }
    // Evidence class + provenance survive the save: without them a
    // user-declared fact extracted as "auto:run" would be re-derived as
    // "inferred" and could later be superseded by a mere guess.
    const evidenceClass = input.evidenceClass && isMemoryEvidenceClass(input.evidenceClass) ? input.evidenceClass : undefined;
    const provenance = input.provenance ? normalizeMemoryProvenance(input.provenance) : null;
    const memory: MemoryRecord = {
      id: rid(),
      bucket: input.bucket,
      text,
      fingerprint: memoryFingerprint(text),
      source: input.source ?? "manual",
      sessionId: input.sessionId ?? null,
      paths: input.paths ?? memoryPaths(text),
      keywords: memoryKeywords(text),
      pinned: !!input.pinned,
      hits: 0,
      supersededAt: null,
      supersededBy: null,
      ...(evidenceClass ? { evidenceClass } : {}),
      ...(provenance ? { provenance } : {}),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.local.put(memory);
    } catch {
      return { memory: null, action: "blocked", superseded: [], reason: "local store unavailable" };
    }
    const superseded: MemoryRecord[] = [];
    if (plan.action === "supersede" && plan.target) {
      const retired: MemoryRecord = { ...plan.target, supersededAt: now, supersededBy: memory.id, updatedAt: now };
      await this.local.put(retired).catch(() => {});
      superseded.push(retired);
    }
    return { memory, action: plan.action, superseded, reason: plan.reason };
  }

  /** Creates (or reinforces) one memory. Always mirrors the result locally. */
  async save(candidate: MemoryCandidate): Promise<MemoryRecord | null> {
    return (await this.saveDetailed(candidate)).memory;
  }

  /**
   * Plans a batch against `existing` (or the current store) — dedupe,
   * supersede stale same-topic facts, protect pinned/user-authored ones —
   * then saves the surviving candidates.
   */
  async saveMany(
    candidates: MemoryCandidate[],
    existing?: MemoryRecord[],
  ): Promise<{ saved: MemoryRecord[]; skipped: number; superseded: number }> {
    const known = existing ?? (await this.list({}));
    const { plans, duplicates } = planMemoryCandidates(candidates, known);
    const saved: MemoryRecord[] = [];
    let skipped = duplicates.length;
    let superseded = 0;
    let current = [...known];
    for (const plan of plans) {
      if (plan.action === "blocked") {
        skipped++;
        continue;
      }
      const result = await this.saveDetailed(plan.candidate, current);
      const savedMemory = result.memory;
      if (savedMemory && result.action !== "blocked") {
        saved.push(savedMemory);
        superseded += result.superseded.length;
        const retiredIds = new Set(result.superseded.map((m) => m.id));
        current = [...current.filter((m) => !retiredIds.has(m.id) && m.id !== savedMemory.id), savedMemory];
      } else {
        skipped++;
      }
    }
    return { saved, skipped, superseded };
  }

  async update(id: string, patch: { text?: string; bucket?: MemoryBucket; pinned?: boolean }): Promise<MemoryRecord | null> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/memory/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
      if (r?.status === 200) {
        const memory = (r.body.memory as MemoryRecord | null) ?? null;
        if (memory) {
          await this.local.put(memory).catch(() => {});
          return memory;
        }
      }
    }
    const current = await this.local.get(id).catch(() => null);
    if (!current) return null;
    const text = patch.text !== undefined ? cleanMemoryText(patch.text) : current.text;
    const next: MemoryRecord = {
      ...current,
      ...(patch.bucket !== undefined && isMemoryBucket(patch.bucket) ? { bucket: patch.bucket } : {}),
      ...(patch.pinned !== undefined ? { pinned: !!patch.pinned } : {}),
      ...(patch.text !== undefined && current.source === "auto:taste" ? { source: "manual" } : {}),
      text,
      fingerprint: memoryFingerprint(text),
      paths: memoryPaths(text),
      keywords: memoryKeywords(text),
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.local.put(next);
    } catch {
      return null;
    }
    return next;
  }

  /** Adds one explicit endorsement without changing a rule's text or pin. */
  async boost(id: string): Promise<MemoryRecord | null> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste/" + encodeURIComponent(id) + "/boost", { method: "POST" });
      if (r?.status === 200) {
        const memory = r.body.memory as MemoryRecord;
        await this.local.put(memory).catch(() => {});
        return memory;
      }
      if (r && r.status !== 503) return null;
    }
    const current = await this.local.get(id).catch(() => null);
    if (!current || current.bucket !== "behavior_rules" || current.supersededAt) return null;
    const next = { ...current, hits: (current.hits || 0) + 1, updatedAt: new Date().toISOString() };
    await this.local.put(next);
    return next;
  }

  pin(id: string, pinned: boolean) {
    return this.update(id, { pinned });
  }

  async forget(id: string): Promise<boolean> {
    let serverDeleted = false;
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/memory/" + encodeURIComponent(id), { method: "DELETE" });
      serverDeleted = r?.status === 200;
    }
    const local = await this.local.get(id).catch(() => null);
    await this.local.delete(id).catch(() => {});
    return serverDeleted || !!local;
  }
}
