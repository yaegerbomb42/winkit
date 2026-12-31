// The server as one file, so that it can run from an image without its sources
import { build } from "esbuild"; import { fileURLToPath } from "node:url";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({ entryPoints: [at("../server/src/index.ts")], outfile: at("../dist/server.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", sourcemap: true, banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' }, logLevel: "warning" });
