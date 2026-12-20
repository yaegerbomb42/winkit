import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const { usageForDay } = await import("../daemon/runs/scheduler.mjs");
const src = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");

/* 1. Approval-gate semantic equivalents (body-aware) */

test("gate: github GraphQL mutations gate, queries do not", () => {
  const q = JSON.stringify({ query: "query { viewer { login } }" });
  assert.equal(daemon.proxyApprovalAction("github", "POST", "/graphql", q), null, "read query ungated");
  const merge = JSON.stringify({ query: "mutation { mergePullRequest(input:{pullRequestId:\"x\"}) { pullRequest { merged } } }" });
  assert.equal(daemon.proxyApprovalAction("github", "POST", "/graphql", merge), "pr.merge");
  const issue = JSON.stringify({ query: "mutation { createIssue(input:{repositoryId:\"r\",title:\"t\"}) { issue { id } } }" });
  assert.equal(daemon.proxyApprovalAction("github", "POST", "/graphql", issue), "issue.create");
  const pr = JSON.stringify({ query: "mutation { createPullRequest(input:{}) { pullRequest { id } } }" });
  assert.equal(daemon.proxyApprovalAction("github", "POST", "/graphql", pr), "pr.create");
  const other = JSON.stringify({ query: "mutation { deleteIssue(input:{issueId:\"x\"}) { clientMutationId } }" });
  assert.ok(daemon.APPROVAL_GATED_ACTIONS.has(daemon.proxyApprovalAction("github", "POST", "/graphql", other)), "unknown mutation deny-by-default gated");
  assert.ok(daemon.proxyApprovalAction("github", "POST", "/graphql", "not json"), "unparseable graphql POST gated");
  assert.ok(daemon.proxyApprovalAction("github", "POST", "/graphql"), "body-less graphql POST gated");
  // A query mentioning the word mutation in a string/field must not be the bypass inverse:
  // operation type is what counts; a plain query stays ungated.
  assert.equal(daemon.proxyApprovalAction("github", "GET", "/graphql", merge), null, "GET never gates");
});

test("gate: gmail batchModify/modify adding TRASH is email.delete; other labels ungated", () => {
  const trash = JSON.stringify({ ids: ["1"], addLabelIds: ["TRASH"] });
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/batchModify", trash), "email.delete");
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/abc/modify", JSON.stringify({ addLabelIds: ["TRASH"] })), "email.delete");
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/threads/abc/trash", "{}"), "email.delete");
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/batchModify", JSON.stringify({ ids: ["1"], addLabelIds: ["STARRED"], removeLabelIds: ["INBOX"] })), null);
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/batchModify", "garbage"), "email.delete", "unparseable batchModify deny-by-default");
});

test("gate: gdrive trashed:true and gcal status:cancelled are deletes; benign PATCH ungated", () => {
  assert.equal(daemon.proxyApprovalAction("gdrive", "PATCH", "/drive/v3/files/abc", JSON.stringify({ trashed: true })), "drive.delete");
  assert.equal(daemon.proxyApprovalAction("gdrive", "PUT", "/drive/v3/files/abc", JSON.stringify({ trashed: true })), "drive.delete");
  assert.equal(daemon.proxyApprovalAction("gdrive", "PATCH", "/drive/v3/files/abc", JSON.stringify({ name: "x", trashed: false })), null);
  assert.equal(daemon.proxyApprovalAction("gcal", "PATCH", "/calendar/v3/calendars/primary/events/abc", JSON.stringify({ status: "cancelled" })), "calendar.delete");
  assert.equal(daemon.proxyApprovalAction("gcal", "PUT", "/calendar/v3/calendars/primary/events/abc", JSON.stringify({ status: "cancelled" })), "calendar.delete");
  assert.equal(daemon.proxyApprovalAction("gcal", "PATCH", "/calendar/v3/calendars/primary/events/abc", JSON.stringify({ summary: "x", status: "confirmed" })), null);
  assert.equal(daemon.proxyApprovalAction("gcal", "GET", "/calendar/v3/calendars/primary/events/abc"), null);
});

test("gate: slack chat.postEphemeral gates like postMessage (any method)", () => {
  assert.equal(daemon.proxyApprovalAction("slack", "POST", "/api/chat.postEphemeral", "{}"), "slack.post");
  assert.equal(daemon.proxyApprovalAction("slack", "GET", "/api/chat.postMessage"), "slack.post", "GET form of a write still gates");
  assert.equal(daemon.proxyApprovalAction("slack", "POST", "/api/conversations.list", "{}"), null, "reads ungated");
});

test("gate: canonical approval text can mint grants for the new equivalents", () => {
  assert.ok(daemon.canonicalApprovalActions("curl chat.postEphemeral").includes("slack.post"));
  assert.ok(daemon.canonicalApprovalActions("messages/batchModify addLabelIds TRASH").includes("email.delete"));
  assert.ok(daemon.canonicalApprovalActions("mutation { mergePullRequest }").includes("pr.merge"));
});

/* 2. Attachment symlink overwrite */

test("attachments: planted symlink target is rejected and victim untouched", () => {
  const base = tmp("winkit-attach-");
  const uploads = path.join(base, "uploads");
  fs.mkdirSync(uploads);
  const victim = path.join(base, "victim.txt");
  fs.writeFileSync(victim, "original");
  fs.symlinkSync(victim, path.join(uploads, "evil.txt"));
  assert.throws(() => daemon.writeAttachmentFile(uploads, uploads, "evil.txt", Buffer.from("pwned").toString("base64")), /symlink/i);
  assert.equal(fs.readFileSync(victim, "utf8"), "original");
});

test("attachments: symlinked upload subdir escaping base is rejected; normal write works", () => {
  const base = tmp("winkit-attach2-");
  const uploads = path.join(base, "uploads");
  const outside = path.join(base, "outside");
  fs.mkdirSync(uploads); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(uploads, "run1"));
  assert.throws(() => daemon.writeAttachmentFile(uploads, path.join(uploads, "run1"), "a.txt", Buffer.from("x").toString("base64")));
  assert.equal(fs.existsSync(path.join(outside, "a.txt")), false);
  const name = daemon.writeAttachmentFile(uploads, uploads, "../a.txt", Buffer.from("hello").toString("base64"));
  assert.equal(name, "a.txt");
  assert.equal(fs.readFileSync(path.join(uploads, "a.txt"), "utf8"), "hello");
  // Overwriting a regular file (re-upload same name) still works.
  daemon.writeAttachmentFile(uploads, uploads, "a.txt", Buffer.from("bye").toString("base64"));
  assert.equal(fs.readFileSync(path.join(uploads, "a.txt"), "utf8"), "bye");
});

/* 3. brain/state + VNC authz */

test("brain/state: namespace-filtered snapshot, route behind auth", () => {
  const entries = [["default", { v: 1 }], ["other", { v: 2 }]];
  assert.equal(daemon.brainStateSnapshot(null, entries).latest.v, 2, "operator sees latest");
  assert.equal(daemon.brainStateSnapshot("default", entries).latest.v, 1, "scoped session only its workspace");
  assert.equal(daemon.brainStateSnapshot("nope", entries).latest, null);
  const authGate = src.indexOf("const auth = authenticate(req);\n    if (!auth) return json(res, 401");
  const brain = src.indexOf('"/brain/state"');
  assert.ok(authGate > 0 && brain > authGate, "brain/state handler must sit after the auth gate");
});

test("vnc view: ticket or namespace-matching auth only", () => {
  assert.equal(daemon.vncViewAllowed({ ticketOk: true, auth: null, workspaceId: "a" }), true);
  assert.equal(daemon.vncViewAllowed({ ticketOk: false, auth: { namespace: "a" }, workspaceId: "a" }), true);
  assert.equal(daemon.vncViewAllowed({ ticketOk: false, auth: { namespace: "b" }, workspaceId: "a" }), false, "other-namespace session cannot view (or learn vncPassword)");
  assert.equal(daemon.vncViewAllowed({ ticketOk: false, auth: null, workspaceId: "a" }), false);
  assert.equal(daemon.vncViewAllowed({ ticketOk: false, auth: { namespace: null }, workspaceId: "a" }), true, "operator unbound");
});

/* 4. Queue cancel accounting exactly once */

const storeOf = (queue) => ({ version: 1, pausedAll: false, schedules: [], queue, watchers: [], briefs: [], proactive: {}, activity: {}, usage: {} });
const job = (id, over = {}) => ({ id, workspaceId: "default", scheduleId: null, trigger: "manual", prompt: "hi", status: "running", runId: "run-1", tokensUsed: 0, cacheTokens: 0, costUsd: 0, costKnown: true, enqueuedAt: 0, startedAt: 0, finishedAt: null, ...over });

test("queue: cancel of running job records late accounting exactly once, keeps stopped", () => {
  const store = storeOf([job("q-cancel1", { status: "stopped", finishedAt: 2000, accountingPending: true })]);
  const out = daemon.finishQueueItem(store, "q-cancel1", { status: "done", runId: "run-1", tokensUsed: 500, cacheTokens: 50, costUsd: 1.5, costKnown: true }, 3000);
  assert.equal(out.status, "stopped", "terminal-by-cancel status not overwritten");
  assert.equal(out.tokensUsed, 500);
  assert.equal(out.usageRecorded, true);
  let usage = usageForDay(store, "default", 3000);
  assert.equal(usage.jobs, 1); assert.equal(usage.tokens, 500); assert.equal(usage.costUsd, 1.5);
  // Second late finish (retry / reconcile) must not double-count.
  daemon.finishQueueItem(store, "q-cancel1", { status: "done", tokensUsed: 500, costUsd: 1.5 }, 3001);
  usage = usageForDay(store, "default", 3000);
  assert.equal(usage.jobs, 1); assert.equal(usage.tokens, 500);
});

test("queue: normal finish marks usageRecorded; cancelled-before-run records nothing", () => {
  const store = storeOf([job("q-normal1")]);
  const done = daemon.finishQueueItem(store, "q-normal1", { status: "done", tokensUsed: 10, costUsd: 0.1 }, 3000);
  assert.equal(done.usageRecorded, true);
  const store2 = storeOf([job("q-queued1", { status: "cancelled", finishedAt: 2000, runId: null })]);
  daemon.finishQueueItem(store2, "q-queued1", { status: "done", tokensUsed: 500, costUsd: 1 }, 3000);
  assert.equal(usageForDay(store2, "default", 3000).jobs, 0, "never-ran cancellation has no accounting to record");
});

test("queue: accounting flags survive scheduler-store normalization (persisted)", () => {
  const store = daemon.normalizeSchedulerStore({ queue: [job("q-persist1", { status: "stopped", finishedAt: 2000, accountingPending: true, usageRecorded: false })] }, 4000, process.pid, {});
  const item = store.queue.find((q) => q.id === "q-persist1");
  assert.equal(item.accountingPending, true);
  assert.equal(item.usageRecorded, false);
});

test("gate wiring: secret proxy handler 403s body-gated equivalents without a grant", async () => {
  const handler = daemon.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "t", github: "gh", gmail: "{}", slack: "xoxb" }),
    approvalGate: () => false,
  });
  const call = async (url, body) => {
    let status = 0;
    const req = { method: "POST", url, headers: { "x-winkit-proxy-token": "t" },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(body); } };
    const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, end() {}, on() {} };
    await handler(req, res);
    return status;
  };
  assert.equal(await call("/github/graphql", JSON.stringify({ query: "mutation { deleteIssue(input:{}) { clientMutationId } }" })), 403);
  assert.equal(await call("/gmail/gmail/v1/users/me/messages/batchModify", JSON.stringify({ ids: ["1"], addLabelIds: ["TRASH"] })), 403);
  assert.equal(await call("/slack/chat.postEphemeral", "{}"), 403);
});
