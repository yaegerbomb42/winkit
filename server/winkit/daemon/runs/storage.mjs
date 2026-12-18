import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { writeFileAtomicSync } from '../core/atomic-files.mjs';

export const MAX_BYTES = 64 * 1024 * 1024;
const MAX_LINE = MAX_BYTES / 4;

function syncParent(file) {
  if (process.platform === 'win32') return; // Node cannot open directory handles on Windows
  const fd = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function replace(file, data) {
  writeFileAtomicSync(file, data);
  syncParent(file);
}

// Forward-only scan. A corrupt or repeated record cannot rewind the cursor.
export function scan(file, after = 0) {
  const result = { frames: [], gaps: [], lastSeq: 0, truncatedTail: false, missing: false, corrupt: 0 };
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    result.missing = true;
    return result;
  }
  const accept = (line, tail = false) => {
    if (!line.trim()) return;
    let frame;
    try { frame = JSON.parse(line); } catch { /* report below */ }
    const seq = frame?.seq;
    if (!Number.isSafeInteger(seq) || seq <= result.lastSeq) {
      result.corrupt++;
      if (tail) result.truncatedTail = true;
      return;
    }
    if (seq > Math.max(result.lastSeq, after) + 1) result.gaps.push({from: Math.max(result.lastSeq, after) + 1, to: seq - 1});
    result.lastSeq = seq;
    if (seq > after) result.frames.push(frame);
  };
  try {
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.allocUnsafe(65536);
    let carry = '', skipping = false, n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) {
      const text = carry + decoder.write(buf.subarray(0,n));
      let start = 0, end;
      while ((end = text.indexOf('\n', start)) !== -1) {
        if (!skipping) accept(text.slice(start,end));
        skipping = false;
        start = end + 1;
      }
      carry = skipping ? '' : text.slice(start);
      if (carry.length > MAX_LINE) { result.corrupt++; skipping = true; carry = ''; }
    }
    if (skipping) result.truncatedTail = true;
    else accept(carry + decoder.end(), true);
    return result;
  } finally { fs.closeSync(fd); }
}

// Single writer per UUID. Publish either the old log or a complete bounded suffix.
export function appendSynced(file, frame, limit = MAX_BYTES) {
  const line = JSON.stringify(frame) + '\n';
  const size = Buffer.byteLength(line);
  if (size > Math.min(limit, MAX_LINE)) throw new RangeError('journal frame too large');
  const fd = fs.openSync(file, 'a+', 0o600);
  let first;
  try {
    const bytes = fs.fstatSync(fd).size;
    first = bytes === 0;
    const tail = Buffer.alloc(1);
    if (!first) fs.readSync(fd, tail, 0, 1, bytes - 1);
    const separator = !first && tail[0] !== 10 ? '\n' : '';
    if (bytes + size + separator.length <= limit) {
      fs.writeFileSync(fd, separator + line);
      fs.fsyncSync(fd);
    } else {
      // Limit allocation even for an unbounded legacy journal; skip partial first line.
      const suffix = Buffer.alloc(Math.min(bytes, Math.floor((limit - size) / 2)));
      let offset = 0;
      while (offset < suffix.length) {
        const n = fs.readSync(fd,suffix,offset,suffix.length-offset,bytes-suffix.length+offset);
        if (!n) throw new Error('short compaction read');
        offset += n;
      }
      const start = suffix.indexOf(10) + 1;
      const end = suffix.lastIndexOf(10) + 1;
      replace(file, Buffer.concat([suffix.subarray(start,end),Buffer.from(line)]));
    }
  } finally { fs.closeSync(fd); }
  if (first) syncParent(file);
}
