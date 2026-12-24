import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { saveSkill, listSavedSkills, renderSkillPrompt, SkillError } from "../daemon/runs/skill-save.mjs";

test("skill save: writes discoverable SKILL.md, scrubs secrets, params typed", () => {
  const work = tmp("winkit-skill-");
  const saved = saveSkill(work, {
    name: "Repo Health Check",
    description: "Check a repo and report",
    prompt: "Check {{repo}} for failing tests. Key was sk-1234567890abcdefghij — do not reuse.",
    params: [{ name: "repo", required: true }, { name: "depth", default: "quick" }],
    sourceRunId: "run-9",
  });
  assert.equal(saved.slug, "repo-health-check");
  const file = path.join(work, ".winkit", "skills", "repo-health-check", "SKILL.md");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^---\n/);
  assert.match(text, /description: Check a repo and report/);
  assert.equal(text.includes("sk-1234567890abcdefghij"), false, "secret scrubbed before save");
  assert.ok(saved.scrubbed >= 1);
  const listed = listSavedSkills(work);
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].params.map((p) => p.name), ["repo", "depth"]);
  assert.equal(listed[0].sourceRunId, "run-9");
});

test("skill render: required enforced, defaults applied, unknown params rejected", () => {
  const work = tmp("winkit-skill-");
  saveSkill(work, { name: "Greet", prompt: "Greet {{who}} in {{style}} style", params: [{ name: "who", required: true }, { name: "style", default: "warm" }] });
  assert.equal(renderSkillPrompt(work, "greet", { who: "James" }), "Greet James in warm style");
  assert.throws(() => renderSkillPrompt(work, "greet", {}), SkillError);
  assert.throws(() => renderSkillPrompt(work, "greet", { who: "x", bogus: 1 }), SkillError);
  assert.throws(() => renderSkillPrompt(work, "nope", {}), (e) => e instanceof SkillError && e.status === 404);
  assert.throws(() => saveSkill(work, { name: "Bad", prompt: "x", params: [{ name: "9bad" }] }), SkillError);
  assert.throws(() => saveSkill(work, { name: "Greet", prompt: "overwrite attempt" }), (e) => e instanceof SkillError && e.status === 409);
});

// ── HTTP wiring ──
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-skill-home-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

test("HTTP skills: save/list/rerun queues rendered prompt, missing param 400", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  assert.equal((await fetch(BASE + "/skills/saved")).status, 401);
  const saved = await fetch(BASE + "/skills/save", {
    method: "POST", headers: auth,
    body: JSON.stringify({ name: "Morning Check", description: "daily", prompt: "Check {{target}} status", params: [{ name: "target", required: true }] }),
  });
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).skill.slug, "morning-check");

  const list = await (await fetch(BASE + "/skills/saved", { headers: auth })).json();
  assert.equal(list.skills.length, 1);

  const missing = await fetch(BASE + "/skills/morning-check/run", { method: "POST", headers: auth, body: JSON.stringify({ params: {} }) });
  assert.equal(missing.status, 400);

  const run = await fetch(BASE + "/skills/morning-check/run", {
    method: "POST", headers: auth, body: JSON.stringify({ params: { target: "winkit.live" } }),
  });
  assert.equal(run.status, 202);
  const { queueId, skill } = await run.json();
  assert.equal(skill, "morning-check");
  const jobs = await (await fetch(BASE + "/jobs", { headers: auth })).json();
  const mine = jobs.jobs.find((j) => j.id === queueId);
  assert.ok(mine, "rerun queued");
  assert.match(mine.prompt, /Check winkit\.live status/);
  assert.equal(mine.source, "skill:rerun");
});
