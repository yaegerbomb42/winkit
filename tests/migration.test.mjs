import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const src = readFileSync(new URL("../assets/migration.js", import.meta.url), "utf8");
const ctx = { console }; ctx.globalThis = ctx; vm.runInNewContext(src, ctx);
const M = ctx.WinkitMigration;
assert.ok(M, "WinkitMigration exported");

// ChatGPT export conversations.json
let r = M.parseImport({ name: "conversations.json", text: JSON.stringify([
  { title: "Trip plan", mapping: { a: { message: { author: { role: "user" }, content: { parts: ["Plan Kyoto in April"] } } },
    b: { message: { author: { role: "assistant" }, content: { parts: ["Sure"] } } } } },
])});
assert.equal(r.source, "chatgpt");
assert.equal(r.items[0].kind, "conversation");
assert.match(r.items[0].detail, /Plan Kyoto/);

// Claude export
r = M.parseImport({ name: "conversations.json", text: JSON.stringify([
  { name: "Budget", chat_messages: [{ sender: "human", text: "Cut my cloud bill" }, { sender: "assistant", text: "ok" }] },
])});
assert.equal(r.source, "claude");
assert.match(r.items[0].detail, /cloud bill/);

// Cursor rules + MCP (secrets stripped)
r = M.parseImport({ name: ".cursorrules", text: "Always use TypeScript strict. Never commit secrets." });
assert.equal(r.source, "cursor"); assert.equal(r.items[0].kind, "rule");
r = M.parseImport({ name: "mcp.json", text: JSON.stringify({ mcpServers: { github: { command: "npx", env: { GITHUB_TOKEN: "ghp_secretsecretsecret" } } } }) });
assert.equal(r.items[0].kind, "mcp");
assert.ok(!JSON.stringify(r).includes("ghp_secret"), "mcp env secret stripped");

// OpenCode config providers/mcp/agents, keys stripped
r = M.parseImport({ name: "opencode.json", text: JSON.stringify({
  provider: { openrouter: { options: { apiKey: "sk-or-secretsecret" } } },
  mcp: { docs: { type: "remote", url: "https://example.com/mcp" } },
  agent: { reviewer: { model: "x/y" } } }) });
assert.equal(r.source, "opencode");
assert.ok(!JSON.stringify(r).includes("sk-or-secret"));
assert.ok(r.items.some(i => i.kind === "provider") && r.items.some(i => i.kind === "mcp"));

// GitHub repo URL + repo list
r = M.parseImport({ name: "paste.txt", text: "https://github.com/yaegerbomb42/winkit and https://github.com/vercel/next.js" });
assert.equal(r.source, "github"); assert.equal(r.items.length, 2);
assert.equal(r.items[0].url, "https://github.com/yaegerbomb42/winkit");

// Bookmarks Netscape HTML
r = M.parseImport({ name: "bookmarks.html", text: '<DL><DT><A HREF="https://example.com/a">Alpha &amp; Beta</A><DT><A HREF="javascript:alert(1)">Evil</A></DL>' });
assert.equal(r.source, "bookmarks");
assert.equal(r.items.length, 1, "javascript: bookmark dropped");
assert.equal(r.items[0].title, "Alpha & Beta");

// AGENTS.md / generic instructions
r = M.parseImport({ name: "AGENTS.md", text: "# Rules\nRun tests before merging." });
assert.equal(r.items[0].kind, "rule");

// merge dedupe + caps + redaction
const merged = M.mergeImports(null, [
  { source: "github", items: [{ kind: "repo", title: "a/b", url: "https://github.com/a/b", detail: "token=supersecretvalue123" }] },
  { source: "github", items: [{ kind: "repo", title: "a/b", url: "https://github.com/a/b", detail: "dup" }] },
]);
assert.equal(merged.items.length, 1);
assert.ok(!JSON.stringify(merged).includes("supersecretvalue123"));
assert.equal(M.summarize(merged).total, 1);
assert.ok(M.suggestions(merged).some(s => /a\/b/.test(s)));

// first-run steps honest state
let steps = M.firstRunSteps({ imported: 0, modelConnected: false, taskTyped: false });
assert.equal(steps.map(s => s.done).join(), "false,false,false");
steps = M.firstRunSteps({ imported: 3, modelConnected: true, taskTyped: true });
assert.equal(steps.map(s => s.done).join(), "true,true,true");

// oversize / garbage honest
r = M.parseImport({ name: "x.json", text: "{not json" });
assert.equal(r.items.length, 0); assert.ok(r.warnings.length);
console.log("migration tests pass");
// UI wiring
const index = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const studio = readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
assert.ok(index.indexOf("migration.js") > 0 && index.indexOf("migration.js") < index.indexOf("assets/studio.js"));
assert.ok(studio.includes('"Migrate"') && studio.includes("first-run") && studio.includes("Start in 60 seconds"));
