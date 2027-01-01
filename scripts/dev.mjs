// Starts the match server and the client together: npm run dev
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const run = (args) => spawn("npm", args, { stdio: "inherit", shell: process.platform === "win32" });
if (["meridian", "farwake"].some((id) => !existsSync(new URL(`../client/public/${id}.light`, import.meta.url)))) await new Promise((r) => run(["run", "bake"]).on("exit", r));
const kids = [run(["run", "dev:server"]), run(["run", "dev:client"])];
const stop = () => { for (const k of kids) k.kill(); };
for (const k of kids) k.on("exit", (code) => { stop(); process.exitCode ??= code ?? 0; });
process.on("SIGINT", stop); process.on("SIGTERM", stop);
