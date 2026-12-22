import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

// Isolate the hook's run dir so a developer machine's hitl.mode cannot
// change classification (mode defaults to high_stakes when absent).
process.env.WINKIT_RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-hook-"));
delete process.env.WINKIT_AUTHORITY_PROFILE;

const require = createRequire(import.meta.url);
const hook = require("../vm/pretool-hook.cjs");
const { classifyToolRisk } = await import("../shared/tool-risk.mjs");

test("hook asks for underscore/camelCase external MCP tool names", () => {
  for (const tool of [
    "mcp__gmail__email_send",
    "mcp__fs__file_delete",
    "mcp__fs__file_remove",
    "mcp__github__pr_merge",
    "mcp__web__submit_form",
    "mcp__web__file_upload",
    "mcp__x__publish_post",
    "mcp__pay__payment_charge",
    "mcp__bank__wire_transfer",
    "mcp__x__account_delete",
    "mcp__x__deploy_prod",
    "mcp__x__sendEmail",
    "mcp__x__invite_user",
  ]) {
    assert.equal(hook.classify(tool, { to: "a@b.c" }).decision, "ask", tool);
  }
});

test("hook does not over-gate reads, drafts, or substring lookalikes", () => {
  for (const tool of [
    "mcp__gmail__email_read",
    "mcp__gmail__email_search",
    "mcp__gmail__email_draft",
    "mcp__db__postgres_query",
    "mcp__db__postgres_describe",
    "Read",
    "Grep",
  ]) {
    assert.equal(hook.classify(tool, { query: "x" }).decision, "allow", tool);
  }
});

test("hook asks for action-multiplexed and submit inputs", () => {
  assert.equal(hook.classify("comms.message", { action: "send" }).decision, "ask");
  assert.equal(hook.classify("comms.message", { action: "delete" }).decision, "ask");
  assert.equal(hook.classify("comms.message", { action: "search" }).decision, "allow");
  assert.equal(hook.classify("browser.fill_form", { fields: {}, submit: true }).decision, "ask");
  assert.equal(hook.classify("browser.fill_form", { fields: {}, submit: false }).decision, "allow");
});

test("hook denies destructive commands on any command-carrying tool", () => {
  for (const command of ["git clean -fd", "find . -name '*.log' -delete", "rm --recursive build", "shred secret.txt", "dd if=/dev/zero of=/dev/sda"]) {
    assert.equal(hook.classify("Bash", { command }).decision, "deny", command);
    assert.equal(hook.classify("mcp__shell__exec", { command }).decision, "deny", command);
  }
  assert.equal(hook.classify("Bash", { command: "git status" }).decision, "allow");
});

test("shared classifier agrees on merge/payment/transfer/remove names", () => {
  for (const name of ["pr_merge", "payment_charge", "wire_transfer", "file_remove", "file_trash", "submit_form", "invite_user"]) {
    assert.equal(classifyToolRisk(name), "destructive_or_external", name);
  }
  assert.equal(classifyToolRisk("email_draft"), "read");
  assert.equal(classifyToolRisk("postgres_query"), "read");
});
