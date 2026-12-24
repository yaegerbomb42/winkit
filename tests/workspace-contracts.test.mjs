/* Workspace backend contracts for CEO2 S2-S5: the doc must keep naming
 * exists/building/missing honestly so UI never fakes a backend. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const doc = readFileSync(new URL("../docs/workspace-contracts.md", import.meta.url), "utf8");
const comms = readFileSync(new URL("../docs/CEO-COMMS.md", import.meta.url), "utf8");

for (const needle of [
  "/computer/state", "/computer/ensure", "screen/view?ticket=",
  "/computer/kill", "#891", "/hitl/takeover", "/hitl/resume",
  "/desktop/observe", "HUMAN_CONTROL",
  "/admin/providers/import", "#890", "unknown:[envName",
  "never render any substring",
  "/runs/:id/stream?after=<seq>", "journal-gap", "/approvals/resolve",
  "inputFull", "finalState", "UNCERTAIN",
  "configured:false", "setupAvailable:true", "efb70750", "WINKIT_ADMIN_PASSWORD_HASH", "WINKIT_ADMIN_SETUP_TOKEN",
  "Browser operator", "Role-lane journal events", "Routines + intake",
  "Deliverables", "Skill save/rerun", "PR-native loop",
  "[missing", "[building", "[exists]",
  "clean-room", "apps/winkit", "#pair=", "manifest.webmanifest", "lane D", "SITE_PATHS",
]) assert.ok(doc.includes(needle), `contract doc missing: ${needle}`);

assert.ok(comms.includes("workspace-contracts"), "CEO-COMMS must point CEO2 at the contract doc");
assert.ok(!/sk-[A-Za-z0-9]{16,}/.test(doc), "no secret-shaped strings in contract doc");
console.log("workspace-contracts ok");
