/* Integration tests for assets/wonder-mp.js against a real /mp server.
 *
 * The browser library is executed in a small vm context with a fake DOM so we
 * can assert the behaviours games depend on: one-click join, a single status
 * pill, transport-drop auto-rejoin (same player/host), and clean leave.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { io as ioClient } from "socket.io-client";

import { setupRealtime } from "../realtime.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_SOURCE = fs.readFileSync(path.resolve(here, "../../../assets/wonder-mp.js"), "utf8");

let server;
let rt;
let url;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function storage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function makeDom() {
  const body = {
    children: [],
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; return child; },
  };
  function element(selectorMap = {}) {
    return {
      id: "",
      textContent: "",
      style: { cssText: "" },
      children: [],
      parentNode: null,
      appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
      removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; return child; },
      addEventListener() {},
      querySelector(selector) { return selectorMap[selector] || (selectorMap[selector] = element()); },
    };
  }
  const document = {
    readyState: "complete",
    head: { appendChild() {} },
    body,
    createElement: () => element(),
    getElementById(id) {
      const walk = (node) => {
        if (node.id === id) return node;
        for (const child of node.children || []) {
          const hit = walk(child);
          if (hit) return hit;
        }
        return null;
      };
      return walk(body);
    },
  };
  return { document, body };
}

async function joinClient(game) {
  const { document, body } = makeDom();
  const statuses = [];
  const location = {
    hostname: "yaegerbomb42.github.io",
    search: "",
    href: "https://yaegerbomb42.github.io/apps/test/",
    split: (value) => String(value).split("?")[0],
  };
  const context = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    URL,
    URLSearchParams,
    location,
    localStorage: storage(),
    sessionStorage: storage(),
    navigator: {},
    document,
    io: ioClient,
    WONDER_MP_ORIGIN: url,
  };
  context.window = context;
  context.history = { replaceState(_state, _title, next) { location.href = String(next); } };
  vm.createContext(context);
  vm.runInContext(CLIENT_SOURCE, context);

  const mp = await context.WonderMP.join({
    game,
    name: "Tester",
    maxPlayers: 4,
    onStatus: (status) => statuses.push(status),
    onState: () => {},
    onMsg: () => {},
  });
  return { context, body, statuses, mp };
}

before(async () => {
  server = http.createServer();
  rt = setupRealtime(server, {
    state: {},
    saveState() {},
    callLiteLLM: async () => ({ content: "" }),
    ALLOWED_ORIGINS: new Set(["https://yaegerbomb42.github.io"]),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  rt.mp.close();
  await new Promise((resolve) => rt.io.close(resolve));
});

describe("wonder-mp.js client", () => {
  it("joins a fresh room as host and mounts exactly one status pill", async () => {
    const { context, body, mp } = await joinClient(`c_${Math.random().toString(36).slice(2, 8)}`);
    assert.equal(mp.online, true);
    assert.equal(mp.mode, "online");
    assert.equal(mp.isHost, true);
    assert.ok(mp.code);

    context.WonderMP.mountPill(mp, { label: "Test" });
    context.WonderMP.mountPill(mp, { label: "Test" });
    assert.equal(body.children.length, 1, "re-mounting replaces the pill");

    mp.leave();
    assert.equal(mp.online, false);
    assert.equal(mp.code, null);
    assert.equal(mp.isHost, false);
    assert.equal(mp.room, null);
  });

  it("auto-rejoins the same player and host role after a transport drop", async () => {
    const { mp, statuses } = await joinClient(`c_${Math.random().toString(36).slice(2, 8)}`);
    const playerId = mp.playerId;
    const code = mp.code;
    assert.equal(mp.isHost, true);

    // Simulate a dropped connection rather than a deliberate leave.
    mp._socket.io.reconnectionDelay(50);
    mp._socket.io.reconnectionDelayMax(80);
    mp._socket.io.randomizationFactor(0);
    mp._socket.io.engine.close();

    await waitFor(() => statuses.some((s) => s.reconnected === true), "client rejoin");
    assert.equal(mp.online, true);
    assert.equal(mp.playerId, playerId);
    assert.equal(mp.code, code);
    assert.equal(mp.isHost, true);

    const room = rt.mp.rooms.get(`${mp.game}:${code}`);
    assert.ok(room, "server room still exists");
    assert.equal(room.players.filter((p) => p.connected).length, 1, "no duplicate player");
    assert.equal(room.hostId, playerId);
    mp.leave();
  });
});
