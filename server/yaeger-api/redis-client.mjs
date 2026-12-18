/* Tiny dependency-free Redis client (RESP2).
 *
 * Only what the API needs for shared rate limiting and pub/sub health:
 * commands (AUTH/SELECT/PING/INCR/PEXPIRE/GET/SET/DEL) and channel messages.
 * No reconnect loops: on a broken connection commands reject with
 * `redis_down`, callers fall back to the in-process limiter, and a later
 * connect() can be attempted again by the caller.
 */
import net from "node:net";
import tls from "node:tls";
import { logEvent } from "./log.mjs";

export function parseRedisUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
    throw new Error(`unsupported Redis protocol: ${url.protocol}`);
  }
  const db = url.pathname && url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0;
  return {
    host: url.hostname || "127.0.0.1",
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number.isInteger(db) ? db : 0,
    tls: url.protocol === "rediss:",
  };
}

export function encodeCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const value = String(arg);
    out += `$${Buffer.byteLength(value, "utf8")}\r\n${value}\r\n`;
  }
  return Buffer.from(out, "utf8");
}

function parseValue(buf, start) {
  if (start >= buf.length) return null;
  const type = String.fromCharCode(buf[start]);
  const eol = buf.indexOf("\r\n", start + 1);
  if (eol < 0) return null;
  const line = buf.toString("utf8", start + 1, eol);
  if (type === "+") return { value: line, next: eol + 2 };
  if (type === "-") return { error: line, next: eol + 2 };
  if (type === ":") return { value: Number(line), next: eol + 2 };
  if (type === "$") {
    const length = Number(line);
    if (length === -1) return { value: null, next: eol + 2 };
    if (!Number.isFinite(length) || length < 0) return { error: "bad_bulk_length", next: eol + 2 };
    if (buf.length < eol + 2 + length + 2) return null;
    return { value: buf.toString("utf8", eol + 2, eol + 2 + length), next: eol + 2 + length + 2 };
  }
  if (type === "*") {
    const count = Number(line);
    if (count === -1) return { value: null, next: eol + 2 };
    if (!Number.isFinite(count) || count < 0) return { error: "bad_array_length", next: eol + 2 };
    const items = [];
    let pos = eol + 2;
    for (let i = 0; i < count; i++) {
      const item = parseValue(buf, pos);
      if (!item) return null;
      if (item.error) return item;
      items.push(item.value);
      pos = item.next;
    }
    return { value: items, next: pos };
  }
  return { error: "protocol_error", next: eol + 2 };
}

class RespConnection {
  constructor({ host, port, tls: useTls = false, connectTimeoutMs = 2000, name = "redis" }) {
    this.host = host;
    this.port = port;
    this.useTls = useTls;
    this.connectTimeoutMs = connectTimeoutMs;
    this.name = name;
    this.socket = null;
    this.pending = [];
    this.buffer = Buffer.alloc(0);
    this.onPush = null;
    this.closed = true;
  }

  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => fail(new Error("redis_connect_timeout")), this.connectTimeoutMs);
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { this.socket?.destroy(); } catch {}
        reject(err);
      };
      const connect = this.useTls ? tls.connect : net.connect;
      this.socket = connect({ host: this.host, port: this.port });
      this.socket.setNoDelay?.(true);
      this.socket.once("connect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.closed = false;
        resolve();
      });
      this.socket.on("error", (err) => {
        if (!settled) return fail(err);
        this.failPending(err);
      });
      this.socket.on("close", () => {
        this.closed = true;
        this.failPending(new Error("redis_down"));
      });
      this.socket.on("data", (chunk) => this.feed(chunk));
    });
  }

  feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = parseValue(this.buffer, 0);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.next);
      if (parsed.error) {
        const waiter = this.pending.shift();
        waiter?.reject(new Error(parsed.error));
        continue;
      }
      if (Array.isArray(parsed.value) && (parsed.value[0] === "message" || parsed.value[0] === "pmessage")) {
        try { this.onPush?.(parsed.value); } catch (err) { logEvent("warn", "redis.push_handler_failed", { message: String(err?.message || err).slice(0, 120) }); }
        continue;
      }
      const waiter = this.pending.shift();
      waiter?.resolve(parsed.value);
    }
  }

  failPending(err) {
    while (this.pending.length) this.pending.shift().reject(err);
  }

  send(args) {
    if (this.closed) return Promise.reject(new Error("redis_down"));
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket.write(encodeCommand(args));
    });
  }

  close() {
    this.closed = true;
    this.failPending(new Error("redis_closed"));
    try { this.socket?.end(); } catch {}
    try { this.socket?.destroy(); } catch {}
  }
}

export class RedisClient {
  constructor(config, { connectTimeoutMs = 2000 } = {}) {
    this.config = typeof config === "string" ? parseRedisUrl(config) : config;
    this.connectTimeoutMs = connectTimeoutMs;
    this.conn = null;
  }

  get connected() {
    return Boolean(this.conn && !this.conn.closed);
  }

  async connect() {
    const conn = new RespConnection({ host: this.config.host, port: this.config.port, tls: this.config.tls, connectTimeoutMs: this.connectTimeoutMs });
    await conn.open();
    if (this.config.password) {
      const args = this.config.username ? ["AUTH", this.config.username, this.config.password] : ["AUTH", this.config.password];
      await conn.send(args);
    }
    if (this.config.db) await conn.send(["SELECT", this.config.db]);
    this.conn = conn;
    return this;
  }

  command(...args) {
    if (!this.conn) return Promise.reject(new Error("redis_down"));
    return this.conn.send(args);
  }

  async subscribe(channel, handler) {
    const conn = new RespConnection({ host: this.config.host, port: this.config.port, tls: this.config.tls, connectTimeoutMs: this.connectTimeoutMs });
    await conn.open();
    if (this.config.password) {
      const args = this.config.username ? ["AUTH", this.config.username, this.config.password] : ["AUTH", this.config.password];
      await conn.send(args);
    }
    if (this.config.db) await conn.send(["SELECT", this.config.db]);
    conn.onPush = (message) => {
      if (message[0] === "message" && message[1] === channel) handler(String(message[2]));
    };
    await conn.send(["SUBSCRIBE", channel]);
    return { channel, close: () => conn.close() };
  }

  close() {
    this.conn?.close();
    this.conn = null;
  }
}

export async function connectRedis(raw, { log = null, timeoutMs = 2000 } = {}) {
  try {
    const client = new RedisClient(raw, { connectTimeoutMs: timeoutMs });
    await client.connect();
    await client.command("PING");
    return client;
  } catch (err) {
    (log || { warn: (event, fields) => logEvent("warn", event, fields) }).warn?.("redis.connect_failed", {
      host: (() => { try { return parseRedisUrl(raw).host; } catch { return "unknown"; } })(),
      message: String(err?.message || err).slice(0, 120),
    });
    return null;
  }
}
