#!/usr/bin/env node
// Claude Code Stop hook: block a turn that ended by announcing work it did
// not start (no tool call followed), and feed a "continue" reason back.
// Conservative: max 2 blocks per user prompt, never on questions to the user,
// background-task waits, plan mode, or polite closings.
//
// Install with hooks/stop-continue-settings.example.json (adjust the path).
// State dir: ${CLAUDE_MERC_STATE_DIR:-$XDG_STATE_HOME/claude-merc}/stop-continue
// Disable per run with CLAUDE_CC_STOP_CONTINUE=0.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_BLOCKS = 2;
const ALLOW_PHRASES = /\b(happy to help|be here|keep me posted|let me know|know if|glad to|here to help)\b/i;
const UNFINISHED = /\b(still (need to|working|have to)|not (yet )?(done|complete|finished)|remaining (steps?|work|tasks?)|to be continued|incomplete|partway through)\b/i;

function looksUnfinished(text) {
  const t = text.trim();
  if (t.length < 20) return false;
  if (t.endsWith('?')) return false;
  if ((t.match(/```/g) || []).length % 2 === 1) return true;
  if (/[,:\u2014-]\s*$/.test(t) || /\.\.\.\s*$/.test(t) || /\u2026\s*$/.test(t)) return true;
  const lastPara = t.split(/\n{2,}/).pop() || t;
  if (UNFINISHED.test(lastPara)) return true;
  const sentences = lastPara.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const last = sentences[sentences.length - 1] || '';
  if (ALLOW_PHRASES.test(last)) return false;
  return /\b(let me|i['\u2019]ll|i will|i shall|i'?m (going|about) to|now (i|we)'?ll|next,?\s+(i|we)'?ll|we'?ll|shall we|let's)\b/i.test(last);
}

let data = '';
process.stdin.on('data', (c) => { data += c; });
process.stdin.on('end', () => {
  try {
    if (process.env.CLAUDE_CC_STOP_CONTINUE === '0') return;
    const inp = JSON.parse(data || '{}');
    if (inp.permission_mode === 'plan') return;
    if (Array.isArray(inp.background_tasks) && inp.background_tasks.length) return;
    const text = inp.last_assistant_message || '';
    if (!looksUnfinished(text)) return;

    const stateRoot = process.env.CLAUDE_MERC_STATE_DIR
      || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'claude-merc');
    const dir = path.join(stateRoot, 'stop-continue');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = crypto.createHash('sha256').update(String(inp.session_id || '') + '|' + String(inp.prompt_id || inp.transcript_path || '')).digest('hex').slice(0, 32);
    const file = path.join(dir, key + '.json');
    let count = 0;
    try { count = JSON.parse(fs.readFileSync(file, 'utf8')).count || 0; } catch {}
    if (count >= MAX_BLOCKS) return;
    try { fs.writeFileSync(file, JSON.stringify({ count: count + 1, ts: Date.now() }), { mode: 0o600 }); } catch {}

    const tail = text.trim().split(/\n/).filter(Boolean).slice(-2).join(' ');
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: `Your last reply announced further work but ended the turn without doing it: "${tail.slice(0, 240)}" Continue in this same turn now: take the next concrete step you just announced (make the tool call), and keep working until the requested task is actually complete, then give your final summary. If you are genuinely finished, or genuinely blocked waiting on the user, say exactly that in one sentence and stop.`,
    }));
  } catch { /* any hook error must never break the session */ }
});
