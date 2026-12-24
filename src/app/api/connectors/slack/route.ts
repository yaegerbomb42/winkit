import fs from "node:fs";
import path from "node:path";
import {
  SLACK_BOT_TOKEN_ENV,
  SLACK_CONNECTOR_ID,
  SLACK_SIGNING_SECRET_ENV,
  SlackThreadSessions,
  createSlackRunReporter,
  parseSlackCommand,
  parseSlackEvent,
  redactConnectorSecretText,
  slackTextChunks,
  slackThreadKey,
  verifySlackRequest,
  type SlackPayload,
  type SlackTask,
} from "@/lib/connectors/slack";
import { bridgeWorkspaceId, localDaemon, localDaemonRequest } from "@/lib/connectors/mcpBridgeServer";
import { jsonResponse, readResponseJsonCapped, readTextCapped, resolveOwner } from "@/lib/server/http";
import { getVault, winkitHome, writePrivateFile } from "@/lib/server/vault";

/**
 * Slack Events API / slash-command webhook.
 *
 * - Requests are authenticated with Slack's `X-Slack-Signature` v0 HMAC over the
 *   raw body (five-minute replay window), never by trusting the payload.
 * - Credentials come from the environment or the same encrypted host vault the
 *   Connectors UI writes (owner `connectors:<workspace>`, item `conn:slack`).
 *   They are never returned to a client or logged.
 * - A Slack thread maps to one Winkit session; mentions/commands dispatch a run
 *   to the *local* daemon and progress/completion is posted back to the thread.
 */

type SlackCredentials = { botToken: string; signingSecret: string };

function fromVault(workspaceId: string, name: string): string {
  try {
    return getVault().get("connectors:" + workspaceId, "item:" + SLACK_CONNECTOR_ID + ":" + name) ?? "";
  } catch {
    return "";
  }
}

/** Vault first (the Connectors UI writes the encrypted host vault), env as operator fallback. Secrets stay in this function. */
function slackCredentials(workspaceId: string): SlackCredentials {
  return {
    botToken: (fromVault(workspaceId, SLACK_BOT_TOKEN_ENV) || process.env[SLACK_BOT_TOKEN_ENV] || "").trim(),
    signingSecret: (fromVault(workspaceId, SLACK_SIGNING_SECRET_ENV) || process.env[SLACK_SIGNING_SECRET_ENV] || "").trim(),
  };
}

const threadsFile = () => path.join(winkitHome(), "slack-threads.json");

function loadThreads(): SlackThreadSessions {
  try {
    return SlackThreadSessions.fromJSON(JSON.parse(fs.readFileSync(threadsFile(), "utf8")));
  } catch {
    return new SlackThreadSessions();
  }
}

function saveThreads(sessions: SlackThreadSessions): void {
  writePrivateFile(threadsFile(), JSON.stringify(sessions.toJSON(), null, 2));
}

/** In-memory idempotency window for Slack's retries (Slack retries a slow webhook). */
const seenEvents = new Set<string>();
function alreadySeen(id: string): boolean {
  if (seenEvents.has(id)) return true;
  seenEvents.add(id);
  if (seenEvents.size > 500) {
    const first = seenEvents.values().next().value;
    if (first) seenEvents.delete(first);
  }
  return false;
}

async function postSlack(creds: SlackCredentials, channelId: string, threadTs: string, text: string): Promise<boolean> {
  if (!creds.botToken) return false;
  // Only real Slack timestamps ("1700000000.123456") are thread roots; a channel
  // pseudo-key from a slash command must post to the channel, not set thread_ts.
  const thread = /^\d+\.\d+$/.test(threadTs) ? threadTs : undefined;
  let delivered = false;
  for (const chunk of slackTextChunks(text)) {
    try {
      const r = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { authorization: "Bearer " + creds.botToken, "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ channel: channelId, ...(thread ? { thread_ts: thread } : {}), text: chunk, unfurl_links: false, unfurl_media: false }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      // Ack echoes one <=2800-char chunk plus metadata; 64KiB is a generous
      // estimate. Never buffer whole: a bad upstream could buffer unbounded.
      const j = (await readResponseJsonCapped(r, 64 * 1024)) as { ok?: boolean };
      delivered = delivered || (r.ok && j.ok === true);
      if (r.status === 401 || r.status === 403) return delivered;
    } catch {
      return delivered;
    }
  }
  return delivered;
}

/** Follows a detached run's SSE stream and relays progress/final text to Slack. */
async function followRunAndPost(runId: string, creds: SlackCredentials, channelId: string, threadTs: string, timeoutMs = 10 * 60_000): Promise<void> {
  const target = await localDaemon();
  if (!target) return;
  const reporter = createSlackRunReporter();
  let response: Response;
  try {
    response = await fetch(target.base + "/runs/" + encodeURIComponent(runId) + "/stream?after=0", {
      headers: { authorization: "Bearer " + target.token, accept: "text/event-stream" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    await postSlack(creds, channelId, threadTs, ":warning: Lost the connection to the Winkit daemon while following the run.");
    return;
  }
  if (!response.ok || !response.body) {
    await postSlack(creds, channelId, threadTs, ":warning: The run finished but its stream was unavailable (" + response.status + ").");
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  let streamFailed = false;
  try {
    while (!ended) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // An event block that never terminates must not buffer without bound.
      if (buffer.length > 1_000_000 && buffer.indexOf("\n\n") < 0) buffer = "";
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        if (/^event:\s*end\s*$/m.test(block)) {
          ended = true;
          break;
        }
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("\n");
        if (!data) continue;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }
        for (const update of reporter.push(event)) {
          // The "on it" ack was already posted by the dispatcher.
          if (update.kind === "started") continue;
          if (update.kind === "progress") await postSlack(creds, channelId, threadTs, update.text);
          if (update.kind === "final") await postSlack(creds, channelId, threadTs, ":white_check_mark: " + update.text);
          if (update.kind === "error") await postSlack(creds, channelId, threadTs, update.text);
        }
      }
    }
  } catch {
    streamFailed = !ended;
  }
  await reader.cancel().catch(() => {});
  if (streamFailed) {
    await postSlack(creds, channelId, threadTs, ":warning: Lost the connection to the Winkit daemon while following the run.");
  }
}

/**
 * Maps the Slack thread to a Winkit session, starts a detached run on the local
 * daemon and relays updates. Thread replies continue the same session.
 */
async function dispatchTask(task: SlackTask, workspaceId: string, creds: SlackCredentials): Promise<void> {
  const key = slackThreadKey(task);
  const sessions = loadThreads();
  if (task.kind === "thread-reply" && !sessions.get(key)) return;
  const { session } = sessions.ensure(key, { workspaceId, channelId: task.channelId, threadTs: task.threadTs });
  saveThreads(sessions);

  const prompt = task.text.slice(0, 8000);
  await postSlack(creds, task.channelId, task.threadTs, ":hourglass_flowing_sand: Winkit is on it… (`" + session.sessionId + "`)");
  const started = await localDaemonRequest("/runs", {
    method: "POST",
    workspaceId,
    timeoutMs: 60_000,
    body: { prompt, sessionId: session.sessionId, provider: { useActiveProfile: true } },
  });
  const runId = started.ok && started.body && typeof (started.body as { runId?: unknown }).runId === "string" ? String((started.body as { runId: string }).runId) : "";
  if (!runId) {
    await postSlack(
      creds,
      task.channelId,
      task.threadTs,
      ":x: Could not start the run: " + (redactConnectorSecretText(started.error ?? "unknown error") || "unknown error") + "\nMake sure the Winkit daemon and workspace VM are running on this machine.",
    );
    return;
  }
  sessions.touch(key, { lastRunId: runId });
  saveThreads(sessions);
  await followRunAndPost(runId, creds, task.channelId, task.threadTs);
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const workspaceId = bridgeWorkspaceId(url.searchParams.get("workspace") || req.headers.get("x-winkit-workspace") || "default");
  const creds = slackCredentials(workspaceId);
  if (!creds.signingSecret) {
    return jsonResponse(503, { error: "The Slack connector is not configured: add the signing secret in Winkit → Settings → Tools → Connectors." });
  }
  // Cap enforced while streaming: this body is read before the signature
  // check, and a chunked request carries no Content-Length to pre-check, so
  // req.text() + a length check afterwards would buffer it whole pre-auth.
  let raw: string;
  try {
    raw = await readTextCapped(req, 1_000_000);
  } catch (err) {
    if (err instanceof Error && err.message === "request too large") return jsonResponse(413, { error: "payload too large" });
    throw err;
  }

  const verified = await verifySlackRequest({
    signingSecret: creds.signingSecret,
    timestamp: req.headers.get("x-slack-request-timestamp"),
    signature: req.headers.get("x-slack-signature"),
    body: raw,
  });
  if (!verified.ok) return jsonResponse(401, { error: "invalid Slack signature", reason: verified.reason });

  // Slack retries unacknowledged deliveries; never run the same task twice.
  if (req.headers.get("x-slack-retry-num")) return jsonResponse(200, { ok: true, retry: true });

  const contentType = req.headers.get("content-type") ?? "";
  let payload: SlackPayload;
  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    payload = parseSlackCommand(Object.fromEntries(new URLSearchParams(raw)));
  } else {
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return jsonResponse(400, { error: "invalid JSON body" });
    }
    payload = parseSlackEvent(body);
  }

  if (payload.type === "url_verification") return jsonResponse(200, { challenge: payload.challenge });
  if (payload.type === "ignored") return jsonResponse(200, { ok: true, ignored: payload.reason });
  if (alreadySeen(payload.task.eventId)) return jsonResponse(200, { ok: true, duplicate: true });
  if (!payload.task.text) return jsonResponse(200, { ok: true, ignored: "empty message" });

  // Acknowledge immediately (Slack's 3s budget), then run in the background.
  void dispatchTask(payload.task, workspaceId, creds).catch(() => {});
  // Slash commands render the response body to the user; Events API acks are ignored.
  if (payload.task.kind === "command") return jsonResponse(200, { response_type: "ephemeral", text: ":hourglass_flowing_sand: Winkit is on it…" });
  return jsonResponse(200, { ok: true });
}

/** Non-secret status for the Integrations panel. */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const url = new URL(req.url);
  const workspaceId = bridgeWorkspaceId(url.searchParams.get("workspace") || req.headers.get("x-winkit-workspace") || "default");
  const creds = slackCredentials(workspaceId);
  return jsonResponse(200, {
    connector: "slack",
    eventEndpoint: "/api/connectors/slack",
    workspaceParam: "workspace",
    bidirectional: true,
    configured: { botToken: !!creds.botToken, signingSecret: !!creds.signingSecret },
  });
}
