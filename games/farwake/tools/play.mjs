// npm run play    builds what is stale, then serves the game, the world and its memory on one port
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const at = (p) => fileURLToPath(new URL(p, import.meta.url)), run = (c, a) => { const r = spawnSync(c, a, { cwd: at("../"), stdio: "inherit", shell: process.platform === "win32" }); if (r.status) process.exit(r.status ?? 1); };
if (!existsSync(at("../node_modules/three"))) run("npm", ["ci"]); if (!process.argv.includes("--no-build")) run("npm", ["run", "build", "--silent"]);
process.env.STATIC_DIR ??= at("../dist/site"); process.env.PORT ??= "2568"; process.env.FARWAKE_DATA ??= at("../data/alder.sqlite"); const { mkdirSync } = await import("node:fs"); mkdirSync(at("../data"), { recursive: true });
const tour = process.argv.includes("--benchmark"); console.log(tour ? `\n  Open http://localhost:${process.env.PORT}/farwake/?benchmark and leave the window in front for a minute and a half.\n` : `\n  Farwake: http://localhost:${process.env.PORT}/farwake/\n  The world is kept in games/farwake/data. Stop with Ctrl+C.\n`); await import("../dist/server.mjs");
