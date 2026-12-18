/* Dweebs World — world generation + voxel state (pure logic, no DOM).
 *
 * Absorbed from Infinite Worlds (apps/world, minified bundle, no source):
 * the *ideas* observable from its README/additive layer — seeded procedural
 * terrain, climate/biome bands, ruins, seed share links, localStorage
 * persistence. Reimplemented from scratch here as a voxel world so blocks
 * can be placed/removed (Infinite Worlds itself has no building).
 * UMD: browser global `DweebsWorld`, Node `require()` for headless tests.
 */
(function (global, factory) {
  "use strict";
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.DweebsWorld = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  var MAX_Y = 40;
  var WATER_LEVEL = 7;

  var BLOCKS = {
    grass:   { color: 0x62b84a, solid: true,  label: "Grass" },
    dirt:    { color: 0x8a5a33, solid: true,  label: "Dirt" },
    stone:   { color: 0x8d9299, solid: true,  label: "Stone" },
    sand:    { color: 0xe3d29b, solid: true,  label: "Sand" },
    snow:    { color: 0xf2f6f8, solid: true,  label: "Snow" },
    log:     { color: 0x6b4a2b, solid: true,  label: "Log" },
    leaves:  { color: 0x3f8f3a, solid: true,  label: "Leaves" },
    plank:   { color: 0xc9a05e, solid: true,  label: "Planks" },
    glass:   { color: 0xbfe8f2, solid: true,  label: "Glass" },
    brick:   { color: 0xa84a3a, solid: true,  label: "Brick" },
    crystal: { color: 0x9a6bff, solid: true,  label: "Crystal" },
    water:   { color: 0x3a7bd5, solid: false, label: "Water" },
  };
  var HOTBAR = ["grass", "dirt", "stone", "plank", "log", "glass", "brick", "sand", "crystal"];

  function hashSeed(str) {
    var h = 2166136261 >>> 0;
    var s = String(str == null ? "dweebs" : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function key(x, y, z) { return x + "," + y + "," + z; }
  function parseKey(k) {
    var p = String(k).split(",");
    return [parseInt(p[0], 10), parseInt(p[1], 10), parseInt(p[2], 10)];
  }

  // Deterministic lattice value-noise + fbm (seeded value noise, smoothstep).
  function lattice(seed, x, z) {
    var h = seed ^ Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function smooth(t) { return t * t * (3 - 2 * t); }
  function noise2(seed, x, z) {
    var xi = Math.floor(x), zi = Math.floor(z);
    var xf = x - xi, zf = z - zi;
    var a = lattice(seed, xi, zi), b = lattice(seed, xi + 1, zi);
    var c = lattice(seed, xi, zi + 1), d = lattice(seed, xi + 1, zi + 1);
    var u = smooth(xf), v = smooth(zf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(seed, x, z, octaves) {
    var sum = 0, amp = 0.5, freq = 1, norm = 0;
    for (var i = 0; i < octaves; i++) {
      sum += amp * noise2(seed + i * 1013, x * freq, z * freq);
      norm += amp; amp *= 0.5; freq *= 2.1;
    }
    return sum / norm; // 0..1
  }

  function createWorld(seedStr, size) {
    var seed = String(seedStr == null || seedStr === "" ? "dweebs" : seedStr).slice(0, 40);
    size = size || 64;
    var s = hashSeed(seed);
    var blocks = new Map();      // key -> type (current state)
    var generated = new Map();   // key -> type (as generated, for edit diff)
    var heights = new Int16Array(size * size);
    var biomes = new Array(size * size);

    function heightAt(x, z) {
      if (x < 0 || z < 0 || x >= size || z >= size) return 0;
      return heights[z * size + x];
    }
    function biomeAt(x, z) {
      if (x < 0 || z < 0 || x >= size || z >= size) return "plains";
      return biomes[z * size + x];
    }

    // --- terrain: height fbm + moisture/temperature climate bands ---
    for (var z = 0; z < size; z++) {
      for (var x = 0; x < size; x++) {
        var e = fbm(s, x / 22, z / 22, 4);            // elevation
        var hill = fbm(s ^ 0x9e3779b9, x / 9, z / 9, 3);
        var h = Math.max(2, Math.min(24, Math.round(4 + e * 13 + Math.max(0, hill - 0.62) * 22)));
        // island falloff so the world reads as one explorable place
        var dx = (x - size / 2) / (size / 2), dz = (z - size / 2) / (size / 2);
        var d = Math.sqrt(dx * dx + dz * dz);
        if (d > 0.78) h = Math.max(2, Math.round(h - (d - 0.78) * 26));
        heights[z * size + x] = h;
        var temp = fbm(s ^ 0x51ed, x / 30, z / 30, 2) - h * 0.012;
        var moist = fbm(s ^ 0xbeef, x / 26, z / 26, 2);
        var biome =
          h <= WATER_LEVEL ? "shore" :
          temp < 0.34 ? "alpine" :
          temp > 0.66 && moist < 0.45 ? "desert" :
          moist > 0.62 ? "fungal forest" :
          moist > 0.5 ? "forest" : "plains";
        biomes[z * size + x] = biome;
        var surface =
          biome === "shore" ? "sand" :
          biome === "alpine" ? "snow" :
          biome === "desert" ? "sand" :
          biome === "fungal forest" ? "grass" : "grass";
        for (var y = 0; y <= h; y++) {
          var t = y === h ? surface : y >= h - 2 ? (surface === "sand" ? "sand" : "dirt") : "stone";
          blocks.set(key(x, y, z), t);
        }
        if (h < WATER_LEVEL) blocks.set(key(x, WATER_LEVEL, z), "water");
      }
    }

    // --- decoration: trees, crystals, one ruin (deterministic scatter) ---
    function scatter(seedOff, density, fn) {
      for (var z2 = 2; z2 < size - 2; z2++) for (var x2 = 2; x2 < size - 2; x2++) {
        if (lattice(s ^ seedOff, x2 * 7, z2 * 7) < density) fn(x2, z2);
      }
    }
    scatter(0x7ee5, 0.012, function (x, z) {           // trees
      var b = biomeAt(x, z), h = heightAt(x, z);
      if ((b !== "forest" && b !== "plains" && b !== "fungal forest") || h <= WATER_LEVEL) return;
      var trunk = b === "fungal forest" ? 5 : 4;
      for (var i = 1; i <= trunk; i++) blocks.set(key(x, h + i, z), "log");
      for (var dy = trunk - 1; dy <= trunk + 1; dy++)
        for (var ox = -1; ox <= 1; ox++) for (var oz = -1; oz <= 1; oz++) {
          if (ox === 0 && oz === 0 && dy <= trunk) continue;
          if (Math.abs(ox) + Math.abs(oz) === 2 && dy === trunk + 1) continue;
          blocks.set(key(x + ox, h + dy, z + oz), b === "fungal forest" ? "crystal" : "leaves");
        }
    });
    scatter(0xc125, 0.004, function (x, z) {           // crystal spires
      var h = heightAt(x, z);
      if (h <= WATER_LEVEL) return;
      blocks.set(key(x, h + 1, z), "crystal");
      if (lattice(s, x, z) > 0.5) blocks.set(key(x, h + 2, z), "crystal");
    });
    (function ruin() {                                  // one brick ruin
      var rx = 8 + Math.floor(lattice(s ^ 0x1234, 1, 1) * (size - 20));
      var rz = 8 + Math.floor(lattice(s ^ 0x5678, 2, 2) * (size - 20));
      for (var ox = 0; ox < 5; ox++) for (var oz = 0; oz < 5; oz++) {
        if (ox > 0 && ox < 4 && oz > 0 && oz < 4) continue;
        var h = heightAt(rx + ox, rz + oz);
        var wallH = 1 + Math.floor(lattice(s ^ 0x9abc, rx + ox, rz + oz) * 3);
        for (var i = 1; i <= wallH; i++) blocks.set(key(rx + ox, h + i, rz + oz), "brick");
      }
    })();

    blocks.forEach(function (v, k) { generated.set(k, v); });

    function inBounds(x, y, z) {
      return x >= 0 && z >= 0 && x < size && z < size && y >= 0 && y <= MAX_Y;
    }
    function get(x, y, z) { return blocks.get(key(x, y, z)) || null; }
    function isSolid(x, y, z) {
      var t = get(x, y, z);
      return !!t && BLOCKS[t].solid;
    }
    function set(x, y, z, type) {
      x |= 0; y |= 0; z |= 0;
      if (!inBounds(x, y, z)) return false;
      if (type != null && !BLOCKS[type]) return false;
      if (y === 0 && type == null) return false; // bedrock floor stays
      var k = key(x, y, z);
      if (type == null) blocks.delete(k); else blocks.set(k, type);
      return true;
    }
    function edits() {
      var out = {};
      blocks.forEach(function (v, k) { if (generated.get(k) !== v) out[k] = v; });
      generated.forEach(function (v, k) { if (!blocks.has(k)) out[k] = null; });
      return out;
    }
    function applyEdits(obj) {
      if (!obj || typeof obj !== "object") return 0;
      var n = 0;
      Object.keys(obj).forEach(function (k) {
        var p = parseKey(k);
        if (p.some(isNaN)) return;
        if (set(p[0], p[1], p[2], obj[k] == null ? null : obj[k])) n++;
      });
      return n;
    }
    function serialize(extra) {
      var payload = { v: 1, seed: seed, size: size, edits: edits() };
      if (extra) Object.keys(extra).forEach(function (k) { payload[k] = extra[k]; });
      return JSON.stringify(payload);
    }
    // Highest solid block in a column (spawn / NPC grounding).
    function groundY(x, z) {
      for (var y = MAX_Y; y >= 0; y--) if (isSolid(x, y, z)) return y;
      return 0;
    }

    // Deterministic world hash (FNV-1a over sorted cell->type pairs). Two
    // worlds with the same seed + edits always produce the same hash; any
    // terrain/block difference changes it. Keys the "same seed -> same world
    // hash" gate.
    function worldHash() {
      var h = 2166136261 >>> 0;
      var items = [];
      blocks.forEach(function (v, k) { items.push(k + "=" + v); });
      items.sort();
      for (var i = 0; i < items.length; i++) {
        var s = items[i];
        for (var j = 0; j < s.length; j++) {
          h ^= s.charCodeAt(j);
          h = Math.imul(h, 16777619);
        }
      }
      return (h >>> 0).toString(16);
    }

    return {
      seed: seed, size: size, blocks: blocks,
      heightAt: heightAt, biomeAt: biomeAt, get: get, set: set,
      isSolid: isSolid, edits: edits, applyEdits: applyEdits,
      serialize: serialize, groundY: groundY, inBounds: inBounds,
      worldHash: worldHash,
    };
  }

  function parseSave(str) {
    try {
      var o = JSON.parse(str);
      if (!o || o.v !== 1 || typeof o.seed !== "string" || typeof o.edits !== "object" || !o.edits) return null;
      return o;
    } catch (e) { return null; }
  }

  return {
    BLOCKS: BLOCKS, HOTBAR: HOTBAR, MAX_Y: MAX_Y, WATER_LEVEL: WATER_LEVEL,
    hashSeed: hashSeed, key: key, parseKey: parseKey,
    createWorld: createWorld, parseSave: parseSave,
  };
});
