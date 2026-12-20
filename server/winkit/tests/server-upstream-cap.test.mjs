import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const localPair = await import("../src/lib/server/local-pair.ts");

// The last server-side upstream JSON reads (compute/mode daemon /state,
// vm/mcp/install daemonCall, local-pair token exchange) buffered bodies
// whole via r.json(): a hostile/broken daemon could stream unbounded bytes
// into the app server (daemonCall even allows a 600s window). All three now
// read through the streaming capped reader.
const TOTAL = 8 * 1024 * 1024;

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

test("local-pair exchange refuses an oversized token body instead of buffering it whole", async () => {
  let written = 0;
  const chunk = Buffer.alloc(64 * 1024, "x");
  const { server, port } = await serve((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"token":"');
    const timer = setInterval(() => {
      if (written >= TOTAL || res.destroyed || res.writableEnded) {
        clearInterval(timer);
        if (!res.destroyed && !res.writableEnded) res.end('"}');
        return;
      }
      written += chunk.byteLength;
      if (!res.write(chunk)) {
        // backpressure: next tick retries; a client cancel destroys res
      }
    }, 1);
    res.on("close", () => clearInterval(timer));
    res.on("error", () => clearInterval(timer));
  });
  try {
    const out = await localPair.exchangeLocalPairSecret("s".repeat(43), port);
    assert.equal(out.token, undefined, "oversized body must not yield a token");
    assert.match(out.error ?? "", /local auto-pair failed|oversized|too large/i);
    assert.ok(written < TOTAL, `server wrote ${written} of ${TOTAL} bytes before client stopped it`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("local-pair exchange still accepts a normal token body", async () => {
  const { server, port } = await serve((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ token: "tok-123" }));
  });
  try {
    const out = await localPair.exchangeLocalPairSecret("s".repeat(43), port);
    assert.equal(out.token, "tok-123");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("compute/mode, mcp/install and local-pair read upstream bodies through the capped reader", () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const rel of [
    "src/app/api/compute/mode/route.ts",
    "src/app/api/vm/mcp/install/route.ts",
    "src/lib/server/local-pair.ts",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(!/\.json\(\)/.test(src), `${rel} still buffers an upstream body via .json()`);
    assert.match(src, /readBodyCapped|readResponseJsonCapped/, `${rel} must use a streaming capped reader`);
  }
});
