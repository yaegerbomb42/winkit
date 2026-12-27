import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { connectTarget, deskCall, deskSocket, requestTarget, runDir, screenSocket, screenTarget, socketAlive } from "../daemon/computer/desk.mjs";

const workspace = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "wk-desk-")); fs.mkdirSync(runDir(d), { recursive: true }); return d; };
const listen = (file, fn) => new Promise((r) => { const s = http.createServer(fn).listen(file, () => r(s)); });

test("the screen is reached over the workspace socket, not the daemon's own loopback", async () => {
  const w = workspace();
  const s = await listen(screenSocket(w), (q, r) => r.end("novnc" + q.url));
  const target = screenTarget({ screenSock: screenSocket(w), hostPort: 1 });
  assert.equal((await requestTarget(target, { path: "/core/rfb.js" })).body.toString(), "novnc/core/rfb.js");
  // Same target for the raw websocket relay: net and http name the option differently.
  const reply = await new Promise((res, rej) => { const c = connectTarget(target); c.on("error", rej); c.once("data", (d) => { c.destroy(); res(String(d)); }); c.write("GET /x HTTP/1.1\r\nHost: a\r\n\r\n"); });
  assert.match(reply, /200 OK/);
  s.close();
});

test("ports stay the fallback; a session with neither has no screen", () => {
  assert.deepEqual(screenTarget({ hostPort: 5 }), { host: "127.0.0.1", port: 5 });
  assert.equal(screenTarget({}), null);
  assert.equal(screenTarget(undefined), null);
});

test("a socket file left by a killed container is not alive", async () => {
  const file = path.join(workspace(), "dead.sock");
  assert.equal(await socketAlive(file), false);
  const s = await listen(file, () => {});
  assert.equal(await socketAlive(file), true);
  s.close();
});

test("a connection lost during act is UNCERTAIN and sent once; look is simply unavailable", async () => {
  const w = workspace();
  let hits = 0;
  const s = await listen(deskSocket(w), (q) => { hits++; q.socket.destroy(); });
  assert.equal((await deskCall({ workspaceDir: w }, "act", { steps: [] })).body.error.code, "UNCERTAIN");
  assert.equal(hits, 1);
  assert.equal((await deskCall({ workspaceDir: w }, "look", {})).body.error.code, "DESK_UNAVAILABLE");
  s.close();
  assert.equal((await deskCall(undefined, "act", {})).body.error.code, "NO_COMPUTER");
  assert.equal((await deskCall({ workspaceDir: w }, "constructor", {})).status, 404);
});

test("desk-mcp exposes the controller's tools and marks failures", async () => {
  const w = workspace();
  const s = await listen(deskSocket(w), (q, r) => r.end(JSON.stringify(q.url === "/tools"
    ? { tools: [{ type: "function", function: { name: "computer_look", description: "d", parameters: { type: "object" } } }] }
    : { ok: false, error: { code: "HUMAN_CONTROL" } })));
  const p = spawn(process.execPath, [new URL("../deploy/computer/desk-mcp.cjs", import.meta.url).pathname], { env: { ...process.env, WINKIT_DESK_SOCK: deskSocket(w) } });
  const lines = [];
  p.stdout.on("data", (d) => lines.push(...String(d).trim().split("\n").map((l) => JSON.parse(l))));
  p.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"computer_look","arguments":{}}}\n');
  for (let i = 0; i < 100 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  p.kill(); s.close();
  assert.equal(lines.find((l) => l.id === 1).result.tools[0].name, "computer_look");
  assert.equal(lines.find((l) => l.id === 2).result.isError, true);
});
