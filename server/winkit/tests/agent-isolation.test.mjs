// The daemon can reach Docker; nothing it starts may. The full proof runs at boot
// inside the container (deploy/runner/isolate.mjs); these pin the wiring around it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { gate } from "../daemon/loop/harness.mjs";
import { runConfigFor } from "../daemon/loop/governor.mjs";
import { runConfigPrompt } from "../daemon/runs/run-config.mjs";
const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("the compose file that mounts the Docker socket always loads the isolation", () => {
  const yml = read("deploy/runner/docker-compose.computer.yml");
  assert.match(yml, /docker\.sock/);
  assert.match(yml, /"--import", "\.\/deploy\/runner\/isolate\.mjs"/);
  assert.doesNotMatch(yml, /group_add:/);
  assert.match(read("deploy/runner/Dockerfile"), /COPY deploy\/runner\/isolate\.mjs deploy\/runner\/as-agent\.pl/);
  assert.match(read("deploy/runner/isolate.mjs"), /refusing to start/);
  assert.match(read("public/winkit.mjs"), /winkitPaths: \[w\.work, w\.homeDir, w\.runDir/);
});

test("the helper refuses to run a child it cannot confine", { skip: process.platform !== "linux" }, () => {
  const run = (...a) => spawnSync("perl", ["deploy/runner/as-agent.pl", ...a], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.notEqual(run("agent", "0", "", "id").status, 0, "never as root");
  assert.notEqual(run("root", "10001", "", "id").status, 0);
  assert.notEqual(run("agent", "10001", "").status, 0);
  if (process.getuid() === 0) assert.match(run("agent", "10001", "", "id").stdout, /^uid=10001\S* gid=10001\S* groups=10001\S*\n$/);
  else assert.notEqual(run("agent", "10001", "", "id").status, 0);
});

test("Autopilot answers every question itself but still never wipes a disk", () => {
  const act = (command, autonomy) => gate({ tool: "Bash", input: { command } }, { autonomy }).verdict;
  assert.equal(act("git push origin main", "external-ask"), "ask");
  assert.equal(act("git push origin main", "full"), "allow");
  assert.equal(act("rm -rf /", "full"), "deny");
  assert.equal(runConfigFor({ lane: "balanced", autonomy: "full" }).autonomy, "autonomous");
  assert.match(runConfigPrompt({ autonomy: "autonomous" }), /without asking/);
  assert.match(runConfigPrompt({}), /need user approval/);
});
