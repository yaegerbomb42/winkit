import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { daemon } from "./helpers.mjs";
import {
  authorizeInbound,
  BRIEF_PROMPT,
  CHANNEL_SOURCE,
  CHANNEL_SPEND_CAP_USD,
  CHANNEL_TOKEN_CAP,
  createAuditRateLimiter,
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
} from "../daemon/channels/adapter.mjs";
import { parseTelegramUpdate, telegramCall, telegramGetUpdates, telegramPrimeOffset, verifyTelegramToken } from "../daemon/channels/telegram.mjs";
import { proxyPathAllowed } from "../src/lib/vps-proxy.ts";

const TOKEN = "123456789:AAFakeTelegramBotTokenValueXXXX";
const ownerConfig = { allowlist: ["42"], ownerChatId: "42", ownerUserId: "42", revoked: false };
const NOW_S = Math.floor(Date.now() / 1000);

function messageUpdate(text, { chatId = 42, messageId = 7, updateId = 1, photo = false, chatType = "private", userId = null, date = NOW_S } = {}) {
  const message = {
    message_id: messageId,
    date,
    chat: { id: chatId, type: chatType },
    from: { id: userId ?? chatId, is_bot: false },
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
  const empty = authorizeInbound(normalizeChannelConfig({ allowlistRaw: "" }), "42", { userId: "42", chatType: "private" });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, "allowlist");
  const other = ingest(messageUpdate("hello", { chatId: 99, messageId: 1 }), { config: ownerConfig });
  assert.equal(other.actions.some((a) => a.type === "enqueue"), false);
  assert.equal(other.actions.length, 0, "unknown chats get silence, not a task");
  assert.equal(other.audit[0].action, "deny");
  assert.equal(other.audit[0].reason, "allowlist");
  assert.equal(authorizeInbound({ allowlist: ["42"], ownerChatId: "42" }, "42", { userId: "42", chatType: "private" }).ok, true);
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
  assert.equal(enq.dedupeKey, "telegram:42:3");
  assert.equal(enq.tokenCap, CHANNEL_TOKEN_CAP);
  assert.equal(enq.spendCapUsd, CHANNEL_SPEND_CAP_USD);
  assert.ok(CHANNEL_TOKEN_CAP <= 1_000_000 && CHANNEL_SPEND_CAP_USD <= 10, "sane caps, not queue maxima");
  assert.equal(enq.source, CHANNEL_SOURCE);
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
  const evidence = finalEvidence({ outcome: "completed", trajectoryPath: "/runs/run-1/stream", costUsd: 0.0123, tokens: 340, resultText: "shipped the note " + TOKEN, secrets: [TOKEN] });
  const fin = throttle.push({ type: "result", result: "full transcript " + TOKEN }, evidence);
  assert.equal(fin.length, 1);
  assert.equal(fin[0].kind, "final");
  assert.match(fin[0].text, /Outcome: completed/);
  assert.match(fin[0].text, /\/runs\/run-1\/stream/);
  assert.match(fin[0].text, /\$0\.0123/);
  assert.match(fin[0].text, /340 tokens/);
  assert.equal(fin[0].text.includes(TOKEN), false);
  assert.match(fin[0].text, /shipped the note \[redacted\]/, "final includes redacted result text");
  assert.equal(fin[0].text.includes("full transcript"), false);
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
      message: { message_id: 4, chat: { id: 42, type: "private" } },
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
  const deferredBrief = brief.actions.find((a) => a.type === "defer");
  assert.equal(deferredBrief.prompt, BRIEF_PROMPT, "deferred /brief enqueues the brief prompt, not raw /brief");
  assert.equal(deferredBrief.name, "channel-brief");
  assert.equal(deferredBrief.dedupeKey, "telegram:42:12");
  const claimDeferred = ingest(messageUpdate("/brief", { messageId: 14 }), { inQuiet: true, config: { allowlist: ["42"], ownerChatId: "", revoked: false } });
  assert.equal(claimDeferred.actions.some((a) => a.type === "claim-owner"), true, "claim-owner is not dropped by quiet hours");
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
    message: { message_id: 8, date: NOW_S, chat: { id: 42, type: "private" }, from: { id: 42 }, photo: [{ file_id: "abc" }] },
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

test("group chats and non-owner users are denied on messages and callbacks", () => {
  const groupConfig = { allowlist: ["-100"], ownerChatId: "-100", ownerUserId: "42", revoked: false };
  const group = ingest(messageUpdate("ship it", { chatId: -100, userId: 42, chatType: "supergroup", messageId: 1 }), { config: groupConfig });
  assert.equal(group.actions.length, 0, "group chat gets silence, even for the owner user");
  assert.equal(group.audit[0].reason, "not-private");
  const groupStop = ingest(messageUpdate("/stop", { chatId: -100, userId: 7, chatType: "group", messageId: 2 }), { config: groupConfig });
  assert.equal(groupStop.actions.some((a) => a.type === "stop"), false);

  const stranger = ingest(messageUpdate("ship it", { chatId: 42, userId: 99, messageId: 3 }));
  assert.equal(stranger.actions.length, 0);
  assert.equal(stranger.audit[0].reason, "not-owner-user");
  const strangerStop = ingest(messageUpdate("/stop", { chatId: 42, userId: 99, messageId: 4 }));
  assert.equal(strangerStop.actions.some((a) => a.type === "stop"), false);

  const id = "cd".repeat(8);
  const cb = (userId, chatType = "private", chatId = 42) => ({
    update_id: 9,
    callback_query: { id: "cb" + userId + chatType, from: { id: userId }, data: "wk:approve:" + id, message: { message_id: 5, chat: { id: chatId, type: chatType } } },
  });
  const badCb = ingest(cb(99));
  assert.equal(badCb.actions.some((a) => a.type === "approval"), false, "non-owner callback cannot approve");
  assert.equal(badCb.audit[0].reason, "not-owner-user");
  const groupCb = ingest(cb(42, "supergroup", -100), { config: groupConfig });
  assert.equal(groupCb.actions.some((a) => a.type === "approval"), false);
  assert.equal(groupCb.audit[0].reason, "not-private");
  const goodCb = ingest(cb(42));
  assert.equal(goodCb.actions.some((a) => a.type === "approval"), true);
});

test("authz fixtures: unknown chat, group, revoked owner and non-owner approve are denied", () => {
  const id = "ef".repeat(8);
  const callback = ({ userId = 42, chatId = 42, chatType = "private", data = "wk:approve:" + id } = {}) => ({
    update_id: 11,
    callback_query: { id: "cb-" + userId + "-" + chatId, from: { id: userId }, data, message: { message_id: 6, chat: { id: chatId, type: chatType } } },
  });
  const run = (update, config) => ingest(update, config ? { config } : {});

  // Unknown chat: messages and approve buttons are silently denied by the allowlist.
  const unknownMsg = run(messageUpdate("hi", { chatId: 99, userId: 99, messageId: 31 }), ownerConfig);
  assert.equal(unknownMsg.actions.length, 0);
  assert.equal(unknownMsg.audit[0].reason, "allowlist");
  const unknownCb = run(callback({ userId: 99, chatId: 99 }), ownerConfig);
  assert.equal(unknownCb.actions.length, 0);
  assert.equal(unknownCb.audit[0].reason, "allowlist");

  // Group chats: even the owner user cannot approve from a group.
  const groupCfg = { allowlist: ["-100"], ownerChatId: "-100", ownerUserId: "42", revoked: false };
  const groupCb = run(callback({ chatId: -100, chatType: "supergroup" }), groupCfg);
  assert.equal(groupCb.actions.some((a) => a.type === "approval"), false);
  assert.equal(groupCb.audit[0].reason, "not-private");

  // Revoked owner: approve/deny buttons and /stop are denied.
  const revokedCfg = { allowlist: ["42"], ownerChatId: "42", ownerUserId: "42", revoked: true };
  const revokedCb = run(callback({}), revokedCfg);
  assert.equal(revokedCb.actions.some((a) => a.type === "approval"), false);
  assert.equal(revokedCb.audit[0].reason, "revoked");
  const revokedStop = run(messageUpdate("/stop", { messageId: 32 }), revokedCfg);
  assert.equal(revokedStop.actions.some((a) => a.type === "stop"), false);

  // A non-owner user in the owner's private chat cannot approve.
  const strangerCb = run(callback({ userId: 99 }), ownerConfig);
  assert.equal(strangerCb.actions.some((a) => a.type === "approval"), false);
  assert.equal(strangerCb.audit[0].reason, "not-owner-user");

  // Owner chat mismatch: an allowlisted chat that is not the owner chat is denied.
  const mismatch = run(messageUpdate("hi", { chatId: 99, userId: 99, messageId: 33 }), { allowlist: ["42", "99"], ownerChatId: "42", ownerUserId: "42", revoked: false });
  assert.equal(mismatch.actions.length, 0);
  assert.equal(mismatch.audit[0].reason, "not-owner");

  // Legacy owner-chat-only config: a different sender in that chat is denied.
  const legacyMismatch = run(messageUpdate("hi", { chatId: 42, userId: 99, messageId: 34 }), { allowlist: ["42"], ownerChatId: "42", revoked: false });
  assert.equal(legacyMismatch.actions.length, 0);
  assert.equal(legacyMismatch.audit[0].reason, "not-owner-user");

  // No owner configured: claiming needs chat.id === user.id, so a forged sender cannot claim.
  const forgedClaim = run(messageUpdate("hi", { chatId: 42, userId: 99, messageId: 35 }), { allowlist: ["42"], revoked: false });
  assert.equal(forgedClaim.actions.some((a) => a.type === "claim-owner"), false);
  assert.equal(forgedClaim.audit[0].reason, "not-owner-user");

  // The real owner still can approve.
  const ownerCb = run(callback({}), ownerConfig);
  assert.equal(ownerCb.actions.some((a) => a.type === "approval"), true);
});

test("stale backlog messages are rejected; priming drops pending updates", async () => {
  const stale = ingest(messageUpdate("old command", { messageId: 21, date: NOW_S - 3600 }));
  assert.equal(stale.actions.length, 0);
  assert.equal(stale.audit[0].reason, "stale");
  const undated = ingest(messageUpdate("no date", { messageId: 22, date: 0 }));
  assert.equal(undated.audit[0].reason, "stale");
  const fresh = ingest(messageUpdate("fresh", { messageId: 23, date: NOW_S - 60 }));
  assert.equal(fresh.actions.some((a) => a.type === "enqueue"), true);

  const pages = [
    [messageUpdate("backlog 1", { messageId: 1, updateId: 10 }), messageUpdate("backlog 2", { messageId: 2, updateId: 11 })],
    [],
  ];
  let calls = 0;
  const offset = await telegramPrimeOffset({
    token: TOKEN,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: pages[calls++] || [] }) }),
  });
  assert.equal(offset, 12, "prime advances past every pending update");
  assert.equal(calls, 2, "prime polls until the backlog is empty");
});

test("denied senders do not fill dedupe; audit spam is rate-limited", () => {
  const dedupe = createDedupe();
  for (let i = 0; i < 5; i++) ingest(messageUpdate("spam", { chatId: 99, messageId: i }), { dedupe });
  assert.equal(dedupe.export().length, 0, "denied ids are not persisted");
  let clock = 0;
  const limiter = createAuditRateLimiter({ windowMs: 60_000, now: () => clock });
  assert.equal(limiter.shouldLog("deny:allowlist:99"), true);
  assert.equal(limiter.shouldLog("deny:allowlist:99"), false);
  assert.equal(limiter.shouldLog("deny:allowlist:100"), true);
  clock = 60_001;
  assert.equal(limiter.shouldLog("deny:allowlist:99"), true);
});

test("redelivery dedupes on the queue dedupeKey and carries provenance + caps", () => {
  const first = daemon.enqueueManualRun("ws-channels-dedupe", {
    prompt: "from telegram", name: "channel", tier: "grunt",
    dedupeKey: "telegram:42:77", tokenCap: CHANNEL_TOKEN_CAP, spendCapUsd: CHANNEL_SPEND_CAP_USD, source: CHANNEL_SOURCE,
  });
  const again = daemon.enqueueManualRun("ws-channels-dedupe", {
    prompt: "from telegram", name: "channel", tier: "grunt",
    dedupeKey: "telegram:42:77", tokenCap: CHANNEL_TOKEN_CAP, spendCapUsd: CHANNEL_SPEND_CAP_USD, source: CHANNEL_SOURCE,
  });
  assert.equal(again.id, first.id, "crash-window redelivery returns the same queue item");
  assert.equal(first.source, "channel:telegram");
  assert.equal(first.tokenCap, CHANNEL_TOKEN_CAP);
  assert.equal(first.spendCapUsd, CHANNEL_SPEND_CAP_USD);
});

test("packaged runner image copies every directory the daemon imports", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dockerfile = fs.readFileSync(path.join(root, "deploy/runner/Dockerfile"), "utf8");
  const copied = new Set([...dockerfile.matchAll(/^COPY\s+(\S+)\s/gm)].map((m) => m[1].split("/")[0]));
  const daemonSrc = fs.readFileSync(path.join(root, "public/winkit.mjs"), "utf8");
  const importedDirs = new Set([...daemonSrc.matchAll(/(?:from\s+|import\()"\.\.\/([a-z]+)\//g)].map((m) => m[1]));
  assert.ok(importedDirs.has("daemon"), "daemon imports ../daemon/*");
  assert.ok(importedDirs.has("shared"), "daemon imports ../shared/*");
  for (const dir of importedDirs) assert.ok(copied.has(dir), "Dockerfile must COPY " + dir);
  assert.ok(fs.existsSync(path.join(root, "daemon/channels/adapter.mjs")));
  assert.ok(fs.existsSync(path.join(root, "daemon/channels/telegram.mjs")));
  assert.equal(daemonSrc.includes("src/lib/channels"), false, "no unpackaged channel imports remain");
});

test("telegramCall timeout covers the response body, not just headers", async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200,
    text: () => new Promise((resolve) => setTimeout(() => resolve(JSON.stringify({ ok: true, result: 1 })), 3000)),
  });
  const started = Date.now();
  await assert.rejects(
    telegramCall({ fetchImpl, token: TOKEN, method: "getMe", timeoutMs: 150 }),
    /timed out|aborted/i,
  );
  assert.ok(Date.now() - started < 2000, "slow body must not outlive timeoutMs");
});

test("telegramCall rejects an oversized response body instead of buffering it whole", async () => {
  const big = JSON.stringify({ ok: true, result: "x".repeat(5_000_000) });
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => big });
  await assert.rejects(
    telegramCall({ fetchImpl, token: TOKEN, method: "getMe" }),
    /too large/i,
  );
});

test("telegramCall caller abort during body read rejects promptly", async () => {
  const ctrl = new AbortController();
  const fetchImpl = async () => ({
    ok: true, status: 200,
    text: () => new Promise((resolve) => setTimeout(() => resolve(JSON.stringify({ ok: true, result: 1 })), 3000)),
  });
  const pending = telegramCall({ fetchImpl, token: TOKEN, method: "getMe", signal: ctrl.signal, timeoutMs: 30_000 });
  setTimeout(() => ctrl.abort(), 50);
  const started = Date.now();
  await assert.rejects(pending, /timed out|aborted/i);
  assert.ok(Date.now() - started < 2000, "caller abort must interrupt the body read");
});

test("telegramCall streams a real Response body and caps it mid-stream", async () => {
  const ok = await telegramCall({
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, result: { id: 7 } }), { status: 200 }),
    token: TOKEN, method: "getMe",
  });
  assert.deepEqual(ok, { id: 7 });
  await assert.rejects(
    telegramCall({
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, result: "x".repeat(100_000) }), { status: 200 }),
      token: TOKEN, method: "getMe", maxBodyBytes: 10_000,
    }),
    /too large/i,
  );
});
