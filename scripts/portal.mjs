/*
 * Makes the zip that is uploaded to CrazyGames:   npm run portal
 * It talks to the server at winkit.live, so deploy the same version there first.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const LIMIT = { startMb: 50, mobileMb: 20, files: 1500 }, root = resolve(import.meta.dirname, ".."), out = join(root, "client/dist-portal"), zip = join(root, "portal/winkit-crazygames.zip");
if (["meridian", "farwake"].some((id) => !existsSync(join(root, `client/public/${id}.light`)))) execFileSync("npm", ["run", "bake"], { cwd: root, stdio: "inherit" });
execFileSync("npm", ["run", "build", "-w", "client", "--", "--outDir", "dist-portal", "--emptyOutDir"], { cwd: root, stdio: "inherit", env: { ...process.env, VITE_PORTAL: "crazygames", BASE_PATH: "./", VITE_SERVER_URL: process.env.VITE_SERVER_URL ?? "https://winkit.live" } });

const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)), mb = files.reduce((n, f) => n + statSync(f).size, 0) / 1048576;
const page = readFileSync(join(out, "index.html"), "utf8"), absolute = page.match(/(?:src|href)="\/[^"]*"/g);
const wrong = [mb > LIMIT.startMb && `${mb.toFixed(1)} MB is over ${LIMIT.startMb}`, files.length > LIMIT.files && `${files.length} files is over ${LIMIT.files}`, absolute && `addresses from the root: ${absolute.join(", ")}`].filter(Boolean);
if (wrong.length) { console.error(`CrazyGames would refuse this: ${wrong.join("; ")}`); process.exit(1); }
mkdirSync(join(root, "portal"), { recursive: true }); rmSync(zip, { force: true }); execFileSync("zip", ["-qr", zip, "."], { cwd: out });
const version = /PROTOCOL_VERSION = (\d+)/.exec(readFileSync(join(root, "shared/src/protocol.ts"), "utf8"))?.[1];
console.log(`${relative(root, zip)}: ${files.length} files, ${mb.toFixed(1)} MB${mb > LIMIT.mobileMb ? ` (over ${LIMIT.mobileMb} MB, so not on the mobile home page)` : ""}, protocol ${version}`);
