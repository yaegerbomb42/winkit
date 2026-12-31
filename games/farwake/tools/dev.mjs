// npm run dev    the page with instant reload on 5174, the server restarting beside it
import { spawn } from "node:child_process"; import { mkdirSync } from "node:fs"; import { fileURLToPath } from "node:url";
const cwd = fileURLToPath(new URL("../", import.meta.url)); mkdirSync(`${cwd}data`, { recursive: true }); const all = [spawn("npx", ["tsx", "watch", "server/src/index.ts"], { cwd, stdio: "inherit", env: { PORT: "2568", ...process.env } }), spawn("npx", ["vite"], { cwd, stdio: "inherit" })];
const end = () => { for (const p of all) p.kill("SIGTERM"); process.exit(0); }; process.on("SIGINT", end); process.on("SIGTERM", end); for (const p of all) p.on("exit", end);
