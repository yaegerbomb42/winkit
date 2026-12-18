import test from "node:test";
import assert from "node:assert/strict";
import { shouldReapRoom } from "../src/roomPolicy.ts";

test("keeps a fresh empty room", () => {
  assert.equal(shouldReapRoom(false, 10_000), false);
});

test("reaps an empty room after a minute", () => {
  assert.equal(shouldReapRoom(false, 60_001), true);
});

test("keeps an active room under an hour", () => {
  assert.equal(shouldReapRoom(true, 30 * 60 * 1000), false);
});

test("reaps any room idle for an hour", () => {
  assert.equal(shouldReapRoom(true, 60 * 60 * 1000 + 1), true);
});
