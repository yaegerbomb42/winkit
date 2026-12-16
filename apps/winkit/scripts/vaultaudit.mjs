#!/usr/bin/env node
// VAULT AUDITOR BUILDER-55 — fallback-chain discovery + temp-home boot probes.
// Pure Node builtins. Importing has no side effects (IS_MAIN guard); boot
// probes run only with --probe. Probe outputs contain ONLY names, modes,
// sizes, mtimes and sha256 hashes — never file contents or env values
// (daemon stdout is scrubbed for pairing codes before any display).
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes("--" + n);

// ---------- discovery table (verified in code 2026-12-15; see 55-vaultaudit.md) ----------
export const FALLBACK_CHAIN = {
  WINKIT_VAULT_KEY: {
    kind: "env-or-file-generate-on-write",
    chain: ["env:WINKIT_VAULT_KEY (hex64|base64-32B else throw) @daemon:10584/web-vault:71", "file:$WINKIT_HOME/vault.key (32B else throw 'corrupt')", "generate:randomBytes(32)+atomicWrite 0600 ONLY on first vault write (create=true)"],
    failMode: "fail-at-use: daemon/web vault read throws 'vault key missing'/'corrupt'; boot never reads vault",
  },
  WINKIT_AUTH_SECRET: {
    kind: "env-or-file-generate-on-web-import",
    chain: ["env:WINKIT_AUTH_SECRET (any string -> sha256 digest) @auth.ts:257", "file:$WINKIT_HOME/auth.secret (>=32B) @auth.ts:258", "generate:randomBytes(32) via writePrivateFile 0600; short/missing silently regenerated @auth.ts:256-266"],
    failMode: "silent-regenerate on short/corrupt file at first signSessionToken (cookieSecret via hmac, auth.ts:268-272; NOT at import); daemon never reads it; env not length-checked",
  },
  WINKIT_WEBHOOK_TOKEN: {
    kind: "env-only-no-fallback",
    chain: ["env:WINKIT_WEBHOOK_TOKEN @sessions/[id]/events/route.ts webhookAuthorized()"],
    failMode: "fail-at-use: unset/empty -> authorized()=false per request; browser resolveOwner path unaffected; no boot crash",
  },
  SLACK_BOT_TOKEN: {
    kind: "env-or-vault",
    chain: ["env:SLACK_BOT_TOKEN (via SLACK_BOT_TOKEN_ENV const)", "vault:fromVault(connectors:<ws>, item:<id>:SLACK_BOT_TOKEN) @slack/route.ts slackCredentials()"],
    failMode: "fail-at-use: both empty -> '' token, Slack API calls fail per-request",
  },
  SLACK_SIGNING_SECRET: {
    kind: "env-or-vault",
    chain: ["env:SLACK_SIGNING_SECRET (via SLACK_SIGNING_SECRET_ENV const)", "vault:fromVault(...) @slack/route.ts slackCredentials()"],
    failMode: "fail-at-use: both empty -> webhook verification fails per-request",
  },
  WINKIT_ADMIN_PASSWORD: {
    kind: "env-only-seed",
    chain: ["env:WINKIT_ADMIN_PASSWORD @scripts/seed-admin.mjs (String(env||''))"],
    failMode: "fail-at-use: seed:admin exits 1 without it; runtime unaffected",
  },
  WINKIT_VPS_TOKEN: {
    kind: "env-only-empty-default",
    chain: ["env:WINKIT_VPS_TOKEN (|| '') @src/lib/server/compute.ts vpsConfig()"],
    failMode: "fail-at-use: empty disables VPS compute (configured=false); no crash",
  },
  WINKIT_SECRET_PROXY_HOST: {
    kind: "auto-bridge-default",
    chain: ["env:WINKIT_SECRET_PROXY_HOST (bridge string in daemon entrypoint, default host.docker.internal)"],
    failMode: "auto: unset is the normal host state",
  },
  WINKIT_SECRET_PROXY_PORT: {
    kind: "auto-bridge-default",
    chain: ["env:WINKIT_SECRET_PROXY_PORT (bridge string; 0/auto + persisted port file)"],
    failMode: "auto: unset is the normal host state",
  },
};
export const DAEMON_BOOT_FILES = [
  { name: "token", note: "operator token: HOME/token, loadOperatorToken() @daemon startDaemon; randomBytes(24).hex (48 chars), writeFileSync 0600 + chmod 0600; regenerated only if empty/missing — NO minimum-length check on existing content" },
  { name: "local-pair", note: "auto-pair secret: HOME/local-pair, writeLocalPairSecret() @daemon startDaemon; randomToken(32) EVERY boot, 0600, deleted on daemon exit (SIGTERM cleanup)" },
  { name: "vault.enc", note: "AES-256-GCM envelope (0600 tmp+rename via writeVault) — created on first vault write, not at boot" },
];

export function classifyFallback(name) {
  return FALLBACK_CHAIN[name] ? { name, ...FALLBACK_CHAIN[name] } : { name, kind: "unknown", chain: [], failMode: "unknown" };
}
export function modeCheck(mode) {
  const bits = mode & 0o777;
  return (bits & 0o077) === 0
    ? { ok: true, status: "PASS", detail: `mode 0o${bits.toString(8)} (no group/world bits)` }
    : { ok: false, status: "FAIL", detail: `mode 0o${bits.toString(8)} grants group/world access` };
}
export function classifyVaultKeyFormat(value) {
  const s = String(value || "").trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return "hex64";
  try { if (Buffer.from(s, "base64").length === 32) return "base64-32"; } catch {}
  return "invalid";
}
export function fingerprintFile(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return { exists: true, isFile: false, size: null, mode: st.mode & 0o777, mtimeMs: st.mtimeMs, sha256: null };
    const buf = fs.readFileSync(abs);
    return { exists: true, isFile: true, size: buf.length, mode: st.mode & 0o777, mtimeMs: st.mtimeMs, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
  } catch { return { exists: false, isFile: false, size: null, mode: null, mtimeMs: null, sha256: null }; }
}
export function scrubOutput(text, fakeValues = []) {
  let out = String(text || "");
  for (const f of fakeValues) if (f) out = out.split(f).join("<redacted-fake>");
  out = out.replace(/#pair=[^\s"']+/g, "#pair=<redacted>");
  out = out.replace(/pair=[A-Za-z0-9_-]{8,}/g, "pair=<redacted>");
  return out;
}

// ---------- probe machinery ----------
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAEMON = path.join(APP_ROOT, "public", "winkit.mjs");
const FAKE_VAULT_KEY_HEX = "ab".repeat(32); // fake 64-hex test value (not a real secret)
const FAKE_AUTH_SECRET = "FAKE-AUTH-SECRET-for-probe-only-12345";
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cleanEnv(home, port, extra = {}) {
  const env = { ...process.env };
  for (const k of ["WINKIT_VAULT_KEY", "WINKIT_AUTH_SECRET", "WINKIT_WEBHOOK_TOKEN", "WINKIT_VPS_TOKEN", "WINKIT_HOME", "WINKIT_PORT"]) delete env[k];
  return { ...env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_HOST: "127.0.0.1", WINKIT_DEFER_DOCKER_START: "1", WINKIT_NO_AUTO_DOCKER: "1", ...extra };
}
async function bootDaemon(home, extraEnv = {}, { timeoutMs = 20000 } = {}) {
  const port = await pickFreePort();
  const child = spawn(process.execPath, [DAEMON, "http://localhost:3000", "--no-open"], {
    cwd: APP_ROOT, env: cleanEnv(home, port, extraEnv), stdio: ["ignore", "pipe", "pipe"],
  });
  let captured = "";
  const onData = (d) => { captured = (captured + d.toString()).slice(-16384); };
  child.stdout.on("data", onData); child.stderr.on("data", onData);
  let exited = null;
  child.on("exit", (code, signal) => { exited = { code, signal }; });
  const deadline = Date.now() + timeoutMs;
  let pingOk = false;
  while (Date.now() < deadline && !exited) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1000) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.winkit === true) { pingOk = true; break; }
    } catch {}
    await sleep(250);
  }
  const stop = async () => {
    if (exited || child.exitCode !== null) return;
    try { child.kill("SIGTERM"); } catch {}
    const t0 = Date.now();
    while (!exited && Date.now() - t0 < 6000) await sleep(100);
    if (!exited) { try { child.kill("SIGKILL"); } catch {} await sleep(300); }
  };
  const errorLines = () => scrubOutput(captured, [FAKE_VAULT_KEY_HEX, FAKE_AUTH_SECRET])
    .split("\n").filter((l) => /error|corrupt|throw|EADDR|vault|must be|ENOENT/i.test(l)).map((l) => l.trim().slice(0, 200)).filter(Boolean).slice(0, 4);
  return { port, child, pingOk, exited: () => exited, stop, errorLines };
}
function snapshot(home, names) {
  const out = {};
  for (const n of names) out[n] = fingerprintFile(path.join(home, n));
  return out;
}
const fmtSnap = (s) => !s.exists ? "absent" : `size=${s.size} mode=0o${(s.mode ?? 0).toString(8)} sha256=${s.sha256 ? s.sha256.slice(0, 12) + "…" : "n/a"}`;

async function runProbes() {
  const rows = [];
  const add = (probe, subject, verdict, detail) => { rows.push({ probe, subject, verdict, detail }); console.log(`${verdict.padEnd(4)} [${probe}] ${subject} — ${detail}`); };
  const homes = [];
  const mkHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vaultaudit-")); homes.push(h); return h; };
  const NAMES = ["token", "local-pair", "vault.key", "vault.enc", "auth.secret"];
  try {
    // P1: clean boot, secrets env unset.
    const home1 = mkHome();
    let b = await bootDaemon(home1);
    add("P1-boot", "/ping", b.pingOk ? "PASS" : "FAIL", b.pingOk ? `200 winkit:true on ephemeral port (home=${path.basename(home1)})` : `no ping within timeout; exit=${JSON.stringify(b.exited())}; errors: ${b.errorLines().join(" | ") || "(none captured)"}`);
    const snap1 = snapshot(home1, NAMES);
    for (const n of NAMES) {
      const s = snap1[n];
      if (n === "token" && s.exists) {
        const mc = modeCheck(s.mode);
        add("P1-files", n, mc.ok && s.size >= 16 ? "PASS" : "FAIL", `${fmtSnap(s)}; ${mc.detail}; ${s.size >= 16 ? "length adequate" : "SHORT — predictable-material risk"}`);
      } else if (n === "local-pair" && s.exists) {
        const mc = modeCheck(s.mode);
        add("P1-files", n, mc.ok ? "PASS" : "FAIL", `${fmtSnap(s)}; ${mc.detail}`);
      } else if (!s.exists) {
        add("P1-files", n, "NOTE", "absent after boot — lazy creation by design (vault on first write; auth.secret is web-side only)");
      } else {
        const mc = modeCheck(s.mode);
        add("P1-files", n, mc.ok ? "PASS" : "FAIL", `${fmtSnap(s)}; ${mc.detail}`);
      }
    }
    await b.stop();
    // P2: restart same home — persistence.
    b = await bootDaemon(home1);
    const snap2 = snapshot(home1, NAMES);
    add("P2-restart", "/ping", b.pingOk ? "PASS" : "FAIL", b.pingOk ? "200 on restart" : `no ping; errors: ${b.errorLines().join(" | ") || "(none)"}`);
    if (snap1.token.exists && snap2.token.exists) {
      add("P2-restart", "token", snap1.token.sha256 === snap2.token.sha256 && snap1.token.mtimeMs === snap2.token.mtimeMs ? "PASS" : "FAIL",
        snap1.token.sha256 === snap2.token.sha256 ? `unchanged sha256=${snap2.token.sha256.slice(0, 12)}… mtime unchanged (not regenerated)` : "token CHANGED across restart (unexpected regeneration)");
    }
    if (snap1["local-pair"].exists && snap2["local-pair"].exists) {
      add("P2-restart", "local-pair", "NOTE", snap1["local-pair"].sha256 !== snap2["local-pair"].sha256 ? "regenerated per boot by design (fresh randomToken(32); deleted on clean exit)" : "unchanged");
    }
    await b.stop();
    // P3a: corrupt vault.key (10 zero bytes) then boot.
    const home2 = mkHome();
    fs.writeFileSync(path.join(home2, "vault.key"), Buffer.alloc(10), { mode: 0o600 });
    b = await bootDaemon(home2);
    if (b.pingOk) add("P3a-corrupt-vault", "vault.key(10B)", "NOTE", "daemon boots fine — corruption is LATENT until first vault read/write (fail-at-use, throws 'vault.key is corrupt' there); no boot crash, no silent overwrite");
    else {
      const errs = b.errorLines();
      add("P3a-corrupt-vault", "vault.key(10B)", errs.length ? "PASS" : "FAIL", errs.length ? `clean boot failure with error: ${errs.join(" | ")}` : `boot failed with NO clear error (crashloop risk); exit=${JSON.stringify(b.exited())}`);
    }
    await b.stop();
    // P3c: truncated operator token accepted?
    const home4 = mkHome();
    const tokenPath = path.join(home4, "token");
    fs.writeFileSync(tokenPath, "x\n", { mode: 0o600 });
    const beforeTok = fingerprintFile(tokenPath);
    b = await bootDaemon(home4);
    const afterTok = snapshot(home4, ["token"]).token;
    if (b.pingOk && afterTok.sha256 === beforeTok.sha256) {
      add("P3c-short-token", "token(2B fixture)", "FAIL", `daemon booted and ACCEPTED the 2-byte pre-existing token unchanged (${fmtSnap(afterTok)}) — loadOperatorToken has no minimum-length validation (contrast vault.key exact-32 throw, auth.secret >=32 regenerate)`);
    } else {
      add("P3c-short-token", "token(2B fixture)", "NOTE", `ping=${b.pingOk} token ${fmtSnap(afterTok)} (changed=${afterTok.sha256 !== beforeTok.sha256})`);
    }
    await b.stop();
    // P3b/P4c: web auth.secret via ts-loader child import of src/lib/server/auth.ts.
    const importAuth = async (home, extraEnv) => {
      // cookieSecret() is reached via signSessionToken -> hmac (auth.ts:271,268), not at import.
      const code = `const m = await import(${JSON.stringify(pathToFileURL(path.join(APP_ROOT, "src/lib/server/auth.ts")).href)}); const s = m.signSessionToken("probe-token"); console.log(s.startsWith("probe-token.") ? "AUTH_IMPORT_OK" : "AUTH_IMPORT_BAD")`;
      const r = spawnSync(process.execPath, ["--import", path.join(APP_ROOT, "tests/register-ts-loader.mjs"), "--input-type=module", "-e", code], {
        cwd: APP_ROOT, encoding: "utf8", timeout: 30000, env: cleanEnv(home, 0, extraEnv),
      });
      return { status: r.status, ok: (r.stdout || "").includes("AUTH_IMPORT_OK"), err: scrubOutput((r.stderr || "").split("\n")[0] || "", [FAKE_AUTH_SECRET]).slice(0, 200) };
    };
    const home3 = mkHome();
    const shortAuth = path.join(home3, "auth.secret");
    fs.writeFileSync(shortAuth, "short", { mode: 0o600 });
    const authBefore = fingerprintFile(shortAuth);
    const imp3 = await importAuth(home3, {});
    const authAfter = fingerprintFile(shortAuth);
    const authRegenerated = imp3.ok && authAfter.exists && authAfter.sha256 !== authBefore.sha256 && authAfter.size >= 32;
    add("P3b-corrupt-auth", "auth.secret(5B fixture)", imp3.ok ? (authRegenerated ? "NOTE" : "WARN") : "WARN",
      imp3.ok ? (authRegenerated
        ? `signSessionToken regenerated silently: ${fmtSnap(authBefore)} -> ${fmtSnap(authAfter)} (${modeCheck(authAfter.mode).detail}); existing cookies/sessions invalidated, no warning in code path`
        : `signSessionToken ok but file NOT regenerated as expected: ${fmtSnap(authBefore)} -> ${fmtSnap(authAfter)}`)
        : `auth trigger failed: ${imp3.err}`);
    // P4: env-set variants honoured?
    const home5 = mkHome();
    const childCode = `const m = await import(${JSON.stringify(pathToFileURL(DAEMON).href)}); const k = m.vaultMasterKey(${JSON.stringify(home5)}, false); const c = await import("node:crypto"); console.log("KEYSHA=" + c.createHash("sha256").update(k).digest("hex"));`;
    const cr = spawnSync(process.execPath, ["--input-type=module", "-e", childCode], {
      cwd: APP_ROOT, encoding: "utf8", timeout: 30000, env: cleanEnv(home5, 0, { WINKIT_VAULT_KEY: FAKE_VAULT_KEY_HEX }),
    });
    const gotSha = (cr.stdout || "").match(/KEYSHA=([0-9a-f]{64})/)?.[1] || "";
    const wantSha = crypto.createHash("sha256").update(Buffer.from(FAKE_VAULT_KEY_HEX, "hex")).digest("hex");
    const vaultFileAfterEnv = fingerprintFile(path.join(home5, "vault.key"));
    add("P4-env-vault", "WINKIT_VAULT_KEY", gotSha === wantSha && !vaultFileAfterEnv.exists ? "PASS" : "FAIL",
      gotSha === wantSha ? `env key honoured (returned-key sha256 matches fake hex key; hash only shown: ${gotSha.slice(0, 12)}…)` : `returned key hash mismatch (got=${gotSha.slice(0, 12) || "none"}…); stderr: ${scrubOutput((cr.stderr || "").split("\n")[0] || "", [FAKE_VAULT_KEY_HEX]).slice(0, 160)}`);
    add("P4-env-vault", "vault.key file", !vaultFileAfterEnv.exists ? "PASS" : "FAIL", vaultFileAfterEnv.exists ? "fallback file created DESPITE env set (env ignored)" : "no fallback file created when env set");
    const home6 = mkHome();
    const imp6 = await importAuth(home6, { WINKIT_AUTH_SECRET: FAKE_AUTH_SECRET });
    const authEnvFile = fingerprintFile(path.join(home6, "auth.secret"));
    add("P4-env-auth", "WINKIT_AUTH_SECRET", imp6.ok && !authEnvFile.exists ? "PASS" : "FAIL",
      imp6.ok && !authEnvFile.exists ? "env honoured at signSessionToken; no auth.secret file created" : `trigger ok=${imp6.ok} fileExists=${authEnvFile.exists} err=${imp6.err}`);
  } finally {
    if (!flag("keep")) for (const h of homes) { try { fs.rmSync(h, { recursive: true, force: true }); } catch {} }
  }
  const fails = rows.filter((r) => r.verdict === "FAIL").length;
  console.log(`PROBE VERDICT: ${fails ? "FAIL" : "PASS"} (${fails} FAIL rows; temp homes ${flag("keep") ? "KEPT" : "cleaned"})`);
  return fails;
}

const IS_MAIN = (() => {
  try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (IS_MAIN) {
  if (flag("probe")) {
    runProbes().then((fails) => { process.exitCode = fails ? 1 : 0; }).catch((e) => { console.error("probe error:", scrubOutput(String(e && e.message || e), [FAKE_VAULT_KEY_HEX, FAKE_AUTH_SECRET])); process.exitCode = 2; });
  } else {
    console.log("VAULT FALLBACK DISCOVERY (verified in code; boot probes via --probe)");
    for (const name of Object.keys(FALLBACK_CHAIN)) {
      const c = classifyFallback(name);
      console.log(`\n${name} [${c.kind}]\n  chain: ${c.chain.join("\n    -> ")}\n  ${c.failMode}`);
    }
    for (const f of DAEMON_BOOT_FILES) console.log(`\n[boot file] ${f.name}: ${f.note}`);
  }
}
