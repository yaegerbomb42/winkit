// No-VM one-agent direction (James 2026-12-21): user-visible first-paint
// labels must not pitch a VM. Internal vm keys/protocol stay untouched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
for (const banned of ["Workspace / VM", "Your VM — live", "Full old UI (VM screen)",
  '"VM " + c.vm', '["vm", "VM"]', "Local VM session", "VM screen beside", "guest computer", "Guest computer"])
  assert.ok(!html.includes(banned), `user-visible VM label remains: ${banned}`);
for (const want of ["<b>Workspace</b>", "Your computer — live", '["vm", "Computer"]'])
  assert.ok(html.includes(want), `missing no-VM label: ${want}`);
console.log("novm-language: all assertions passed");
