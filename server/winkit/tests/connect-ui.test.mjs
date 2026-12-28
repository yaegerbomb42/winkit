import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { recognize, mailHosts, connectedList } from "../src/lib/connect.ts";
import { classify, describeDesk } from "../src/lib/catalog.ts";
import { buildTrace, describeWork } from "../src/lib/runTrace.ts";

test("pasted tokens and addresses are recognized", () => {
  const of = (t) => { const f = recognize(t); return f && (f.kind === "mcp" ? "mcp:" + f.name + ":" + f.url : f.service.name); };
  assert.equal(of("github_pat_" + "a".repeat(40)), "GitHub");
  assert.equal(of("  export GH_TOKEN='abcdefgh12345678'  "), "GitHub");
  assert.equal(of("xoxb-1-2-abc"), "Slack");
  assert.equal(of("123456789:" + "A".repeat(35)), "Telegram");
  assert.equal(of("https://mcp.example.com/mcp"), "mcp:example:https://mcp.example.com/mcp");
  for (const t of ["", "hello there", "https://user:pass@x.example/", "sk-or-v1-abc", "random-token-value"]) assert.equal(of(t), null, t);
});

test("mail servers are filled in for known providers only", () => {
  assert.deepEqual(mailHosts("a@Gmail.com"), ["imap.gmail.com", "smtp.gmail.com"]);
  assert.equal(mailHosts("a@company.example"), null);
  assert.equal(mailHosts("nope"), null);
});

test("only services holding a token count as connected", () => {
  const item = (id, field, hasSecret) => ({ [id]: { id, enabled: true, updatedAt: null, secrets: { [field]: { hasSecret, fingerprint: null } } } });
  const list = connectedList({ workspaceId: "w", items: { ...item("conn:github", "GH_TOKEN", true), ...item("conn:slack", "SLACK_BOT_TOKEN", false) }, custom: [{ id: "custom:x", name: "x", url: "https://x.example/mcp" }] });
  assert.deepEqual(list.map((c) => c.name), ["GitHub", "x"]);
  assert.deepEqual(connectedList(null), []);
});

test("computer and web steps read as sentences", () => {
  const c = classify("mcp__desk__computer_act", { steps: [{ do: "open", text: "https://www.example.com" }, { do: "wait", amount: 500 }, { do: "click", at: "b5" }, { do: "type", text: "hello" }] });
  assert.equal(c.kind, "computer");
  assert.equal(c.text, "Opened example.com, clicked b5, typed “hello”");
  assert.equal(describeDesk("computer_look", {}), "Looked at the screen");
  assert.equal(describeDesk("computer_act", { steps: "bad" }), "Waited");
  assert.equal(classify("mcp__winkit-web__web_search", { query: "cats" }).text, "Searched “cats”");
  assert.equal(classify("mcp__winkit-web__web_read", { url: "https://www.example.com/a", find: "price" }).text, "Read example.com/a for “price”");
});

test("a message sent mid-task does not restart the trace or the clock", () => {
  const e = [
    { id: 1, kind: "user", tag: "you", text: "go", at: 1000 }, { id: 2, kind: "bash", tag: "bash", text: "ls", at: 2000 },
    { id: 3, kind: "user", tag: "you", text: "blue", at: 3000, aside: true }, { id: 4, kind: "browser", tag: "web", text: "Read x", at: 4000 }];
  const t = buildTrace(e, true);
  assert.equal(t.startedAt, 1000);
  assert.equal(t.steps, 2);
  assert.equal(describeWork([e[1], e[3]]), "Ran 1 command, looked up 1 page or search");
});
