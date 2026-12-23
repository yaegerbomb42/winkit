import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadOperatorToken } from "../public/winkit.mjs";

// Mirror audit 2026-12-23: apps/winkit loadOperatorToken regenerates a
// malformed token file and writes atomically; the server daemon accepted
// any non-empty file contents as the operator token forever. A truncated
// or corrupted token file (crash mid-write, partial restore, hand edit)
// silently became a weak, guessable operator credential with unbound
// workspace scope. Server must enforce the same 48-hex shape.
function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-optok-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("operator token: malformed token file is regenerated, not trusted", (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, "token"), "x");
  const tok = loadOperatorToken(home);
  assert.match(tok, /^[0-9a-f]{48}$/);
  assert.equal(fs.readFileSync(path.join(home, "token"), "utf8").trim(), tok);
});

test("operator token: valid existing token is preserved", (t) => {
  const home = tmpHome(t);
  const existing = "a".repeat(48);
  fs.writeFileSync(path.join(home, "token"), existing + "\n");
  assert.equal(loadOperatorToken(home), existing);
});

test("operator token: missing file creates 48-hex token with 0600", (t) => {
  const home = tmpHome(t);
  const tok = loadOperatorToken(home);
  assert.match(tok, /^[0-9a-f]{48}$/);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(home, "token")).mode & 0o777, 0o600);
  }
});
