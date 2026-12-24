/**
 * Telegram Bot API client. Long-polling is the default (no public webhook).
 * The bot token is placed only in the request URL, which is never logged.
 * Callers pass vault-resolved tokens; this module does not read the environment.
 */

import { approvalKeyboard, parseCallbackData, redactSecrets } from "./adapter.mjs";

export { approvalKeyboard, parseCallbackData };

const encoderOk = (value) => value && typeof value === "object";

export function telegramApiUrl(token, method) {
  return "https://api.telegram.org/bot" + String(token) + "/" + method;
}

export function parseTelegramUpdate(update) {
  if (!encoderOk(update)) return null;
  if (encoderOk(update.callback_query)) {
    const query = update.callback_query;
    const message = encoderOk(query.message) ? query.message : {};
    const chat = encoderOk(message.chat) ? message.chat : null;
    if (!chat || chat.id == null || !query.id) return null;
    return {
      dedupeId: "cb:" + String(query.id),
      updateId: update.update_id,
      chatId: String(chat.id),
      chatType: String(chat.type || ""),
      userId: query.from && query.from.id != null ? String(query.from.id) : "",
      text: "",
      threadId: message.message_thread_id != null ? String(message.message_thread_id) : "",
      callback: { id: String(query.id), data: String(query.data || "") },
      imageOnly: false,
      imageOmitted: false,
    };
  }
  const message = encoderOk(update.message) ? update.message : encoderOk(update.edited_message) ? update.edited_message : null;
  if (!message || !encoderOk(message.chat) || message.chat.id == null || message.message_id == null) return null;
  if (message.from && message.from.is_bot) return null;
  const mime = message.document && message.document.mime_type ? String(message.document.mime_type) : "";
  const hasImage = !!(message.photo || message.sticker || mime.startsWith("image/"));
  const text = String(message.text || message.caption || "").trim().slice(0, 8000);
  return {
    dedupeId: String(message.chat.id) + ":" + String(message.message_id),
    updateId: update.update_id,
    chatId: String(message.chat.id),
    chatType: String(message.chat.type || ""),
    dateMs: Number.isFinite(Number(message.date)) ? Number(message.date) * 1000 : 0,
    userId: message.from && message.from.id != null ? String(message.from.id) : "",
    text,
    threadId: message.message_thread_id != null ? String(message.message_thread_id) : "",
    callback: null,
    imageOnly: hasImage && !text,
    imageOmitted: hasImage && !!text,
  };
}

function callSignal(signal, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const cancel = () => {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  };
  ctrl.signal.addEventListener("abort", cancel);
  return { signal: ctrl.signal, cancel };
}

// getUpdates returns at most 100 updates with text capped at 8000 chars on
// parse; 4 MiB is generous headroom while bounding a hostile/broken body.
export const TELEGRAM_MAX_BODY_BYTES = 4 * 1024 * 1024;

async function readBody(res, maxBodyBytes) {
  const reader = res && res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
  if (reader) {
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBodyBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error("telegram response too large");
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { buf.set(chunk, at); at += chunk.byteLength; }
    return new TextDecoder().decode(buf);
  }
  let raw = "";
  if (res && typeof res.text === "function") raw = await res.text();
  else if (res && typeof res.json === "function") raw = JSON.stringify(await res.json());
  if (raw.length > maxBodyBytes) throw new Error("telegram response too large");
  return raw;
}

/**
 * One Bot API call. Errors are redacted before they leave this function,
 * so a thrown URL or Telegram description cannot carry the bot token.
 */
export async function telegramCall({ fetchImpl = globalThis.fetch, token, method, body = {}, signal, timeoutMs = 35_000, maxBodyBytes = TELEGRAM_MAX_BODY_BYTES } = {}) {
  const secret = String(token || "");
  if (!secret) throw new Error("telegram token missing");
  const linked = callSignal(signal, timeoutMs);
  // The timeout/abort must cover the body read too: cancelling the timer at
  // headers let a slow-drip body hang the poller past timeoutMs forever.
  const aborted = new Promise((_, reject) => {
    const fail = () => reject(new Error("telegram " + method + " timed out or aborted"));
    if (linked.signal.aborted) fail();
    else linked.signal.addEventListener("abort", fail, { once: true });
  });
  let res;
  let raw;
  try {
    res = await Promise.race([fetchImpl(telegramApiUrl(secret, method), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body ?? {}),
      redirect: "manual",
      signal: linked.signal,
    }), aborted]);
    raw = await Promise.race([readBody(res, maxBodyBytes), aborted]);
  } catch (e) {
    throw new Error(redactSecrets(e && e.message ? e.message : String(e), [secret]));
  } finally {
    linked.cancel();
  }
  const safeRaw = redactSecrets(raw, [secret]);
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (!res || res.ok === false || (parsed && parsed.ok === false)) {
    const status = res && res.status;
    const reason = status === 401 || status === 403 ? "unauthorized" : (parsed && parsed.description) || ("telegram " + method + " failed");
    throw new Error(redactSecrets(String(reason), [secret]) || "telegram request failed");
  }
  if (!parsed || parsed.ok !== true) throw new Error(redactSecrets("telegram " + method + " failed", [secret]));
  if (safeRaw.includes(secret)) throw new Error("telegram response leaked a credential");
  return parsed.result;
}

export async function telegramGetUpdates({ fetchImpl, token, offset = 0, timeoutS = 0, signal } = {}) {
  const timeout = Math.max(0, Math.min(50, Math.round(Number(timeoutS) || 0)));
  const result = await telegramCall({
    fetchImpl,
    token,
    method: "getUpdates",
    timeoutMs: (timeout + 10) * 1000,
    signal,
    body: {
      offset: Math.max(0, Math.round(Number(offset) || 0)),
      timeout,
      allowed_updates: ["message", "callback_query"],
    },
  });
  const updates = Array.isArray(result) ? result : [];
  let nextOffset = Math.max(0, Math.round(Number(offset) || 0));
  for (const update of updates) {
    const id = Number(update && update.update_id);
    if (Number.isFinite(id) && id + 1 > nextOffset) nextOffset = id + 1;
  }
  return { updates, nextOffset };
}

/**
 * Prime a fresh poller: drop every pending update (stale backlog from before
 * setup / while the daemon was down) and return the offset to poll from.
 * Bounded batches so a huge backlog cannot loop forever.
 */
export async function telegramPrimeOffset({ fetchImpl, token, signal, maxBatches = 20 } = {}) {
  let offset = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const page = await telegramGetUpdates({ fetchImpl, token, offset, timeoutS: 0, signal });
    offset = page.nextOffset;
    if (!page.updates.length) break;
  }
  return offset;
}

export function telegramSendMessage({ fetchImpl, token, chatId, text, keyboard, signal }) {
  const body = { chat_id: chatId, text: String(text ?? "").slice(0, 4000) };
  if (keyboard) body.reply_markup = keyboard;
  return telegramCall({ fetchImpl, token, method: "sendMessage", body, signal });
}

export function telegramEditMessage({ fetchImpl, token, chatId, messageId, text, signal }) {
  return telegramCall({
    fetchImpl,
    token,
    method: "editMessageText",
    signal,
    body: { chat_id: chatId, message_id: messageId, text: String(text ?? "").slice(0, 4000) },
  });
}

export function telegramAnswerCallback({ fetchImpl, token, callbackId, text, signal }) {
  return telegramCall({
    fetchImpl,
    token,
    method: "answerCallbackQuery",
    signal,
    body: { callback_query_id: callbackId, text: String(text || "").slice(0, 180) },
  });
}

/** Identity ping used by the daemon verifier. The token never appears in the result. */
export async function verifyTelegramToken(token, { fetchImpl = globalThis.fetch, timeoutMs = 8000, checkedAt = new Date().toISOString(), service = "telegram" } = {}) {
  const secret = String(token || "");
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(secret)) {
    return { service, status: "invalid", detail: "Invalid token", checkedAt };
  }
  try {
    const me = await telegramCall({ fetchImpl, token: secret, method: "getMe", body: {}, timeoutMs });
    const who = me && me.username ? "@" + String(me.username).replace(/[^\w]/g, "").slice(0, 64) : "";
    const detail = who ? "Verified as " + who : "Verified";
    const result = { service, status: "verified", detail, checkedAt };
    if (JSON.stringify(result).includes(secret)) return { service, status: "verified", detail: "Verified", checkedAt };
    return result;
  } catch (e) {
    const msg = redactSecrets(e && e.message ? e.message : String(e), [secret]);
    if (/unauthorized|401|403|not found/i.test(msg)) return { service, status: "invalid", detail: "Invalid token", checkedAt };
    return { service, status: "unchecked", detail: "could not reach Telegram", checkedAt };
  }
}
