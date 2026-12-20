/**
 * Ignition: Winkit's first-run funnel — zero to first successful run.
 *
 * Pure, dependency-light logic shared by the onboarding UI and tests:
 *  - a funnel state machine (provider → compute → first win) that persists,
 *    respects skip/dismiss forever, and never nags a returning user;
 *  - paste-anything key parsing (.env blobs, multiple keys, garbage);
 *  - free-tier-first provider paths (no paid-key assumption anywhere);
 *  - one-click starter objectives pre-wired with scoreboard presets so the
 *    24/7 gradient loop has measurable fitness from minute one;
 *  - calm empty-state copy with exactly one next action per surface.
 *
 * Secrets: parsed keys live in memory only until handed to the existing
 * host-vault save path. Nothing here logs, persists, or renders a raw key.
 */

import { normalizeScoreboard, type Scoreboard } from "./gradient";
import {
  preParseProviderInput,
  providerDefaults,
  type BuiltInProviderId,
} from "./providers/detect";

/* ───────────────────────── funnel state machine ───────────────────────── */

export type FunnelStep = "provider" | "compute" | "starter";
export type FunnelStatus = "active" | "dismissed" | "completed";

export type FunnelState = {
  version: 1;
  status: FunnelStatus;
  /** Steps the user has finished (or that reality finished for them). */
  done: FunnelStep[];
  startedAt: number;
  updatedAt: number;
};

export const FUNNEL_STEPS: { id: FunnelStep; label: string; hint: string; eta: string }[] = [
  { id: "provider", label: "Connect a model", hint: "Paste any API key — free tiers work", eta: "~30 seconds" },
  { id: "compute", label: "Start your VM", hint: "A private Linux desktop the agent works in", eta: "usually under a minute" },
  { id: "starter", label: "Get a first win", hint: "One click builds something real", eta: "a few minutes" },
];

export const FUNNEL_KEY = "winkit.ignition.v1";

export const freshFunnel = (now = Date.now()): FunnelState => ({
  version: 1,
  status: "active",
  done: [],
  startedAt: now,
  updatedAt: now,
});

/** Tolerant parse of persisted funnel state; anything unrecognized is a fresh funnel. */
export function parseFunnel(raw: string | null | undefined, now = Date.now()): FunnelState {
  if (!raw) return freshFunnel(now);
  try {
    const v = JSON.parse(raw) as Partial<FunnelState>;
    if (v.version !== 1 || !["active", "dismissed", "completed"].includes(String(v.status))) return freshFunnel(now);
    const done = Array.isArray(v.done)
      ? [...new Set(v.done.filter((s): s is FunnelStep => FUNNEL_STEPS.some((f) => f.id === s)))]
      : [];
    return {
      version: 1,
      status: v.status as FunnelStatus,
      done,
      startedAt: Number.isFinite(v.startedAt) ? Number(v.startedAt) : now,
      updatedAt: Number.isFinite(v.updatedAt) ? Number(v.updatedAt) : now,
    };
  } catch {
    return freshFunnel(now);
  }
}

export const serializeFunnel = (s: FunnelState): string => JSON.stringify(s);

/** Reality signals the funnel derives progress from (never trust clicks alone). */
export type FunnelSignals = {
  hasProvider: boolean;
  linkOnline: boolean;
  vmRunning: boolean;
  /** Runner-first daemon ready headlessly — compute step done without a VM. */
  runnerReady?: boolean;
  hasRun: boolean;
};

/** Steps reality says are already done, regardless of what was clicked. */
export function derivedDone(signals: FunnelSignals): FunnelStep[] {
  const done: FunnelStep[] = [];
  if (signals.hasProvider) done.push("provider");
  if (signals.linkOnline && (signals.vmRunning || signals.runnerReady)) done.push("compute");
  if (signals.hasRun) done.push("starter");
  return done;
}

/** Merge reality into the funnel; a user with a provider and a run is done forever. */
export function syncFunnel(state: FunnelState, signals: FunnelSignals, now = Date.now()): FunnelState {
  if (state.status !== "active") return state;
  const done = [...new Set([...state.done, ...derivedDone(signals)])];
  const completed = signals.hasProvider && signals.hasRun;
  if (done.length === state.done.length && !completed) return state;
  return { ...state, done, status: completed ? "completed" : state.status, updatedAt: now };
}

export const completeStep = (state: FunnelState, step: FunnelStep, now = Date.now()): FunnelState =>
  state.status !== "active" || state.done.includes(step)
    ? state
    : { ...state, done: [...state.done, step], updatedAt: now };

/** Skip/dismiss is permanent: onboarding never reappears after it. */
export const dismissFunnel = (state: FunnelState, now = Date.now()): FunnelState =>
  state.status === "active" ? { ...state, status: "dismissed", updatedAt: now } : state;

export const finishFunnel = (state: FunnelState, now = Date.now()): FunnelState =>
  state.status === "active"
    ? { ...state, status: "completed", done: FUNNEL_STEPS.map((s) => s.id), updatedAt: now }
    : state;

/** The step to show next, or null when the funnel is over. */
export function currentStep(state: FunnelState, signals: FunnelSignals): FunnelStep | null {
  if (state.status !== "active") return null;
  const done = new Set([...state.done, ...derivedDone(signals)]);
  return FUNNEL_STEPS.find((s) => !done.has(s.id))?.id ?? null;
}

/**
 * Show onboarding only to someone who still needs it: not dismissed, not
 * completed, and not already a returning user (provider + a past run).
 */
export function shouldShowOnboarding(state: FunnelState, signals: FunnelSignals): boolean {
  if (state.status !== "active") return false;
  if (signals.hasProvider && signals.hasRun) return false;
  return currentStep(state, signals) !== null;
}

/**
 * Funnel cost accounting, reported in the PR and kept honest by tests:
 * clicks a brand-new user makes from landing to a running first task.
 * Before: type prompt → silently bounced to Settings → hunt provider tab →
 * pick provider → paste key → save&test → close settings → retype prompt
 * (the first one was discarded) → send → VM boot → run. Dead ends: prompt
 * loss, paste-anything buried in a collapsed details, no free-tier guidance.
 * After: paste key in onboarding → Connect (detect+test+save in one) →
 * pick a starter → run. VM boots in the background during step 1.
 */
export const FUNNEL_CLICKS = { before: 9, after: 3, deadEndsRemoved: 3 } as const;

/* ───────────────────── paste-anything key parsing ───────────────────── */

export type ParsedKey = {
  providerId: BuiltInProviderId;
  apiKey: string;
  /** Where the identification came from — env var name beats key prefix. */
  source: "env" | "prefix" | "url" | "local";
  confidence: "high" | "medium" | "low";
};

/** Env var names people actually paste from .env files. */
const ENV_PROVIDER: Record<string, BuiltInProviderId> = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  GEMINI_API_KEY: "gemini",
  GOOGLE_API_KEY: "gemini",
  GOOGLE_GENERATIVE_AI_API_KEY: "gemini",
  OPENROUTER_API_KEY: "openrouter",
  XAI_API_KEY: "xai",
  GROK_API_KEY: "xai",
  DEEPSEEK_API_KEY: "deepseek",
  GROQ_API_KEY: "groq",
  CEREBRAS_API_KEY: "cerebras",
  NVIDIA_API_KEY: "nvidia",
  NIM_API_KEY: "nvidia",
  MISTRAL_API_KEY: "mistral",
  TOGETHER_API_KEY: "together",
  TOGETHER_AI_API_KEY: "together",
  FIREWORKS_API_KEY: "fireworks",
  COHERE_API_KEY: "cohere",
  VERCEL_AI_GATEWAY_API_KEY: "vercel",
  AI_GATEWAY_API_KEY: "vercel",
  MERCURY_API_KEY: "mercury",
  INCEPTION_API_KEY: "mercury",
};

/** Values that look like placeholders, not keys — never offer to save these. */
const PLACEHOLDER_RE = /^(your[-_ ]|xxx+|placeholder|changeme|replace|example|sk-\.\.\.|<.*>|\$\{.*\}|process\.env)/i;

const looksLikeKey = (v: string): boolean =>
  v.length >= 12 && !/\s/.test(v) && !PLACEHOLDER_RE.test(v);

/**
 * Parse anything a new user might paste — a bare key, a whole .env blob,
 * several keys at once, a curl example — into provider-identified keys.
 * Env var names win over key prefixes (a DeepSeek `sk-…` in
 * DEEPSEEK_API_KEY= is DeepSeek, not OpenAI). Garbage yields [].
 */
export function parsePastedKeys(input: string): ParsedKey[] {
  const text = String(input ?? "");
  if (!text.trim()) return [];
  const out: ParsedKey[] = [];
  const seen = new Set<string>();
  const push = (k: ParsedKey) => {
    if (!looksLikeKey(k.apiKey) || seen.has(k.apiKey)) return;
    seen.add(k.apiKey);
    out.push(k);
  };

  // 1) .env assignments: NAME=value, export NAME="value", NAME='value'
  for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=\s*["']?([^\s"'#]+)["']?\s*$/gm)) {
    const providerId = ENV_PROVIDER[m[1].toUpperCase()];
    if (providerId) push({ providerId, apiKey: m[2].trim(), source: "env", confidence: "high" });
  }

  // 2) Bare keys / curl examples via the shared deterministic pre-parser.
  const pre = preParseProviderInput(text);
  const secrets = Object.values(pre.secretMap);
  for (const secret of secrets) {
    if (seen.has(secret)) continue;
    const single = preParseProviderInput(secret);
    push({
      providerId: single.draft.providerId,
      apiKey: secret,
      source: "prefix",
      confidence: single.draft.providerId === "custom" ? "low" : "high",
    });
  }

  // 3) A lone unknown token with no structure: offer it as custom, low confidence,
  //    only when nothing better was found (the probe will tell the truth).
  if (!out.length) {
    const token = text.trim().split(/\s+/).find((t) => looksLikeKey(t) && !/[=<>]/.test(t) && !t.includes("://"));
    if (token) push({ providerId: "custom", apiKey: token, source: "prefix", confidence: "low" });
  }
  return out;
}

/* ─────────────────────── free-tier-first paths ─────────────────────── */

export type FreePath = {
  providerId: BuiltInProviderId;
  label: string;
  note: string;
  /** Where a brand-new user gets a key (or "no key" for local). */
  getKey: string;
};

/**
 * Paths a user with no paid account can actually finish. Ordered by
 * time-to-first-token. No paid Anthropic assumption anywhere in first run.
 */
export const FREE_PATHS: FreePath[] = [
  { providerId: "ollama", label: "Ollama (Local)", note: "No key, no account — runs on your machine", getKey: "ollama.com/download" },
  { providerId: "groq", label: "Groq", note: "Free plan, no card, very fast open models", getKey: "console.groq.com/keys" },
  { providerId: "gemini", label: "Google Gemini", note: "Free tier, no card; daily limits per project", getKey: "aistudio.google.com/apikey" },
  { providerId: "zai", label: "Z.AI (GLM)", note: "Free glm-4.7-flash, 200K context, email-only signup", getKey: "z.ai/manage-apikey/apikey-list" },
  { providerId: "cloudflare", label: "Cloudflare Workers AI", note: "10,000 Neurons/day free, no card; needs your account id in the URL", getKey: "dash.cloudflare.com/profile/api-tokens" },
  { providerId: "openrouter", label: "OpenRouter", note: "Free models with a :free suffix, 50 requests/day", getKey: "openrouter.ai/keys" },
  // Cerebras is deliberately absent: no permanent free tier, only a $5
  // 30-day trial that requires a verified payment method (checked 2026-12-20).
];

export const isFreePath = (id: string): boolean => FREE_PATHS.some((f) => f.providerId === id);

/* ─────────────────── provider error explanations ─────────────────── */

export type ProviderErrorKind = "invalid-key" | "payment-required" | "rate-limited" | "model-not-found" | "unreachable" | "unknown";

export type ProviderErrorInfo = {
  kind: ProviderErrorKind;
  /** One calm sentence: what happened. */
  title: string;
  /** One click's worth of what to do next. */
  action: string;
  /** Verified = probe passed; Invalid = provider rejected; Unchecked = couldn't tell. */
  verdict: "Verified" | "Invalid" | "Unchecked";
};

/** Turn a raw probe/provider failure into an actionable explanation. */
export function explainProviderError(raw: string | null | undefined, providerLabel = "The provider"): ProviderErrorInfo {
  // Provider error text can echo the key back; never render it raw.
  const t = String(raw ?? "").replace(
    /\b(?:sk-ant-|sk-or-v1-|sk-proj-|sk-|AIza|gsk_|xai-|csk-|nvapi-|fw_|vck_)[A-Za-z0-9_-]{8,}|Bearer\s+\S+/g,
    "[redacted]",
  );
  if (/\b401\b|\b403\b|credential rejected|invalid.*(api.?key|key|token)|unauthorized|authentication|incorrect api key/i.test(t))
    return {
      kind: "invalid-key",
      title: `${providerLabel} rejected that key.`,
      action: "Check for a truncated paste, or create a fresh key and paste it again.",
      verdict: "Invalid",
    };
  if (/\b402\b|payment required|insufficient.*(balance|credit|funds)|billing/i.test(t))
    return {
      kind: "payment-required",
      title: `${providerLabel} says this account has no credit.`,
      action: "Add credit (or enable billing) in the provider dashboard, then paste the key again — or use the local Ollama lane, which is free.",
      verdict: "Invalid",
    };
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(t))
    return {
      kind: "rate-limited",
      title: `${providerLabel} accepted the key but is rate-limiting or out of quota.`,
      action: "Wait a minute and retry, or add a second free provider — Winkit fails over automatically.",
      verdict: "Unchecked",
    };
  if (/\b404\b|model.*(not found|does not exist|unknown)|unknown model/i.test(t))
    return {
      kind: "model-not-found",
      title: "The key works, but that model id doesn't exist on this provider.",
      action: "Pick one of the models the probe listed — ids are provider-specific.",
      verdict: "Unchecked",
    };
  if (/fetch failed|econnrefused|enotfound|network|timed? ?out|unreachable|socket/i.test(t))
    return {
      kind: "unreachable",
      title: `Couldn't reach ${providerLabel}.`,
      action: "Check your connection (or that the local server is running), then test again. You can save now and verify later.",
      verdict: "Unchecked",
    };
  return {
    kind: "unknown",
    title: t.trim() ? t.trim().slice(0, 160) : "Couldn't verify the provider.",
    action: "You can save it anyway and test from Settings — an unverified key is marked Unchecked, never silently trusted.",
    verdict: "Unchecked",
  };
}

export const verifiedInfo = (providerLabel: string, modelCount: number): ProviderErrorInfo => ({
  kind: "unknown",
  title: `${providerLabel} verified${modelCount ? ` · ${modelCount} models available` : ""}.`,
  action: "You're ready — pick a starter and get a first win.",
  verdict: "Verified",
});

/* ─────────────────────── first-win starters ─────────────────────── */

export type StarterObjective = {
  id: string;
  label: string;
  hint: string;
  /** What the user will visibly have when it works. */
  expectedOutcome: string;
  eta: string;
  /** "run" = one agent run; "autonomous" = 24/7 gradient loop. */
  mode: "run" | "autonomous";
  /** The exact prompt/objective sent — no follow-up questions needed. */
  prompt: string;
  /** Measurable fitness from minute one; schema-validated by normalizeScoreboard. */
  scoreboard: Scoreboard;
};

const scoreboardInstruction = (sb: Scoreboard): string =>
  "First, write exactly this JSON to .winkit/autonomous/scoreboard.json (create the directory), then measure it before and after your work and report both numbers:\n" +
  JSON.stringify(sb, null, 2);

const artifactScoreboard = (dir: string): Scoreboard => ({
  minImprovementPct: 1,
  metrics: [
    {
      name: "artifact-exists",
      command: `node -e "const fs=require('fs');console.log(fs.existsSync('${dir}/index.html')?1:0)"`,
      extract: null,
      direction: "higher",
      weight: 3,
      regressionTolerancePct: 0,
    },
    {
      name: "artifact-size-kb",
      command: `node -e "const fs=require('fs');try{console.log(Math.round(fs.statSync('${dir}/index.html').size/102.4)/10)}catch{console.log(0)}"`,
      extract: null,
      direction: "higher",
      weight: 1,
      regressionTolerancePct: 50,
    },
  ],
});

const repoScoreboard: Scoreboard = {
  minImprovementPct: 1,
  metrics: [
    {
      name: "tests-passing",
      command: "npm test 2>&1 | tail -20",
      extract: "(?:pass|passing)[^0-9]*(\\d+)",
      direction: "higher",
      weight: 3,
      regressionTolerancePct: 0,
    },
    {
      name: "todo-markers",
      command: "grep -rInE 'TODO|FIXME' src 2>/dev/null | wc -l",
      extract: null,
      direction: "lower",
      weight: 1,
      regressionTolerancePct: 0,
    },
  ],
};

export const STARTER_OBJECTIVES: StarterObjective[] = [
  {
    id: "tiny-game",
    label: "Build a tiny game",
    hint: "Playable in the preview in minutes",
    expectedOutcome: "A playable single-file game open in the live preview",
    eta: "~3 min",
    mode: "run",
    prompt:
      "Build a complete, playable single-file HTML game (a polished Snake or Breakout — your pick) at game/index.html with inline CSS/JS, keyboard controls, score, and a restart button. Serve the workspace and open it in the live preview so I can play immediately. Decide everything yourself without asking questions and finish with the game running. " +
      scoreboardInstruction(artifactScoreboard("game")),
    scoreboard: artifactScoreboard("game"),
  },
  {
    id: "personal-tool",
    label: "Build a personal tool",
    hint: "A focus timer + task list you'll actually use",
    expectedOutcome: "A working focus-timer web app in the live preview",
    eta: "~3 min",
    mode: "run",
    prompt:
      "Build a single-file focus timer + task list web app at tool/index.html (inline CSS/JS, localStorage persistence, calm minimal design, keyboard shortcuts). Serve the workspace and open it in the live preview. Decide everything yourself without asking questions and finish with the app running. " +
      scoreboardInstruction(artifactScoreboard("tool")),
    scoreboard: artifactScoreboard("tool"),
  },
  {
    id: "repo-audit",
    label: "Audit & fix this repo",
    hint: "24/7 loop with a measurable scoreboard",
    expectedOutcome: "Tests measured, real bugs fixed, scoreboard delta reported",
    eta: "runs in cycles",
    mode: "autonomous",
    prompt:
      "Audit this repository and make it measurably better: run the existing test suite, fix real failures and the highest-impact bugs you find, and keep every change verified by the scoreboard. If this repo has no npm test, adapt the tests-passing command to its real test runner and update scoreboard.json to match — keep the metric names. " +
      scoreboardInstruction(repoScoreboard),
    scoreboard: repoScoreboard,
  },
  {
    id: "improve-247",
    label: "Improve something 24/7",
    hint: "Gradient loop: only measured wins are kept",
    expectedOutcome: "A landing page that improves cycle over cycle, or rolls back",
    eta: "runs in cycles",
    mode: "autonomous",
    prompt:
      "Build a beautiful single-file landing page for a fictional product at site/index.html, then keep improving it cycle over cycle: every kept cycle must move the scoreboard (artifact exists, then richer content) with zero regressions, or it rolls back. Serve it so the preview shows the current best version. " +
      scoreboardInstruction(artifactScoreboard("site")),
    scoreboard: artifactScoreboard("site"),
  },
];

/** A starter is shippable only if its scoreboard survives the daemon schema. */
export function starterIsValid(s: StarterObjective): boolean {
  const sb = normalizeScoreboard(s.scoreboard);
  return !!sb && sb.metrics.length === s.scoreboard.metrics.length && s.prompt.trim().length > 40 && !!s.expectedOutcome.trim();
}

/* ─────────────────────────── empty states ─────────────────────────── */

export type EmptySurface = "profiles" | "memories" | "runs" | "connectors" | "workspace";

export type EmptyStateCopy = { title: string; hint: string; action: string };

/** One calm line + one clear next action wherever a new user lands. */
export const EMPTY_STATES: Record<EmptySurface, EmptyStateCopy> = {
  profiles: {
    title: "No model connected yet",
    hint: "Paste any API key — Groq, Gemini and Cerebras have free tiers, Ollama needs no key at all.",
    action: "Paste a key above",
  },
  memories: {
    title: "No memories yet",
    hint: "Winkit learns durable facts from your runs and recalls them next session. Nothing to set up.",
    action: "Run a task to teach it something",
  },
  runs: {
    title: "No runs yet",
    hint: "Your first run takes one click — pick a starter and watch the VM build it.",
    action: "Pick a starter",
  },
  connectors: {
    title: "No connectors yet",
    hint: "Connect GitHub, Slack, Linear, Notion or Vercel when a task needs them. Secrets stay in the host vault, never in the VM.",
    action: "Connect a service",
  },
  workspace: {
    title: "Your workspace is empty",
    hint: "That's fine — starters create everything they need inside the VM.",
    action: "Start with a tiny game",
  },
};

export const emptyStateFor = (surface: EmptySurface): EmptyStateCopy => EMPTY_STATES[surface];

/** Provider label for a parsed key, for honest UI copy. */
export const parsedKeyLabel = (k: ParsedKey): string => providerDefaults(k.providerId).label;
