// Entry point so `node --test tests/` works on Node versions that load a
// directory entry instead of scanning it. Bare/glob runs discover the
// *.test.js files directly and never load this file.
import "./hex.test.js";
import "./game.test.js";
import "./ai.test.js";
import "./daily-net.test.js";
