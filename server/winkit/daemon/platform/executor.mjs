// Bridges platform approvals/connectors to the daemon's host-side connector
// executor and vault storage. Kept free of public/winkit.mjs imports so it can
// be unit-tested offline; the caller injects executeConnectorAction.
//
// Registry connector ids (github, gmail, calendar, drive, slack, search, media)
// are mapped to the daemon's connector item ids (conn:*) and vault secret names.

export const CONNECTOR_ITEM_IDS = Object.freeze({
  github: "conn:github",
  gmail: "conn:gmail",
  calendar: "conn:gcal",
  drive: "conn:gdrive",
  slack: "conn:slack",
  search: "conn:web",
  media: null,
});

/**
 * Maps a validated connect request ({ token } / { clientId, clientSecret, refreshToken } / …)
 * into the `saveConnectorItem(workspaceId, body)` shape. Never returns or logs input secrets
 * anywhere except the returned `secrets` map.
 */
export function connectorConnectBody(connectorId, payload = {}) {
  const itemId = CONNECTOR_ITEM_IDS[connectorId];
  if (itemId === null) return { local: true, connectorId, note: "runs locally; no credentials required" };
  if (!itemId) return null;
  const p = payload && typeof payload === "object" ? payload : {};
  const secrets = {};
  const put = (key, value) => {
    if (typeof value === "string" && value.trim()) secrets[key] = value.trim();
  };
  if (connectorId === "github") put("GH_TOKEN", p.token);
  else if (connectorId === "slack") put("SLACK_BOT_TOKEN", p.token);
  else if (connectorId === "gmail" || connectorId === "calendar" || connectorId === "drive") {
    put("GOOGLE_CLIENT_ID", p.clientId);
    put("GOOGLE_CLIENT_SECRET", p.clientSecret);
    put("GOOGLE_REFRESH_TOKEN", p.refreshToken);
    put("GOOGLE_ACCESS_TOKEN", p.accessToken);
  } else if (connectorId === "search") put("BRAVE_SEARCH_API_KEY", p.apiKey || p.token);
  return { id: itemId, connectorId, secrets };
}

/** Slack chat.postMessage host-side with the vault token (slack.post is approval-gated). */
async function slackPost({ secrets, args, fetchImpl = fetch }) {
  const token = secrets?.slack;
  if (!token) throw new Error("slack is not connected");
  const channel = String(args?.channel || "").trim();
  const text = String(args?.text || "").trim();
  if (!channel || !text) throw new Error("slack.post needs channel and text");
  const res = await fetchImpl("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ channel, text }),
    redirect: "manual",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.ok === false) throw new Error("slack: " + (body?.error || "HTTP " + res.status));
  return { ok: true, channel: body.channel || channel, ts: body.ts || null };
}

/**
 * Executes one human-approved external action. Errors propagate to the
 * ApprovalQueue, which classifies ambiguous failures (network/5xx) as UNCERTAIN
 * and definite rejections as FAILED. `approval.attempts` is the dispatch
 * attempt number; it keys the ledger step so an explicit re-authorization of an
 * UNCERTAIN action gets a fresh ledger entry while duplicate dispatch of the
 * same attempt can never re-execute.
 */
export async function executeApprovalAction({ approval, secrets = {}, executeConnectorAction, ledger = null, fetchImpl = fetch, audit = () => {} } = {}) {
  if (!approval || typeof approval !== "object") throw new TypeError("approval is required");
  const action = String(approval.action || "");
  const connectorId = String(approval.connector || "");
  const args = approval.args && typeof approval.args === "object" ? approval.args : {};
  if (!action) throw new Error("approval has no action");
  if (action === "slack.post") return slackPost({ secrets, args, fetchImpl });
  const itemId = CONNECTOR_ITEM_IDS[connectorId] || connectorId;
  if (!itemId) throw new Error("unsupported connector " + (connectorId || "(none)"));
  if (typeof executeConnectorAction !== "function") throw new Error("connector executor unavailable");
  const attempts = Number.isFinite(Number(approval.attempts)) && Number(approval.attempts) > 0 ? Number(approval.attempts) : 1;
  return executeConnectorAction({
    secrets,
    connector: itemId,
    action,
    args,
    ledger,
    runId: "platform-approval",
    stepId: `approval:${String(approval.idempotencyKey || approval.id || "unknown").slice(0, 160)}:${attempts}`,
    audit,
  });
}
