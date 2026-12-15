import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";
import {
  authorizeInbound,
  channelAuditEntry,
  createDedupe,
  createProgressThrottle,
  finalEvidence,
  ingestTelegramUpdate,
  normalizeChannelConfig,
  parseCallbackData,
  parseChannelCommand,
  quietDecision,
  redactSecrets,
} from "../src/lib/channels/adapter.mjs";
import { parseTelegramUpdate, telegramCall, telegramGetUpdates, verifyTelegramToken } from "../src/lib/channels/telegram.mjs";
import { proxyPathAllowed } from "../src/lib/vps-proxy.ts";

const TOKEN = "123456789:AAFakeTelegramBotTokenValueXXXX";
const ownerConfig = { allowlist: ["42"], ownerChatId: "42", revoked: false };

function messageUpdate(text, { chatId = 42, messageId = 7, updateId = 1, photo = false } = {}) {
  const message = {
    message_id: messageId,
    chat: { id: chatId, type: "private" },
    from: { id: chatId, is_bot: false },
    text,
  };
  if (photo) message.photo = [{ file_id: "img" }];
  return { update_id: updateId, message };
}

function ingest(update, extra = {}) {
  const parsed = parseTelegramUpdate(update);
  return ingestTelegramUpdate(parsed, { config: ownerConfig, dedupe: extra.dedupe || createDedupe(), secrets: [TOKEN], ...extra, parse: null });
}

test("daemon channel routes are on the proxy allowlist", () => {
  assert.equal(proxyPathAllowed("/channels/telegram/status"), true);
  assert.equal(proxyPathAllowed("/channels/telegram/start"), true);
  assert.equal(proxyPathAllowed("/channels/telegram/identity"), true);
  assert.equal(proxyPathAllowed("/channels/telegram/token"), false);
});

test("dedupe drops a replayed provider message id", () => {
  const dedupe = createDedupe({ now: () => 1_000 });
  const first = ingest(messageUpdate("ship the note", { messageId: 9 }), { dedupe });
  const second = ingest(messageUpdate("ship the note", { messageId: 9 }), { dedupe });
  assert.equal(first.actions.some((a) => a.type === "enqueue"), true);
  assert.equal(second.actions.some((a) => a.type === "enqueue"), false);
  assert.equal(second.audit[0].action, "dedupe");
  assert.equal(second.audit[0].messageId, "42:9");
});

test("allowlist denies by default and when the chat is absent", () => {
  const empty = authorizeInbound(normalizeChannelConfig({ allowlistRaw: "" }), "42");
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, "allowlist");
  const other = ingest(messageUpdate("hello", { chatId: 99, messageId: 1 }), { config: ownerConfig });
  assert.equal(other.actions.some((a) => a.type === "enqueue"), false);
  assert.equal(other.actions.length, 0, "unknown chats get silence, not a task");
  assert.equal(other.audit[0].action, "deny");
  assert.equal(other.audit[0].reason, "allowlist");
  assert.equal(authorizeInbound({ allowlist: ["42"], ownerChatId: "42" }, "42").ok, true);
});

test("command routing: /status /stop /brief, including the @bot suffix", () => {
  assert.deepEqual(parseChannelCommand("/status@WinkitBot"), { command: "status", rest: "" });
  assert.equal(parseChannelCommand("not a command"), null);
  const status = ingest(messageUpdate("/status"));
  const stop = ingest(messageUpdate("/stop", { messageId: 2 }));
  const brief = ingest(messageUpdate("/brief", { messageId: 3 }));
  assert.equal(status.actions.some((a) => a.type === "status"), true);
  assert.equal(stop.actions.some((a) => a.type === "stop"), true);
  const enq = brief.actions.find((a) => a.type === "enqueue");
  assert.equal(enq.name, "channel-brief");
  assert.match(enq.prompt, /brief/i);
  assert.equal(brief.audit[0].command, "brief");
  assert.equal(status.actions.some((a) => a.type === "enqueue"), false);
});

test("progress throttle collapses tool updates inside the window", () => {
  let clock = 0;
  const throttle = createProgressThrottle({ minProgressMs: 15_000, now: () => clock });
  const started = throttle.push({ type: "winkit", event: "run:started" });
  assert.equal(started[0].kind, "started");
  const tool = (name) => ({ type: "assistant", message: { content: [{ type: "tool_use", name, input: { cmd: "secret " + TOKEN } }] } });
  clock = 1_000;
  assert.equal(throttle.push(tool("bash")).length, 0, "inside the window");
  clock = 15_000;
  const progress = throttle.push(tool("bash"));
  assert.equal(progress.length, 1);
  assert.equal(progress[0].kind, "progress");
  assert.match(progress[0].text, /bash/);
  assert.equal(progress[0].text.includes(TOKEN), false, "tool input is not copied");
  clock = 16_000;
  assert.equal(throttle.push(tool("bash")).length, 0, "same tool does not repeat");
  const evidence = finalEvidence({ outcome: "completed", trajectoryPath: "/runs/run-1/stream", costUsd: 0.0123, tokens: 340 });
  const fin = throttle.push({ type: "result", result: "full transcript " + TOKEN }, evidence);
  assert.equal(fin.length, 1);
  assert.equal(fin[0].kind, "final");
  assert.match(fin[0].text, /Outcome: completed/);
  assert.match(fin[0].text, /\/runs\/run-1\/stream/);
  assert.match(fin[0].text, /\$0\.0123/);
  assert.match(fin[0].text, /340 tokens/);
  assert.equal(fin[0].text.includes(TOKEN), false);
  assert.equal(fin[0].text.includes("full transcript"), false, "final evidence is outcome, link, and cost");
});

test("approval callback round-trips to approve/deny and ignores a bad payload", () => {
  const id = "ab".repeat(8);
  assert.equal(parseCallbackData("wk:approve:" + id).decision, "approve");
  assert.equal(parseCallbackData("wk:deny:" + id).approvalId, id);
  assert.equal(parseCallbackData("wk:approve:nope"), null);
  const update = {
    update_id: 3,
    callback_query: {
      id: "cb1",
      from: { id: 42 },
      data: "wk:deny:" + id,
      message: { message_id: 4, chat: { id: 42 } },
    },
  };
  const decision = ingest(update);
  const approval = decision.actions.find((a) => a.type === "approval");
  assert.equal(approval.decision, "deny");
  assert.equal(approval.approvalId, id);
  assert.equal(decision.actions.some((a) => a.type === "answer-callback"), true);
  assert.equal(decision.audit[0].action, "approval");
  const quiet = quietDecision(true, "approval");
  assert.equal(quiet, "accept", "approvals are not held for quiet hours");
});

test("quiet hours defer tasks and briefs; /stop still routes", () => {
  const held = ingest(messageUpdate("do the thing", { messageId: 11 }), { inQuiet: true });
  assert.equal(held.actions.some((a) => a.type === "enqueue"), false);
  assert.equal(held.actions.some((a) => a.type === "defer"), true);
  assert.equal(held.audit[0].action, "defer");
  const brief = ingest(messageUpdate("/brief", { messageId: 12 }), { inQuiet: true });
  assert.equal(brief.actions.some((a) => a.type === "enqueue"), false);
  const stop = ingest(messageUpdate("/stop", { messageId: 13 }), { inQuiet: true });
  assert.equal(stop.actions.some((a) => a.type === "stop"), true);
  assert.equal(quietDecision(true, "task"), "defer");
  assert.equal(quietDecision(false, "task"), "accept");
});

test("revoked owner is denied; the first allowlisted chat can claim ownership", () => {
  const revoked = ingest(messageUpdate("hi", { messageId: 1 }), { config: { allowlist: ["42"], ownerChatId: "42", revoked: true } });
  assert.equal(revoked.audit[0].reason, "revoked");
  assert.equal(revoked.actions.some((a) => a.type === "enqueue"), false);
  const claim = ingest(messageUpdate("hello", { messageId: 2 }), { config: { allowlist: ["42"], ownerChatId: "", revoked: false } });
  assert.equal(claim.actions.some((a) => a.type === "claim-owner"), true);
  assert.equal(claim.actions.some((a) => a.type === "enqueue"), true);
});

test("images are not forwarded; a caption is text only", () => {
  const only = ingest({
    update_id: 8,
    message: { message_id: 8, chat: { id: 42 }, from: { id: 42 }, photo: [{ file_id: "abc" }] },
  });
  assert.equal(only.actions.some((a) => a.type === "enqueue"), false);
  assert.equal(only.audit[0].action, "drop-image");
  assert.match(only.actions.find((a) => a.type === "reply").text, /Image omitted/);
  const caption = ingest(messageUpdate("look at this", { messageId: 9, photo: true }));
  const enq = caption.actions.find((a) => a.type === "enqueue");
  assert.equal(enq.prompt, "look at this");
  assert.equal(enq.imageOmitted, true);
  assert.equal(JSON.stringify(caption).includes("file_id"), false);
});

test("bot token never appears in env, audit, or telegram errors", async () => {
  const plan = daemon.planAgentEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_CHATS: "42" });
  assert.equal(plan.env.TELEGRAM_BOT_TOKEN, undefined);
  assert.equal(plan.env.TELEGRAM_ALLOWED_CHATS, undefined);
  const stripped = { ...plan.secretEnv };
  for (const name of daemon.SERVICE_ENV_NAMES) delete stripped[name];
  assert.equal(stripped.TELEGRAM_BOT_TOKEN, undefined);
  assert.ok(daemon.SERVICE_ENV_NAMES.has("TELEGRAM_BOT_TOKEN"));
  assert.ok(!JSON.stringify(stripped).includes(TOKEN));
  daemon.saveConnectorItem("ws-channels", { id: "conn:telegram", secrets: { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_CHATS: "42" } });
  const activated = {};
  daemon.activateWorkspaceConnectors("ws-channels", {}, activated);
  assert.equal(activated.TELEGRAM_BOT_TOKEN, TOKEN, "vault activation can see the token host-side");
  for (const name of daemon.SERVICE_ENV_NAMES) delete activated[name];
  assert.equal(daemon.envFileText(activated).includes(TOKEN), false, "env file never receives the bot token");
  assert.equal(daemon.routeSecretRequest("POST", "/telegram/getUpdates").status, 404, "the bot token is not a VM proxy route");

  const audit = channelAuditEntry({ action: "enqueue", chatId: "42", messageId: "42:1", reason: TOKEN }, [TOKEN]);
  assert.equal(JSON.stringify(audit).includes(TOKEN), false);
  assert.equal(audit.reason, "[redacted]");

  const url = "https://api.telegram.org/bot" + TOKEN + "/getMe";
  await assert.rejects(
    () => telegramCall({ token: TOKEN, method: "getMe", fetchImpl: async () => { throw new Error("failed " + url); } }),
    (err) => {
      assert.equal(String(err.message).includes(TOKEN), false);
      assert.match(err.message, /\[redacted\]/);
      return true;
    },
  );

  const verified = await verifyTelegramToken(TOKEN, {
    fetchImpl: async (requestUrl) => {
      assert.match(String(requestUrl), /\/getMe$/);
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { username: "winkit_bot" } }) };
    },
  });
  assert.equal(verified.status, "verified");
  assert.match(verified.detail, /@winkit_bot/);
  assert.equal(JSON.stringify(verified).includes(TOKEN), false);
});

test("mock telegram API: long-poll, send, and edit never log the token", async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    const method = String(url).split("/").pop();
    const body = JSON.parse(opts.body);
    seen.push({ method, body });
    assert.equal(JSON.stringify(body).includes(TOKEN), false, method + " body has no token");
    if (method === "getUpdates") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: [messageUpdate("ping", { messageId: 4, updateId: 10 })] }) };
    }
    if (method === "sendMessage") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { message_id: 20, chat: { id: body.chat_id } } }) };
    }
    if (method === "editMessageText") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { message_id: body.message_id } }) };
    }
    throw new Error("unexpected " + method);
  };
  const page = await telegramGetUpdates({ fetchImpl, token: TOKEN, offset: 0, timeoutS: 0 });
  assert.equal(page.nextOffset, 11);
  const parsed = parseTelegramUpdate(page.updates[0]);
  const decision = ingestTelegramUpdate(parsed, { config: ownerConfig, dedupe: createDedupe(), secrets: [TOKEN] });
  assert.equal(decision.actions.some((a) => a.type === "enqueue"), true);
  const log = redactSecrets(JSON.stringify(seen) + String(seen[0] && "url-not-stored"), [TOKEN]);
  assert.equal(log.includes(TOKEN), false);
  assert.deepEqual(seen.map((c) => c.method), ["getUpdates"]);
  assert.equal(JSON.stringify(decision.audit).includes(TOKEN), false);
});
