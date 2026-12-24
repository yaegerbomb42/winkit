/* Shared extraction for premium-ui slice tests: read the real
   index.html / studio.css / sw.js and execute the real esc +
   renderMarkdown from index.html, so slice tests assert on shipped
   code, never a copy. */
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
export const read = (p) => readFileSync(new URL(p, root), "utf8");
export const html = read("landing/index.html");
export const css = read("assets/studio.css");
export const sw = read("sw.js");
export const layerAfter = (marker) => css.slice(css.indexOf(marker));

const escSrc = html.match(/const esc = \(s\) =>[^\n]*/);
const mdSrc = html.match(/function renderMarkdown\(text\) \{[\s\S]*?\n\}/);
if (!escSrc || !mdSrc) throw new Error("esc + renderMarkdown extractable from index.html");
export const renderMarkdown = new Function( // NOSONAR: test-only extraction of first-party esc+renderMarkdown from index.html in this repo; no external input reaches it
  `${escSrc[0]}\n${mdSrc[0]}\nreturn renderMarkdown;`)();
