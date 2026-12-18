import fs from 'node:fs';
import { enqueueManualRun, pauseQueuedRun, cancelQueuedRun, pumpWorkspaceQueue, SCHEDULER_FILE, RunJournal, runJournals } from '../../public/winkit.mjs';

const point = process.argv[2];
const stop = label => { if (point === label) process.kill(process.pid,'SIGKILL'); };
const request = {prompt:'test',mode:'runner',repeatSafe:true,idempotencyKey:'test-delivery'};
const job = enqueueManualRun('default',request);
const w = {id:'default',name:'winkit-vm-default',run:null};
if (point === 'recover') {
  const again = enqueueManualRun('default',request);
  const store = JSON.parse(fs.readFileSync(SCHEDULER_FILE));
  console.log(JSON.stringify({job, again, count:store.queue.length, usage:Object.values(store.usage.default || {})}));
  process.exit(0);
}
stop('queued');
if (point === 'paused') { pauseQueuedRun(w.id,job.id); stop(point); }
if (point === 'cancelled') { cancelQueuedRun(w,job.id); stop(point); }
await pumpWorkspaceQueue(w, {
  config:{enabled:true,maxConcurrentJobs:1},
  start: async (_,req,res,body,opts) => {
    stop('claimed');
    opts.onReserved('run-fixture');
    stop('reserved');
    const journal = new RunJournal('run-fixture');
    runJournals.set(journal.runId,journal);
    journal.append({type:'result',usage:{input_tokens:4,output_tokens:5},total_cost_usd:0.25});
    stop('running');
    journal.finish(point === 'failed' ? 'error' : 'completed');
    stop('journal-finished');
  },
});
stop('done');
stop('failed');
throw new Error('missed crash point');
