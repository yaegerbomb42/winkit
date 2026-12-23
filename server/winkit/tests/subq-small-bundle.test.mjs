import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Waitlist } from "../daemon/ops/waitlist.mjs";
import { createOpsRoutes } from "../daemon/ops/routes.mjs";
import { MultiContextManager } from "../daemon/runs/multi-context.mjs";

test("waitlist delete: legacy entry without tokenHash is controlled 403, never throws", async () => {
  const w = new Waitlist({ existing: [JSON.stringify({ email: "x@example.com" })] });
  assert.deepEqual(w.deleteEntry({ email: "x@example.com", token: "anything" }),
    { ok: false, error: "no deletion token on file" });
  const r = createOpsRoutes({ env: { WINKIT_WAITLIST: "on" }, waitlist: w });
  const res = await r("DELETE", "/waitlist", { email: "x@example.com", token: "anything" }, {});
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "no deletion token on file");
});

test("multi-context: refault + recompact reuses summary, page count constant", () => {
  const m = new MultiContextManager();
  m.plug({ id: "a" });
  m.ingest("a", [{ key: "doc", text: "gateway checkpoint token ".repeat(400) }]);
  const os = m.plugs.get("a").os;
  const original = [...os.pages.values()][0];
  m.maybeCompact({ force: true });
  const afterFirst = os.pages.size;
  const summariesAfterFirst = [...os.pages.values()].filter((p) => p.kind === "summary").length;
  assert.ok(summariesAfterFirst >= 1);
  os.access(original.id, { prefetch: false });
  m.maybeCompact({ force: true });
  assert.equal(os.pages.size, afterFirst, "page count must not grow on recompact");
  assert.equal([...os.pages.values()].filter((p) => p.kind === "summary").length, summariesAfterFirst);
});

test("pricing copy: server waitlist + deletion token, not browser-only", () => {
  const src = readFileSync(new URL("../src/components/PricingPanel.tsx", import.meta.url), "utf8");
  assert.ok(!src.includes("stored only in"), "must not claim browser-only storage");
  assert.ok(!src.includes("no public waitlist inbox"), "must not claim no inbox");
  assert.match(src, /deletion token/i);
});

test("vault.key first-write race: concurrent creators converge on one key", () => {
  const home = mkdtempSync(join(tmpdir(), "winkit-vault-race-"));
  const script = "const d = await import(" + JSON.stringify(new URL("../public/winkit.mjs", import.meta.url).href) + ");" +
    "console.log(d.vaultMasterKey(" + JSON.stringify(home) + ").toString('hex'));";
  const kids = Array.from({ length: 6 }, () =>
    spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 60000 }));
  const keys = kids.map((k) => { assert.equal(k.status, 0, k.stderr); return k.stdout.trim().split("\n").pop(); });
  assert.equal(new Set(keys).size, 1, "all creators must agree on the winning key");
});
