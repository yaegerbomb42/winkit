import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeArtifact } from "../daemon/tools/data.mjs";
import { generateDoc } from "../daemon/tools/docs.mjs";
import { browserTools } from "../daemon/tools/browser.mjs";
import { createMediaLibrary } from "../daemon/tools/media.mjs";

// A planted symlink at the predictable "<dest>.tmp-winkit" temp path must
// not redirect a jailed write outside the workspace: the old code wrote
// through the link (clobbering the outside file) and then renamed the
// link itself onto the destination.
function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-tmp-link-"));
  const root = path.join(base, "ws");
  fs.mkdirSync(root);
  const outside = path.join(base, "outside.txt");
  fs.writeFileSync(outside, "ORIGINAL");
  return { base, root, outside };
}

function assertContained(outside, dest, expected) {
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL", "outside file clobbered through temp symlink");
  assert.equal(fs.lstatSync(dest).isSymbolicLink(), false, "destination became a symlink");
  assert.equal(fs.readFileSync(dest, "utf8"), expected);
}

test("data.writeArtifact ignores a planted temp symlink", () => {
  const { root, outside } = setup();
  fs.symlinkSync(outside, path.join(root, "out.svg.tmp-winkit"));
  writeArtifact(root, "out.svg", "<svg/>");
  assertContained(outside, path.join(root, "out.svg"), "<svg/>");
});

test("docs.generateDoc ignores a planted temp symlink", () => {
  const { root, outside } = setup();
  fs.symlinkSync(outside, path.join(root, "out.md.tmp-winkit"));
  generateDoc(root, { file: "out.md", content: "hello" });
  assertContained(outside, path.join(root, "out.md"), "hello");
});

test("browser.download ignores a planted temp symlink", async () => {
  const { root, outside } = setup();
  fs.symlinkSync(outside, path.join(root, "dl.bin.tmp-winkit"));
  const tools = browserTools({
    root,
    fetchImpl: async () => new Response(Buffer.from("payload"), { status: 200 }),
  });
  const dl = tools.find((t) => t.id === "browser.download");
  await dl.handler({ url: "https://example.com/dl.bin", file: "dl.bin" });
  assertContained(outside, path.join(root, "dl.bin"), "payload");
});

test("media index save ignores a planted temp symlink", () => {
  const { root, outside } = setup();
  const lib = createMediaLibrary({ root });
  lib.generateImage({ prompt: "first" }); // creates media-library/index.json
  const indexFile = path.join(root, "media-library", "index.json");
  fs.symlinkSync(outside, indexFile + ".tmp");
  lib.generateImage({ prompt: "second" });
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL", "outside file clobbered through temp symlink");
  assert.equal(fs.lstatSync(indexFile).isSymbolicLink(), false, "index became a symlink");
  assert.equal(JSON.parse(fs.readFileSync(indexFile, "utf8")).items.length, 2);
});
