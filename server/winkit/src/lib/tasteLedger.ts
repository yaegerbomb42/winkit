import { apiPath } from "./apiBase";
/**
 * Implicit Taste Ledger — the app-layer counterpart of the 24/7 daemon's
 * TASTE.md (public/winkit.mjs). The daemon distills taste for autonomous
 * cycles; this module does it for interactive runs: behavioral signals the
 * user never typed (reverted checkpoints, canceled runs, shortened output,
 * repeated retries, accepted diffs, HITL takeovers) are recorded, distilled
 * into concise weighted preference rules, and injected into later sessions
 * alongside the memory layer.
 *
 * Rules are evidence-backed or they do not exist: a distilled rule needs
 * >= 2 signals (or an explicit user pin / manual rule). Weight decays with
 * a 30-day half-life so stale taste fades instead of calcifying. Pinned
 * rules are protected from superseding, exactly like pinned memories.
 *
 * Isomorphic on purpose: pure distillation/ranking runs in Node tests, the
 * browser panel, and the /api/taste route handlers. Storage mirrors the
 * memory layer — Postgres via /api/taste when configured, IndexedDB mirror
 * otherwise — with owner + workspace scoping.
 */

import { cleanMemoryText, isActiveMemory, isDuplicateMemory, memoryFingerprint, memoryKeywords, memorySimilarity, type MemoryCandidate, type MemoryRecord } from "./memory";
import type { GraveyardEntry, WatchdogAlert } from "./focusWatchdog";
import type { LatentPrePass } from "./gradient";

export type { LatentPrePass };

/* ───────────── signals ───────────── */

export const TASTE_SIGNAL_KINDS = [
  "checkpoint-reverted",
  "run-canceled",
  "output-shortened",
  "output-edited",
  "repeated-retry",
  "diff-accepted",
  "hitl-takeover",
  "manual",
] as const;
export type TasteSignalKind = (typeof TASTE_SIGNAL_KINDS)[number];

export function isTasteSignalKind(value: unknown): value is TasteSignalKind {
  return typeof value === "string" && (TASTE_SIGNAL_KINDS as readonly string[]).includes(value);
}

/** One observed piece of implicit feedback. `detail` is a short topic hint, never raw user text dumps. */
export type TasteSignal = {
  id: string;
  kind: TasteSignalKind;
  /** Short topic the signal is about (prompt gist, file area, feature name). */
  topic: string;
  detail?: string;
  /** Signal strength; defaults per kind when omitted. */
  strength?: number;
  sessionId?: string | null;
  workspaceId?: string;
  at: string;
};

/** Default evidentiary weight per signal kind (reverts/cancels speak loudest). */
export const TASTE_SIGNAL_STRENGTH: Record<TasteSignalKind, number> = {
  "checkpoint-reverted": 1.2,
  "run-canceled": 1,
  "output-shortened": 0.8,
  "output-edited": 0.8,
  "repeated-retry": 0.7,
  "diff-accepted": 0.6,
  "hitl-takeover": 1,
  manual: 1.5,
};

/** Kinds that say "less of this / not like this" vs "more of this / this works". */
const NEGATIVE_KINDS = new Set<TasteSignalKind>(["checkpoint-reverted", "run-canceled", "output-shortened", "hitl-takeover"]);
export const tasteSignalPolarity = (kind: TasteSignalKind): "negative" | "positive" | "neutral" =>
  NEGATIVE_KINDS.has(kind) ? "negative" : kind === "manual" ? "neutral" : "positive";

/* ───────────── rules ───────────── */

export type TasteRule = {
  id: string;
  text: string;
  /** Normalized topic key the rule distilled from. */
  topic: string;
  /** Signal kind that produced it ("manual" for user-authored). */
  kind: TasteSignalKind;
  /** Evidence count behind the rule. */
  evidence: number;
  /** Decayed evidence weight at last distillation (before boost/pin). */
  weight: number;
  /** User boost multiplier (1 = neutral). */
  boost: number;
  pinned: boolean;
  source: "distilled" | "manual";
  supersededAt?: string | null;
  supersededBy?: string | null;
  workspaceId?: string;
  createdAt: string;
  updatedAt: string;
  lastSignalAt?: string | null;
};

export const TASTE_HALF_LIFE_DAYS = 30;
export const TASTE_MIN_EVIDENCE = 2;
export const MAX_TASTE_RULE_TEXT = 400;

/** Topic key: top keywords of the topic hint, order-stable. */
export function tasteTopicKey(topic: string): string {
  const words = memoryKeywords(topic).slice(0, 4);
  return words.length ? words.join(" ") : "general";
}

const RULE_TEMPLATES: Record<TasteSignalKind, (topic: string) => string> = {
  "checkpoint-reverted": (t) => `User reverts changes touching ${t} — prefer smaller, reversible steps there and confirm before broad edits.`,
  "run-canceled": (t) => `User cancels runs that drift into ${t} — keep scope tight and surface progress early.`,
  "output-shortened": (t) => `User shortens verbose output about ${t} — default to concise answers there.`,
  "output-edited": (t) => `User edits agent output on ${t} — match their phrasing and structure.`,
  "repeated-retry": (t) => `User retries ${t} repeatedly — it matters to them; prioritize getting it right over breadth.`,
  "diff-accepted": (t) => `User accepts diffs on ${t} as-is — the current approach and style work there.`,
  "hitl-takeover": (t) => `User takes manual control during ${t} — pause and hand over cleanly at that point.`,
  manual: (t) => t,
};

export function tasteRuleText(kind: TasteSignalKind, topic: string): string {
  const clean = cleanMemoryText(topic).slice(0, 120) || "this area";
  return cleanMemoryText(RULE_TEMPLATES[kind](clean)).slice(0, MAX_TASTE_RULE_TEXT);
}

/** Recency-decayed weight of one signal at `now`. */
export function decayedSignalWeight(signal: Pick<TasteSignal, "kind" | "strength" | "at">, now = Date.now()): number {
  const base = Number.isFinite(signal.strength) && (signal.strength as number) > 0 ? (signal.strength as number) : TASTE_SIGNAL_STRENGTH[signal.kind] ?? 1;
  const at = Date.parse(signal.at ?? "");
  if (!Number.isFinite(at)) return base;
  const ageDays = Math.max(0, (now - at) / 86_400_000);
  return base * Math.pow(0.5, ageDays / TASTE_HALF_LIFE_DAYS);
}

/** Effective rule weight: decayed evidence × boost, pinned rules never fade below the floor. */
export function tasteRuleWeight(rule: Pick<TasteRule, "weight" | "boost" | "pinned" | "lastSignalAt" | "updatedAt">, now = Date.now()): number {
  const at = Date.parse(rule.lastSignalAt ?? rule.updatedAt ?? "");
  const ageDays = Number.isFinite(at) ? Math.max(0, (now - at) / 86_400_000) : 0;
  const decayed = (rule.weight || 0) * Math.pow(0.5, ageDays / TASTE_HALF_LIFE_DAYS);
  const boosted = decayed * Math.min(4, Math.max(0.25, rule.boost || 1));
  return Math.round((rule.pinned ? Math.max(boosted, 2) : boosted) * 1000) / 1000;
}

export const isActiveTasteRule = (rule: Pick<TasteRule, "supersededAt">): boolean => !rule.supersededAt;

/** A rule may steer sessions only with real evidence, a pin, or manual authorship. */
export function isSteeringTasteRule(rule: TasteRule): boolean {
  return isActiveTasteRule(rule) && (rule.pinned || rule.source === "manual" || rule.evidence >= TASTE_MIN_EVIDENCE);
}

export type TasteDistillation = {
  /** Rules to insert or update (ids preserved for updates). */
  upserts: TasteRule[];
  /** Existing rule ids retired by a stronger opposite-polarity rule on the same topic. */
  superseded: { id: string; byText: string }[];
  /** Signal buckets that did not reach the evidence bar. */
  pending: { kind: TasteSignalKind; topic: string; evidence: number }[];
};

const rid = (prefix: string) => prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/**
 * Distills signals into rules against the existing set. Pure and
 * deterministic given `now`: same-topic/same-kind signals merge into one
 * rule (evidence + decayed weight accumulate), near-duplicate rule texts
 * merge instead of stacking, and a stronger opposite-polarity rule on the
 * same topic supersedes the weaker one — unless it is pinned or manual.
 */
export function distillTasteRules(
  signals: readonly TasteSignal[],
  existing: readonly TasteRule[] = [],
  opts: { now?: number; workspaceId?: string } = {},
): TasteDistillation {
  const now = opts.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const buckets = new Map<string, { kind: TasteSignalKind; topic: string; topicKey: string; signals: TasteSignal[] }>();
  // Distinct evidence events only: re-delivered duplicates (same id, or same
  // kind/topic/session/timestamp fingerprint) cannot manufacture evidence.
  const seenEvents = new Set<string>();
  for (const signal of signals) {
    if (!isTasteSignalKind(signal.kind)) continue;
    // Distinct ids are distinct events (same-day repeats count); the
    // fingerprint only dedupes id-less re-deliveries.
    const eventKey = signal.id
      ? "id:" + signal.id
      : [signal.kind, tasteTopicKey(signal.topic || signal.detail || ""), signal.sessionId ?? "", signal.at ?? ""].join("|");
    if (seenEvents.has(eventKey)) continue;
    seenEvents.add(eventKey);
    const topicKey = tasteTopicKey(signal.topic || signal.detail || "");
    const key = signal.kind + "|" + topicKey;
    const bucket = buckets.get(key) ?? { kind: signal.kind, topic: cleanMemoryText(signal.topic || signal.detail || "this area"), topicKey, signals: [] };
    bucket.signals.push(signal);
    buckets.set(key, bucket);
  }

  const active = existing.filter(isActiveTasteRule);
  const upserts: TasteRule[] = [];
  const pending: TasteDistillation["pending"] = [];

  for (const bucket of buckets.values()) {
    const evidence = bucket.signals.length;
    const weight = Math.round(bucket.signals.reduce((n, s) => n + decayedSignalWeight(s, now), 0) * 1000) / 1000;
    const text = tasteRuleText(bucket.kind, bucket.topic);
    const lastSignalAt = bucket.signals.map((s) => s.at).sort().at(-1) ?? nowIso;
    // Merge target: same kind+topic, or a near-duplicate distilled text.
    const target =
      active.find((r) => r.kind === bucket.kind && r.topic === bucket.topicKey) ??
      upserts.find((r) => r.kind === bucket.kind && r.topic === bucket.topicKey) ??
      active.find((r) => r.source === "distilled" && memorySimilarity(r.text, text) >= 0.8);
    if (evidence < TASTE_MIN_EVIDENCE && !target) {
      pending.push({ kind: bucket.kind, topic: bucket.topic, evidence });
      continue;
    }
    if (target) {
      const merged: TasteRule = {
        ...target,
        evidence: Math.max(target.evidence, evidence),
        weight: Math.max(target.weight, weight),
        lastSignalAt,
        updatedAt: nowIso,
      };
      const at = upserts.findIndex((r) => r.id === target.id);
      if (at >= 0) upserts[at] = merged;
      else upserts.push(merged);
    } else {
      upserts.push({
        id: rid("taste_"),
        text,
        topic: bucket.topicKey,
        kind: bucket.kind,
        evidence,
        weight,
        boost: 1,
        pinned: false,
        source: "distilled",
        supersededAt: null,
        supersededBy: null,
        workspaceId: opts.workspaceId,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastSignalAt,
      });
    }
  }

  // Opposite polarity on the same topic: the stronger (decayed) rule wins.
  const superseded: TasteDistillation["superseded"] = [];
  const all = [...active.filter((r) => !upserts.some((u) => u.id === r.id)), ...upserts];
  for (const rule of all) {
    if (rule.pinned || rule.source === "manual") continue;
    const polarity = tasteSignalPolarity(rule.kind);
    if (polarity === "neutral") continue;
    const rival = all.find(
      (r) =>
        r.id !== rule.id &&
        r.topic === rule.topic &&
        tasteSignalPolarity(r.kind) !== "neutral" &&
        tasteSignalPolarity(r.kind) !== polarity &&
        tasteRuleWeight(r, now) > tasteRuleWeight(rule, now) * 1.25,
    );
    if (rival) superseded.push({ id: rule.id, byText: rival.text });
  }
  return { upserts: upserts.filter((r) => !superseded.some((s) => s.id === r.id)), superseded, pending };
}

/**
 * Top steering rules for a prompt: pinned first, then relevance to the
 * prompt blended with decayed weight. Empty when nothing has evidence —
 * sessions then behave exactly as they did before the ledger existed.
 */
export function topTasteRules(
  rules: readonly TasteRule[],
  prompt = "",
  opts: { k?: number; now?: number } = {},
): (TasteRule & { score: number })[] {
  const now = opts.now ?? Date.now();
  const k = Math.max(0, opts.k ?? 5);
  const promptKeywords = new Set(memoryKeywords(prompt));
  return rules
    .filter(isSteeringTasteRule)
    .map((rule) => {
      const hits = memoryKeywords(rule.text + " " + rule.topic).filter((w) => promptKeywords.has(w)).length;
      const score = Math.round((tasteRuleWeight(rule, now) + Math.min(3, hits)) * 1000) / 1000;
      return { ...rule, score };
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, k);
}

/* ───────────── literal vs latent intent pre-pass ───────────── */

export type LiteralLatentPrePass = LatentPrePass & { appliedRuleIds: string[] };

const LATENT_BY_VERB: [RegExp, string][] = [
  [/\bfix|debug|broken|error|crash\b/i, "the thing works reliably again, root cause addressed — not just the symptom patched"],
  [/\bbuild|create|make|add|implement\b/i, "a usable end-to-end result they can run and react to, not a scaffold"],
  [/\brefactor|clean|tidy|simplif/i, "the same behavior with less complexity to maintain"],
  [/\bexplain|why|how does|what is\b/i, "a clear mental model they can act on, not an exhaustive dump"],
  [/\bdesign|ui|look|style|polish\b/i, "it feels like a higher tier of product, calm and intentional"],
  [/\btest|verify|check\b/i, "confidence it actually works, proven by running it"],
  [/\bship|deploy|release|publish\b/i, "it is live for a real user without drama"],
];

/**
 * Structured Literal vs Latent Intent pre-pass: combines the typed prompt
 * with the top active taste rules so the session starts aligned with what
 * the user actually cares about. Deterministic by default; an optional
 * `refine` seam may call a configured fast model (never a paid Anthropic
 * model — routing is the caller's responsibility) and any failure or
 * malformed output falls back to the deterministic pass.
 */
export function literalLatentPrePass(
  prompt: string,
  rules: readonly TasteRule[] = [],
  opts: { now?: number; k?: number } = {},
): LiteralLatentPrePass {
  const literal = cleanMemoryText(String(prompt ?? "").split(/\n+/)[0] ?? "").slice(0, 280) || "(empty prompt)";
  const applied = topTasteRules(rules, prompt, { k: opts.k ?? 3, now: opts.now });
  const verbLatent = LATENT_BY_VERB.find(([re]) => re.test(prompt))?.[1];
  const latentParts = [verbLatent ?? "the real-world outcome behind the request, achieved with minimal back-and-forth"];
  if (applied.length) latentParts.push(`shaped by learned taste: ${applied.map((r) => r.text).join(" ")}`);
  const successFeel = applied.some((r) => r.kind === "output-shortened")
    ? "“yes, that's exactly what I meant” — and it is concise, no trimming needed"
    : "“yes, that's exactly what I meant” — usable as-is, no rework or revert needed";
  return { literal, latent: latentParts.join("; ").slice(0, 600), successFeel, appliedRuleIds: applied.map((r) => r.id) };
}

export type LatentRefiner = (draft: LiteralLatentPrePass, prompt: string) => Promise<Partial<LatentPrePass> | null>;

export async function refineLiteralLatent(
  prompt: string,
  rules: readonly TasteRule[] = [],
  refine?: LatentRefiner | null,
  opts: { now?: number; k?: number } = {},
): Promise<LiteralLatentPrePass> {
  const draft = literalLatentPrePass(prompt, rules, opts);
  if (!refine) return draft;
  try {
    const refined = await refine(draft, prompt);
    if (!refined) return draft;
    const pick = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? cleanMemoryText(v).slice(0, 600) : fallback);
    return {
      literal: draft.literal,
      latent: pick(refined.latent, draft.latent),
      successFeel: pick(refined.successFeel, draft.successFeel),
      appliedRuleIds: draft.appliedRuleIds,
    };
  } catch {
    return draft;
  }
}

/** Prompt block for the pre-pass + taste rules (empty string when nothing applies). */
export function renderTastePrePass(prePass: LiteralLatentPrePass | null, rules: readonly TasteRule[] = []): string {
  if (!prePass && !rules.length) return "";
  const lines: string[] = [];
  if (prePass) {
    lines.push(`Literal ask: ${prePass.literal}`, `Latent goal: ${prePass.latent}`, `Success feel: ${prePass.successFeel}`);
  }
  const steering = rules.filter(isSteeringTasteRule);
  if (steering.length) {
    lines.push("Learned taste (from implicit feedback; outranks stale assumptions, never hard constraints):");
    for (const rule of steering) lines.push(`- ${rule.text}`);
  }
  return lines.join("\n");
}

/* ───────────── storage: /api/taste first, IndexedDB mirror ───────────── */

export type CompassSnapshot = {
  rules: TasteRule[];
  signals: TasteSignal[];
  graveyard: GraveyardEntry[];
  alerts: WatchdogAlert[];
  mode: "postgres" | "indexeddb" | "unknown";
};

const TASTE_DB_NAME = "winkit_taste_v1";
const TASTE_STORES = ["rules", "signals", "graveyard", "alerts"] as const;
type TasteStoreName = (typeof TASTE_STORES)[number];

let tasteDbPromise: Promise<IDBDatabase> | null = null;
function openTasteDb(): Promise<IDBDatabase> {
  if (tasteDbPromise) return tasteDbPromise;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  tasteDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(TASTE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of TASTE_STORES) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: "id" });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        tasteDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      tasteDbPromise = null;
      reject(req.error ?? new Error("IndexedDB open failed"));
    };
  });
  return tasteDbPromise;
}

async function tasteTx<T>(store: TasteStoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openTasteDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r ? r.result : undefined);
    t.onerror = () => reject(t.error ?? new Error("IndexedDB transaction failed"));
    t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Minimal local-store surface (injectable for tests). */
export type TasteLocalStore = {
  list<T extends { id: string }>(store: TasteStoreName): Promise<T[]>;
  put<T extends { id: string }>(store: TasteStoreName, record: T): Promise<void>;
  delete(store: TasteStoreName, id: string): Promise<void>;
};

export const indexedDbTasteStore: TasteLocalStore = {
  async list(store) {
    return (await tasteTx(store, "readonly", (s) => s.getAll())) ?? [];
  },
  async put(store, record) {
    await tasteTx(store, "readwrite", (s) => s.put(record));
  },
  async delete(store, id) {
    await tasteTx(store, "readwrite", (s) => s.delete(id));
  },
};

export const TASTE_CHANGED_EVENT = "winkit-taste-changed";
const announceTaste = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TASTE_CHANGED_EVENT));
};

/**
 * Compass client: talks to /api/taste when Postgres is configured and
 * mirrors everything to IndexedDB, so taste/watchdog state survives offline
 * use. Every method degrades to the local mirror and never throws into a run.
 */
export class TasteClient {
  mode: CompassSnapshot["mode"] = "unknown";
  private local: TasteLocalStore;
  private workspaceId: string;

  constructor(local: TasteLocalStore = indexedDbTasteStore, workspaceId = "default") {
    this.local = local;
    this.workspaceId = workspaceId || "default";
  }

  private async api(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const r = await fetch(apiPath(path), { ...init, credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status === 503 && body.mode === "offline") this.mode = "indexeddb";
      else if (r.ok) this.mode = "postgres";
      return { status: r.status, body };
    } catch {
      this.mode = "indexeddb";
      return null;
    }
  }

  async snapshot(): Promise<CompassSnapshot> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste?workspace=" + encodeURIComponent(this.workspaceId));
      if (r?.status === 200) {
        const snap: CompassSnapshot = {
          rules: (r.body.rules as TasteRule[]) ?? [],
          signals: (r.body.signals as TasteSignal[]) ?? [],
          graveyard: (r.body.graveyard as GraveyardEntry[]) ?? [],
          alerts: (r.body.alerts as WatchdogAlert[]) ?? [],
          mode: "postgres",
        };
        for (const rule of snap.rules) await this.local.put("rules", rule).catch(() => {});
        for (const entry of snap.graveyard) await this.local.put("graveyard", { ...entry, id: entry.id ?? rid("grave_") }).catch(() => {});
        return snap;
      }
    }
    const [allRules, allSignals, allGraveyard, allAlerts] = await Promise.all([
      this.local.list<TasteRule>("rules").catch(() => []),
      this.local.list<TasteSignal>("signals").catch(() => []),
      this.local.list<GraveyardEntry & { id: string }>("graveyard").catch(() => []),
      this.local.list<WatchdogAlert>("alerts").catch(() => []),
    ]);
    // Workspace-scoped: legacy unscoped records belong to "default" only.
    const scoped = <T extends { workspaceId?: string }>(rows: T[]): T[] =>
      rows.filter((r) => (r.workspaceId ?? "default") === this.workspaceId);
    return {
      rules: scoped(allRules), signals: scoped(allSignals),
      graveyard: scoped(allGraveyard), alerts: scoped(allAlerts as Array<WatchdogAlert & { workspaceId?: string }>),
      mode: this.mode === "unknown" ? "indexeddb" : this.mode,
    };
  }

  async listRules(): Promise<TasteRule[]> {
    return (await this.snapshot()).rules.filter(isActiveTasteRule);
  }

  /** Records one implicit signal and re-distills rules from the full local signal set. */
  async recordSignal(input: Omit<TasteSignal, "id" | "at"> & { at?: string }): Promise<TasteSignal> {
    const signal: TasteSignal = {
      ...input,
      id: rid("sig_"),
      topic: cleanMemoryText(input.topic || input.detail || "this area").slice(0, 200),
      workspaceId: input.workspaceId ?? this.workspaceId,
      at: input.at ?? new Date().toISOString(),
    };
    await this.local.put("signals", signal).catch(() => {});
    void this.pruneLocal();
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste", { method: "POST", body: JSON.stringify({ signal }) });
      if (r?.status === 201 || r?.status === 200) {
        for (const rule of (r.body.rules as TasteRule[]) ?? []) await this.local.put("rules", rule).catch(() => {});
        announceTaste();
        return signal;
      }
    }
    await this.distillLocal();
    announceTaste();
    return signal;
  }

  /** Bounds local mirror growth: newest signals/alerts/graveyard only. */
  private async pruneLocal(): Promise<void> {
    const caps: [TasteStoreName, number][] = [["signals", 500], ["alerts", 100], ["graveyard", 100]];
    for (const [store, cap] of caps) {
      const rows = await this.local.list<{ id: string; at?: string }>(store).catch(() => []);
      if (rows.length <= cap) continue;
      const sorted = [...rows].sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
      for (const row of sorted.slice(0, rows.length - cap)) await this.local.delete(store, row.id).catch(() => {});
    }
  }

  private async distillLocal(): Promise<void> {
    const [signals, rules] = await Promise.all([
      this.local.list<TasteSignal>("signals").catch(() => []),
      this.local.list<TasteRule>("rules").catch(() => []),
    ]);
    const { upserts, superseded } = distillTasteRules(signals, rules, { workspaceId: this.workspaceId });
    for (const rule of upserts) await this.local.put("rules", rule).catch(() => {});
    for (const s of superseded) {
      const old = rules.find((r) => r.id === s.id);
      if (old) await this.local.put("rules", { ...old, supersededAt: new Date().toISOString(), supersededBy: memoryFingerprint(s.byText) }).catch(() => {});
    }
  }

  async addRule(text: string, opts: { pinned?: boolean } = {}): Promise<TasteRule | null> {
    const clean = cleanMemoryText(text).slice(0, MAX_TASTE_RULE_TEXT);
    if (!clean) return null;
    const now = new Date().toISOString();
    const rule: TasteRule = {
      id: rid("taste_"),
      text: clean,
      topic: tasteTopicKey(clean),
      kind: "manual",
      evidence: TASTE_MIN_EVIDENCE,
      weight: TASTE_SIGNAL_STRENGTH.manual,
      boost: 1,
      pinned: !!opts.pinned,
      source: "manual",
      supersededAt: null,
      supersededBy: null,
      workspaceId: this.workspaceId,
      createdAt: now,
      updatedAt: now,
      lastSignalAt: now,
    };
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste", { method: "POST", body: JSON.stringify({ rule }) });
      if (r?.status === 201 && r.body.rule) {
        const saved = r.body.rule as TasteRule;
        await this.local.put("rules", saved).catch(() => {});
        announceTaste();
        return saved;
      }
    }
    await this.local.put("rules", rule).catch(() => {});
    announceTaste();
    return rule;
  }

  async updateRule(id: string, patch: { text?: string; pinned?: boolean; boost?: number }): Promise<TasteRule | null> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
      if (r?.status === 200 && r.body.rule) {
        const saved = r.body.rule as TasteRule;
        await this.local.put("rules", saved).catch(() => {});
        announceTaste();
        return saved;
      }
    }
    const rules = await this.local.list<TasteRule>("rules").catch(() => []);
    const current = rules.find((r) => r.id === id);
    if (!current) return null;
    const next: TasteRule = {
      ...current,
      ...(patch.text !== undefined ? { text: cleanMemoryText(patch.text).slice(0, MAX_TASTE_RULE_TEXT) } : {}),
      ...(patch.pinned !== undefined ? { pinned: !!patch.pinned } : {}),
      ...(patch.boost !== undefined ? { boost: Math.min(4, Math.max(0.25, patch.boost)) } : {}),
      updatedAt: new Date().toISOString(),
    };
    if (!next.text) return null;
    await this.local.put("rules", next).catch(() => {});
    announceTaste();
    return next;
  }

  async deleteRule(id: string): Promise<boolean> {
    let serverDeleted = false;
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/taste/" + encodeURIComponent(id), { method: "DELETE" });
      serverDeleted = r?.status === 200;
    }
    const existed = (await this.local.list<TasteRule>("rules").catch(() => [])).some((r) => r.id === id);
    await this.local.delete("rules", id).catch(() => {});
    announceTaste();
    return serverDeleted || existed;
  }

  async recordGraveyard(entry: GraveyardEntry): Promise<void> {
    const normalized = { ...entry, id: entry.id ?? rid("grave_") };
    await this.local.put("graveyard", normalized).catch(() => {});
    void this.pruneLocal();
    if (this.mode !== "indexeddb") await this.api("/api/taste", { method: "POST", body: JSON.stringify({ graveyard: normalized }) });
    announceTaste();
  }

  async recordAlert(alert: WatchdogAlert): Promise<void> {
    await this.local.put("alerts", alert).catch(() => {});
    void this.pruneLocal();
    if (this.mode !== "indexeddb") await this.api("/api/taste", { method: "POST", body: JSON.stringify({ alert }) });
    announceTaste();
  }
}

const sharedTasteClients = new Map<string, TasteClient>();
export function tasteClient(workspaceId = "default"): TasteClient {
  const key = workspaceId || "default";
  let client = sharedTasteClients.get(key);
  if (!client) {
    client = new TasteClient(indexedDbTasteStore, key);
    sharedTasteClients.set(key, client);
  }
  return client;
}

/**
 * Fire-and-forget signal capture for run/UI seams. Never throws, never
 * blocks the caller — taste learning must not break the work it observes.
 */
export function recordTasteSignal(input: Omit<TasteSignal, "id" | "at"> & { at?: string }): void {
  try {
    void tasteClient(input.workspaceId).recordSignal(input).catch(() => {});
  } catch {}
}


/* ───────────── legacy adapters (pre-Compass thin ledger) ─────────────
 * Origin main shipped a thin taste layer that stored inferred rules as
 * `behavior_rules` memories (source "auto:taste") with short signal kinds.
 * Other lanes import the symbols below, so they are preserved as adapters
 * over this fuller core: legacy kinds map onto core TasteSignalKinds, and
 * legacy rule text is generated by the same tasteRuleText templates.
 * New writes go through recordTasteSignal/TasteClient (taste_rules store);
 * rankTasteRules/intentPrepass remain read-compat for behavior_rules
 * memories already stored by the thin layer. Do not add new callers. */

export type LegacyTasteSignalKind = "reverted" | "canceled" | "shortened" | "retry" | "accepted";
export type LegacyTasteSignal = { kind: LegacyTasteSignalKind; subject: string; sessionId?: string | null };

export const LEGACY_TASTE_KIND_MAP: Record<LegacyTasteSignalKind, TasteSignalKind> = {
  reverted: "checkpoint-reverted",
  canceled: "run-canceled",
  shortened: "output-shortened",
  retry: "repeated-retry",
  accepted: "diff-accepted",
};

/** Converts a legacy signal to the core shape (id/at assigned by the store). */
export function legacyTasteSignalToCore(signal: LegacyTasteSignal): Omit<TasteSignal, "id" | "at"> | null {
  const kind = Object.hasOwn(LEGACY_TASTE_KIND_MAP, signal.kind) ? LEGACY_TASTE_KIND_MAP[signal.kind] : undefined;
  const topic = String(signal.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
  if (!kind || !topic) return null;
  return { kind, topic, sessionId: signal.sessionId ?? null };
}

/**
 * Legacy adapter: distills legacy signals to behavior_rules memory
 * candidates (deduped), as the thin layer did. Text now comes from the
 * core templates, so a legacy candidate and a core rule for the same
 * signal read identically. Evidence gating (>=2 signals) is a core-store
 * concern; this pure adapter only shapes candidates for legacy callers
 * (agent.recordTasteSignal's injectable-store seam).
 */
export function distillTaste(signals: LegacyTasteSignal[]): MemoryCandidate[] {
  const result: MemoryCandidate[] = [];
  for (const signal of signals) {
    const core = legacyTasteSignalToCore(signal);
    if (!core) continue;
    const text = tasteRuleText(core.kind, core.topic);
    if (!result.some((r) => isDuplicateMemory(r.text, text))) {
      result.push({ bucket: "behavior_rules", source: "auto:taste", sessionId: core.sessionId ?? null, text });
    }
  }
  return result;
}

/**
 * Legacy read adapter: ranks pre-Compass behavior_rules memories.
 * Hits reflect repeated evidence; pinning takes precedence. Core rules
 * are ranked by topTasteRules instead.
 */
export function rankTasteRules(memories: MemoryRecord[], limit = 8): MemoryRecord[] {
  return memories
    .filter((m) => m.bucket === "behavior_rules" && isActiveMemory(m))
    .slice()
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.hits || 0) - (a.hits || 0) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(0, Math.floor(limit)));
}

/** Legacy pre-pass shape over behavior_rules memories; core: literalLatentPrePass. */
export function intentPrepass(prompt: string, memories: MemoryRecord[], limit = 8) {
  return {
    literalIntent: prompt.trim(),
    latentIntent: rankTasteRules(memories, limit).map((m) => ({ text: m.text, pinned: m.pinned, evidence: m.hits + 1 })),
  };
}

/** Classify locally without persisting prompt text, which may contain private data. */
export function tasteTopic(prompt: string): string {
  const text = prompt.toLowerCase();
  if (/\b(code|bug|fix|test|file|repo|commit|build|implement)\b/.test(text)) return "software changes";
  if (/\b(write|draft|document|report|summari[sz]e)\b/.test(text)) return "written content";
  if (/\b(design|visual|layout|interface|ui)\b/.test(text)) return "interface design";
  return "workspace tasks";
}

/** Extract only observable signals; absence of a signal is not acceptance. */
export function signalsFromActivity(
  entries: Array<{ kind: string; tag?: string; text: string }>,
  sessionId?: string | null,
): LegacyTasteSignal[] {
  const signals: LegacyTasteSignal[] = [];
  let lastPrompt = "";
  const prompts = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "user") {
      const prompt = entry.text.replace(/\s+/g, " ").trim();
      const key = prompt.toLowerCase();
      if (key.length >= 12 && prompts.has(key)) signals.push({ kind: "retry", subject: tasteTopic(prompt), sessionId });
      if (key) prompts.add(key);
      lastPrompt = prompt;
    } else if (lastPrompt && entry.kind === "rollback") {
      signals.push({ kind: "reverted", subject: tasteTopic(lastPrompt), sessionId });
    } else if (lastPrompt && entry.kind === "status" && entry.tag === "stopped") {
      signals.push({ kind: "canceled", subject: tasteTopic(lastPrompt), sessionId });
    }
  }
  return signals;
}

/** A copied edit is evidence only when it is materially shorter than the original. */
export function signalForEditedOutput(original: string, edited: string): LegacyTasteSignal | null {
  const before = original.trim(), after = edited.trim();
  if (before.length < 40 || !after || after.length > before.length * 0.7 || after === before) return null;
  return { kind: "shortened", subject: "assistant responses" };
}
