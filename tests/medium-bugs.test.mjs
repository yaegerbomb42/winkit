import test from "node:test";
import assert from "node:assert/strict";
import { cancelDisposition } from "../src/lib/runner.ts";

test("cancel contract permits paused → cancelled and refuses finished jobs", () => {
  assert.equal(cancelDisposition("paused"), "cancelled");
  assert.equal(cancelDisposition("queued"), "cancelled");
  assert.equal(cancelDisposition("running"), "stopped");
  assert.equal(cancelDisposition("done"), null);
  assert.equal(cancelDisposition("error"), null);
  assert.equal(cancelDisposition("stopped"), null);
  assert.equal(cancelDisposition("cancelled"), null);
});
