#!/usr/bin/env node
// Materializes the generated VM image build context (Dockerfile, entrypoint, in-VM MCP servers)
// so CI can build the multi-arch winkit-desktop image with plain `docker buildx build`.
//
// Usage: node scripts/export-vm-context.mjs <output-dir>
// Prints the content-hashed image name (winkit-vm:<hash>); the GHCR tag is the hash part.

import path from "node:path";
import { exportVmContext } from "../public/winkit.mjs";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const dir = path.resolve(process.argv[2] || ".vm-context");
  const image = exportVmContext(dir);
  console.log(image);

}
