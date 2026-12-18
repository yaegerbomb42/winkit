// App-specific surface: monk, sphere, challenges, vision, nutrition fallback,
// guinea light/stream, TTS WAV, clipper + generate fallbacks, Alexa launch.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

// --- Monk --------------------------------------------------------------------

test("monk notes: seeded intro note, sorted desc by timestamp", async () => {
  const r = await srv.req("/api/monk/notes");
  assert.equal(r.status, 200);
  assert.equal(r.json.count, 1);
  assert.equal(r.json.notes[0].id, "intro-1");
  assert.match(r.json.unified_stream, /Silence is the sanctuary/);
});

test("monk notes: POST adds (201), empty text is a 400, DELETE removes", async () => {
  const empty = await srv.req("/api/monk/notes", { method: "POST", body: { text: "   " } });
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.json, { error: "Thought cannot be empty" });

  const created = await srv.req("/api/monk/notes", { method: "POST", body: { text: "new thought" } });
  assert.equal(created.status, 201);
  assert.equal(created.json.status, "ok");
  assert.match(created.json.note.id, /^note-/);
  assert.equal(created.json.note.text, "new thought");
  assert.equal(typeof created.json.note.timestamp, "number");

  const list = await srv.req("/api/monk/notes");
  assert.equal(list.json.count, 2);
  assert.equal(list.json.notes[0].id, created.json.note.id);

  const del = await srv.req(`/api/monk/notes/${created.json.note.id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.equal(del.json.remaining, 1);
});

// --- Sphere ------------------------------------------------------------------

test("sphere content: seeded items; POST truncates title to 80 and description to 240", async () => {
  const seed = await srv.req("/api/sphere/content");
  assert.equal(seed.status, 200);
  assert.equal(seed.json.items.length, 3);
  assert.equal(seed.json.items[0].id, "sp-1");

  const created = await srv.req("/api/sphere/content", {
    method: "POST",
    body: { title: "T".repeat(120), description: "D".repeat(300), content_type: "shader" },
  });
  assert.equal(created.status, 201);
  assert.match(created.json.item.id, /^sp-/);
  assert.equal(created.json.item.title.length, 80);
  assert.equal(created.json.item.description.length, 240);
  assert.equal(created.json.item.content_type, "shader");
  assert.equal(created.json.items[0].id, created.json.item.id);

  const defaults = await srv.req("/api/sphere/content", { method: "POST", body: {} });
  assert.equal(defaults.json.item.title, "Node");
  assert.equal(defaults.json.item.content_type, "project");
});

// --- Anxiety challenges --------------------------------------------------------

test("GET /api/challenges/:ctx returns the seeded challenge; unknown ctx falls back to alone", async () => {
  const alone = await srv.req("/api/challenges/alone");
  assert.equal(alone.status, 200);
  assert.equal(alone.json.challenge.id, "anx-alone-1");
  assert.equal(alone.json.challenge.people_context, "alone");

  const people = await srv.req("/api/challenges/around_people");
  assert.equal(people.json.challenge.id, "anx-people-1");

  const unknown = await srv.req("/api/challenges/nowhere");
  assert.equal(unknown.status, 200);
  assert.equal(unknown.json.challenge.id, "anx-alone-1");
});

test("POST /api/complete increments completion_count for the matching challenge only", async () => {
  const beforeRes = await srv.req("/api/challenges/alone");
  const beforeCount = beforeRes.json.challenge.completion_count;

  const r = await srv.req("/api/complete", { method: "POST", body: { challengeId: "anx-alone-1" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { success: true });

  const afterRes = await srv.req("/api/challenges/alone");
  assert.equal(afterRes.json.challenge.completion_count, beforeCount + 1);

  const people = await srv.req("/api/challenges/around_people");
  assert.equal(people.json.challenge.completion_count, 2);
});

// --- Vision / nutrition (LLM-independent fallbacks) ---------------------------

test("POST /api/vision/detect is a mock that reports whether an image was supplied", async () => {
  const noImage = await srv.req("/api/vision/detect", { method: "POST", body: {} });
  assert.equal(noImage.status, 200);
  assert.equal(noImage.json.ok, true);
  assert.deepEqual(noImage.json.detections, []);
  assert.deepEqual(noImage.json.objects, []);
  assert.equal(noImage.json.input.hasImage, false);

  const withImage = await srv.req("/api/vision/detect", { method: "POST", body: { image: "data:..." } });
  assert.equal(withImage.json.input.hasImage, true);
});

test("POST /api/nutrition/parse falls back to static estimates when the LLM is down (200)", async () => {
  for (const path of ["/api/nutrition/parse", "/api/nutrition/estimate"]) {
    const r = await srv.req(path, { method: "POST", body: { query: "banana" } });
    assert.equal(r.status, 200, path);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.items[0].name, "banana");
    assert.equal(r.json.items[0].calories, 220);
    assert.equal(r.json.calories, 220);
  }
  const anythingElse = await srv.req("/api/nutrition/whatever");
  assert.deepEqual(anythingElse.json, { items: [], results: [] });
});

// --- Guinea light / stream / TTS ----------------------------------------------

test("guinea light: GET returns seeded state; POST merges and echoes it", async () => {
  const seed = await srv.req("/api/light/state");
  assert.equal(seed.status, 200);
  assert.deepEqual(seed.json, { on: true, color: "#ffd166", brightness: 80 });

  const updated = await srv.req("/api/light", { method: "POST", body: { brightness: 40, on: false } });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.ok, true);
  assert.equal(updated.json.state.brightness, 40);
  assert.equal(updated.json.state.on, false);
  assert.equal(updated.json.state.color, "#ffd166");

  const afterRes = await srv.req("/api/light/state");
  assert.equal(afterRes.json.brightness, 40);
});

test("stream status/health and the SVG feed placeholder", async () => {
  for (const path of ["/api/stream/status", "/api/stream/health"]) {
    const r = await srv.req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.status, "online");
    assert.equal(r.json.motion, "STATIONARY");
  }

  const feed = await srv.req("/api/stream/feed");
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get("content-type") ?? "", /image\/svg\+xml/);
  assert.ok(feed.text.startsWith("<svg"));
  assert.match(feed.text, /ORACLE VPS STREAM READY/);
});

test("GET /api/tts returns a tiny valid silent WAV", async () => {
  const r = await srv.req("/api/tts?text=hello");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /audio\/wav/);
  assert.equal(r.text.slice(0, 4), "RIFF");
  assert.equal(r.text.slice(8, 12), "WAVE");
});

test("stream clips + audio queue stubs", async () => {
  const emptyClips = await srv.req("/api/stream/list-clips");
  assert.deepEqual(emptyClips.json, { clips: [] });

  const clip = await srv.req("/api/stream/clip-it", { method: "POST", body: {} });
  assert.equal(clip.status, 201);
  assert.equal(clip.json.ok, true);
  assert.match(clip.json.clip.id, /^clip-/);

  const clips = await srv.req("/api/stream/list-clips");
  assert.equal(clips.json.clips.length, 1);

  for (const path of ["/api/stream/save-photo", "/api/stream/save-clip", "/api/stream/upload", "/api/stream/upload-audio"]) {
    const r = await srv.req(path, { method: "POST", body: {} });
    assert.equal(r.status, 200, path);
    assert.equal(r.json.saved, true, path);
  }

  const sent = await srv.req("/api/stream/send-audio", { method: "POST", body: { command: "play" } });
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.json.queued, { command: "play" });

  for (const path of ["/api/stream/audio-command", "/api/stream/latest-audio"]) {
    const r = await srv.req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.queue.length, 1);
  }
});

// --- Clipper fallback ----------------------------------------------------------

test("POST /api/clipper/process falls back to three canned clips when the LLM is down", async () => {
  const r = await srv.req("/api/clipper/process", { method: "POST", body: { url: "https://example.com/v" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "success");
  assert.equal(r.json.source_type, "youtube");
  assert.equal(r.json.clips.length, 3);
  assert.equal(r.json.clips[0].display_title, "Opening Hook");
  assert.ok(r.json.clips[0].end_seconds > r.json.clips[0].start_seconds);
  assert.ok(r.json.result_id.length >= 8);
});

// --- /api/generate variants ----------------------------------------------------

test("generate variant 1 (SmartWorkAI prompt engine) falls back to a template when the LLM is down", async () => {
  const r = await srv.req("/api/generate", {
    method: "POST",
    body: { user_field: "Systems Engineer", target_llm: "ChatGPT", core_task: "Design a gateway" },
  });
  assert.equal(r.status, 200);
  assert.match(r.json.seo_metadata.url_slug, /^chatgpt-systems-engineer-/);
  assert.equal(r.json.user_facing_content.difficulty_rating, "Intermediate");
  assert.match(r.json.user_facing_content.rendered_prompt_text, /Systems Engineer/);
  assert.match(r.json.user_facing_content.rendered_prompt_text, /Design a gateway/);
  assert.equal(r.json.limitInfo.limit, 100);

  const prompts = await srv.req("/api/prompts");
  assert.ok(prompts.json.data.some((p) => p.url_slug === r.json.seo_metadata.url_slug));
});

test("generate variant 2 (bulk UI assets) synthesizes assets when the LLM is down", async () => {
  const r = await srv.req("/api/generate", {
    method: "POST",
    body: { prompt: "Glass dashboard", quantity: 2, assetTypes: ["UI Card"], formats: ["React JSX (Tailwind)"] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(r.json.assets.length, 2);
  assert.equal(r.json.assets[0].prompt, "Glass dashboard");
  assert.match(r.json.assets[0].code_content, /Glass dashboard/);
  assert.deepEqual(r.json.profile, { credit_balance: 5000, tier: "paid" });
});

test("generate variant 3 (classification) saves one fallback comparison when the LLM is down", async () => {
  const r = await srv.req("/api/generate", {
    method: "POST",
    body: { classification: "Retro Games", count: 3 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(r.json.comparisons.length, 1);
  assert.equal(r.json.comparisons[0].left_text, "Retro Games Option A");
  assert.equal(r.json.comparisons[0].right_text, "Retro Games Option B");
  assert.equal(r.json.comparisons[0].total_votes, 2);
});

// --- Alexa ---------------------------------------------------------------------

test("alexa metrics + LaunchRequest handling (no LLM call on launch)", async () => {
  const metrics = await srv.req("/api/alexa/metrics");
  assert.equal(metrics.status, 200);
  assert.equal(metrics.json.ok, true);
  assert.equal(metrics.json.queriesTotal, 14);
  assert.match(metrics.json.activeModel, /groq/);

  const launch = await srv.req("/api/alexa", { method: "POST", body: { request: { type: "LaunchRequest" } } });
  assert.equal(launch.status, 200);
  assert.equal(launch.json.version, "1.0");
  assert.equal(launch.json.response.outputSpeech.type, "PlainText");
  assert.match(launch.json.response.outputSpeech.text, /Smart Bot is online/);
  assert.equal(launch.json.response.shouldEndSession, false);

  const ended = await srv.req("/api/alexa", { method: "POST", body: { request: { type: "SessionEndedRequest" } } });
  assert.equal(ended.json.response.shouldEndSession, true);
});
