// Curated palettes for Pixel Forge. Pure data + helpers (no DOM).

export const PALETTES = {
  pico8: {
    name: "PICO-8",
    colors: [
      "#000000", "#1d2b53", "#7e2553", "#008751",
      "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8",
      "#ff004d", "#ffa300", "#ffec27", "#00e436",
      "#29adff", "#83769c", "#ff77a8", "#ffccaa",
    ],
  },
  gameboy: {
    name: "Game Boy",
    colors: ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"],
  },
  endesga32: {
    name: "Endesga 32",
    colors: [
      "#be4a2f", "#d77643", "#ead4aa", "#e4a672",
      "#b86f50", "#733e39", "#3e2731", "#a22633",
      "#e43b44", "#f77622", "#feae34", "#fee761",
      "#63c74d", "#3e8948", "#265c42", "#193c3e",
      "#124e89", "#0099db", "#2ce8f5", "#ffffff",
      "#c0cbdc", "#8da9c4", "#5a6988", "#3a4466",
      "#262b44", "#181425", "#ff0044", "#68386c",
      "#b55088", "#f6757a", "#e8b796", "#c28569",
    ],
  },
  grayscale: {
    name: "Grayscale",
    colors: [
      "#000000", "#2b2b2b", "#555555", "#808080",
      "#aaaaaa", "#d4d4d4", "#ffffff",
    ],
  },
  sweetie16: {
    name: "Sweetie-16",
    colors: [
      "#1a1c2c", "#5d275d", "#b13e53", "#ef7d57",
      "#ffcd75", "#a7f070", "#38b764", "#257179",
      "#29366f", "#3b5dc9", "#41a6f6", "#73eff7",
      "#f4f4f4", "#94b0c2", "#566c86", "#333c57",
    ],
  },
};

export function paletteIds() {
  return Object.keys(PALETTES);
}

export function getPalette(id) {
  const p = PALETTES[id] || PALETTES.pico8;
  return { id: PALETTES[id] ? id : "pico8", name: p.name, colors: [...p.colors] };
}

/** Normalize a hex color to lowercase #rrggbb; returns null if invalid. (#rgb expanded) */
export function normalizeHex(value) {
  if (typeof value !== "string") return null;
  let v = value.trim().toLowerCase();
  if (v === "transparent") return null;
  if (/^#[0-9a-f]{3}$/.test(v)) v = "#" + v.slice(1).split("").map((c) => c + c).join("");
  if (!/^#[0-9a-f]{6}$/.test(v)) return null;
  return v;
}

/** #rrggbb -> [r,g,b,255]; null/invalid -> transparent [0,0,0,0]. */
export function hexToRgba(hex) {
  if (hex == null) return [0, 0, 0, 0];
  const n = normalizeHex(hex);
  if (!n) return [0, 0, 0, 0];
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
    255,
  ];
}

/** [r,g,b,a] -> #rrggbb (alpha 0 -> #00000000 sentinel string handled by caller) */
export function rgbaToHex(rgba) {
  if (!rgba) return "#000000";
  if (rgba[3] === 0) return "#00000000";
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return "#" + h(rgba[0]) + h(rgba[1]) + h(rgba[2]);
}

export function isTransparentRgba(rgba) {
  return !rgba || rgba[3] === 0;
}
