/* Tests for the dependency-free Redis client and shared rate limiter.
 *
 * A tiny in-process RESP server stands in for Redis: it implements PING,
 * INCR, PEXPIRE, SUBSCRIBE and PUBLISH. That exercises the real wire format
 * (arrays, bulk strings, integer replies, pub/sub pushes) without requiring a
 * Redis daemon in CI. Real Redis is noted as an integration target in the
 * README.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { freePort } from "./helpers.mjs";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { RedisClient, connectRedis, encodeCommand, parseRedisUrl } from "../redis-client.mjs";
import { createSharedRateLimiter } from "../redis-rate-limit.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseCommands(buf) {
  const commands = [];
  let i = 0;
  for (;;) {
    if (i >= buf.length || buf[i] !== 42) break; // '*'
    const eol = buf.indexOf("\r\n", i + 1);
    if (eol < 0) break;
    const count = Number(buf.toString("utf8", i + 1, eol));
    let pos = eol + 2;
    const args = [];
    let ok = true;
    for (let k = 0; k < count; k++) {
      if (buf[pos] !== 36) { ok = false; break; } // '$'
      const end = buf.indexOf("\r\n", pos + 1);
      if (end < 0) { ok = false; break; }
      const len = Number(buf.toString("utf8", pos + 1, end));
      if (buf.length < end + 2 + len + 2) { ok = false; break; }
      args.push(buf.toString("utf8", end + 2, end + 2 + len));
      pos = end + 2 + len + 2;
    }
    if (!ok) break;
    commands.push(args);
    i = pos;
  }
  return { commands, rest: buf.subarray(i) };
}

async function mockRedis() {
  const values = new Map();
  const commands = [];
  const subscribers = new Map();
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = parseCommands(buf);
      buf = parsed.rest;
      for (const args of parsed.commands) handle(socket, args);
    });
  });

  function reply(socket, value) {
    const text = String(value);
    socket.write(`$${Buffer.byteLength(text)}\r\n${text}\r\n`);
  }

  function handle(socket, args) {
    commands.push(args);
    const cmd = String(args[0] || "").toUpperCase();
    if (cmd === "PING") return socket.write("+PONG\r\n");
    if (cmd === "INCR") {
      const value = (values.get(args[1]) || 0) + 1;
      values.set(args[1], value);
      return socket.write(`:${value}\r\n`);
    }
    if (cmd === "PEXPIRE") return socket.write(":1\r\n");
    if (cmd === "SUBSCRIBE") {
      subscribers.set(args[1], socket);
      const channel = args[1];
      socket.write(`*3\r\n$9\r\nsubscribe\r\n$${Buffer.byteLength(channel)}\r\n${channel}\r\n:1\r\n`);
      return;
    }
    if (cmd === "PUBLISH") {
      const [, channel, payload] = args;
      const sub = subscribers.get(channel);
      if (sub) {
        sub.write(
          `*3\r\n$7\r\nmessage\r\n$${Buffer.byteLength(channel)}\r\n${channel}\r\n$${Buffer.byteLength(payload)}\r\n${payload}\r\n`,
        );
      }
      return socket.write(":1\r\n");
    }
    if (cmd === "QUIT") {
      socket.write("+OK\r\n");
      return socket.end();
    }
    return reply(socket, "OK");
  }

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    port,
    url: `redis://127.0.0.1:${port}`,
    commands,
    values,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    }),
  };
}

describe("redis wire client", () => {
  it("parses URLs and encodes commands", () => {
    assert.deepEqual(
      { host: parseRedisUrl("redis://user:p%40ss@cache:6380/2").host, db: parseRedisUrl("redis://cache:6380/2").db },
      { host: "cache", db: 2 },
    );
    assert.equal(parseRedisUrl("redis://user:p%40ss@cache:6380").password, "p@ss");
    assert.equal(encodeCommand(["SET", "a", "b"]).toString(), "*3\r\n$3\r\nSET\r\n$1\r\na\r\n$1\r\nb\r\n");
    assert.throws(() => parseRedisUrl("http://nope"));
  });

  it("runs commands and receives pub/sub messages", async () => {
    const mock = await mockRedis();
    const client = await connectRedis(mock.url);
    assert.ok(client);
    assert.equal(await client.command("PING"), "PONG");
    assert.equal(await client.command("INCR", "counter"), 1);
    assert.equal(await client.command("INCR", "counter"), 2);
    assert.equal(await client.command("PEXPIRE", "counter", 1000), 1);

    const received = [];
    const sub = await client.subscribe("news", (payload) => received.push(payload));
    await delay(30);
    await client.command("PUBLISH", "news", "hello");
    await delay(80);
    assert.deepEqual(received, ["hello"]);
    sub.close();
    client.close();
    await mock.close();
  });

  it("falls back cleanly when Redis disappears", async () => {
    const mock = await mockRedis();
    const client = await connectRedis(mock.url);
    const limiter = createSharedRateLimiter({ redis: client });
    const policy = { capacity: 2, refillPerSec: 1 };
    assert.equal(await limiter.allow("a", policy), true);
    assert.equal(await limiter.allow("a", policy), true);
    assert.equal(await limiter.allow("a", policy), false, "shared window enforces capacity");
    assert.equal(await limiter.allow("b", policy), true, "separate identities have separate budgets");
    await mock.close();
    await delay(80);
    assert.equal(await limiter.allow("a", policy), null, "caller falls back to the local limiter");
    assert.equal(limiter.up(), false);
    client.close();
  });
});

describe("API uses Redis for shared limits", { timeout: 30_000 }, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-redis-"));
  let port;
  let base;
  let mock;
  let child;

  before(async () => {
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    mock = await mockRedis();
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        YAEGER_STATE_FILE: path.join(tmpDir, "state.json"),
        REDIS_URL: mock.url,
        REST_AUTH_MODE: "warn",
        LOG_LEVEL: "error",
        MP_MAX_CONNECTIONS_PER_IP: "200",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (child.exitCode !== null) throw new Error(`server exited: ${stderr}`);
      try {
        const res = await fetch(`${base}/ping`);
        if (res.ok) return;
      } catch {}
      await delay(100);
    }
    throw new Error("server did not start");
  });

  after(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await delay(200);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await mock?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports a failed Redis as not-ready and keeps local limits", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-redis-down-"));
    const downPort = await freePort();
    const downBase = `http://127.0.0.1:${downPort}`;
    const downChild = spawn(process.execPath, ["server.mjs"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: String(downPort),
        YAEGER_STATE_FILE: path.join(dir, "state.json"),
        REDIS_URL: "redis://127.0.0.1:1",
        REST_AUTH_MODE: "warn",
        LOG_LEVEL: "error",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const start = Date.now();
      while (Date.now() - start < 10_000) {
        try {
          if ((await fetch(`${downBase}/ping`)).ok) break;
        } catch {}
        await delay(100);
      }
      let ready = null;
      const wait = Date.now();
      while (Date.now() - wait < 8_000) {
        ready = await fetch(`${downBase}/readyz`).catch(() => null);
        if (ready && ready.status === 503) break;
        await delay(150);
      }
      assert.equal(ready?.status, 503);
      assert.equal((await ready.json()).checks.redis, "down");
      const score = await fetch(`${downBase}/api/games/scores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player: "fallback", score: 1 }),
      });
      assert.equal(score.status, 201, "local limiter still accepts writes");
    } finally {
      downChild.kill("SIGTERM");
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records REST score budgets in Redis", async () => {
    const start = Date.now();
    let sawKey = false;
    while (Date.now() - start < 5_000 && !sawKey) {
      await fetch(`${base}/api/games/scores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player: "Redis", score: 1 }),
      });
      await delay(150);
      sawKey = mock.commands.some((args) => String(args[0]).toUpperCase() === "INCR" && String(args[1]).startsWith("yaeger:rl:scores:"));
    }
    assert.equal(sawKey, true, "score writes should INCR a shared Redis bucket");
    const ready = await fetch(`${base}/readyz`);
    const body = await ready.json();
    assert.equal(body.checks.redis, "up");
    assert.equal(ready.status, 200);
  });
});
