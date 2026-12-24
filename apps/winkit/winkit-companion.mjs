// Run with Node 22+, Git and Docker on a trusted local machine.
// Usage: node winkit-companion.mjs https://winkit.live
// Prints a pairing code; the web app (that exact origin only) pairs with it
// on 127.0.0.1:47832. Ctrl+C stops the guest. See docs/PAIRED-VM-PROOF.md.
import { createServer } from "node:http";
import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline/promises";
if (process.argv[2] === "--help" || process.argv[2] === "-h") {
  console.log("Usage: node winkit-companion.mjs <web-origin> [--yes]\n  e.g. node winkit-companion.mjs https://winkit.live\nPrints a pairing code for that exact origin; listens on 127.0.0.1:47832. Ctrl+C stops the guest.");
  process.exit(0);
}
let origin;
try {
  origin = new URL(process.argv[2]).origin;
  if (!/^https?:$/.test(new URL(process.argv[2]).protocol)) throw new Error("origin must be http(s)");
} catch {
  console.error("Usage: node winkit-companion.mjs <web-origin> [--yes]\n  e.g. node winkit-companion.mjs https://winkit.live\nThe origin must be the exact site origin that will pair (scheme + host).");
  process.exit(2);
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const identity = publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");
const code = randomBytes(24).toString("hex");
const autoApprove = process.argv.includes("--yes") || process.env.WINKIT_COMPANION_AUTO_APPROVE === "1";
const terminal = createInterface({
  input: process.stdin,
  output: process.stdout,
});
const docker = (...args) =>
  execFileSync("docker", args, {
    timeout: 60000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const commands = {
  static: ["python -m http.server 4173", 4173],
  flask: ["python -m flask --app app run --host 0.0.0.0 --port 5000", 5000],
  nextjs: ["./node_modules/.bin/next dev -H 0.0.0.0 -p 3000", 3000],
  astro: ["./node_modules/.bin/astro dev --host 0.0.0.0 --port 4321", 4321],
  express: ["npm start", "node server.js", 3000],
  vue: [
    "./node_modules/.bin/nuxt dev --host 0.0.0.0 --port 3000",
    "./node_modules/.bin/vue-cli-service serve --host 0.0.0.0",
    "./node_modules/.bin/vite --host 0.0.0.0 --port 5173",
    3000,
    8080,
    5173,
  ],
};
commands.svelte = commands["vite-react"] = [
  "./node_modules/.bin/vite --host 0.0.0.0 --port 5173",
  5173,
];
let active = "",
  busy = false;
const seen = new Set();
function stop() {
  if (active) {
    try {
      docker("rm", "-f", active);
    } catch {}
    active = "";
  }
}
process.on("SIGINT", () => {
  stop();
  process.exit();
});
createServer(async (req, res) => {
  if (req.headers.host !== "127.0.0.1:47832" || req.headers.origin !== origin) {
    res.writeHead(403);
    return res.end();
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  if (req.method === "OPTIONS") return res.end();
  if (req.method !== "POST" || req.headers.authorization !== "Bearer " + code) {
    res.writeHead(403);
    return res.end();
  }
  const send = (data) => res.end(JSON.stringify(data));
  if (req.url === "/health") return send({ paired: true, identity });
  if (busy) return send({ error: "Companion busy" });
  if (req.url === "/stop") {
    stop();
    return send({ stopped: true });
  }
  if (req.url !== "/run" || active)
    return send({ error: "Stop the previous guest first." });
  busy = true;
  let dir;
  try {
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 4096) throw Error();
    }
    const {
      slug,
      runId,
      recipe: { recipeId, tree, devCmd, defaultPort: port },
    } = JSON.parse(raw);
    if (
      !/^[\w-]+\/[\w.-]+$/.test(slug) ||
      slug.endsWith("/..") ||
      !/^\w[\w-]{35}$/.test(runId) ||
      seen.has(runId) ||
      !/^[a-f\d]{40}$/.test(tree) ||
      !Object.hasOwn(commands, recipeId) ||
      typeof devCmd !== "string" ||
      typeof port !== "number" ||
      !commands[recipeId].includes(devCmd) ||
      !commands[recipeId].includes(port)
    )
      throw Error();
    seen.add(runId);
    const image =
      recipeId === "static" ? "python:3.12-alpine" : `winkit-deps:${tree}`;
    if (!autoApprove) {
      if (!process.stdin.isTTY)
        return send({ error: "Companion approval needs a terminal. Restart companion in a terminal, or explicitly with --yes to pre-approve launches from this origin." });
      if (
        (await terminal.question(
          `Launch ${slug} (${tree}) using ${image}, ${devCmd}? Type yes: `,
        )) !== "yes"
      )
        return send({ error: "Declined locally." });
    }
    dir = mkdtempSync(tmpdir() + "/winkit-");
    const git = (...args) =>
      execFileSync("git", ["-c", "http.followRedirects=false", ...args], {
        cwd: dir,
        timeout: 60000,
        maxBuffer: 50000000,
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          HOME: dir,
        },
      });
    git(
      "clone",
      "--depth=1",
      "--bare",
      `https://github.com/${slug}.git`,
      "repo",
    );
    if (
      git("-C", "repo", "rev-parse", "HEAD^{tree}").toString().trim() !== tree
    )
      throw Error();
    const archive = git("-C", "repo", "archive", "--format=tar", "HEAD");
    active = docker(
      "create",
      "--pull=never",
      "--network=none",
      "--memory=2g",
      "--cpus=2",
      "--pids-limit=160",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=1000:1000",
      "-e",
      "HOME=/tmp",
      "-e",
      `PORT=${port}`,
      "-w",
      "/tmp/app",
      "--entrypoint",
      "sh",
      image,
      "-c",
      devCmd,
    );
    if (
      spawnSync("docker", ["cp", "-", active + ":/tmp/app"], {
        input: archive,
        timeout: 30000,
      }).status !== 0
    )
      throw Error();
    docker("start", active);
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 750));
      if (res.destroyed) throw Error();
      try {
        const status = ["static", "flask"].includes(recipeId)
          ? docker(
              "exec",
              active,
              "python",
              "-c",
              `import http.client;c=http.client.HTTPConnection('127.0.0.1',${port},timeout=2);c.request('GET','/');print(c.getresponse().status)`,
            )
          : docker(
              "exec",
              active,
              "node",
              "-e",
              `fetch('${url}',{redirect:'manual',signal:AbortSignal.timeout(2000)}).then(r=>console.log(r.status))`,
            );
        if (/^2\d\d$/.test(status)) {
          const signature = sign(
            null,
            Buffer.from(JSON.stringify([runId, tree, port, Number(status)])),
            privateKey,
          ).toString("base64");
          return send({
            signature,
            status: Number(status),
            port,
            container: active.slice(0, 12),
          });
        }
      } catch {}
    }
    throw Error();
  } catch {
    stop();
    send({
      error: "Check Docker image, tree revision, dependencies and HTTP root.",
    });
  } finally {
    busy = false;
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}).on("error", (e) => {
  // Most likely a companion is already running (fixed port 47832 is the
  // pairing protocol the web app expects) — say so instead of a stack trace.
  console.error(e?.code === "EADDRINUSE"
    ? "Port 127.0.0.1:47832 is already in use — a companion is probably already running. Use its printed code, or stop it (Ctrl+C in its terminal) and re-run."
    : `Companion failed to start: ${e?.message || e}`);
  process.exit(1);
}).listen(47832, "127.0.0.1", () =>
  console.log(
    "Pair with",
    origin,
    "using code:",
    code,
    "\nCtrl+C stops the guest.",
  ),
);
