import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { RunJournal, journalFor } from '../daemon/runs/journal.mjs';
import { transition, lifecycleState } from '../daemon/runs/scheduler.mjs';
import { deliver, readSnapshot } from '../daemon/runs/queue-store.mjs';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wk-proof-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const states = {queued:'queued',paused:'paused',cancelled:'cancelled',claimed:'queued',reserved:'paused',running:'paused','journal-finished':'done',done:'done',failed:'failed'};
for (const [point, expected] of Object.entries(states)) {
  test(`SIGKILL at ${point}: two fresh boots, one delivery`, t => {
    const home = temp(t);
    const invoke = phase => spawnSync(process.execPath,['--import','./tests/register-ts-loader.mjs','tests/fixtures/daemon-crash.mjs',phase],{
      env:{...process.env,WINKIT_HOME:home,WINKIT_DISABLE_SCHEDULER:'1'},encoding:'utf8',timeout:15000,
    });
    const killed = invoke(point);
    assert.equal(killed.signal,'SIGKILL',killed.stderr);
    const snapshot = fs.readFileSync(path.join(home,'scheduler.json'),'utf8');
    assert.ok(!snapshot.includes('test-delivery'));
    const [original] = JSON.parse(snapshot).queue;
    for (let i=0;i<2;i++) {
      const boot = invoke('recover');
      assert.equal(boot.status,0,boot.stderr);
      const {job, again, count, usage} = JSON.parse(boot.stdout);
      assert.equal(count,1);
      assert.equal(job.id,original.id);
      assert.equal(again.id,original.id);
      assert.equal(lifecycleState(job.status),expected);
      assert.equal(job.reconciliationRequired,['reserved','running'].includes(point));
      if (['done','failed'].includes(expected)) {
        assert.equal(usage.length,1);
        assert.equal(usage[0].jobs,1);
        assert.equal(usage[0].tokens,9);
        assert.equal(usage[0].costUsd,0.25);
      } else assert.equal(usage.length,0);
    }
  });
}

test('replay digest stable across UTF-8 split, duplicate, corrupt line and torn tail', t => {
  const dir = temp(t);
  const first = {seq:1,text:' '.repeat(65535-Buffer.byteLength('{"seq":1,"text":"'))+'🌱'};
  const last = {seq:3,text:'end'};
  fs.writeFileSync(path.join(dir,'run.ndjson'),[JSON.stringify(first),'bad',JSON.stringify(last),'{"seq":2}','{"seq":3}','{"seq":4'].join('\n'));
  const hash = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');
  const expected = hash([first,last]);
  for (let i=0;i<5;i++) {
    const j = journalFor('run',dir);
    const frames = [];
    j.replay(0, frame => frames.push(frame));
    const gap = frames.shift();
    assert.equal(gap.corrupt,4);
    assert.equal(gap.truncatedTail,true);
    assert.deepEqual(gap.gaps,[{from:2,to:2}]);
    assert.equal(hash(frames),expected);
  }
});

test('100 appends stay under disk budget and report compacted prefix', t => {
  const dir = temp(t);
  const journal = new RunJournal('bounded',{dir,maxBytes:1024,capacity:2});
  for (let i=0;i<100;i++) {
    journal.append({text:'x'.repeat(60)});
    assert.ok(fs.statSync(journal.file).size <= 1024);
  }
  journal.finish('completed');
  assert.throws(()=>journal.append({}),/finished/);
  const {frames,gaps,lastSeq} = journalFor('bounded',dir).readDiskDetailed();
  assert.equal(lastSeq,101); // 100 appends + run:finished frame
  assert.ok(frames.length > 1 && frames.length < 11);
  assert.deepEqual(gaps,[{from:1,to:frames[0].seq-1}]);
});

test('nested appends during buffered drain never skip an earlier frame',t=>{
  const j = new RunJournal('nested',{dir:temp(t)});
  j.append({});
  const seen = [];
  j.replay(0,f=>{ seen.push(f.seq); if(f.seq===1){j.append({});j.append({});} if(f.seq===2)j.append({}); });
  assert.deepEqual(seen,[1,2,3,4]);
});

test('conflicting keys and expired history reject instead of re-executing',()=>{
  const store = {queue:[],receipts:{}};
  let calls = 0;
  const send = prompt => deliver(store,'default','key',{prompt},()=>{
    const row = {workspaceId:'default',id:`q-${++calls}`}; store.queue.push(row); return row;
  },Error);
  for(let i=0;i<100;i++) assert.equal(send('one').id,'q-1');
  assert.throws(()=>send('two'));
  store.queue.length=0;
  assert.throws(()=>send('one'));
  assert.equal(calls,1);
});

test('invalid snapshot fails closed; no terminal state can be reopened', t=>{
  const file = path.join(temp(t),'scheduler.json');
  fs.writeFileSync(file,'{"queue":[');
  assert.throws(()=>readSnapshot(file),/refusing overwrite/);
  for(const status of ['done','stopped','cancelled','error']) {
    for(const next of Object.keys(states)) assert.throws(()=>transition({status},next),/illegal/);
  }
});


test('torn first record still produces a deterministic gap and end', t => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir,'first.ndjson'),'{"seq":');
  const seen = [];
  journalFor('first',dir).replay(0,f=>seen.push(f),()=>seen.push('end'));
  assert.equal(seen[0].event,'journal-gap');
  assert.equal(seen[0].truncatedTail,true);
  assert.equal(seen[1],'end');
});

test('journal accounting: negative/absurd result usage and negative cost never persist', (t) => {
  const dir = temp(t);
  const journal = new RunJournal('usage-guard', { dir });
  journal.append({
    type: 'result', total_cost_usd: -4.5,
    usage: { input_tokens: -5000, output_tokens: 1e20, cache_read_input_tokens: -3, cache_creation_input_tokens: 40 },
  });
  assert.deepEqual(journal.meta.accounting, { inputTokens: 40, outputTokens: 0, cacheTokens: 40, tokensUsed: 40, costKnown: false, costUsd: 0 });
});

test('journal accounting: provider input/output split persists (input cache-inclusive)', (t) => {
  const dir = temp(t);
  const journal = new RunJournal('usage-split', { dir });
  journal.append({ type: 'result', total_cost_usd: 0.01,
    usage: { input_tokens: 800, output_tokens: 12, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 } });
  assert.deepEqual(journal.meta.accounting,
    { inputTokens: 950, outputTokens: 12, cacheTokens: 150, tokensUsed: 962, costKnown: true, costUsd: 0.01 });
});
