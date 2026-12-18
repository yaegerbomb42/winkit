/**
 * Slack bidirectional connector core (isomorphic, dependency-free).
 *
 * The route (`src/app/api/connectors/slack/route.ts`) owns credentials, files
 * and the daemon; this module holds the parts worth testing on their own:
 * request-signature verification (Events API + slash commands), payload
 * normalization, thread-to-session mapping and run-progress summarization.
 *
 * Signing secrets and bot tokens are never accepted as arguments from the
 * browser and are never logged; callers resolve them from the host vault/env.
 */

export const SLACK_CONNECTOR_ID = "conn:slack";
export const SLACK_BOT_TOKEN_ENV = "SLACK_BOT_TOKEN";
export const SLACK_SIGNING_SECRET_ENV = "SLACK_SIGNING_SECRET";
/** Slack rejects requests older than five minutes; the same window stops replays. */
export const SLACK_TIMESTAMP_TOLERANCE_S = 300;

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** `v0=<hex hmac>` over `v0:<timestamp>:<raw body>` (Slack's documented scheme). */
export async function slackSignature(signingSecret: string, timestamp: string | number, body: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey("raw", encoder.encode(signingSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode("v0:" + String(timestamp) + ":" + body));
  return "v0=" + toHex(mac);
}

/** Length-independent comparison so a wrong signature leaks no prefix information. */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = String(a ?? "");
  const y = String(b ?? "");
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

export type SlackVerifyInput = {
  signingSecret: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  body: string;
  /** Seconds since epoch. */
  now?: number;
  toleranceS?: number;
};

export type SlackVerifyResult = { ok: true } | { ok: false; reason: "missing-secret" | "missing-headers" | "stale" | "mismatch" };

export async function verifySlackRequest(input: SlackVerifyInput): Promise<SlackVerifyResult> {
  const secret = String(input.signingSecret ?? "").trim();
  if (!secret) return { ok: false, reason: "missing-secret" };
  const timestamp = String(input.timestamp ?? "").trim();
  const signature = String(input.signature ?? "").trim();
  if (!timestamp || !signature) return { ok: false, reason: "missing-headers" };
  if (!/^\d{1,20}$/.test(timestamp)) return { ok: false, reason: "missing-headers" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: "missing-headers" };
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > (input.toleranceS ?? SLACK_TIMESTAMP_TOLERANCE_S)) return { ok: false, reason: "stale" };
  if (!/^v0=[0-9a-f]{64}$/i.test(signature)) return { ok: false, reason: "mismatch" };
  const expected = await slackSignature(secret, timestamp, input.body);
  return constantTimeEqual(expected.toLowerCase(), signature.toLowerCase()) ? { ok: true } : { ok: false, reason: "mismatch" };
}

/**
 * Strips credential-shaped values from text before it is posted to Slack or
 * returned in an error. Error details from daemons/providers must never carry
 * vault secrets into a channel; collapse whitespace and cap the length.
 */
export function redactConnectorSecretText(value: unknown, maxChars = 300): string {
  let text = String(value ?? "")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]+|1\/\/[A-Za-z0-9_-]{8,}|GOCSPX-[A-Za-z0-9_-]+)\b/g, "[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  const max = Math.max(20, Math.floor(maxChars) || 300);
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/* ───────────── payload normalization ───────────── */

export type SlackTaskKind = "mention" | "command" | "thread-reply";

export type SlackTask = {
  kind: SlackTaskKind;
  teamId: string;
  channelId: string;
  userId: string;
  text: string;
  /** Thread root; replies in the same thread share one Winkit session. */
  threadTs: string;
  messageTs: string;
  eventId: string;
  command?: string;
  responseUrl?: string;
};

export type SlackPayload =
  | { type: "url_verification"; challenge: string }
  | { type: "task"; task: SlackTask }
  | { type: "ignored"; reason: string };

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Removes `<@U123>` mentions and collapses whitespace. */
export function cleanSlackText(text: string): string {
  return String(text ?? "")
    .replace(/<@[A-Z0-9]+>/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Events API envelope (app_mention / thread message / url_verification). */
export function parseSlackEvent(payload: unknown): SlackPayload {
  const p = rec(payload);
  if (p.type === "url_verification") return { type: "url_verification", challenge: str(p.challenge) };
  if (p.type !== "event_callback") return { type: "ignored", reason: "unsupported envelope" };
  const event = rec(p.event);
  if (str(event.bot_id) || str(event.subtype)) return { type: "ignored", reason: "bot or system message" };
  const teamId = str(p.team_id);
  const channelId = str(event.channel);
  const userId = str(event.user);
  const messageTs = str(event.ts);
  const threadTs = str(event.thread_ts) || messageTs;
  const text = cleanSlackText(str(event.text));
  const eventType = str(event.type);
  const isMention = eventType === "app_mention";
  const isThreadReply = eventType === "message" && !!str(event.thread_ts);
  if (!isMention && !isThreadReply) return { type: "ignored", reason: "not a mention or thread reply" };
  if (!channelId || !threadTs) return { type: "ignored", reason: "missing channel or thread" };
  if (!text) return { type: "ignored", reason: "empty message" };
  return {
    type: "task",
    task: {
      kind: isMention ? "mention" : "thread-reply",
      teamId,
      channelId,
      userId,
      text,
      threadTs,
      messageTs,
      eventId: str(p.event_id) || channelId + ":" + messageTs,
    },
  };
}

/** Only genuine Slack response URLs are kept; anything else is dropped, never fetched. */
function slackResponseUrl(raw: unknown): string {
  const s = str(raw).trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.hostname.toLowerCase() === "hooks.slack.com" && !u.username && !u.password ? s : "";
  } catch {
    return "";
  }
}

/** Slash command form body (application/x-www-form-urlencoded). */
export function parseSlackCommand(form: Record<string, string>): SlackPayload {
  const f = form ?? {};
  const channelId = str(f.channel_id);
  const text = cleanSlackText(str(f.text));
  // Slash commands have no thread: the channel itself is the continuity key.
  const threadTs = str(f.thread_ts) || str(f.ts) || "channel:" + channelId;
  if (!channelId) return { type: "ignored", reason: "missing channel" };
  if (!text) return { type: "ignored", reason: "empty message" };
  return {
    type: "task",
    task: {
      kind: "command",
      teamId: str(f.team_id),
      channelId,
      userId: str(f.user_id),
      text,
      threadTs,
      messageTs: str(f.ts),
      eventId: "cmd:" + channelId + ":" + str(f.trigger_id || f.ts || Date.now()),
      command: str(f.command),
      responseUrl: slackResponseUrl(f.response_url),
    },
  };
}

/** Stable thread identity: one Winkit session per Slack thread. */
export function slackThreadKey(parts: { teamId?: string; channelId: string; threadTs: string }): string {
  return [parts.teamId || "", parts.channelId, parts.threadTs].join(":");
}

/* ───────────── thread -> session mapping ───────────── */

export type SlackThreadSession = {
  key: string;
  /** Winkit session id this Slack thread continues. */
  sessionId: string;
  workspaceId: string;
  channelId: string;
  threadTs: string;
  createdAt: string;
  updatedAt: string;
  lastRunId?: string;
};

/** Deterministic, filesystem-safe session id for a thread (stable across restarts). */
export function slackSessionId(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return "slack-" + h.toString(16).padStart(8, "0");
}

type ThreadFile = { v: 1; threads: Record<string, SlackThreadSession> };

/** In-memory thread map with a JSON round-trip (the route persists it 0600 on disk). */
export class SlackThreadSessions {
  private threads: Record<string, SlackThreadSession>;

  constructor(threads: Record<string, SlackThreadSession> = {}) {
    this.threads = { ...threads };
  }

  static fromJSON(value: unknown): SlackThreadSessions {
    const j = rec(value);
    const threads = rec(j.threads);
    const out: Record<string, SlackThreadSession> = {};
    for (const [key, raw] of Object.entries(threads)) {
      const t = rec(raw);
      const sessionId = str(t.sessionId);
      if (!sessionId) continue;
      out[key] = {
        key,
        sessionId,
        workspaceId: str(t.workspaceId) || "default",
        channelId: str(t.channelId),
        threadTs: str(t.threadTs),
        createdAt: str(t.createdAt) || new Date(0).toISOString(),
        updatedAt: str(t.updatedAt) || new Date(0).toISOString(),
        ...(str(t.lastRunId) ? { lastRunId: str(t.lastRunId) } : {}),
      };
    }
    return new SlackThreadSessions(out);
  }

  get(key: string): SlackThreadSession | null {
    return this.threads[key] ?? null;
  }

  /** Returns the existing session for a thread or creates one. */
  ensure(key: string, input: { workspaceId: string; channelId: string; threadTs: string; now?: string }): { session: SlackThreadSession; created: boolean } {
    const existing = this.threads[key];
    if (existing) return { session: existing, created: false };
    const now = input.now ?? new Date().toISOString();
    const session: SlackThreadSession = {
      key,
      sessionId: slackSessionId(key),
      workspaceId: input.workspaceId,
      channelId: input.channelId,
      threadTs: input.threadTs,
      createdAt: now,
      updatedAt: now,
    };
    this.threads[key] = session;
    return { session, created: true };
  }

  touch(key: string, patch: { lastRunId?: string; now?: string } = {}): SlackThreadSession | null {
    const cur = this.threads[key];
    if (!cur) return null;
    const next: SlackThreadSession = { ...cur, updatedAt: patch.now ?? new Date().toISOString(), ...(patch.lastRunId ? { lastRunId: patch.lastRunId } : {}) };
    this.threads[key] = next;
    return next;
  }

  delete(key: string): boolean {
    if (!this.threads[key]) return false;
    delete this.threads[key];
    return true;
  }

  get size(): number {
    return Object.keys(this.threads).length;
  }

  list(): SlackThreadSession[] {
    return Object.values(this.threads).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  toJSON(): ThreadFile {
    return { v: 1, threads: { ...this.threads } };
  }
}

/* ───────────── run progress -> Slack messages ───────────── */

export type SlackRunUpdate = { kind: "started" | "progress" | "final" | "error"; text: string };

/**
 * Turns the daemon's NDJSON run stream into a small number of Slack updates:
 * one start notice, throttled tool progress, and one final summary.
 */
export function createSlackRunReporter(opts: { minProgressMs?: number; now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const minProgressMs = opts.minProgressMs ?? 15_000;
  let started = false;
  let lastProgressAt = 0;
  let lastTool = "";
  let text = "";
  let finished = false;

  return {
    get text(): string {
      return text;
    },
    push(event: Record<string, unknown>): SlackRunUpdate[] {
      if (finished) return [];
      const out: SlackRunUpdate[] = [];
      const type = str(event.type);
      if (type === "winkit") {
        const name = str(event.event);
        if (name === "run:started" && !started) {
          started = true;
          lastProgressAt = now();
          out.push({ kind: "started", text: ":hourglass_flowing_sand: Winkit is on it…" });
        } else if (name === "error") {
          out.push({ kind: "error", text: ":x: " + (redactConnectorSecretText(str(event.text) || str(event.message) || "run failed") || "run failed") });
        }
        return out;
      }
      if (type === "assistant") {
        const message = rec(event.message);
        for (const block of Array.isArray(message.content) ? message.content : []) {
          const b = rec(block);
          if (b.type === "text" && str(b.text)) text += (text ? "\n\n" : "") + str(b.text);
          if (b.type === "tool_use") {
            const name = str(b.name) || "tool";
            const at = now();
            if (name !== lastTool && at - lastProgressAt >= minProgressMs) {
              lastTool = name;
              lastProgressAt = at;
              out.push({ kind: "progress", text: ":wrench: Running `" + name + "`…" });
            }
          }
        }
        return out;
      }
      if (type === "result") {
        finished = true;
        const result = str(event.result).trim();
        if (event.is_error === true) out.push({ kind: "error", text: ":x: " + (redactConnectorSecretText(result) || "the run ended with an error") });
        else out.push({ kind: "final", text: result || text || "Done." });
      }
      return out;
    },
  };
}

/** Splits long output into Slack-safe message chunks (default text limit 3000 chars). */
export function slackTextChunks(text: string, max = 2800): string[] {
  const clean = String(text ?? "").trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.4) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.4) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
