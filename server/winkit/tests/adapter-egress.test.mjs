import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { tmp } from "./helpers.mjs";
import { readAdapterAudit } from "../public/winkit.mjs";

const require = createRequire(import.meta.url);
const { normalizeSandbox, egressDecision, startEgressProxy, cdpLiteralEgress } = require("../vm/plugins-mcp.cjs");

const sandbox = normalizeSandbox({
  sandbox: { network: { egress: "allowlist", hosts: ["crm.acme.example", "*.api.acme.example"] }, fs: { read: [], write: [] } },
});

test("egress decision: allowlisted 443 passes; spoof/port/IP/plain shapes denied", () => {
  assert.equal(egressDecision(sandbox, "crm.acme.example", 443).allowed, true);
  assert.equal(egressDecision(sandbox, "eu.api.acme.example", "443").allowed, true);
  for (const [host, port] of [
    ["evil.example", 443], ["crm.acme.example.evil.example", 443], ["api.acme.example", 443],
    ["crm.acme.example", 80], ["crm.acme.example", 8443], ["127.0.0.1", 443],
    ["localhost", 443], ["user@crm.acme.example", 443], ["", 443],
  ]) assert.equal(egressDecision(sandbox, host, port).allowed, false, `${host}:${port}`);
  const none = normalizeSandbox({ sandbox: { network: { egress: "none", hosts: [] }, fs: {} } });
  assert.equal(egressDecision(none, "crm.acme.example", 443).allowed, false);
  const undeclared = normalizeSandbox({});
  assert.equal(egressDecision(undeclared, "crm.acme.example", 443).allowed, false);
});

test("egress proxy: CONNECT to non-allowlisted host 403 + audited; plain http 403", async () => {
  const decisions = [];
  const proxy = await startEgressProxy(sandbox, (d) => decisions.push(d));
  try {
    const connectReply = await new Promise((resolve, reject) => {
      const sock = net.connect(proxy.port, "127.0.0.1", () =>
        sock.write("CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n"));
      let buf = "";
      sock.on("data", (d) => { buf += d; });
      sock.on("close", () => resolve(buf));
      sock.on("error", reject);
      setTimeout(() => { sock.destroy(); resolve(buf); }, 3000);
    });
    assert.match(connectReply, /403/);
    const status = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: proxy.port, path: "http://crm.acme.example/" }, (res) => resolve(res.statusCode)).on("error", reject);
    });
    assert.equal(status, 403);
    assert.equal(decisions.length, 2);
    assert.ok(decisions.every((d) => d.allowed === false));
  } finally { await proxy.close(); }
});

test("cdp literal scan: non-allowlisted URL literals denied, allowlisted pass", () => {
  assert.equal(cdpLiteralEgress(sandbox, "fetch('https://crm.acme.example/x')").length, 0);
  const denied = cdpLiteralEgress(sandbox, "fetch('https://evil.example/steal')");
  assert.equal(denied.length, 1);
  assert.match(denied[0].reason, /not on allowlist/);
});

test("readAdapterAudit: newest-first tail, torn lines skipped, missing file empty", () => {
  const dir = tmp("wk-egress-");
  assert.deepEqual(readAdapterAudit(dir), { events: [], total: 0 });
  fs.mkdirSync(path.join(dir, ".winkit"), { recursive: true });
  const lines = [
    JSON.stringify({ event: "adapter-invoked", adapterId: "a", outcome: "ok" }),
    "{torn",
    JSON.stringify({ event: "adapter-egress", adapterId: "a", outcome: "egress-denied" }),
  ];
  fs.writeFileSync(path.join(dir, ".winkit", "adapter-audit.jsonl"), lines.join("\n") + "\n");
  const r = readAdapterAudit(dir, 10);
  assert.equal(r.events.length, 2);
  assert.equal(r.events[0].event, "adapter-egress");
  assert.equal(readAdapterAudit(dir, 1).events.length, 1);
});
