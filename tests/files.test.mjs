import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const { resolveWorkspaceFile, listWorkspaceFiles, fileContentType, fileKind, isBlockedFileName } = daemon;
const vps = await import("../src/lib/vps-proxy.ts");

function fixture() {
  const base = tmp("winkit-files-");
  const root = path.join(base, "workspace");
  const evil = path.join(base, "workspace-evil"); // prefix sibling of the root
  fs.mkdirSync(path.join(root, "reports"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".winkit"), { recursive: true });
  fs.mkdirSync(evil, { recursive: true });
  fs.writeFileSync(path.join(root, "report.md"), "# hi");
  fs.writeFileSync(path.join(root, "reports", "chart.png"), "png-bytes");
  fs.writeFileSync(path.join(root, "data.json"), "{}");
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(root, "key.pem"), "pem");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "x");
  fs.writeFileSync(path.join(root, ".git", "config"), "x");
  fs.writeFileSync(path.join(root, ".winkit", "state.json"), "{}");
  fs.writeFileSync(path.join(evil, "secret.txt"), "evil");
  fs.writeFileSync(path.join(base, "outside.txt"), "outside");
  return { base, root, evil };
}

const rejects = (root, rel) => assert.throws(() => resolveWorkspaceFile(root, rel), undefined, JSON.stringify(rel));

test("resolveWorkspaceFile accepts plain and nested deliverable paths", () => {
  const { root } = fixture();
  const a = resolveWorkspaceFile(root, "report.md");
  assert.equal(a.name, "report.md");
  assert.equal(a.rel, "report.md");
  const b = resolveWorkspaceFile(root, "reports/chart.png");
  assert.equal(b.rel, "reports/chart.png");
  assert.ok(b.abs.startsWith(fs.realpathSync(root) + path.sep));
});

test("resolveWorkspaceFile rejects traversal in every encoding", () => {
  const { root } = fixture();
  for (const bad of [
    "../outside.txt",
    "reports/../../outside.txt",
    "..%2foutside.txt",
    "%2e%2e%2foutside.txt",
    "%252e%252e%252foutside.txt", // double-encoded
    "..%5coutside.txt",
    "reports\\..\\..\\outside.txt",
    "/etc/passwd",
    "C:/windows/win.ini",
    "report.md%00.png",
    "report.md\0.png",
    "./report.md",
    "reports//chart.png",
    "reports/./chart.png",
    "",
    "reports", // directory, not a file
    "missing.txt",
  ]) rejects(root, bad);
});

test("resolveWorkspaceFile rejects prefix-sibling and symlink escapes", () => {
  const { base, root } = fixture();
  rejects(root, "../workspace-evil/secret.txt");
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "link-out.txt"));
  rejects(root, "link-out.txt");
  fs.symlinkSync(path.join(base, "workspace-evil"), path.join(root, "linkdir"));
  rejects(root, "linkdir/secret.txt");
  // A symlink that stays inside the workspace resolves to its in-workspace target.
  fs.symlinkSync(path.join(root, "report.md"), path.join(root, "link-in.md"));
  assert.equal(resolveWorkspaceFile(root, "link-in.md").name, "link-in.md");
});

test("resolveWorkspaceFile never serves secrets or daemon internals", () => {
  const { root } = fixture();
  for (const bad of [".env", "key.pem", ".git/config", ".winkit/state.json", "node_modules/pkg/index.js"]) rejects(root, bad);
  assert.equal(isBlockedFileName(".env.local"), true);
  assert.equal(isBlockedFileName("cert.PEM"), true);
  assert.equal(isBlockedFileName("report.md"), false);
});

test("listWorkspaceFiles lists deliverables newest-first, skipping noise and secrets", () => {
  const { root } = fixture();
  const at = (rel, msAgo) => { const d = new Date(Date.now() - msAgo); fs.utimesSync(path.join(root, rel), d, d); };
  at("report.md", 1_000);
  at("reports/chart.png", 30_000);
  at("data.json", 60_000);
  const { files, truncated } = listWorkspaceFiles(root);
  assert.equal(truncated, false);
  assert.deepEqual(files.map((f) => f.path), ["report.md", "reports/chart.png", "data.json"]);
  assert.equal(files[0].kind, "markdown");
  assert.equal(files[1].kind, "image");
  assert.ok(files.every((f) => typeof f.size === "number" && f.modifiedAt.endsWith("Z")));
});

test("listWorkspaceFiles caps entries and reports truncation", () => {
  const { root } = fixture();
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(root, `f${i}.txt`), "x");
  const { files, truncated } = listWorkspaceFiles(root, { maxEntries: 3 });
  assert.equal(files.length, 3);
  assert.equal(truncated, true);
  const scanned = listWorkspaceFiles(root, { maxScan: 2 });
  assert.equal(scanned.truncated, true);
});

test("fileKind and fileContentType map known types, octet-stream otherwise", () => {
  assert.equal(fileKind("a.PNG"), "image");
  assert.equal(fileKind("a.md"), "markdown");
  assert.equal(fileKind("a.ts"), "code");
  assert.equal(fileKind("a.bin"), "other");
  assert.equal(fileContentType("a.png"), "image/png");
  assert.equal(fileContentType("a.md"), "text/markdown; charset=utf-8");
  assert.equal(fileContentType("a.pdf"), "application/pdf");
  assert.equal(fileContentType("a.unknownext"), "application/octet-stream");
  assert.equal(fileContentType("noext"), "application/octet-stream");
});

test("VPS proxy allows the files endpoints but not traversal variants", () => {
  assert.equal(vps.proxyPathAllowed("/workspace/files"), true);
  assert.equal(vps.proxyPathAllowed("/workspace/files/download"), true);
  assert.equal(vps.proxyPathAllowed("/workspace/files/../state"), false);
  assert.equal(vps.proxyPathAllowed("/workspace/files/extra"), false);
});
