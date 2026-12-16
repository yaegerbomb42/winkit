import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";

const daemon = await import("../public/winkit.mjs");
const preview = await import("../src/lib/preview.ts");
const {
  parseListeningPorts,
  detectDevPorts,
  isPreviewablePort,
  previewRoute,
  validatePreviewTarget,
  PreviewTicketStore,
  previewRequestHead,
  createPreviewProxyHandler,
  createPreviewUpgradeHandler,
  PREVIEW_RELAY_PY,
} = daemon;

const PROC_TCP = [
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
  "   0: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345",
  "   1: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12346",
  "   2: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 12347",
  "   3: 0100007F:170C 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12348",
  "garbage row",
].join("\n");

test("daemon port parsing/detection matches the app-side implementation", () => {
  assert.deepEqual(parseListeningPorts(PROC_TCP), preview.parseListeningPorts(PROC_TCP));
  const listening = [5900, 6080, 9222, 8787, 80, 5173, 3000, 9999, 5173];
  assert.deepEqual(detectDevPorts(listening), preview.detectDevPorts(listening));
  for (const p of [5900, 6080, 9222, 8787, 22, 1023, 1024, 65535, 65536, 3000.5, "3000", null]) {
    assert.equal(isPreviewablePort(p), preview.isPreviewablePort(p), `port ${p}`);
  }
});

test("previewRoute parses ports/ticket/proxy/ws and rejects lookalikes", () => {
  assert.deepEqual(previewRoute("/workspaces/default/preview/ports"), { id: "default", kind: "ports" });
  assert.deepEqual(previewRoute("/workspaces/ws1/preview/ticket"), { id: "ws1", kind: "ticket" });
  assert.deepEqual(previewRoute("/workspaces/ws1/preview/proxy/5173/src/main.ts"), {
    id: "ws1", kind: "proxy", port: "5173", rest: "/src/main.ts",
  });
  assert.deepEqual(previewRoute("/workspaces/ws1/preview/ws/5173"), {
    id: "ws1", kind: "ws", port: "5173", rest: "/",
  });
  assert.equal(previewRoute("/workspaces/ws1/preview/ports/extra"), null);
  assert.equal(previewRoute("/workspaces/ws1/preview/proxy"), null);
  assert.equal(previewRoute("/workspaces/ws1/vnc"), null);
  assert.equal(previewRoute("/preview/ports"), null);
  assert.equal(previewRoute(""), null);
});

test("validatePreviewTarget refuses infra/undetected/traversal/host injection", () => {
  const detected = [3000, 5173];
  assert.deepEqual(validatePreviewTarget("5173", "/src/main.ts", detected), { port: 5173, path: "/src/main.ts" });
  assert.deepEqual(validatePreviewTarget(3000, "/", detected), { port: 3000, path: "/" });
  assert.deepEqual(validatePreviewTarget("5173", "/a b/c", detected), { port: 5173, path: "/a%20b/c" });
  // Infra + privileged + undetected ports never proxy, even if "listening".
  for (const p of ["5900", "6080", "9222", "8787", "80", "8080", "abc", "5173.0", "-1", "99999"]) {
    assert.equal(validatePreviewTarget(p, "/", [5900, 6080, 9222, 8787, 80, 5173]), null, `port ${p}`);
  }
  // Traversal / encoded separators / backslash / NUL refused.
  for (const path of ["/../etc/passwd", "/a/../../b", "/%2e%2e/etc", "/a%2fb", "/a\\b", "/a%5cb", "/%00", "/./x"]) {
    assert.equal(validatePreviewTarget("5173", path, detected), null, `path ${path}`);
  }
});

test("PreviewTicketStore binds workspace+port, expires, allows HMR reconnects", () => {
  let now = 1_000_000;
  const store = new PreviewTicketStore({ ttlMs: 60_000, now: () => now });
  const { ticket, expiresAt } = store.issue("ws1", 5173);
  assert.equal(expiresAt, now + 60_000);
  assert.equal(store.check(ticket, "ws1", 5173), true);
  assert.equal(store.check(ticket, "ws1", 5173), true); // multi-use within TTL
  assert.equal(store.check(ticket, "ws2", 5173), false); // wrong workspace
  assert.equal(store.check(ticket, "ws1", 3000), false); // wrong port
  assert.equal(store.check("forged", "ws1", 5173), false);
  assert.equal(store.check("", "ws1", 5173), false);
  assert.equal(store.check(null, "ws1", 5173), false);
  now += 60_001;
  assert.equal(store.check(ticket, "ws1", 5173), false); // expired
});

test("previewRequestHead drops credentials and pins Host to the VM loopback", () => {
  const head = previewRequestHead("POST", "/api/x?y=1", 5173, [
    "Host", "evil.example",
    "Cookie", "session=secret",
    "Authorization", "Bearer secret",
    "Accept", "application/json",
    "Content-Type", "application/json",
    "X-Bad", "a\r\nInjected: 1",
  ], 2);
  assert.match(head, /^POST \/api\/x\?y=1 HTTP\/1\.1\r\nHost: 127\.0\.0\.1:5173\r\n/);
  assert.match(head, /Accept: application\/json/);
  assert.match(head, /Content-Length: 2/);
  assert.doesNotMatch(head, /evil|secret|Injected/);
});

const hasPython = spawnSync("python3", ["--version"]).status === 0;
const spawnRelay = (_w, port) => spawn("python3", ["-c", PREVIEW_RELAY_PY, String(port)], { stdio: ["pipe", "pipe", "pipe"] });

test("in-VM relay script streams bytes both ways (HMR-capable transport)", { skip: !hasPython }, async () => {
  const upstream = net.createServer((sock) => sock.pipe(sock));
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const port = upstream.address().port;
  const child = spawnRelay(null, port);
  try {
    const got = new Promise((resolve) => {
      let buf = "";
      child.stdout.on("data", (d) => {
        buf += d;
        if (buf.includes("ping-pong")) resolve(buf);
      });
    });
    child.stdin.write("ping-pong");
    assert.equal(await got, "ping-pong");
  } finally {
    child.kill("SIGKILL");
    upstream.close();
  }
});

test("daemon HTTP proxy streams dev-server responses and refuses undetected ports", { skip: !hasPython }, async () => {
  const dev = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/plain", "x-upstream-host": req.headers.host || "" });
      res.end(`dev:${req.method}:${req.url}:${body}`);
    });
  });
  await new Promise((r) => dev.listen(0, "127.0.0.1", r));
  const devPort = dev.address().port;
  const handler = createPreviewProxyHandler({
    listeningPorts: async () => ({ ports: [devPort] }),
    spawnRelay,
  });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const m = u.pathname.match(/^\/proxy\/([^/]+)(\/.*)?$/);
    handler(req, res, { name: "fake", id: "ws1" }, m[1], m[2] || "/", u.search);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await fetch(`${base}/proxy/${devPort}/hello?x=1`, { method: "POST", body: "abc" });
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "dev:POST:/hello?x=1:abc");
    assert.equal(ok.headers.get("x-upstream-host"), `127.0.0.1:${devPort}`);

    const undetected = await fetch(`${base}/proxy/3000/`);
    assert.equal(undetected.status, 404);
    const infra = await fetch(`${base}/proxy/9222/`);
    assert.equal(infra.status, 404);
  } finally {
    server.close();
    dev.close();
  }
});

test("WS upgrade is ticket-gated and pipes HMR bytes through the relay", { skip: !hasPython }, async () => {
  // Fake dev-server WS endpoint: raw TCP echo after a canned 101 head.
  const dev = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const headEnd = buf.indexOf("\r\n\r\n");
      if (headEnd >= 0 && !sock.__upgraded) {
        sock.__upgraded = true;
        sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        const rest = buf.subarray(headEnd + 4);
        if (rest.length) sock.write(rest);
      } else if (sock.__upgraded) {
        sock.write(d);
      }
    });
  });
  await new Promise((r) => dev.listen(0, "127.0.0.1", r));
  const devPort = dev.address().port;

  const tickets = new PreviewTicketStore();
  const upgrade = createPreviewUpgradeHandler({
    tickets,
    listeningPorts: async () => ({ ports: [devPort] }),
    spawnRelay,
  });
  const server = http.createServer((_req, res) => res.end());
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    upgrade(req, socket, head, previewRoute(url.pathname), url).catch(() => socket.destroy());
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const serverPort = server.address().port;

  const attempt = (path) =>
    new Promise((resolve) => {
      const sock = net.connect(serverPort, "127.0.0.1", () => {
        sock.write(
          `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${serverPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      let buf = "";
      const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 3000);
      sock.on("data", (d) => {
        buf += d;
        if (buf.includes("101") && !sock.__sent) {
          sock.__sent = true;
          sock.write("hmr-frame");
        }
        if (buf.includes("hmr-frame")) {
          clearTimeout(timer);
          sock.destroy();
          resolve(buf);
        }
        if (buf.includes("401") || buf.includes("404")) {
          clearTimeout(timer);
          sock.destroy();
          resolve(buf);
        }
      });
      sock.on("error", () => { clearTimeout(timer); resolve(buf); });
    });

  try {
    const noTicket = await attempt(`/workspaces/ws1/preview/ws/${devPort}/`);
    assert.match(noTicket, /401/);
    const wrongPort = tickets.issue("ws1", 3000);
    const denied = await attempt(`/workspaces/ws1/preview/ws/${devPort}/?ticket=${wrongPort.ticket}`);
    assert.match(denied, /401/);

    const { ticket } = tickets.issue("ws1", devPort);
    const ok = await attempt(`/workspaces/ws1/preview/ws/${devPort}/?ticket=${ticket}`);
    assert.match(ok, /101 Switching Protocols/);
    assert.match(ok, /hmr-frame/);
  } finally {
    server.close();
    dev.close();
  }
});
