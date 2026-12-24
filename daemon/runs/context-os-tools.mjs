// Context OS agent tools (invention lane B): the model-facing surface.
//
// A memory manager the agent cannot see is just truncation with extra
// steps. These tools make the address space first-class to the agent:
// it can inspect its own memory map, demand-load stubbed pages, page out
// what it is done with, pin what must survive, fork itself for a
// subagent, and ask admission control before spawning work the frames
// cannot hold. Every tool is pure over a ContextSession, returns
// JSON-safe data, and never returns page bodies except on explicit
// demand-load — inspecting memory must not itself blow the window.
import { ContextOSError } from "./context-os.mjs";

export const CONTEXT_OS_TOOLS = Object.freeze([
  { name: "context_map", description:
    "Show your memory map: resident/swapped pages, frame budget, fault " +
    "rate, thrash state. Bodies are not included.",
    input_schema: { type: "object", properties: {} } },
  { name: "context_load", description:
    "Demand-load a swapped page by id or key (from a fault stub) so its " +
    "full text enters context. Faults it in, evicting colder pages.",
    input_schema: { type: "object", required: ["page"],
      properties: { page: { type: "string" } } } },
  { name: "context_page_out", description:
    "Page out a page you are done with. Lossless: it can fault back in " +
    "verbatim later. Pinned pages refuse.",
    input_schema: { type: "object", required: ["page"],
      properties: { page: { type: "string" } } } },
  { name: "context_pin", description:
    "Pin a page so it can never be evicted (goals, constraints, verdicts).",
    input_schema: { type: "object", required: ["page"],
      properties: { page: { type: "string" },
        pinned: { type: "boolean", default: true } } } },
  { name: "context_store", description:
    "Store a fact/plan/scratch page in managed memory instead of relying " +
    "on transcript scrollback. Returns its page id and key.",
    input_schema: { type: "object", required: ["text"],
      properties: { text: { type: "string" },
        kind: { type: "string", enum: ["fact", "plan", "scratch", "constraint"] },
        key: { type: "string" } } } },
  { name: "context_find", description:
    "Search the page table by id/key/kind/source substring. Returns " +
    "descriptors only, no bodies.",
    input_schema: { type: "object", required: ["query"],
      properties: { query: { type: "string" } } } },
  { name: "context_admit", description:
    "Ask admission control whether new work (subagent, long horizon) " +
    "fits the frame budget without thrashing.",
    input_schema: { type: "object",
      properties: { extraTokens: { type: "number", default: 0 } } } },
  { name: "context_fork", description:
    "Fork your address space copy-on-write for a subagent. The child " +
    "shares your pages at zero cost until either side writes.",
    input_schema: { type: "object", required: ["name"],
      properties: { name: { type: "string" } } } },
]);

const err = (e) => ({ ok: false,
  error: e instanceof ContextOSError ? e.code : "CONTEXT_OS_ERROR",
  message: String(e?.message ?? e) });

/**
 * Dispatch one tool call against a session. `children` is a Map the
 * caller owns for forked subagent sessions, keyed by name.
 */
export function dispatchContextTool(session, name, args = {}, children = new Map()) {
  try {
    switch (name) {
      case "context_map":
        return { ok: true, dashboard: session.os.dashboard(),
          admission: session.os.admit() };
      case "context_load": {
        const loaded = session.demandLoad(args.page);
        return { ok: true, ...loaded };
      }
      case "context_page_out":
        return { ok: true, freedTokens: session.os.pageOut(args.page) };
      case "context_pin": {
        const page = session.os.pin(args.page, args.pinned !== false);
        return { ok: true, id: page.id, pinned: page.pinned };
      }
      case "context_store": {
        const page = session.os.alloc({
          kind: args.kind ?? "fact", text: String(args.text ?? ""),
          key: args.key ?? null, source: "agent:context_store" });
        return { ok: true, id: page.id, key: page.key, tokens: page.tokens,
          resident: page.resident };
      }
      case "context_find":
        return { ok: true, pages: session.os.find(args.query, {
          authScopes: args.authScopes ?? null,
          memories: args.memories ?? null }) };
      case "context_admit":
        return { ok: true, ...session.os.admit({
          extraTokens: Number(args.extraTokens ?? 0) }) };
      case "context_fork": {
        if (children.has(args.name))
          return { ok: false, error: "EXISTS",
            message: `subagent ${args.name} already forked` };
        const child = session.spawnSubagent(args.name);
        children.set(args.name, child);
        return { ok: true, name: args.name,
          pages: child.os.pages.size,
          residentTokens: child.os.residentTokens };
      }
      default:
        return { ok: false, error: "UNKNOWN_TOOL",
          message: `no context tool ${name}` };
    }
  } catch (e) { return err(e); }
}

/** Merge a finished subagent back and forget it. Conflicts are reported. */
export function joinContextChild(session, name, children = new Map()) {
  const child = children.get(name);
  if (!child) return { ok: false, error: "NO_CHILD",
    message: `no forked subagent ${name}` };
  children.delete(name);
  return { ok: true, ...session.joinSubagent(child) };
}
