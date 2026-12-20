import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { TerminalSandbox } from "../daemon/tools/terminal.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-restore-jail-"));

function victimAndAttacker() {
  const rootA = tmp();
  const rootB = tmp();
  fs.writeFileSync(path.join(rootA, "secret.txt"), "VICTIM-SECRET\n");
  const boxA = new TerminalSandbox({ jailRoot: rootA });
  const ckpt = boxA.checkpoint("victim");
  fs.writeFileSync(path.join(rootB, "mine.txt"), "mine\n");
  const boxB = new TerminalSandbox({ jailRoot: rootB });
  boxB.ensureStore();
  return { rootA, rootB, boxA, boxB, ckpt };
}

test("terminal restore: traversal checkpointId cannot import another workspace's checkpoint", () => {
  const { rootB, boxA, boxB, ckpt } = victimAndAttacker();
  const rel = path.relative(boxB.ckptDir, path.join(boxA.ckptDir, ckpt.id));
  assert.throws(() => boxB.restore(rel), /unknown checkpoint/);
  assert.equal(fs.existsSync(path.join(rootB, "secret.txt")), false);
  assert.equal(fs.readFileSync(path.join(rootB, "mine.txt"), "utf8"), "mine\n");
});

test("terminal restore: symlinked checkpoint dir with a valid-format id is refused", () => {
  const { rootB, boxA, boxB, ckpt } = victimAndAttacker();
  fs.symlinkSync(path.join(boxA.ckptDir, ckpt.id), path.join(boxB.ckptDir, "ckpt-999-zzzz"));
  assert.throws(() => boxB.restore("ckpt-999-zzzz"), /unknown checkpoint/);
  assert.equal(fs.existsSync(path.join(rootB, "secret.txt")), false);
  assert.equal(fs.readFileSync(path.join(rootB, "mine.txt"), "utf8"), "mine\n");
});

test("terminal restore: manifest path escaping the tree fails before the jail is wiped", () => {
  const { rootA, rootB, boxB } = victimAndAttacker();
  const badDir = path.join(boxB.ckptDir, "ckpt-998-yyyy");
  fs.mkdirSync(path.join(badDir, "tree"), { recursive: true });
  const sha = crypto.createHash("sha256").update("VICTIM-SECRET\n").digest("hex");
  fs.writeFileSync(
    path.join(badDir, "manifest.json"),
    JSON.stringify({
      id: "ckpt-998-yyyy",
      files: [{ path: path.relative(path.join(badDir, "tree"), path.join(rootA, "secret.txt")), sha256: sha, bytes: 14 }],
    }),
  );
  assert.throws(() => boxB.restore("ckpt-998-yyyy"), /checkpoint corrupt/);
  assert.equal(fs.readFileSync(path.join(rootB, "mine.txt"), "utf8"), "mine\n");
});

test("terminal restore: malformed manifest shapes fail before the jail is wiped", () => {
  const { rootB, boxB } = victimAndAttacker();
  for (const [id, manifest] of [
    ["ckpt-997-xxxx", { files: "nope" }],
    ["ckpt-996-wwww", { files: [{ path: "a.txt", sha256: "not-hex" }] }],
    ["ckpt-995-vvvv", { files: [{ path: "/etc/passwd", sha256: "0".repeat(64) }] }],
  ]) {
    const dir = path.join(boxB.ckptDir, id);
    fs.mkdirSync(path.join(dir, "tree"), { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ id, ...manifest }));
    assert.throws(() => boxB.restore(id), /checkpoint corrupt/);
    assert.equal(fs.readFileSync(path.join(rootB, "mine.txt"), "utf8"), "mine\n");
  }
});

test("terminal readJobLog: traversal jobId cannot read a .log outside the job dir", () => {
  const { boxB } = victimAndAttacker();
  const outside = tmp();
  fs.writeFileSync(
    path.join(outside, "victim.log"),
    JSON.stringify({ seq: 1, stream: "stdout", line: "VICTIM-LOG", ts: 1 }) + "\n",
  );
  const rel = path.relative(boxB.jobDir, path.join(outside, "victim"));
  assert.throws(() => boxB.readJobLog(rel), /unknown job/);
});

test("terminal restore: own checkpoint still restores and verifies", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "note.txt"), "v1\n");
  const box = new TerminalSandbox({ jailRoot: root });
  const ckpt = box.checkpoint("before");
  fs.writeFileSync(path.join(root, "note.txt"), "v2\n");
  const restored = box.restore(ckpt.id);
  assert.equal(restored.verified, true);
  assert.equal(fs.readFileSync(path.join(root, "note.txt"), "utf8"), "v1\n");
});
