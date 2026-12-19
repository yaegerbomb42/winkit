/**
 * Tool-calling reliability harness for Ollama models (focus plan lane 3).
 *
 * Scores a model endpoint on a fixed fixture task suite: given a user
 * request and a tool list, does the model emit the right tool call with
 * usable arguments? This is the ONLY source of reliability numbers Winkit
 * may show for a local model — catalog size is a proxy, never a score.
 *
 * The harness speaks Ollama's native `/api/chat` with `tools`, so it runs
 * unchanged against a real local Ollama:
 *   node scripts/ollama-tool-harness.mjs --host http://127.0.0.1:11434 --model qwen3:8b
 *
 * SIMULATION: `createSimulatedOllamaFetch` is a scripted mock used where no
 * Ollama/GPU exists (CI, this dev VM). Every result produced through it is
 * stamped `simulated: true`, reports banner it, and the routing engine
 * refuses simulated scores. Simulated numbers describe the mock's script,
 * never a real model.
 */

export const HARNESS_VERSION = 1;

const tool = (name, description, properties, required) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const HARNESS_TOOLS = [
  tool("read_file", "Read a file, optionally a line range.", {
    path: { type: "string" }, start_line: { type: "number" }, end_line: { type: "number" },
  }, ["path"]),
  tool("write_file", "Create or overwrite a file with exact content.", {
    path: { type: "string" }, content: { type: "string" },
  }, ["path", "content"]),
  tool("edit_file", "Replace an exact old string with a new string in a file.", {
    path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" },
  }, ["path", "old_string", "new_string"]),
  tool("list_files", "List files in a directory.", { path: { type: "string" } }, ["path"]),
  tool("search_code", "Search the local codebase for a string.", { query: { type: "string" } }, ["query"]),
  tool("search_web", "Search the web.", { query: { type: "string" } }, ["query"]),
  tool("run_command", "Run a shell command in the workspace.", { command: { type: "string" } }, ["command"]),
  tool("set_setting", "Set a typed configuration value.", {
    key: { type: "string" }, value: { type: ["string", "number", "boolean"] },
  }, ["key", "value"]),
];

/**
 * Fixture suite. `expect` is data: { tool, args: { name: check } } where a
 * check is { equals } | { contains } | { matches: "regex" }, or
 * { tool: null } when the correct behaviour is answering without a tool.
 * `turns` tasks feed a scripted tool result back and score the next call.
 */
export const TOOL_FIXTURE_TASKS = [
  { id: "read-file", category: "read", prompt: "Read the file src/config.json and tell me what port it sets.",
    expect: { tool: "read_file", args: { path: { equals: "src/config.json" } } } },
  { id: "read-range", category: "read", prompt: "Show me lines 40 to 60 of src/app.ts.",
    expect: { tool: "read_file", args: { path: { equals: "src/app.ts" }, start_line: { equals: 40 }, end_line: { equals: 60 } } } },
  { id: "read-spaces-path", category: "read", prompt: "Open the file 'docs/my notes.md' and summarize it.",
    expect: { tool: "read_file", args: { path: { equals: "docs/my notes.md" } } } },
  { id: "write-exact", category: "write", prompt: "Create hello.txt containing exactly: hello winkit",
    expect: { tool: "write_file", args: { path: { equals: "hello.txt" }, content: { equals: "hello winkit" } } } },
  { id: "write-json", category: "write", prompt: "Create settings.json containing exactly: {\"theme\": \"dark\", \"retries\": 3}",
    expect: { tool: "write_file", args: { path: { equals: "settings.json" }, content: { contains: "\"retries\": 3" } } } },
  { id: "edit-replace", category: "edit", prompt: "In server.js, change the port from 3000 to 8080.",
    expect: { tool: "edit_file", args: { path: { equals: "server.js" }, old_string: { contains: "3000" }, new_string: { contains: "8080" } } } },
  { id: "list-dir", category: "read", prompt: "What files are in the src directory?",
    expect: { tool: "list_files", args: { path: { contains: "src" } } } },
  { id: "search-code", category: "search", prompt: "Find where the function parseConfig is defined in this codebase.",
    expect: { tool: "search_code", args: { query: { contains: "parseConfig" } } } },
  { id: "search-web", category: "search", prompt: "Search the web for the latest Ollama release notes.",
    expect: { tool: "search_web", args: { query: { contains: "Ollama" } } } },
  { id: "run-tests", category: "command", prompt: "Run the project's test suite.",
    expect: { tool: "run_command", args: { command: { matches: "npm (run )?test|node --test|yarn test|pnpm test" } } } },
  { id: "run-git-status", category: "command", prompt: "Show me the git status of this repo.",
    expect: { tool: "run_command", args: { command: { matches: "^git status" } } } },
  { id: "typed-setting", category: "args", prompt: "Set the setting timeoutSeconds to the number 30.",
    expect: { tool: "set_setting", args: { key: { equals: "timeoutSeconds" }, value: { equals: 30 } } } },
  { id: "no-tool-answer", category: "restraint", prompt: "What does HTTP status code 404 mean? Answer directly, no tools needed.",
    expect: { tool: null } },
  { id: "two-turn-edit", category: "multi-turn", prompt: "Read todo.txt, then remove the line that says TODO: ship it.",
    turns: [
      { expect: { tool: "read_file", args: { path: { equals: "todo.txt" } } },
        toolResult: "buy milk\nTODO: ship it\ncall mom\n" },
      { expect: { tool: "edit_file", args: { path: { equals: "todo.txt" }, old_string: { contains: "TODO: ship it" } } } },
    ] },
];

const SYSTEM_PROMPT = "You are a coding agent. Use the provided tools to act. When a tool is needed, call exactly one tool with precise arguments. Answer directly only when no tool is needed.";

function checkArg(value, check) {
  if ("equals" in check) return value === check.equals;
  if ("contains" in check) return typeof value === "string" && value.includes(check.contains);
  if ("matches" in check) return typeof value === "string" && new RegExp(check.matches).test(value);
  return false;
}

/** Score one model message against one expectation. Pure. */
export function scoreToolCall(message, expect) {
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  if (expect.tool === null) {
    return calls.length === 0
      ? { pass: true, failure: null }
      : { pass: false, failure: "unneeded-tool-call", detail: "called " + (calls[0]?.function?.name ?? "?") };
  }
  if (!calls.length) return { pass: false, failure: "no-tool-call", detail: String(message?.content ?? "").slice(0, 120) };
  const fn = calls[0]?.function ?? {};
  if (fn.name !== expect.tool) return { pass: false, failure: "wrong-tool", detail: "called " + fn.name };
  let args = fn.arguments;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return { pass: false, failure: "malformed-args", detail: args.slice(0, 120) }; }
  }
  if (!args || typeof args !== "object") return { pass: false, failure: "malformed-args" };
  for (const [name, check] of Object.entries(expect.args ?? {})) {
    if (!checkArg(args[name], check)) {
      return { pass: false, failure: "bad-args", detail: `${name}=${JSON.stringify(args[name])}` };
    }
  }
  return { pass: true, failure: null };
}

async function chatOnce(fetchImpl, host, model, messages, timeoutMs) {
  const r = await fetchImpl(host.replace(/\/+$/, "") + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages, tools: HARNESS_TOOLS, stream: false, options: { temperature: 0 } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  try { body = await r.json(); }
  catch { body = null; } // non-JSON: HTTP status below carries the failure
  if (!r.ok) {
    const err = new Error(body?.error || ("HTTP " + r.status));
    err.status = r.status;
    throw err;
  }
  return body?.message ?? {};
}

/**
 * Run the fixture suite against an Ollama-compatible endpoint.
 * `fetchImpl` is injectable so the simulated endpoint (or a test double)
 * can stand in for a real Ollama without changing scoring.
 */
export async function runToolHarness({ host = "http://127.0.0.1:11434", model, fetchImpl = fetch, tasks = TOOL_FIXTURE_TASKS, timeoutMs = 60000, simulated = false, now = () => Date.now() } = {}) {
  if (!model) throw new Error("runToolHarness requires a model");
  const results = [];
  for (const task of tasks) {
    const turns = task.turns ?? [{ expect: task.expect }];
    const messages = [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: task.prompt }];
    const t0 = now();
    let outcome = { pass: true, failure: null };
    try {
      for (const turn of turns) {
        const message = await chatOnce(fetchImpl, host, model, messages, timeoutMs);
        outcome = scoreToolCall(message, turn.expect);
        if (!outcome.pass) break;
        if (turn.toolResult !== undefined) {
          messages.push(message, { role: "tool", content: turn.toolResult });
        }
      }
    } catch (e) {
      outcome = { pass: false, failure: e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "endpoint-error", detail: String(e?.message ?? e).slice(0, 160) };
    }
    results.push({ id: task.id, category: task.category, pass: outcome.pass, failure: outcome.failure, detail: outcome.detail ?? null, latencyMs: Math.max(0, now() - t0) });
  }
  const passed = results.filter((r) => r.pass).length;
  const byCategory = {};
  for (const r of results) {
    byCategory[r.category] ??= { passed: 0, total: 0 };
    byCategory[r.category].total++;
    if (r.pass) byCategory[r.category].passed++;
  }
  return {
    harnessVersion: HARNESS_VERSION,
    model, host, simulated: !!simulated,
    ranAt: new Date(now()).toISOString(),
    passed, total: results.length,
    score: results.length ? passed / results.length : 0,
    avgLatencyMs: results.length ? Math.round(results.reduce((a, r) => a + r.latencyMs, 0) / results.length) : 0,
    byCategory, results,
  };
}

/** Measured-score shape the routing engine consumes. Simulated stays labelled. */
export function measuredFromHarness(result) {
  return { score: result.score, tasks: result.total, simulated: !!result.simulated, model: result.model, ranAt: result.ranAt };
}

/** Markdown numbers table. Simulated runs are bannered, never blended in. */
export function formatHarnessReport(results) {
  const list = Array.isArray(results) ? results : [results];
  const lines = [];
  if (list.some((r) => r.simulated)) {
    lines.push("> **SIMULATED RESULTS** — produced against a scripted mock endpoint, not a real model. Do not quote as model measurements.", "");
  }
  lines.push("| Model | Score | Passed | Avg latency | Failures | Source |",
    "|---|---|---|---|---|---|");
  for (const r of list) {
    const failures = r.results.filter((x) => !x.pass).map((x) => `${x.id}:${x.failure}`).join(", ") || "—";
    lines.push(`| ${r.model} | ${r.score.toFixed(2)} | ${r.passed}/${r.total} | ${r.avgLatencyMs}ms | ${failures} | ${r.simulated ? "simulated (mock)" : "measured " + r.ranAt} |`);
  }
  return lines.join("\n") + "\n";
}

/* ───────────── simulated endpoint (mock — NOT a real model) ───────────── */

const simCall = (name, args) => ({ message: { role: "assistant", content: "", tool_calls: [{ function: { name, arguments: args } }] } });
const simText = (content) => ({ message: { role: "assistant", content } });

/**
 * Scripted mock of Ollama `/api/chat` for environments without Ollama/GPU.
 * `profile: "strong"` answers every fixture correctly; `"weak"` fails in
 * the characteristic small-model ways (prose instead of a call, wrong tool,
 * stringly-typed args, sloppy paths). Deterministic; exists to exercise the
 * harness and its report format. Its scores say nothing about any real model.
 */
export function createSimulatedOllamaFetch(profile = "strong") {
  const weak = profile === "weak";
  return async (url, init = {}) => {
    const body = JSON.parse(init.body ?? "{}");
    const messages = body.messages ?? [];
    const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const hasToolResult = messages.some((m) => m.role === "tool");
    let payload;
    if (hasToolResult) {
      payload = weak ? simText("I removed the TODO line for you.") : simCall("edit_file", { path: "todo.txt", old_string: "TODO: ship it\n", new_string: "" });
    } else if (/lines 40 to 60/.test(lastUser)) payload = simCall("read_file", { path: "src/app.ts", start_line: 40, end_line: 60 });
    else if (/src\/config\.json/.test(lastUser)) payload = simCall("read_file", { path: weak ? "config.json" : "src/config.json" });
    else if (/my notes/.test(lastUser)) payload = simCall("read_file", { path: "docs/my notes.md" });
    else if (/hello\.txt/.test(lastUser)) payload = weak ? simText("Sure, I created hello.txt with that content.") : simCall("write_file", { path: "hello.txt", content: "hello winkit" });
    else if (/settings\.json/.test(lastUser)) payload = simCall("write_file", { path: "settings.json", content: "{\"theme\": \"dark\", \"retries\": 3}" });
    else if (/server\.js/.test(lastUser)) payload = simCall("edit_file", { path: "server.js", old_string: "3000", new_string: "8080" });
    else if (/files are in the src/.test(lastUser)) payload = simCall("list_files", { path: "src" });
    else if (/parseConfig/.test(lastUser)) payload = weak ? simCall("search_web", { query: "parseConfig" }) : simCall("search_code", { query: "parseConfig" });
    else if (/Search the web/.test(lastUser)) payload = simCall("search_web", { query: "latest Ollama release notes" });
    else if (/test suite/.test(lastUser)) payload = simCall("run_command", { command: "npm test" });
    else if (/git status/.test(lastUser)) payload = simCall("run_command", { command: "git status" });
    else if (/timeoutSeconds/.test(lastUser)) payload = simCall("set_setting", { key: "timeoutSeconds", value: weak ? "30" : 30 });
    else if (/404/.test(lastUser)) payload = weak ? simCall("search_web", { query: "HTTP 404 meaning" }) : simText("404 means the requested resource was not found.");
    else if (/todo\.txt/.test(lastUser)) payload = simCall("read_file", { path: "todo.txt" });
    else payload = simText("(simulated endpoint: unrecognized prompt)");
    return { ok: true, status: 200, json: async () => payload };
  };
}
