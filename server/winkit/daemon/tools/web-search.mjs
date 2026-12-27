/**
 * Web search that works before anyone sets anything up.
 *
 * Order: the user's Brave key, then two hosted search servers that accept
 * anonymous calls (Exa, then Parallel), each rate limited by its owner. A query
 * goes to one service at a time; the next is tried only when the last failed.
 * Both speak MCP over HTTP, so arguments are fitted to the schema each server
 * publishes instead of being hard-coded here.
 */
import { webSearch } from "../../shared/web-tools.mjs";

export const KEYLESS_SEARCH = Object.freeze([
  { id: "exa", url: "https://mcp.exa.ai/mcp", tool: /^web_search(_exa)?$/ },
  { id: "parallel", url: "https://search.parallel.ai/mcp", tool: /^web_search/ },
]);
const MAX_BODY = 2 * 1024 * 1024;

/** One JSON-RPC reply from a plain JSON or event-stream body. */
export function readRpc(text, id) {
  const bodies = /^\s*[[{]/.test(text) ? [text] : text.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")).filter(Boolean);
  for (const body of bodies) {
    let parsed;
    try { parsed = JSON.parse(body); } catch { continue; }
    for (const m of [].concat(parsed)) if (m && m.id === id) {
      if (m.error) throw new Error(String(m.error.message || "search service error").slice(0, 200));
      return m.result;
    }
  }
  throw new Error("search service sent no answer");
}

/** Fits {query, count} to whatever input schema the server publishes. */
export function fitArgs(schema, { query, count }) {
  const props = schema?.properties || {};
  const args = {};
  for (const [name, p] of Object.entries(props)) {
    const list = p?.type === "array";
    if (/^(query|q|objective|search_query)$/i.test(name)) args[name] = list ? [query] : query;
    else if (/^(search_)?queries$/i.test(name)) args[name] = list ? [query] : query;
    else if (/^(num_?results|max_?results|count|limit)$/i.test(name) && !list) args[name] = count;
  }
  const missing = (schema?.required || []).filter((r) => !(r in args));
  if (missing.length || !Object.keys(args).length) throw new Error("search service changed its inputs");
  return args;
}

export async function callHostedSearch(service, { query, count = 6, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const signal = AbortSignal.timeout(timeoutMs);
  let session = "", n = 0;
  const send = async (method, params, notify = false) => {
    const id = notify ? undefined : ++n;
    const res = await fetchImpl(service.url, { method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id ? { id } : {}), method, ...(params ? { params } : {}) }) });
    session = res.headers?.get?.("mcp-session-id") || session;
    if (!res.ok) throw new Error(res.status === 429 ? "daily free limit reached" : "HTTP " + res.status);
    if (notify) return null;
    const text = await res.text();
    if (text.length > MAX_BODY) throw new Error("answer too large");
    return readRpc(text, id);
  };
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "winkit", version: "1" } });
  await send("notifications/initialized", undefined, true);
  const { tools = [] } = await send("tools/list") || {};
  const tool = tools.find((t) => service.tool.test(t.name));
  if (!tool) throw new Error("search tool missing");
  const out = await send("tools/call", { name: tool.name, arguments: fitArgs(tool.inputSchema, { query, count }) });
  const text = (out?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
  if (out?.isError || !text) throw new Error(text.slice(0, 200) || "no results");
  return text;
}

/** Bounded so one search can never flood a context. */
export const SEARCH_CHARS = 9000;

export async function searchWeb(query, { braveKey = "", count = 6, fetchImpl = fetch, services = KEYLESS_SEARCH } = {}) {
  const q = String(query ?? "").trim().slice(0, 400);
  if (!q) throw new Error("web search needs a query");
  const n = Math.max(1, Math.min(10, Number(count) || 6));
  const failed = [];
  if (braveKey) {
    try { return { service: "brave", ...(await webSearch(q, { fetchImpl, apiKey: braveKey, count: n })) }; }
    catch (e) { failed.push("brave: " + e.message); }
  }
  for (const s of services) {
    try {
      const text = await callHostedSearch(s, { query: q, count: n, fetchImpl });
      return { service: s.id, query: q, text: text.slice(0, SEARCH_CHARS), truncated: text.length > SEARCH_CHARS };
    } catch (e) { failed.push(s.id + ": " + (e?.name === "TimeoutError" ? "timed out" : String(e?.message || e))); }
  }
  throw new Error("web search is unavailable (" + failed.join("; ") + "). Search in the computer's browser instead, or add a Brave Search key in Settings, Connections.");
}

/**
 * One page as readable text, a slice at a time. `find` jumps to a passage, so a
 * long page does not have to be read from the top.
 */
export function pageSlice(page, { find = "", offset = 0, chars = 8000 } = {}) {
  const text = String(page.text || "");
  const size = Math.max(500, Math.min(20_000, Number(chars) || 8000));
  let at = Math.max(0, Number(offset) || 0), found;
  if (find) {
    const i = text.toLowerCase().indexOf(String(find).toLowerCase(), at);
    found = i >= 0;
    if (found) at = Math.max(0, i - 400);
  }
  const body = text.slice(at, at + size);
  const next = at + size < text.length ? at + size : null;
  return { url: page.url, text: body, chars: text.length, ...(find ? { found } : {}), ...(next ? { nextOffset: next } : {}),
    ...(text.trim().length < 200 ? { note: "Almost no text here. The page probably needs a real browser: open it with computer_act." } : {}) };
}
