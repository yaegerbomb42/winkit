import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { POST } from "../src/app/api/missions/start/route";
process.env.WINKIT_JOURNAL = ":memory:";
const call = (data) =>
  POST(
    new Request("http://localhost/api/missions/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  );
test("reject forged device reports on an objective-only run; never echo the objective", async () => {
  const runId = randomUUID();
  const response = await call({ runId, objective: "private test prompt" });
  assert.equal(response.status, 200);
  assert(!(await response.text()).includes("private test prompt"));
  assert.equal(
    (await call({ runId, action: "update", type: "Device.Verified" })).status,
    409,
  );
  const replay = await (
    await call({ runId, action: "replay", lastSeenSeq: 2 })
  ).json();
  assert.equal(replay.events[0].seq, 3);
  assert.equal((await call({ runId, objective: "changed" })).status, 409);
});
test(
  "live GitHub tree, deduplication, signed receipt validation with a test key",
  { skip: !process.env.LIVE_GITHUB },
  async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const identity = publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64");
    const runId = randomUUID();
    const input = {
      runId,
      identity,
      repoUrl: "https://github.com/octocat/Spoon-Knife",
    };
    const result = await (await call(input)).json();
    assert.equal(result.outcome, "UNCERTAIN", result.summary);
    assert.equal(result.recipe.recipeId, "static");
    const retry = await (await call(input)).json();
    assert.equal(retry.events.at(-1).type, "Tool.Deduplicated");
    const update = { runId, action: "update", type: "Device.Requested" };
    assert.equal((await call(update)).status, 200);
    assert.equal((await call(update)).status, 409);
    const signed = sign(
      null,
      Buffer.from(
        JSON.stringify([
          runId,
          result.recipe.tree,
          result.recipe.defaultPort,
          200,
        ]),
      ),
      privateKey,
    ).toString("base64");
    const receipt = {
      ...update,
      type: "Device.Verified",
      signature: signed,
      status: 200,
    };
    assert.equal((await call({ ...receipt, status: 201 })).status, 409);
    assert.equal((await (await call(receipt)).json()).outcome, "VERIFIED");
    assert.equal((await call(receipt)).status, 409);
  },
);
