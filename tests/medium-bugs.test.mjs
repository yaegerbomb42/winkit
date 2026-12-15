import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cancelDisposition } from "../src/lib/runner.ts";
import { diffEndorsement } from "../src/lib/agent.ts";

test("cancel contract permits paused → cancelled and refuses finished jobs", () => {
  assert.equal(cancelDisposition("paused"), "cancelled");
  assert.equal(cancelDisposition("queued"), "cancelled");
  assert.equal(cancelDisposition("running"), "stopped");
  assert.equal(cancelDisposition("done"), null);
  assert.equal(cancelDisposition("error"), null);
  assert.equal(cancelDisposition("stopped"), null);
  assert.equal(cancelDisposition("cancelled"), null);
});

test("completed diffs are not auto-accepted; endorsement is explicit", () => {
  assert.equal(diffEndorsement({ explicit: false, filesChanged: 4, topic: "software changes", sessionId: "s" }), null);
  assert.equal(diffEndorsement({ explicit: true, filesChanged: 0, topic: "software changes" }), null);
  assert.equal(diffEndorsement({ explicit: true, filesChanged: 2, topic: "   " }), null);
  assert.deepEqual(diffEndorsement({ explicit: true, filesChanged: 2, topic: " auth ", sessionId: "s" }), {
    kind: "diff-accepted",
    topic: "auth",
    sessionId: "s",
  });
  const src = fs.readFileSync(new URL("../src/lib/agent.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /endStatus === "completed" && runFilesChanged/);
});
