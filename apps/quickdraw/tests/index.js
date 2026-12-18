// Node >= 22 resolves a directory passed to `node --test tests/` through
// this entry file. Importing every suite here keeps that prescribed command
// working; glob runs (`tests/*.test.js`) ignore this file.
import "./words.test.js";
import "./guess.test.js";
import "./scoring.test.js";
import "./strokes.test.js";
import "./game.test.js";
import "./net.test.js";
