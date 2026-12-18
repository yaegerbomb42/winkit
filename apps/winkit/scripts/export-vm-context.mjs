#!/usr/bin/env node
// Materializes the generated VM image build context (Dockerfile, entrypoint, in-VM MCP servers)
// so CI can build the multi-arch winkit-desktop image with plain `docker buildx build`.
//
// Usage: node scripts/export-vm-context.mjs <output-dir>
// Prints the content-hashed image name (winkit-vm:<hash>); the GHCR tag is the hash part.

import path from "node:path";
import { exportVmContext } from "../public/winkit.mjs";

const dir = path.resolve(process.argv[2] || ".vm-context");
const image = exportVmContext(dir);
console.log(image);
