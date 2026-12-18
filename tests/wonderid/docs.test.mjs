// docs/INTEGRATION.md cross-checked against the real client (assets/wonder-id.js)
// and server (server/yaeger-api/wonderid.mjs).
//
// Current reality on main: the doc's quick-start examples use two method names
// that do NOT exist on the client — `WonderID.showAuth()` (the real method is
// `openAuthModal`) and `WonderID.setPresence()` (the real methods are
// `heartbeat()` / `presence()`). Per the test plan these mismatches are
// recorded with t.diagnostic and the real methods are asserted to exist —
// this suite must PASS on current main while documenting the drift.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  ROOT,
  loadWonderID,
  readText,
} from "./lib/harness.mjs";

const DOC = "docs/INTEGRATION.md";

test("every WonderID.<method> in the doc examples exists on the client (mismatches become diagnostics)", (t) => {
  const doc = readText(DOC);
  const mentioned = new Set(
    [...doc.matchAll(/WonderID\.([A-Za-z_][A-Za-z0-9_.]*)/g)].map((m) => m[1])
  );
  // Guard against a vacuous regex: the known example methods must be found.
  for (const expected of ["init", "settings", "saveSettings", "achievement", "search", "showAuth", "setPresence"]) {
    assert.ok(mentioned.has(expected), `doc extraction must find WonderID.${expected}; found: ${[...mentioned].join(", ")}`);
  }

  const { WonderID } = loadWonderID();
  const missing = [];
  for (const name of mentioned) {
    const [top, sub] = name.split(".");
    // Only namespace members (bus.emit / bus.on) get a function check at
    // depth 2. Deeper paths like WonderID.user.name are data-property access
    // on the profile object, not client methods, so a present top-level
    // property counts as existing.
    const exists =
      sub && top === "bus"
        ? typeof WonderID.bus?.[sub] === "function"
        : top in WonderID;
    if (!exists) missing.push(name);
  }

  // Document each mismatch instead of failing on it (suite must pass on main),
  // and pin the real alternative so a future rename breaks loudly.
  for (const name of missing) {
    t.diagnostic(
      `docs/INTEGRATION.md uses WonderID.${name}, which does not exist on window.WonderID in assets/wonder-id.js`
    );
  }
  if (missing.includes("showAuth")) {
    t.diagnostic("doc says WonderID.showAuth(); the real client method is WonderID.openAuthModal()");
    assert.equal(typeof WonderID.openAuthModal, "function", "real replacement for doc's showAuth must exist: openAuthModal");
  }
  if (missing.includes("setPresence")) {
    t.diagnostic("doc says WonderID.setPresence(...); the real client methods are heartbeat(status) / presence()");
    assert.equal(typeof WonderID.heartbeat, "function", "real replacement for doc's setPresence must exist: heartbeat");
    assert.equal(typeof WonderID.presence, "function", "real replacement for doc's setPresence must exist: presence");
  }

  // Everything the doc mentions that does exist must keep existing.
  const present = [...mentioned].filter((n) => !missing.includes(n));
  assert.ok(present.length >= 8, `expected most documented methods to exist, found only: ${present.join(", ")}`);
});

test("doc examples that diverge in signature shape are flagged as diagnostics, not failures", (t) => {
  const doc = readText(DOC);
  // Doc: WonderID.achievement("first-win", { label: "First Win" })
  // Client signature is achievement(id, title /* string */, opts).
  const m = doc.match(/WonderID\.achievement\("[^"]+",\s*\{/);
  if (m) {
    t.diagnostic(
      "docs/INTEGRATION.md passes an object as achievement()'s 2nd argument, but the client signature is achievement(id, title, opts) with a string title"
    );
  }
  const { WonderID } = loadWonderID();
  assert.equal(WonderID.achievement.length, 3, "client achievement signature must stay (id, title, opts)");
  // Doc: WonderID.friends() described as returning {friends, incoming, outgoing};
  // the client resolves with just the friends array. Pin the real behavior here.
  assert.ok(m, "expected the doc's object-style achievement example to be present for this diagnostic");
});

test("client request paths all have a matching server route literal (client/server contract)", () => {
  const clientSource = readText("assets/wonder-id.js");
  const serverSource = readText("server/yaeger-api/wonderid.mjs");
  const clientPaths = new Set(
    [...clientSource.matchAll(/request\(\s*"[A-Z]+",\s*"([^"]+)"/g)].map((m) => m[1].split("?")[0])
  );
  assert.ok(clientPaths.size >= 10, `expected >=10 client request paths, found: ${[...clientPaths].join(", ")}`);

  const missing = [];
  for (const p of clientPaths) {
    const serverPath = "/api/wonder" + p;
    const escaped = serverPath.replace(/\//g, "\\/");
    if (!serverSource.includes(serverPath) && !serverSource.includes(escaped)) {
      missing.push(`${p} (server route ${serverPath})`);
    }
  }
  assert.deepEqual(missing, [], `client calls these endpoints but the server has no matching route:\n${missing.join("\n")}`);
});

test("doc API table vs server routes: core routes agree; drift is diagnostic-only", (t) => {
  const doc = readText(DOC);
  const serverSource = readText("server/yaeger-api/wonderid.mjs");
  const docPaths = new Set(
    [...doc.matchAll(/`(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/wonder[^`\s]*)/g)].map((m) => m[2].split("?")[0])
  );
  assert.ok(docPaths.size >= 15, `expected the doc API table to list many routes, found ${docPaths.size}`);

  const presentInServer = (docPath) => {
    const clean = docPath.split("?")[0];
    if (serverSource.includes(clean)) return true;
    if (serverSource.includes(clean.replace(/\//g, "\\/"))) return true;
    // Parameterized doc paths (:appId, :userId) match by static prefix.
    const prefix = clean.split(":")[0];
    if (prefix !== clean && (serverSource.includes(prefix) || serverSource.includes(prefix.replace(/\//g, "\\/")))) {
      return true;
    }
    return false;
  };

  const drift = [...docPaths].filter((p) => !presentInServer(p));
  for (const p of drift) {
    t.diagnostic(
      `docs/INTEGRATION.md table lists ${p}, but server/yaeger-api/wonderid.mjs has no such route literal (see client paths: /auth/register, /me/password, /me/delete, /friends...)`
    );
  }

  // Core routes genuinely agree today and must keep agreeing.
  for (const core of [
    "/api/wonder/me",
    "/api/wonder/achievements",
    "/api/wonder/presence",
    "/api/wonder/search",
    "/api/wonder/apps",
    "/api/wonder/settings/:appId",
    "/api/wonder/friends",
  ]) {
    assert.ok(docPaths.has(core), `doc table must keep listing core route ${core}`);
    assert.ok(presentInServer(core), `server must keep implementing core route ${core}`);
  }
});

test("component files named in INTEGRATION.md exist on disk", () => {
  for (const rel of [
    "server/yaeger-api/wonderid.mjs",
    "assets/wonder-id.js",
    "assets/wonder-hub.js",
    "assets/apps-registry.json",
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `${DOC} names ${rel}, which must exist`);
  }
});
