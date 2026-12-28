import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { zeroFreeCost } from "../daemon/loop/governor.mjs";

test("a free run never reports the agent's made-up price", () => {
  const cost = (ev, free) => zeroFreeCost(ev, () => free).total_cost_usd;
  assert.equal(cost({ type: "result", total_cost_usd: 0.47 }, true), 0);
  assert.equal(cost({ type: "result", total_cost_usd: 0.47 }, false), 0.47);
  assert.equal(cost({ type: "result" }, true), undefined);
  assert.match(fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8"), /zeroFreeCost\(o, \(\) => quote\?\.offer\.free \|\| routeIsFree/);
});
