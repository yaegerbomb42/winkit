#!/usr/bin/env node
// winkit-memory MCP: read/write/search the portable memory vault (Markdown folder).
// Vault dir: WINKIT_MEMORY_VAULT (default ~/.winkit/memory-vault). Paths jailed to vault.
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import readline from "node:readline";
const VAULT = path.resolve(process.env.WINKIT_MEMORY_VAULT || path.join(os.homedir(), ".winkit", "memory-vault"));
const MAX = 512 * 1024;
function jail(p) {
  if (typeof p !== "string" || !p || p.includes("\0") || path.isAbsolute(p)) return null;
  const full = path.resolve(VAULT, p);
  if (full !== VAULT && !full.startsWith(VAULT + path.sep)) return null;
  if (!/\.md$/i.test(full)) return null;
  return full;
}
function list(dir = VAULT, prefix = "") {
  let out = [];
  let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const n of names) {
    if (n.isSymbolicLink()) continue;
    const rel = prefix ? prefix + "/" + n.name : n.name;
    if (n.isDirectory()) out.push(...list(path.join(dir, n.name), rel));
    else if (/\.md$/i.test(n.name)) out.push(rel);
  }
  return out.slice(0, 500);
}
const tools = [
  { name: "memory_list", description: "List vault Markdown files", inputSchema: { type: "object", properties: {} } },
  { name: "memory_read", description: "Read one vault file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "memory_write", description: "Write one vault file (Markdown only, jailed)", inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "memory_search", description: "Search vault lines", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
];
function call(name, args = {}) {
  if (name === "memory_list") return list().join("\n") || "(empty vault)";
  if (name === "memory_read") {
    const f = jail(args.path); if (!f) throw new Error("refused: path outside vault or not Markdown");
    return fs.readFileSync(f, "utf8").slice(0, MAX);
  }
  if (name === "memory_write") {
    const f = jail(args.path); if (!f) throw new Error("refused: path outside vault or not Markdown");
    const content = String(args.content ?? ""); if (content.length > MAX) throw new Error("refused: too large");
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content);
    return "wrote " + args.path;
  }
  if (name === "memory_search") {
    const q = String(args.query ?? "").toLowerCase(); if (!q) throw new Error("query required");
    const hits = [];
    for (const rel of list()) {
      const f = jail(rel); if (!f) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n"))
        if (line.toLowerCase().includes(q)) hits.push(rel + ": " + line.trim());
      if (hits.length >= 100) break;
    }
    return hits.slice(0, 100).join("\n") || "(no matches)";
  }
  throw new Error("unknown tool " + name);
}
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  const fail = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message } }) + "\n");
  try {
    if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "winkit-memory", version: "1.0.0" } });
    else if (msg.method === "tools/list") reply({ tools });
    else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: call(msg.params?.name, msg.params?.arguments) }] });
    else if (msg.id !== undefined) fail("method not found: " + msg.method);
  } catch (e) { fail(String(e && e.message || e)); }
});
