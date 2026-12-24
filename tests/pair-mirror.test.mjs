import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirror audit 2026-12-23 (queued after #745 operator-token): the two
// public/winkit.mjs mirrors drifted in opposite directions on pairing.
//  - apps handlePair redeemed the one-time code BEFORE checking the
//    operator token, so manual operator pairings burned the code's
//    5-failure budget and could revoke the real code; it also called
//    pairWorkspace() inside sessions.create(), AFTER redeem, so a
//    malformed workspace id burned a valid one-time code. Server
//    pre-validates the namespace and checks the operator token first.
//  - server writeLocalPairSecret used a plain writeFileSync for the
//    host-local auto-pair secret; a crash mid-write leaves a truncated
//    secret file. Apps writes via atomicWrite (tmp + rename, 0600).
// Both mirrors must keep the safe ordering/write. handlePair and
// writeLocalPairSecret are not exported, so this guard pins the
// source ordering both surfaces must preserve.
const here = path.dirname(fileURLToPath(import.meta.url));
const surfaces = {
  server: path.join(here, "..", "public", "winkit.mjs"),
  apps: path.join(here, "..", "..", "..", "apps", "winkit", "public", "winkit.mjs"),
};

function slice(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing ${endMarker} after ${startMarker}`);
  return src.slice(start, end);
}

for (const [name, file] of Object.entries(surfaces)) {
  test(`pair mirror (${name}): handlePair pre-validates and checks operator token before redeem`, (t) => {
    if (!fs.existsSync(file)) { t.skip(`${name} tree absent (standalone checkout)`); return; }
    const src = fs.readFileSync(file, "utf8");
    const body = slice(src, "async function handlePair(req, res)", "host-local auto-pair secret");
    const redeem = body.indexOf("pairing.redeem(");
    assert.notEqual(redeem, -1, "handlePair redeems the pairing code");
    const namespace = body.indexOf("pairWorkspace(req, body)");
    assert.ok(namespace !== -1 && namespace < redeem,
      "workspace namespace is validated before the one-time code is redeemed");
    assert.ok(!/sessions\.create\(\{[^}]*pairWorkspace/.test(body),
      "pairWorkspace is not deferred into sessions.create() after redeem");
    const operator = body.indexOf("safeEqual(code, TOKEN)");
    assert.ok(operator !== -1 && operator < redeem,
      "operator token is checked before redeem so it never burns the code failure budget");
  });

  test(`pair mirror (${name}): writeLocalPairSecret writes the secret atomically`, (t) => {
    if (!fs.existsSync(file)) { t.skip(`${name} tree absent (standalone checkout)`); return; }
    const src = fs.readFileSync(file, "utf8");
    const body = slice(src, "function writeLocalPairSecret()", "let localPairSecret");
    assert.ok(body.includes("atomicWrite(file, secret"),
      "local-pair secret is written via atomicWrite (tmp + rename)");
    assert.ok(!body.includes("fs.writeFileSync(file, secret"),
      "local-pair secret is not written with a plain truncating writeFileSync");
  });
}
