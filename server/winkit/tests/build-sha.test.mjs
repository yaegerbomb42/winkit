import test from "node:test";
import assert from "node:assert/strict";
import { buildSha, normalizeBuildSha } from "../public/winkit.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";

test("normalizeBuildSha accepts full and short hex, lowercases, rejects junk", () => {
  assert.equal(normalizeBuildSha("  ABCDEF1 "), "abcdef1");
  assert.equal(normalizeBuildSha(SHA), SHA);
  assert.equal(normalizeBuildSha("not-a-sha"), null);
  assert.equal(normalizeBuildSha("abc"), null);
  assert.equal(normalizeBuildSha(""), null);
  assert.equal(normalizeBuildSha(undefined), null);
});

test("buildSha prefers WINKIT_BUILD_SHA and never shells out", () => {
  const env = { WINKIT_BUILD_SHA: SHA.toUpperCase() };
  assert.equal(buildSha(env, () => { throw new Error("git must not run"); }), SHA);
});

test("buildSha falls back to git HEAD when the env is missing or invalid", () => {
  assert.equal(buildSha({}, () => "fedcba9876543210\n"), "fedcba9876543210");
  assert.equal(buildSha({ WINKIT_BUILD_SHA: "nope" }, () => SHA), SHA);
});

test("buildSha is honest (null) when neither source is available", () => {
  assert.equal(buildSha({}, () => ""), null);
  assert.equal(buildSha({}, () => "garbage"), null);
  assert.equal(buildSha({}, () => { throw new Error("no git"); }), null);
});
