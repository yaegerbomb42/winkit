import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmp, daemon } from "./helpers.mjs";

test("first key active main, extras backup, backup-only repair", async () => {
  const home = tmp("winkit-main-");
  const r = await daemon.importProviderText({ owner: "local", validate: false,
    text: "GROQ_API_KEY=gsk_mainone11111111111111111\nGROQ_API_KEY_2=gsk_maintwo22222222222222222" }, { home });
  assert.equal(r.groups[0].active, 1); assert.equal(r.groups[0].backup, 1);
  // Simulate backup-only state: remove active profile, repair promotes.
  const pf = home + "/providers.json"; const data = JSON.parse(fs.readFileSync(pf, "utf8"));
  delete data.profiles["admin-groq"]; data.active = {}; fs.writeFileSync(pf, JSON.stringify(data));
  const repaired = await daemon.repairBackupOnlyProviders("local", { home });
  assert.deepEqual(repaired, ["groq"]);
  const after = JSON.parse(fs.readFileSync(pf, "utf8"));
  assert.ok(after.profiles["admin-groq"], "main profile restored");
  assert.equal(daemon.providerBackupCounts("local", home).groq, 0);
});

test("routing aliases + owner pin present", () => {
  const s = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  assert.match(s, /api\/compute\/vps/);
  assert.match(s, /\/api\/providers\/profiles/);
  assert.match(s, /owner: p\.owner/);
  const d = fs.readFileSync(new URL("../src/lib/daemon.ts", import.meta.url), "utf8");
  assert.match(d, /hosted \? "\/winkit" : VPS_PROXY_PATH/);
});
