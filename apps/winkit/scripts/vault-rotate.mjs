#!/usr/bin/env node
// Operator entry point for vault master-key rotation (docs: vault.ts header).
//
//   npm run vault:rotate              file-key rotation (rotateMasterKey)
//   npm run vault:rotate -- --rewrap  env/KMS rotation step (rewrapToCurrentKey)
//
// File-key rotation refuses to start when a pre-existing vault.key.previous
// still wraps entries or WINKIT_VAULT_KEY_PREVIOUS is set, and retires the
// previous key only after verifying every entry landed on the new KEK;
// otherwise the previous key is retained and the remaining count reported.
// Env/KMS procedure: set WINKIT_VAULT_KEY_PREVIOUS=<old key> and
// WINKIT_VAULT_KEY=<new key>, run --rewrap, and drop the previous value only
// when this exits 0 (remaining=0).
//
// Prints kekIds and counts only; never prints key material or secret values.
// Exit: 0 done, remaining=0 · 1 refused/failed or entries remain off the
// current KEK (previous key must be kept) · 2 usage.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SecretVault, winkitHome } from "../src/lib/server/vault.ts";

const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const HELP = `vault-rotate — rotate the Winkit vault master key

Usage:
  npm run vault:rotate [-- --home <dir>]
  npm run vault:rotate -- --rewrap [--home <dir>]

Default: file-key rotation of ~/.winkit/vault.key (WINKIT_HOME respected).
--rewrap: re-wrap entries to the current KEK; for env/KMS keys set
WINKIT_VAULT_KEY_PREVIOUS=<old> and WINKIT_VAULT_KEY=<new> first, and drop
the previous value only when this exits 0.
Exit: 0 done · 1 refused/failed/remaining entries · 2 usage`;

export function runVaultRotate(argv, vault) {
  let rewrap = false;
  let home = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--rewrap") rewrap = true;
    else if (a === "--home") {
      home = argv[++i];
      if (!home) throw new Error("--home needs a directory");
    } else if (a === "-h" || a === "--help") return { help: true };
    else throw new Error("unknown flag " + a);
  }
  const v = vault ?? new SecretVault(home ? path.resolve(home) : winkitHome());
  if (rewrap) {
    const r = v.rewrapToCurrentKey();
    return { mode: "rewrap", ...r };
  }
  const r = v.rotateMasterKey();
  return { mode: "rotate", ...r };
}

if (IS_MAIN) {
  let result;
  try {
    result = runVaultRotate(process.argv.slice(2));
  } catch (e) {
    const usage = /unknown flag|needs a directory/.test(String(e?.message || e));
    console.error("vault-rotate: " + String(e?.message || e));
    if (usage) console.error(HELP);
    process.exit(usage ? 2 : 1);
  }
  if (result.help) {
    console.log(HELP);
  } else if (result.mode === "rewrap") {
    console.log(
      "vault-rotate: rewrap done kekId=" + result.kekId +
      " rewrapped=" + result.rewrapped + " total=" + result.total +
      " remaining=" + result.remaining,
    );
    if (result.remaining > 0) {
      console.error("vault-rotate: " + result.remaining + " entr" + (result.remaining === 1 ? "y is" : "ies are") +
        " still off the current KEK; do NOT drop WINKIT_VAULT_KEY_PREVIOUS / vault.key.previous");
      process.exit(1);
    }
  } else {
    console.log(
      "vault-rotate: rotate done kekId=" + result.kekId +
      " previousKekId=" + result.previousKekId +
      " rewrapped=" + result.rewrapped + " remaining=" + result.remaining +
      " previousRetained=" + result.previousRetained,
    );
    if (result.previousRetained) {
      console.error("vault-rotate: previous key retained at vault.key.previous; " + result.remaining +
        " entr" + (result.remaining === 1 ? "y" : "ies") + " could not move to the new KEK (unknown KEK or corrupt entry). " +
        "Resolve them, then re-run --rewrap; do not delete vault.key.previous by hand.");
      process.exit(1);
    }
  }
}
