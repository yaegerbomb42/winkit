// Aggregator so `node --test tests/` works on Node versions that treat a
// directory argument as a module entry (index.js) instead of discovering
// *.test.js files under it. On versions with proper directory discovery
// this file is simply not matched as a test file and is ignored.
import "./rng.test.js";
import "./engine.test.js";
import "./ai.test.js";
import "./net.test.js";
import "./render-audio.test.js";
