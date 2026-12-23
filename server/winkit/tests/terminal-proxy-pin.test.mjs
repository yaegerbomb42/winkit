/* Terminal allowlist proxy: resolve once, dial only a validated IP.
   Failing-first: startAllowlistProxy dialed by hostname (DNS rebinding
   to private/metadata unchecked), allowed any dest port, a bad port
   could throw in the connect handler, and sockets had no timeout/cap.
   Run: node --test tests/terminal-proxy-pin.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";
import http from "node:http";
import { startAllowlistProxy } from "../daemon/tools/terminal.mjs";

const PUBLIC = "93.184.216.34";

function upstreamEcho(t) {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => sock.pipe(sock));
    server.listen(0, "127.0.0.1", () => {
      t.after(() => server.close());
      resolve(server.address().port);
    });
  });
}

/** Raw CONNECT through the proxy; resolves {status, socket, rest}. */
function connectVia(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxyPort, "127.0.0.1", () => {
      sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
    });
    let buf = "";
    sock.on("data", function onData(chunk) {
      buf += chunk.toString("latin1");
      const idx = buf.indexOf("\r\n\r\n");
      if (idx === -1) return;
      sock.off("data", onData);
      const status = Number(buf.slice(9, 12));
      resolve({ status, socket: sock, rest: buf.slice(idx + 4) });
    });
    sock.on("error", reject);
    sock.setTimeout(3000, () => { sock.destroy(); reject(new Error("connect timeout")); });
  });
}

test("proxy CONNECT: dials the validated IP, never the hostname", async (t) => {
  const echoPort = await upstreamEcho(t);
  const dials = [];
  const proxy = await startAllowlistProxy(["allowed.example"], {
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    connectImpl: (port, address, family) => {
      dials.push({ port, address, family });
      return net.connect(echoPort, "127.0.0.1");
    },
  });
  t.after(() => proxy.close());
  const { status, socket } = await connectVia(proxy.port, "allowed.example:443");
  assert.equal(status, 200);
  assert.deepEqual(dials, [{ port: 443, address: PUBLIC, family: 4 }]);
  const echoed = await new Promise((resolve) => {
    socket.once("data", (c) => resolve(c.toString()));
    socket.write("ping-through-tunnel");
  });
  assert.equal(echoed, "ping-through-tunnel");
  socket.destroy();
});

test("proxy CONNECT: private/mixed/metadata DNS answers refuse pre-connect", async (t) => {
  for (const rows of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: PUBLIC, family: 4 }, { address: "10.0.0.5", family: 4 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "::ffff:127.0.0.1", family: 6 }],
    [],
  ]) {
    let dialed = 0;
    const proxy = await startAllowlistProxy(["rebind.example"], {
      lookupImpl: async () => rows,
      connectImpl: () => { dialed++; return net.connect(9, "127.0.0.1"); },
    });
    t.after(() => proxy.close());
    const { status, socket } = await connectVia(proxy.port, "rebind.example:443");
    assert.equal(status, 403, JSON.stringify(rows));
    assert.equal(dialed, 0, JSON.stringify(rows));
    socket.destroy();
    await proxy.close();
  }
});

test("proxy CONNECT: bad port 400s without crashing, non-80/443 refuses", async (t) => {
  let dialed = 0;
  const proxy = await startAllowlistProxy(["allowed.example"], {
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    connectImpl: () => { dialed++; return net.connect(9, "127.0.0.1"); },
  });
  t.after(() => proxy.close());
  for (const [authority, want] of [
    ["allowed.example:99999", 400],
    ["allowed.example:abc", 400],
    ["allowed.example:22", 403],
    ["allowed.example:2375", 403],
    ["other.example:443", 403],
  ]) {
    const { status, socket } = await connectVia(proxy.port, authority);
    assert.equal(status, want, authority);
    socket.destroy();
  }
  assert.equal(dialed, 0);
});

test("proxy HTTP: pinned dial, Host preserved, proxy headers stripped", async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.end("upstream-ok");
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  t.after(() => upstream.close());
  const upPort = upstream.address().port;
  const dials = [];
  const proxy = await startAllowlistProxy(["allowed.example"], {
    allowedPorts: [upPort],
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    connectImpl: (port, address) => {
      dials.push({ port, address });
      return net.connect(upPort, "127.0.0.1");
    },
  });
  t.after(() => proxy.close());
  const body = await new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: proxy.port, method: "GET",
      path: `http://allowed.example:${upPort}/a?b=c`,
      headers: { host: `allowed.example:${upPort}`, "proxy-authorization": "Basic x", "proxy-connection": "keep-alive" },
    }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, data }));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(body.status, 200);
  assert.equal(body.data, "upstream-ok");
  assert.deepEqual(dials, [{ port: upPort, address: PUBLIC }]);
  assert.equal(seen[0].url, "/a?b=c");
  assert.equal(seen[0].headers.host, `allowed.example:${upPort}`);
  assert.equal(seen[0].headers["proxy-authorization"], undefined);
  assert.equal(seen[0].headers["proxy-connection"], undefined);
});

test("proxy HTTP: rebind answer refuses, non-http scheme refuses", async (t) => {
  let dialed = 0;
  const proxy = await startAllowlistProxy(["rebind.example"], {
    lookupImpl: async () => [{ address: "192.168.1.1", family: 4 }],
    connectImpl: () => { dialed++; return net.connect(9, "127.0.0.1"); },
  });
  t.after(() => proxy.close());
  for (const path of ["http://rebind.example/", "https://rebind.example/", "http://rebind.example:8080/"]) {
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: proxy.port, path }, (res) => {
        res.resume(); res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject); req.end();
    });
    assert.equal(status, 403, path);
  }
  assert.equal(dialed, 0);
});

test("proxy: explicit localhost allowlist still works (operator opt-in)", async (t) => {
  const echoPort = await upstreamEcho(t);
  const proxy = await startAllowlistProxy(["localhost"], { allowedPorts: [echoPort] });
  t.after(() => proxy.close());
  const { status, socket } = await connectVia(proxy.port, `localhost:${echoPort}`);
  assert.equal(status, 200);
  socket.destroy();
});

test("proxy: connection cap and idle timeout bound tunnels", async (t) => {
  const echoPort = await upstreamEcho(t);
  const proxy = await startAllowlistProxy(["localhost"], {
    allowedPorts: [echoPort], maxConnections: 1, idleTimeoutMs: 80,
  });
  t.after(() => proxy.close());
  const first = await connectVia(proxy.port, `localhost:${echoPort}`);
  assert.equal(first.status, 200);
  const second = await connectVia(proxy.port, `localhost:${echoPort}`);
  assert.equal(second.status, 503);
  second.socket.destroy();
  // Idle tunnel is torn down by the proxy, freeing the slot.
  await new Promise((resolve) => {
    if (first.socket.destroyed) return resolve();
    first.socket.once("close", resolve);
    setTimeout(resolve, 2000);
  });
  assert.equal(first.socket.destroyed, true);
  const third = await connectVia(proxy.port, `localhost:${echoPort}`);
  assert.equal(third.status, 200);
  third.socket.destroy();
});
