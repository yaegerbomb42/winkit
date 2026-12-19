/**
 * Channel adapter contract (provider-agnostic, dependency-free).
 *
 * incoming message
 *   → dedupe on the provider message id
 *   → allowlist (deny by default) + one revocable owner
 *   → quiet hours (new work and /brief wait; /status, /stop, approvals still run)
 *   → command routing or a runner-queue task on the existing chat session
 *   → throttled progress edits
 *   → final evidence: outcome, trajectory link, cost
 *
 * Bot tokens are never accepted into audit entries or progress text.
 * Image payloads are dropped; only text/captions are forwarded.
 */

export const CHANNEL_COMMANDS = ["status", "stop", "brief"];
export const PROGRESS_MIN_MS = 15_000;
export const BRIEF_PROMPT = "Write a short brief of what is in progress in this workspace and what finished recently. Do not include secrets, tokens, or credentials.";
/** Messages older than this are stale backlog, never fresh commands. */
export const MAX_MESSAGE_AGE_MS = 5 * 60 * 1000;
export const MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;
/** Sane per-run caps for channel-originated work (not the queue maxima). */
export const CHANNEL_TOKEN_CAP = 250_000;
export const CHANNEL_SPEND_CAP_USD = 2;
export const CHANNEL_SOURCE = "channel:telegram";

const SECRET_KEY = /token|secret|password|api[_-]?key|authorization/i;

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  const needles = [...secrets].filter((s) => typeof s === "string" && s.length >= 6).sort((a, b) => b.length - a.length);
  for (const secret of needles) out = out.split(secret).join("[redacted]");
  out = out.replace(/bot\d{6,}:[A-Za-z0-9_-]{8,}/gi, "bot[redacted]");
  out = out.replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
  return out;
}

/** Audit row safe to append to the trajectory log. Message bodies are omitted. */
export function channelAuditEntry(partial = {}, secrets = []) {
  const allowed = ["at", "provider", "action", "chatId", "messageId", "command", "reason", "queueId", "runId", "outcome", "approvalId", "decision", "trajectory"];
  const out = { provider: partial.provider || "telegram" };
  for (const key of allowed) {
    const value = partial[key];
    if (value == null || value === "") continue;
    if (SECRET_KEY.test(key)) continue;
    out[key] = typeof value === "string" ? value.slice(0, 200) : value;
  }
  out.at = typeof partial.at === "string" ? partial.at : new Date().toISOString();
  const text = redactSecrets(JSON.stringify(out), secrets);
  try {
    return JSON.parse(text);
  } catch {
    return { provider: out.provider, action: "redacted", at: out.at };
  }
}

export function parseChatAllowlist(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,]+/);
  const ids = [];
  for (const part of parts) {
    const id = String(part ?? "").trim();
    if (/^-?\d{1,20}$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function normalizeChannelConfig(raw = {}) {
  const allowlist = Array.isArray(raw.allowlist) ? parseChatAllowlist(raw.allowlist) : parseChatAllowlist(raw.allowlistRaw ?? raw.allowlist ?? "");
  const owner = String(raw.ownerChatId ?? "").trim();
  const ownerUser = String(raw.ownerUserId ?? "").trim();
  return {
    allowlist,
    ownerChatId: /^-?\d{1,20}$/.test(owner) ? owner : "",
    ownerUserId: /^\d{1,20}$/.test(ownerUser) ? ownerUser : "",
    revoked: raw.revoked === true || raw.revoked === "1",
  };
}

/**
 * Empty allowlist denies everyone. Only PRIVATE chats are accepted: group /
 * supergroup / channel members must never inherit the owner's powers. The
 * sender's Telegram USER id must be the owner user — a set ownerUserId wins;
 * legacy configs with only an owner chat id require userId === ownerChatId
 * (true exactly for the owner's private chat). Revocation wins.
 */
export function authorizeInbound(config, chatId, { userId = "", chatType = "" } = {}) {
  const cfg = normalizeChannelConfig(config);
  const chat = String(chatId ?? "");
  const user = String(userId ?? "");
  if (cfg.revoked) return { ok: false, reason: "revoked", claimOwner: false };
  if (chatType !== "private") return { ok: false, reason: "not-private", claimOwner: false };
  if (!cfg.allowlist.length || !cfg.allowlist.includes(chat)) return { ok: false, reason: "allowlist", claimOwner: false };
  if (!/^\d{1,20}$/.test(user)) return { ok: false, reason: "no-user", claimOwner: false };
  if (cfg.ownerChatId && cfg.ownerChatId !== chat) return { ok: false, reason: "not-owner", claimOwner: false };
  const ownerUser = cfg.ownerUserId || cfg.ownerChatId;
  if (ownerUser && ownerUser !== user) return { ok: false, reason: "not-owner-user", claimOwner: false };
  // Claiming requires the private-chat invariant chat.id === user.id, so a
  // forged/mismatched sender in an allowlisted chat cannot become owner.
  if (!ownerUser && user !== chat) return { ok: false, reason: "not-owner-user", claimOwner: false };
  return { ok: true, reason: "", claimOwner: !cfg.ownerChatId || !cfg.ownerUserId };
}

/** Freshness for message updates. Callbacks carry no click timestamp. */
export function isFreshMessage(dateMs, nowMs = Date.now()) {
  const at = Number(dateMs);
  if (!Number.isFinite(at) || at <= 0) return false;
  return nowMs - at <= MAX_MESSAGE_AGE_MS && at - nowMs <= MAX_FUTURE_SKEW_MS;
}

export function parseChannelCommand(text) {
  const match = /^\/(status|stop|brief)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(String(text ?? "").trim());
  if (!match) return null;
  const command = match[1].toLowerCase();
  if (!CHANNEL_COMMANDS.includes(command)) return null;
  return { command, rest: String(match[2] ?? "").trim() };
}

/** New tasks and briefs wait out quiet hours. Control commands and approvals do not. */
export function quietDecision(inQuiet, kind) {
  if (!inQuiet) return "accept";
  if (kind === "status" || kind === "stop" || kind === "approval") return "accept";
  return "defer";
}

export function channelSessionKey(provider, chatId, threadId = "") {
  const thread = String(threadId || "").trim() || "root";
  return String(provider || "telegram") + ":" + String(chatId) + ":" + thread;
}

export function createDedupe({ ttlMs = 24 * 60 * 60 * 1000, now = () => Date.now(), seen = [], maxEntries = 5000 } = {}) {
  const map = new Map();
  for (const row of seen) {
    if (!row) continue;
    const id = Array.isArray(row) ? String(row[0] || "") : String(row.id || "");
    const at = Array.isArray(row) ? Number(row[1]) : Number(row.at);
    if (id && Number.isFinite(at)) map.set(id, at);
  }
  return {
    accept(providerMessageId) {
      const id = String(providerMessageId || "");
      if (!id) return false;
      const at = now();
      for (const [key, ts] of map) if (at - ts >= ttlMs) map.delete(key);
      const prev = map.get(id);
      if (prev != null && at - prev < ttlMs) return false;
      map.set(id, at);
      while (map.size > maxEntries) map.delete(map.keys().next().value);
      return true;
    },
    export() {
      return [...map.entries()];
    },
  };
}

/** At most one audit row per key per window — denied-sender spam stays bounded. */
export function createAuditRateLimiter({ windowMs = 60_000, now = () => Date.now(), maxKeys = 1000 } = {}) {
  const last = new Map();
  return {
    shouldLog(key) {
      const k = String(key || "");
      const at = now();
      for (const [seenKey, ts] of last) if (at - ts >= windowMs) last.delete(seenKey);
      if (last.has(k)) return false;
      last.set(k, at);
      while (last.size > maxKeys) last.delete(last.keys().next().value);
      return true;
    },
  };
}

export function approvalKeyboard(approvalId) {
  const id = String(approvalId || "");
  return {
    inline_keyboard: [[
      { text: "Approve", callback_data: "wk:approve:" + id },
      { text: "Deny", callback_data: "wk:deny:" + id },
    ]],
  };
}

export function parseCallbackData(data) {
  const match = /^wk:(approve|deny):([0-9a-f]{16})$/.exec(String(data || ""));
  if (!match) return null;
  return { decision: match[1] === "approve" ? "approve" : "deny", approvalId: match[2] };
}

export function approvalNotice(record) {
  const id = String(record && record.id || "");
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  const tool = String(record.tool || "action").replace(/[^\w.:-]/g, "").slice(0, 40) || "action";
  const reason = String(record.reason || "").replace(/\s+/g, " ").slice(0, 180);
  return {
    approvalId: id,
    text: "Approval needed: " + tool + (reason ? " — " + reason : ""),
    keyboard: approvalKeyboard(id),
  };
}

export function finalEvidence({ outcome = "completed", trajectoryPath = "", costUsd = 0, tokens = 0, resultText = "", secrets = [] } = {}) {
  const name = ["completed", "stopped", "error", "cancelled", "deferred"].includes(outcome) ? outcome : "completed";
  const cost = Number(costUsd);
  const costText = Number.isFinite(cost) ? "$" + cost.toFixed(4) : "n/a";
  const tokenText = Number.isFinite(Number(tokens)) ? String(Math.max(0, Math.round(Number(tokens)))) : "0";
  const head = name === "error" ? "Stopped with an error." : name === "stopped" || name === "cancelled" ? "Stopped." : name === "deferred" ? "Held for quiet hours." : "Done.";
  const lines = [head];
  const result = redactSecrets(String(resultText || "").trim(), secrets).slice(0, 1500);
  if (result) lines.push(result);
  lines.push(
    "Outcome: " + name,
    "Trajectory: " + (String(trajectoryPath || "").trim() || "(pending)"),
    "Cost: " + costText + " · " + tokenText + " tokens",
  );
  return lines.join("\n");
}

export function trajectoryPathForRun(runId) {
  const id = String(runId || "").trim();
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) return "";
  return "/runs/" + id + "/stream";
}

/**
 * Throttled progress: one start notice, tool updates at most every minProgressMs,
 * and one final evidence message. Tool inputs are never copied.
 */
export function createProgressThrottle({ minProgressMs = PROGRESS_MIN_MS, now = () => Date.now() } = {}) {
  let lastProgressAt = 0;
  let started = false;
  let finished = false;
  let lastTool = "";
  return {
    push(event, evidence = null) {
      if (finished || !event || typeof event !== "object") return [];
      const out = [];
      const type = String(event.type || "");
      if (type === "winkit" && event.event === "run:started" && !started) {
        started = true;
        lastProgressAt = now();
        out.push({ kind: "started", text: "Winkit is on it…" });
      }
      if (type === "assistant") {
        const content = event.message && event.message.content;
        const blocks = Array.isArray(content) ? content : [];
        for (const block of blocks) {
          if (!block || block.type !== "tool_use") continue;
          const name = String(block.name || "tool").replace(/[^\w.:-]/g, "").slice(0, 40) || "tool";
          const at = now();
          if (name !== lastTool && at - lastProgressAt >= minProgressMs) {
            lastTool = name;
            lastProgressAt = at;
            out.push({ kind: "progress", text: "Running " + name + "…" });
          }
        }
      }
      if (type === "result") {
        finished = true;
        out.push({ kind: "final", text: evidence || finalEvidence({ outcome: event.is_error === true ? "error" : "completed" }) });
      }
      return out;
    },
  };
}

function reply(chatId, text, extra = {}) {
  return { type: "reply", chatId: String(chatId), text, ...extra };
}

/**
 * Pure decision for one Telegram update. The daemon executes `actions`
 * (queue, approval, Telegram send/edit) and appends `audit`.
 */
export function ingestTelegramUpdate(update, ctx = {}) {
  const parsed = ctx.parse ? ctx.parse(update) : null;
  const incoming = parsed || update;
  if (!incoming || !incoming.dedupeId || incoming.chatId == null) {
    return { actions: [], audit: [channelAuditEntry({ action: "ignore", provider: "telegram" }, ctx.secrets)] };
  }
  // Authz + freshness BEFORE dedupe: denied/stale senders never fill the
  // persisted dedupe set, and every denial is silent (no reply amplification).
  const authz = authorizeInbound(ctx.config || {}, incoming.chatId, { userId: incoming.userId, chatType: incoming.chatType });
  if (!authz.ok) {
    return {
      actions: [],
      audit: [channelAuditEntry({ action: "deny", reason: authz.reason, chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)],
    };
  }
  if (!incoming.callback && !isFreshMessage(incoming.dateMs, ctx.nowMs ?? Date.now())) {
    return {
      actions: [],
      audit: [channelAuditEntry({ action: "deny", reason: "stale", chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)],
    };
  }
  const dedupe = ctx.dedupe;
  if (dedupe && !dedupe.accept(incoming.dedupeId)) {
    return {
      actions: [],
      audit: [channelAuditEntry({ action: "dedupe", chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)],
    };
  }
  const sessionKey = channelSessionKey("telegram", incoming.chatId, incoming.threadId);
  const claim = authz.claimOwner ? [{ type: "claim-owner", chatId: String(incoming.chatId), userId: String(incoming.userId) }] : [];
  if (incoming.callback) {
    const parsedCb = parseCallbackData(incoming.callback.data);
    const actions = [{ type: "answer-callback", callbackId: String(incoming.callback.id || ""), text: parsedCb ? parsedCb.decision : "" }];
    if (!parsedCb) {
      return { actions, audit: [channelAuditEntry({ action: "approval", reason: "bad-callback", chatId: incoming.chatId }, ctx.secrets)] };
    }
    actions.push({ type: "approval", approvalId: parsedCb.approvalId, decision: parsedCb.decision, chatId: String(incoming.chatId) });
    actions.push(reply(incoming.chatId, parsedCb.decision === "approve" ? "Approved." : "Denied."));
    return {
      actions,
      audit: [channelAuditEntry({ action: "approval", chatId: incoming.chatId, approvalId: parsedCb.approvalId, decision: parsedCb.decision }, ctx.secrets)],
    };
  }
  if (incoming.imageOnly) {
    return {
      actions: [...claim, reply(incoming.chatId, "Image omitted — this channel only forwards text.")],
      audit: [channelAuditEntry({ action: "drop-image", chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)],
    };
  }
  const command = parseChannelCommand(incoming.text);
  const kind = command ? command.command : incoming.callback ? "approval" : "task";
  if (quietDecision(!!ctx.inQuiet, kind) === "defer") {
    const isBrief = !!(command && command.command === "brief");
    return {
      actions: [...claim, reply(incoming.chatId, "Quiet hours — I'll take this after they end."), {
        type: "defer", chatId: String(incoming.chatId), sessionKey,
        prompt: isBrief ? BRIEF_PROMPT : String(incoming.text || "").trim(),
        name: isBrief ? "channel-brief" : "channel",
        messageId: String(incoming.dedupeId),
        dedupeKey: "telegram:" + String(incoming.dedupeId),
        imageOmitted: !!incoming.imageOmitted,
      }],
      audit: [channelAuditEntry({ action: "defer", chatId: incoming.chatId, messageId: incoming.dedupeId, command: command ? command.command : "" }, ctx.secrets)],
    };
  }
  if (command && command.command === "status") {
    return { actions: [...claim, { type: "status", chatId: String(incoming.chatId), sessionKey }], audit: [channelAuditEntry({ action: "command", command: "status", chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)] };
  }
  if (command && command.command === "stop") {
    return { actions: [...claim, { type: "stop", chatId: String(incoming.chatId), sessionKey }], audit: [channelAuditEntry({ action: "command", command: "stop", chatId: incoming.chatId, messageId: incoming.dedupeId }, ctx.secrets)] };
  }
  const prompt = command && command.command === "brief" ? BRIEF_PROMPT : String(incoming.text || "").trim();
  if (!prompt) {
    return { actions: [...claim, reply(incoming.chatId, "Send a message, /status, /stop, or /brief.")], audit: [channelAuditEntry({ action: "ignore", reason: "empty", chatId: incoming.chatId }, ctx.secrets)] };
  }
  return {
    actions: [...claim, {
      type: "enqueue",
      chatId: String(incoming.chatId),
      sessionKey,
      messageId: String(incoming.dedupeId),
      dedupeKey: "telegram:" + String(incoming.dedupeId),
      tokenCap: CHANNEL_TOKEN_CAP,
      spendCapUsd: CHANNEL_SPEND_CAP_USD,
      source: CHANNEL_SOURCE,
      prompt,
      name: command && command.command === "brief" ? "channel-brief" : "channel",
      imageOmitted: !!incoming.imageOmitted,
    }],
    audit: [channelAuditEntry({
      action: command ? "command" : "enqueue",
      command: command ? command.command : "",
      chatId: incoming.chatId,
      messageId: incoming.dedupeId,
    }, ctx.secrets)],
  };
}
