import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { unzip, zip, parseDocx, parsePdf } from "../daemon/tools/docs.mjs";

// A workspace document is untrusted input: readJailed caps the compressed
// file at 16 MiB, but decompression must be capped too — a ~98 KB docx
// whose document.xml expands to 96 MiB was inflated whole into daemon
// memory (measured), and a PDF FlateDecode stream likewise.

test("docs: unzip refuses a single entry expanding past the decompressed cap", () => {
  const big = "<w:document>" + "x".repeat(96 * 1024 * 1024) + "</w:document>";
  const bomb = zip([["word/document.xml", big]]);
  assert.ok(bomb.length < 1024 * 1024, `fixture stays small compressed: ${bomb.length}`);
  assert.throws(() => unzip(bomb), /decompressed|too large|exceeds/i);
  assert.throws(() => parseDocx(bomb), /decompressed|too large|exceeds/i);
});

test("docs: unzip refuses many entries whose total expansion passes the cap", () => {
  // Each entry alone is under any per-entry cap; together they are not.
  const chunk = "y".repeat(8 * 1024 * 1024);
  const bomb = zip(Array.from({ length: 16 }, (_, i) => [`word/part${i}.xml`, chunk]));
  assert.ok(bomb.length < 1024 * 1024, `fixture stays small compressed: ${bomb.length}`);
  assert.throws(() => unzip(bomb), /decompressed|too large|exceeds/i);
});

test("docs: unzip refuses an entry-count flood and duplicate entry names", () => {
  const many = zip(Array.from({ length: 20000 }, (_, i) => [`f${i}.xml`, "x"]));
  assert.throws(() => unzip(many), /entries|too many/i);
  // Last-wins shadowing: another parser may read the first document.xml.
  const dup = zip([["word/document.xml", "<w:document>first</w:document>"], ["word/document.xml", "<w:document>second</w:document>"]]);
  assert.throws(() => unzip(dup), /duplicate/i);
});

test("docs: unzip refuses a truncated entry instead of accepting partial data", () => {
  const good = zip([["word/document.xml", "<w:document>hello</w:document>"]]);
  // Chop inside the compressed payload of the only local entry.
  const truncated = good.subarray(0, 40);
  assert.throws(() => unzip(truncated), /truncated|invalid|unexpected/i);
});

test("docs: PDF FlateDecode stream expanding past the cap is not inflated whole", () => {
  const comp = zlib.deflateSync(Buffer.alloc(96 * 1024 * 1024, 0x20));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Filter /FlateDecode >> stream\n"),
    comp,
    Buffer.from("\nendstream endobj"),
  ]);
  assert.ok(pdf.length < 1024 * 1024, `fixture stays small compressed: ${pdf.length}`);
  // Oversized stream is skipped like a corrupt one; no 96 MiB text materializes.
  const parsed = parsePdf(pdf);
  assert.ok(parsed.text.length < 1024 * 1024);
});

test("docs: ordinary office-sized entries still unzip and parse", () => {
  const xml = "<w:document><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:document>";
  const docx = zip([["[Content_Types].xml", "<Types/>"], ["word/document.xml", xml]]);
  assert.equal(unzip(docx).get("word/document.xml").toString("utf8"), xml);
  assert.equal(parseDocx(docx).text, "hello");
});
