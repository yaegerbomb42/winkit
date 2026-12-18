import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { journalFor } from '../daemon/runs/journal.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-bench-'));
try {
  const rows = Array.from({length:10000}, (_, i) => JSON.stringify({seq:i+1,t:i,type:'text',text:'a'.repeat(128)}));
  fs.writeFileSync(path.join(dir,'bench.ndjson'), rows.join('\n')+'\n');
  const times = [];
  for (let i=-5; i<31; i++) {
    let count = 0;
    const start = performance.now();
    journalFor('bench',dir).replay(0, frame => assert.equal(frame.seq, ++count));
    const elapsed = performance.now()-start;
    assert.equal(count,10000);
    if (i>=0) times.push(elapsed);
  }
  times.sort((a,b)=>a-b);
  console.log({node:process.version, entries:rows.length, medianMs:times[15], p95Ms:times[29]});
} finally { fs.rmSync(dir,{recursive:true}); }
