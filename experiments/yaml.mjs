// Minimal YAML subset for the experiment registry: maps, lists, scalars,
// comments. No anchors, tags, or multiline blocks — the registry does not
// use them, and a tiny parser keeps the site/tests dependency-free.

function stripComment(line) {
  let out = "";
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      out += c;
      if (c === quote && line[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      out += c;
      continue;
    }
    if (c === "#") break;
    out += c;
  }
  return out.replace(/\s+$/, "");
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === "" || s === "~" || s === "null") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function indentOf(line) {
  const m = /^( *)/.exec(line);
  return m ? m[1].length : 0;
}

/**
 * Parse a constrained YAML document into plain objects/arrays.
 * Throws on tabs or unexpected indentation so a corrupt registry fails closed.
 */
export function parseYaml(text) {
  if (typeof text !== "string") throw new Error("yaml-text-required");
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/\t/.test(raw)) throw new Error("yaml-tabs-forbidden");
    const stripped = stripComment(raw);
    if (!stripped.trim()) continue;
    lines.push({ indent: indentOf(stripped), text: stripped.trim() });
  }
  const { value, next } = parseBlock(lines, 0, 0);
  if (next !== lines.length) throw new Error("yaml-trailing-content");
  return value;
}

function parseBlock(lines, start, indent) {
  if (start >= lines.length) return { value: null, next: start };
  if (lines[start].text.startsWith("- ")) return parseList(lines, start, indent);
  return parseMap(lines, start, indent);
}

function parseMap(lines, start, indent) {
  const obj = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;
    if (line.indent > indent) throw new Error("yaml-bad-indent");
    if (line.text.startsWith("- ")) break;
    const colon = line.text.indexOf(":");
    if (colon < 1) throw new Error("yaml-expected-key");
    const key = line.text.slice(0, colon).trim();
    const rest = line.text.slice(colon + 1).trim();
    if (!key) throw new Error("yaml-empty-key");
    if (rest) {
      obj[key] = parseScalar(rest);
      i += 1;
      continue;
    }
    const childIndent = i + 1 < lines.length ? lines[i + 1].indent : indent;
    if (i + 1 >= lines.length || childIndent <= indent) {
      obj[key] = null;
      i += 1;
      continue;
    }
    const child = parseBlock(lines, i + 1, childIndent);
    obj[key] = child.value;
    i = child.next;
  }
  return { value: obj, next: i };
}

function parseList(lines, start, indent) {
  const arr = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;
    if (line.indent > indent) throw new Error("yaml-bad-indent");
    if (!line.text.startsWith("- ")) break;
    const rest = line.text.slice(2).trim();
    if (!rest) {
      const childIndent = i + 1 < lines.length ? lines[i + 1].indent : indent;
      if (i + 1 >= lines.length || childIndent <= indent) {
        arr.push(null);
        i += 1;
        continue;
      }
      const child = parseBlock(lines, i + 1, childIndent);
      arr.push(child.value);
      i = child.next;
      continue;
    }
    if (rest.includes(":")) {
      const fake = [{ indent: indent + 2, text: rest }];
      let j = i + 1;
      while (j < lines.length && lines[j].indent > indent) {
        fake.push(lines[j]);
        j += 1;
      }
      const child = parseMap(fake, 0, indent + 2);
      if (child.next !== fake.length) throw new Error("yaml-list-map-trailing");
      arr.push(child.value);
      i = j;
      continue;
    }
    arr.push(parseScalar(rest));
    i += 1;
  }
  return { value: arr, next: i };
}
