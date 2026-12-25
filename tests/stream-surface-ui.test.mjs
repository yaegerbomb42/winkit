import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const page = fs.readFileSync(new URL("../stream/index.html", import.meta.url), "utf8");
const low = page.toLowerCase();

test("stream surface: grouped containers, elapsed, collapsed details", () => {
  for (const s of ["data-verb", "elapsed", "<details", "thinking", "browsing", "tooling", "connecting", "checkpointing"])
    assert.ok(low.includes(s), s);
});
test("stream surface: one-row input mode/model/attach/send/stop + slash autocomplete", () => {
  for (const s of ['id="mode"', 'id="model"', 'id="attach"', 'id="send"', 'id="stop"', 'id="palette"', "autocomplete", "/compact", "/summarize", "/goal", "/autonomous", "/revert2checkpoint", "/start", "/stop"])
    assert.ok(low.includes(s.toLowerCase()), s);
});
test("stream surface: trial card honest, keys transition, no pooling claims", () => {
  assert.match(page, /first 10 on us/i);
  assert.match(page, /then your keys/i);
  assert.match(page, /\/winkit\/stream\/trial/, "counter reads server trial status");
  assert.match(page, /id="trialCount"/);
  assert.match(page, /count unknown/i, "honest unknown when signed out/unreachable");
  assert.match(page, /server counter/i);
  assert.doesNotMatch(page, /trial counter[^<]*unwired|unwired[^<]*trial counter/i, "counter no longer labelled unwired");
  assert.ok(!/fleet|pooling|rotat/i.test(page.replace(/no pooling/gi, "")), "no fleet/pooling claims");
  assert.match(page, /consent/i);
  assert.match(page, /secure import/i);
});
test("stream surface: VM/contexts on demand, workspace+settings+admin findable", () => {
  for (const s of ["vm", "contexts", "workspace", "provider", "admin"])
    assert.ok(low.includes(s), s);
  assert.match(page, /href="\/"/);
});
test("stream surface: user text escaped (no raw innerHTML interpolation)", () => {
  assert.ok(!/innerHTML\s*=\s*i>0/.test(page), "old unescaped verb interpolation gone");
  assert.match(page, /textContent/);
  assert.ok(!/\.innerHTML\s*=.*\$\{/.test(page), "no template innerHTML");
});
test("stream surface: honest unwired labels, no fake run", () => {
  assert.match(page, /unwired/i);
  assert.ok(!/queued for agent/i.test(page));
});
test("stream surface: live telemetry SSE by runId, dedupe, honest end/reconnect, stop carries runId", () => {
  assert.match(page, /EventSource/, "consumes daemon telemetry SSE");
  assert.match(page, /\/winkit\/stream\/telemetry\?runId=/, "existing #978 contract");
  assert.match(page, /URLSearchParams\(location\.search\)/, "deep-link ?runId=");
  assert.match(page, /lastSeq/, "seq dedupe on reconnect replay");
  assert.match(page, /addEventListener\("end"/, "honest end state");
  assert.match(page, /reconnecting/i, "honest reconnect note");
  assert.match(page, /runId/, "stop/command carries runId");
});
test("stream surface: elapsed freezes on finished containers", () => {
  assert.match(page, /clearInterval/, "finished container timer cleared");
  assert.doesNotMatch(page, /setInterval\(\(\)=>\{el\.textContent="elapsed "\+fmt\(Date\.now\(\)-current\._t0\)\}/, "timers must not all read newest container");
});
test("stream surface: slash palette keyboard, no-match honesty, contexts button", () => {
  assert.match(page, /ArrowDown/, "palette navigable down");
  assert.match(page, /ArrowUp/, "palette navigable up");
  assert.match(page, /Escape/, "Esc dismisses palette");
  assert.match(page, /No commands match/, "honest no-match panel, not silent nothing");
  assert.match(page, /aria-activedescendant/, "highlight exposed to AT");
  assert.match(page, /role="listbox"/, "palette is a listbox");
  assert.match(page, /id="contextsBtn"/, "contexts button in slim strip");
  assert.match(page, /contextsLens/, "contexts button reads structured context plugs, not raw slash JSON");
});
test("stream surface: paste-keys validated + ranked, top key models in select", () => {
  assert.doesNotMatch(page, /[Kk]ey ranking: unwired/, "ranking no longer labelled unwired");
  assert.match(page, /split\(.*\\n/, "multiple pasted keys, one per line");
  assert.match(page, /rank/i, "validated keys are ranked");
  assert.match(page, /models reachable/i, "ranking basis stated honestly");
  assert.match(page, /performance\.now/, "validate latency measured, not invented");
  assert.match(page, /quota unknown/i, "model list does not prove remaining quota");
  assert.match(page, /new Option|replaceChildren/, "model select populated from top key");
  assert.ok(!/localStorage|sessionStorage/.test(page), "key values never persisted client-side");
});
test("stream surface: run start wired to existing detached-runs contract", () => {
  assert.match(page, /\/winkit\/runs/, "send posts to existing POST /winkit/runs (detached)");
  assert.match(page, /prompt:/, "task sent as prompt");
  assert.doesNotMatch(page, /run start (is )?unwired/i, "run start no longer labelled unwired");
  assert.match(page, /activeRunId/, "started run becomes the active run for Stop/telemetry");
  assert.match(page, /replaceState/, "URL carries ?runId= so reload rejoins the run");
  assert.match(page, /starting/, "double-send guard while start is in flight");
});
test("stream surface: mode select wired to daemon run-config, receipt echoes config", () => {
  assert.doesNotMatch(page, /mode select \(not sent/i, "mode no longer labelled not-sent");
  assert.match(page, /MODES/, "mode map present");
  for (const s of ["supervised", "approve-each", "agent-managed", "autonomous", "overnight"])
    assert.ok(page.includes(s), s + " is a daemon run-config enum value");
  assert.match(page, /body\.config=/, "mode config sent on run start");
  assert.match(page, /j\.config/, "receipt echoes daemon-returned config, not assumed");
  assert.match(page, /mode.*sent as run-config on next Send/, "mode change acknowledged honestly");
});
test("stream surface: attach wired to daemon run attachments contract", () => {
  assert.doesNotMatch(page, /attach upload/i, "attach no longer labelled unwired");
  assert.doesNotMatch(page, /upload unwired/i, "old unwired attach note gone");
  assert.match(page, /body\.attachments=/, "files sent as body.attachments on run start");
  assert.match(page, /arrayBuffer|readAsDataURL/, "file bytes read client-side for base64 payload");
  assert.match(page, /multiple/, "multi-file attach");
  assert.match(page, /id="chips"/, "attachment chips with remove");
  assert.match(page, /10 MB|15 MB/, "honest size caps stated");
});
test("stream surface: VM button wired to daemon desktop status, points to computer lens for screen", () => {
  assert.match(page, /\/winkit\/desktop\/status/, "VM button reads existing GET /winkit/desktop/status");
  for (const s of ["vmAttached", "vmAttachEnabled", "computerUse", "liveView"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.doesNotMatch(page, /desktop unwired here — open workspace VM \(honest starting state there\)/, "old static VM label gone");
  assert.match(page, /computer button.*screen|screen.*computer button/i, "VM button points to computer lens, which embeds the screen here");
  assert.doesNotMatch(page, /desktop screen itself stays in workspace, unwired here/, "old unwired-here VM copy gone");
});
test("stream surface: browse/computer/long lenses wired to read-only daemon contracts", () => {
  assert.doesNotMatch(page, /on-demand, unwired here/, "no lens button left as a static unwired label");
  assert.match(page, /\/winkit\/browser\/status/, "browse reads existing GET /winkit/browser/status");
  for (const s of ["available", "profilePersisted", "lastUrl"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.match(page, /\/winkit\/computer\/state/, "computer reads existing GET /winkit/computer/state");
  for (const s of ["access", "feasibility", "session"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.match(page, /admin-only|denied/, "tenant-denied computer state said honestly");
  assert.match(page, /\/winkit\/dashboard\/state/, "long trajectory reads existing GET /winkit/dashboard/state");
  for (const s of ["trajectory", "totalSteps", "needsYou", "verdict"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.match(page, /truncated|omitted/, "truncated trajectory said out loud, never whole-run pretence");
  assert.match(page, /status unknown/, "lens fetch failure is honest unknown + Retry, not fake state");
});
test("stream surface: run-end receipt auto-fetched, verdict/marks/routing/needsYou verbatim", () => {
  assert.match(page, /showReceipt/, "receipt fetched when telemetry ends, not left in workspace");
  assert.doesNotMatch(page, /receipt and replay stay in workspace/, "old end line gone");
  assert.match(page, /receipt unknown/, "fetch failure/no receipt is honest unknown");
  for (const s of ["marks", "artifacts", "routing", "needsYou"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.match(page, /no routing reason|routing.*note/, "null routing reason renders daemon note, never invented why");
  assert.doesNotMatch(page, /\.action\.body|action\.path/, "approval action bodies never rendered");
});
test("stream surface: scroll stick + jump pill, reading history never yanked", () => {
  assert.doesNotMatch(page, /if\(scroll\)\$\("stream"\)\.scrollTop=1e9/, "unconditional yank-to-bottom gone");
  assert.match(page, /id="jump"/, "jump pill present");
  assert.match(page, /nearBottom|scrollHeight-.*scrollTop/, "stick decided from real scroll position");
  assert.match(page, /unseen/, "unseen lines counted while scrolled up");
  assert.match(page, /new.*jump to latest|jump to latest/i, "pill says count + action honestly");
  assert.match(page, /addEventListener\("scroll"/, "manual scroll back to bottom clears pill");
});
test("stream surface: error Retry is a real one-shot button wired to the failed action", () => {
  assert.match(page, /className="retry"/, "error lines render a Retry button, not just copy");
  assert.match(page, /retryBtn\.disabled=true/, "Retry is one-shot: disabled on tap, no double-fire");
  assert.match(page, /Retry sent/, "tapped Retry says so instead of looking live");
  assert.match(page, /\(\)=>lens\(name,path,render\)/, "lens failure Retry re-runs that lens read");
  assert.match(page, /vmStatus/, "VM failure Retry re-runs the desktop-status read");
  assert.match(page, /receiptFor=null;showReceipt\(id\)/, "receipt failure Retry refetches the receipt");
  assert.match(page, /\(\)=>command\(v\)/, "command failure Retry re-sends that command");
  assert.doesNotMatch(page, /unreadable telemetry frame — next: Retry/, "no fake Retry where nothing can be retried");
  assert.match(page, /lens\(name,path,render\)\{jumpLatest/, "user-clicked lens scrolls to its result/Retry");
  assert.match(page, /frame skipped/, "unreadable frame honestly skipped, stream continues");
});
test("stream surface: recent runs rejoin over existing GET /winkit/runs", () => {
  assert.match(page, /id="runsBtn"/, "runs button in slim strip — rejoin without remembering a runId URL");
  assert.match(page, /fetch\("\/winkit\/runs"\)/, "reads existing daemon runs list, no new route");
  assert.match(page, /startedAt/, "run start time rendered from daemon reply, not assumed");
  assert.match(page, /no runs yet/i, "empty list said honestly, nothing invented");
  assert.match(page, /runs: status unknown/, "fetch failure is honest unknown + Retry");
  assert.match(page, /connectTelemetry\(r\.runId\)/, "clicking a run follows its telemetry in-page");
  assert.match(page, /following/, "the run already being followed is marked, not duplicated");
  assert.match(page, /\.slice\(0,8\)/, "recent list capped, daemon order kept");
});
test("stream surface: Stop state honest — disabled without live run, cancelled confirm sends nothing", () => {
  assert.match(page, /id="stop"[^>]*disabled/, "Stop starts disabled: no run followed yet, nothing to stop");
  assert.match(page, /updateStop/, "Stop state recomputed when run starts/ends");
  assert.match(page, /no live run to stop/i, "disabled Stop says why, never a dead-looking live button");
  assert.match(page, /Stopping/, "Stop shows in-flight state, no double-stop");
  assert.match(page, /cancelled.*nothing sent|nothing sent.*cancelled/i, "cancelled confirm is said out loud");
  assert.doesNotMatch(page, /confirm:\/\^\\\/\(stop\|revert\)\/\.test\(v\)\?confirm/, "cancelled confirm must not still POST confirm:false to daemon");
});
test("stream surface: Send state + model-pick honesty — no silent no-op, no silent label pick", () => {
  assert.match(page, /id="send"[^>]*disabled/, "Send starts disabled: empty input, nothing to send");
  assert.match(page, /updateSend/, "Send state recomputed on input/attach/start");
  assert.match(page, /type a task or attach a file/i, "disabled Send says why");
  assert.match(page, /Starting/, "Send shows in-flight state while run starts");
  assert.match(page, /label only/i, "preset model labels named label-only, not silently ignored");
  assert.match(page, /model.*onchange|onchange.*model|\$\("model"\)\.onchange/, "model change acknowledged like mode change");
  assert.match(page, /workspace active profile/, "label pick says what actually runs");
});
test("stream surface: gate Validate consent-gated — keys never sent without consent tick", () => {
  assert.match(page, /id="validate"[^>]*disabled/, "Validate starts disabled: no key pasted, no consent yet");
  assert.match(page, /updateGate/, "Validate state recomputed on key input / consent / validate");
  assert.match(page, /tick consent/i, "disabled Validate says consent is required before keys are sent");
  assert.match(page, /Validating/, "Validate shows in-flight state, no double-validate");
  assert.match(page, /without consent.*nothing sent|nothing sent.*without consent/i, "guard says out loud that no key left the page");
  assert.match(page, /paste it again to retry/i, "cleared values are named — Retry needs a re-paste, not a dead button");
});
test("stream surface: attach state honest — count/cap on button, duplicate guard", () => {
  assert.match(page, /updateAttach/, "attach state recomputed on attach/remove");
  assert.match(page, /attach.*\/5|attached\.length\+"\/5"/, "button carries real N/5 count, not a bare label at cap");
  assert.match(page, /5 files attached.*remove one|remove one.*attach more/i, "disabled-at-cap attach says why and the next step");
  assert.match(page, /already attached/i, "exact duplicate file is refused out loud, not silently doubled toward cap");
  assert.match(page, /lastModified/, "duplicate check uses name+size+lastModified, same-name different files still attach");
});
test("stream surface: lens buttons honest in flight — no duplicate daemon reads", () => {
  assert.match(page, /lensBusy/, "in-flight lens reads tracked per lens");
  assert.match(page, /asking daemon.*second click sends nothing again/i, "disabled lens button says why and that re-click sends nothing");
  for (const id of ["contextsBtn", "vmBtn", "browseBtn", "computerBtn", "longBtn", "runsBtn"])
    assert.match(page, new RegExp(id), id + " covered by lens guard");
  assert.match(page, /finally\{[^}]*lensBusy\.delete/, "lens button restored on success and failure alike");
});
test("stream surface: copy transcript verbatim + long-token overflow wrap", () => {
  assert.match(page, /id="copyBtn"/, "copy button in slim strip");
  assert.match(page, /navigator\.clipboard\.writeText/, "real clipboard write");
  assert.match(page, /copy transcript/i, "labelled copy transcript");
  assert.match(page, /Copied \\u00b7 |Copied · /, "honest copied feedback with count");
  assert.match(page, /copy failed/i, "honest failure feedback");
  assert.match(page, /nothing to copy/i, "disabled reason when stream empty");
  assert.match(page, /overflow-wrap:anywhere/, "long ids/urls wrap instead of mobile overflow");
});
test("stream surface: slash command in flight — identical resend sends nothing again", () => {
  assert.match(page, /commandInFlight/, "in-flight slash command tracked by exact text");
  assert.match(page, /already in flight.*nothing sent again|nothing sent again.*already in flight/i,
    "duplicate command refused out loud, not silently POSTed twice");
  assert.match(page, /Sending/, "Send shows in-flight state for the exact command being sent");
  assert.match(page, /your text is kept/i, "refused duplicate keeps the typed command for resend after reply");
  assert.match(page, /finally\{[^}]*commandInFlight\.delete/, "guard restored on success and failure alike");
});
test("stream surface: no silent drops — in-flight attachments and extra keys named", () => {
  assert.doesNotMatch(page, /if\(r\.ok&&j\.runId\)\{attached=\[\]/,
    "receipt must not wipe files attached while the start was in flight");
  assert.match(page, /attached=attached\.filter\(a=>!files\.includes\(a\)\)/,
    "only the files actually sent are cleared on receipt");
  assert.match(page, /attached while starting|kept for your next Send/i,
    "files attached mid-flight are named as kept, not silently dropped");
  assert.match(page, /not validated.*5|5.*not validated/i,
    "keys past the 5 cap are named as not validated, not silently sliced");
  assert.match(page, /duplicate key/i,
    "deduped pasted keys are named, not silently dropped");
});
test("stream surface: long tool output suppressed with honest expand, copy stays verbatim", () => {
  assert.match(page, /LONG_LINE|600/, "long-line threshold named, short lines untouched");
  assert.match(page, /suppressed/i, "suppressed char count said out loud, never silent truncation");
  assert.match(page, /show all|expand/i, "expand control restores the full verbatim line");
  assert.match(page, /_full/, "full text retained client-side for expand + copy");
  assert.match(page, /l\._full\|\|l\.textContent/, "copy transcript copies full verbatim, not the suppressed preview");
  assert.match(page, /white-space:pre-wrap/, "multi-line tool output keeps its line breaks");
});
test("stream surface: elapsed ticks only while work is live, freezes at end", () => {
  assert.match(page, /function liveWork/, "timer gated on live run / starting, not mere container birth");
  assert.match(page, /function freezeTimer/, "superseded/settled containers freeze their elapsed");
  assert.match(page, /settleTimers/, "end/start-settle freezes the last container instead of ticking forever");
  assert.match(page, /followed for/, "run-end line names client-followed duration");
  assert.match(page, /replay may predate/, "followed duration never claimed as total run time");
  assert.match(page, /aria-hidden/, "1s elapsed ticks are not announced by the aria-live stream");
  assert.doesNotMatch(page, /const box=current/, "no unconditional timer at container birth (gate/idle/done ticked forever)");
});

test("stream surface: computer lens embeds live VM screen only from exact ticketed daemon path", () => {
  const m = page.match(/SCREEN_RE=\/(.+)\/;/);
  assert.ok(m, "screen path gate named SCREEN_RE, same contract as workspace screenPath");
  const re = new RegExp(m[1]);
  assert.ok(re.test("/computer/sessions/fake-session/screen/view?ticket=FAKE-TICKET"), "exact daemon form accepted (fake fixture ticket)");
  assert.ok(!re.test("https://evil.example/computer/sessions/x/screen/view?ticket=FAKE"), "absolute URL refused");
  assert.ok(!re.test("//evil.example/computer/sessions/x/screen/view?ticket=FAKE"), "protocol-relative refused");
  assert.ok(!re.test("/computer/sessions/x/screen/view"), "ticketless path refused");
  assert.ok(!re.test("/computer/sessions/x/screen/view?ticket=FAKE&extra=1"), "extra params refused");
  assert.ok(!re.test("/computer/sessions/x/screen/view?ticket=FAKE#frag"), "fragment refused");
  assert.ok(!re.test("/computer/sessions/x/y/screen/view?ticket=FAKE"), "extra path segment refused");
  assert.match(page, /"\/winkit"\+p/, "iframe src is hosted daemonBase /winkit + validated path, like workspace");
  assert.match(page, /<iframe id="vmFrame" title="VM screen"/, "live screen iframe titled VM screen");
  assert.match(page, /#vmFrame\{[^}]*width:100%[^}]*aspect-ratio:4\/3/, "screen fills width at 4/3, no mobile overflow");
  assert.match(page, /live VM screen/i, "screen labelled live, session state named");
  assert.match(page, /shares control with you/i, "opening shares control — never claimed view-only");
  assert.doesNotMatch(page, /screen itself stays in workspace/, "old workspace-only screen copy gone");
});
test("stream surface: VM screen honest states — starting/paused/denied/invalid show no fake frame", () => {
  assert.match(page, /Desktop starting/, "running without a frame says desktop starting");
  assert.match(page, /no desktop frame yet/i, "no-frame state named, nothing faked");
  assert.match(page, /paused.*resume in workspace|resume in workspace.*paused/i, "paused names resume-in-workspace, no screen");
  assert.match(page, /hideVmScreen\(\)/, "denied/no-session removes any prior frame");
  assert.match(page, /renderVmScreen\([^,]+,null\)/, "honest states render label with no iframe src");
  assert.match(page, /removeAttribute\("src"\)/, "frame src removed when screen goes away, ticket not left loaded");
});
test("stream surface: VM screen ticket hygiene + stable ticket does not reload frame", () => {
  assert.doesNotMatch(page, /add\([^)]*novncPath/, "ticketed path never written to transcript lines");
  assert.doesNotMatch(page, /textContent=[^;]*novncPath/, "ticketed path never written to panel/label text");
  assert.doesNotMatch(page, /console\.[a-z]+\([^)]*novncPath/, "ticketed path never logged");
  assert.match(page, /vmScreenSrc!==src/, "same stable ticket keeps the loaded frame, no teardown/reload on re-click");
  assert.match(page, /ticket.*only in the frame|never in transcript/i, "technical details state ticket hygiene");
  assert.doesNotMatch(page, /Unwired here: VM desktop screen/, "technical details no longer call VM screen unwired");
  assert.match(page, /Unwired here: live browser page/, "live browser page still honestly workspace-owned");
});

test("stream surface: contexts pretty-print from structured contextPlugs, no raw truncated JSON", () => {
  assert.match(page, /contextPlugs/, "reads CEO1 structured contextPlugs field");
  assert.match(page, /\/winkit\/dashboard\/state/, "contexts read rides existing dashboard/state contract");
  assert.match(page, /residentTokens/, "per-plug resident tokens shown");
  assert.match(page, /budgetTokens/, "per-plug budget tokens shown");
  assert.match(page, /capUsedPct/, "turn cap meter percent shown");
  assert.match(page, /savedVsNaivePct/, "compaction savings shown when measured");
  assert.match(page, /none plugged/i, "honest empty state, nothing invented");
  assert.match(page, /source.*journal|journal.*record/i, "journal-sourced plugs labelled after daemon restart");
  assert.doesNotMatch(page, /contexts handler reply as-is/, "old raw-reply copy gone");
  assert.doesNotMatch(page, /add\([^)]*JSON\.stringify\(v\)/, "no raw JSON dump into the stream");
});
test("stream surface: contexts honesty — unavailable/disabled/unknown named, bodies never shown", () => {
  assert.match(page, /contexts unavailable|unavailable.*contexts/i, "manager-off state named with reason");
  assert.match(page, /disabled/, "disabled plugs named disabled, not hidden");
  assert.match(page, /tokens unknown|unknown.*tokens/i, "journal plugs say tokens unknown instead of inventing numbers");
  assert.match(page, /bodies never|never.*bodies/i, "technical details: plug bodies never shown here");
});
test("stream surface: browse panel pretty-print — title and url, session, control", () => {
  assert.match(page, /browseLens/, "browse button renders structured panel, not one truncated line");
  assert.match(page, /session\.startedAt|startedAt/, "live session start time shown when daemon records it");
  assert.match(page, /sign-ins persist/, "saved profile meaning named, not bare persisted flag");
  assert.match(page, /human has control|operator paused/, "takeover state named as human control, agent paused");
  assert.match(page, /last page/, "no-session state names last page title and url");
  assert.match(page, /status only, never a fabricated view|never a fabricated/, "technical details: browse is status only, no fake page view");
});
test("stream surface: long trajectory pretty-print — phase rows, needs-you named, receipt marks", () => {
  assert.match(page, /longLens/, "long button renders structured panel, not one cramped line");
  assert.match(page, /of shown steps|% of shown/, "per-phase share of shown steps named");
  assert.match(page, /showing last .* of .* steps|earlier steps omitted/, "truncated trajectory says shown-of-total, never whole run");
  assert.match(page, /needs you:/, "needs-you items named in long panel, not just a count");
  assert.match(page, /no steps recorded/, "run with no steps says so honestly");
  assert.match(page, /long-trajectory button pretty-prints|long trajectory button pretty-prints/i, "technical details describe the panel");
});
test("stream surface: computer panel pretty-print — rows from ComputerStateView, ticket never in text", () => {
  assert.match(page, /computerLens/, "computer button renders structured panel, not one cramped line");
  assert.match(page, /fmtBytes/, "byte sizes human-readable, exact bytes kept alongside");
  for (const s of ["adminOnly", "persistent", "isolation", "byState", "egress", "allowlist", "limitBytes", "evidence", "durable", "journalSeq", "checkpoint", "headline"])
    assert.ok(page.includes(s), s + " rendered from daemon reply, not assumed");
  assert.match(page, /egress policy/, "egress row names policy");
  assert.match(page, /allowlist[^"]*count only|count only[^"]*allowlist/i, "allowlist shown as count only, host names never listed");
  assert.match(page, /quota limit/, "quota limit row named");
  assert.match(page, /journal seq/, "durable journal position named");
  assert.match(page, /not reported/, "missing daemon fields say not reported, never invented");
  assert.match(page, /denied for this account/, "existing denied line preserved exactly");
  assert.match(page, /computer button pretty-prints/i, "technical details describe the panel rows");
  assert.doesNotMatch(page, /add\([^)]*(novncPath|ticket)/, "ticketed path never written to transcript lines");
  assert.doesNotMatch(page, /textContent=[^;]*(novncPath|ticket)/, "ticketed path never written to panel/label text");
});
test("stream surface: receipt pretty-print — mark rows with notes visible, artifact rows named", () => {
  assert.match(page, /marks summary|mark.*pass|pass.*unknown/i, "header summarises mark states, not one cramped inline list");
  assert.match(page, / {2}mark |"  mark/, "one indented row per mark");
  assert.match(page, /m\.note/, "mark note rendered on its row, visible not buried in details");
  assert.doesNotMatch(page, /marks with notes collapsed/, "old collapsed-notes copy gone");
  for (const s of ["a.kind", "a.path", "a.tool", "a.edits"])
    assert.ok(page.includes(s), s + " artifact field rendered from daemon reply shape {kind,path,tool,firstSeq,lastSeq,edits}");
  assert.match(page, /\+.*more artifact|more artifacts/i, "artifact list capped with honest +N more");
  assert.match(page, /no artifacts recorded/i, "empty artifact list said honestly");
  assert.match(page, /no marks recorded/, "empty marks said honestly");
  assert.match(page, /receipt pretty-prints|receipt.*mark rows/i, "technical details describe receipt rows");
});

test("stream surface: shadow checkpoints — /checkpoint wired copy, revert unwired, telemetry detail", () => {
  assert.match(page, /\/checkpoint saves a shadow checkpoint/i, "technical details: /checkpoint wired to shadow checkpoint");
  assert.match(page, /no changes since the last checkpoint/i, "no-changes reply named");
  assert.match(page, /gitignored files not included/i, "gitignored honesty named");
  assert.match(page, /checkpointing telemetry lines name files changed/i, "checkpoint telemetry detail described");
  assert.match(page, /\+insertions\/-deletions/, "ins/del named in copy");
  assert.match(page, /\/revert2checkpoint stays unwired here/i, "revert honestly unwired on /stream/");
  assert.match(page, /restore happens in the workspace/i, "workspace owns restore");
  assert.match(page, /older daemons reply queued/i, "daemon-version honesty before deploy");
});

test("stream surface: loop-breaker telemetry detail described honestly", () => {
  assert.match(page, /loop breaker tripped/i, "technical details: tripped line named");
  assert.match(page, /identical call blocked/i, "technical details: blocked line named");
  assert.match(page, /short fingerprint/i, "only short fingerprint shown");
  assert.match(page, /approve one retry in workspace|change the input/i, "next step named, approval lives in workspace");
  assert.match(page, /details not reported/i, "missing loop-breaker fields degrade honestly");
});

test("stream surface: mini-skydive watch/dive-in/hand-back, honest latency", () => {
  assert.match(page, /id="vmWatch"/, "watch overlay covers screen until dive-in");
  assert.match(page, /id="vmDive"/, "dive-in / hand-back control present");
  assert.match(page, /Dive in — take control/, "dive-in named");
  assert.match(page, /Hand back/, "hand-back named");
  assert.match(page, /click not sent|clicks aren't sent|not sent to the screen/i, "watching clicks named not sent");
  assert.match(page, /ripple/i, "click ripple rendered at pointer position");
  assert.match(page, /daemon check ~/, "latency chip is measured daemon-check round-trip");
  assert.match(page, /input latency not measured/i, "input latency honesty, never invented");
  assert.match(page, /local (input )?gate only/i, "dive-in is a local gate, not daemon takeover");
  assert.match(page, /takeover lock.*workspace|workspace.*takeover/i, "daemon takeover lock lives in workspace, named");
  assert.match(page, /performance\.now\(\)/, "round-trip measured with performance.now");
});

test("stream surface: mobile gauntlet — scroll rows, thumb bar, no iOS zoom, 44px targets", () => {
  assert.match(page, /viewport-fit=cover/, "viewport opts into safe-area insets");
  assert.match(page, /env\(safe-area-inset-bottom\)/, "bar clears the home indicator");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.ok(mobile.length > 200, "mobile media block carries the gauntlet rules");
  assert.match(mobile, /font-size:16px/, "inputs 16px on mobile so iOS does not zoom on focus");
  assert.match(mobile, /min-height:44px/, "tap targets at least 44px on mobile");
  assert.match(mobile, /#palette\{[^}]*overflow-x:auto/, "slash palette is one sideways-scroll row, not five wrapped rows eating the stream");
  assert.match(mobile, /#palette\{[^}]*flex-wrap:nowrap/, "palette never wraps on mobile");
  assert.match(mobile, /#contexts\{[^}]*overflow-x:auto/, "lens row scrolls sideways in one row on mobile");
  assert.match(mobile, /#input\{[^}]*flex:1 1 100%/, "task input takes its own full-width row on mobile");
  assert.match(mobile, /#stop,#send\{[^}]*flex:1/, "Stop and Send are half-width thumb targets, never orphaned");
  assert.match(mobile, /text-overflow:ellipsis/, "long attachment names ellipsize in chips instead of growing the bar");
  assert.match(page, /\.title=f\.name|title.*f\.name/, "full attachment name kept on chip title while ellipsized");
  assert.match(page, /scroll sideways in one row/i, "technical details describe mobile scroll rows");
  assert.match(page, /does not zoom|no iOS zoom/i, "technical details name the 16px no-zoom rule");
  assert.match(page, /44px/, "technical details name the tap-target floor");
  assert.match(page, /\.bar-in select\{max-width:280px\}/, "long model names cannot widen the select and break the one-row bar");
});

test("stream surface: left rail scrubber + loopback — verb index, real counts, jump both ways", () => {
  assert.match(page, /id="rail"/, "left rail present");
  assert.match(page, /aria-label="stream index[^"]*"/, "rail labelled as stream index");
  assert.match(page, /function renderRail\(\)/, "rail re-rendered from real containers");
  assert.match(page, /querySelectorAll\("\.container"\)/, "rail built from actual stream containers, not invented");
  assert.match(page, /scrollIntoView/, "rail entry scrubs to its container");
  assert.match(page, /aria-current/, "active container marked for AT");
  assert.match(page, /loopback|back to start/i, "loopback to start named");
  assert.match(page, /id="railStart"/, "loopback control present");
  assert.match(page, /scrollTop=0/, "loopback returns to stream start");
  assert.match(page, /left rail[^<]*scrub|scrub[^<]*left rail/i, "technical details describe rail scrubber");
  assert.match(page, /counts are the real line counts|real line counts/i, "technical details: counts honest");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#rail\{[^}]*overflow-x:auto/, "rail becomes sideways-scroll row on mobile, never eats stream width");
});

test("stream surface: receipt scrubber — verdict/marks/artifacts/routing/needs sections, real counts", () => {
  assert.match(page, /id="receiptScrub"/, "receipt scrubber strip present");
  assert.match(page, /aria-label="receipt scrubber[^"]*"/, "scrubber labelled");
  assert.match(page, /function renderReceiptScrub\(/, "scrubber rendered from receipt sections");
  assert.match(page, /data-section/, "receipt lines tagged by section for scrub targets");
  assert.match(page, /scrollIntoView/, "scrub button scrolls to its section line");
  assert.match(page, /receipt scrubber[^<]*verdict|verdict[^<]*receipt scrubber/i, "technical details describe receipt scrubber");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#receiptScrub\{[^}]*overflow-x:auto/, "scrubber is one sideways-scroll row on mobile");
  assert.match(mobile, /#receiptScrub button\{[^}]*min-height:44px/, "scrubber buttons 44px on mobile");
});

test("stream surface: grouped repeated actions — identical consecutive lines collapse with real count", () => {
  assert.match(page, /_repeats/, "repeat count tracked on the grouped line");
  assert.match(page, /className="repeats"/, "visible repeats badge");
  assert.match(page, /identical consecutive lines/i, "technical details describe grouping honestly");
  assert.match(page, /copy transcript[^<]*every occurrence|every occurrence[^<]*copy/i, "copy keeps every occurrence verbatim, grouping is display-only");
  assert.match(page, /!retry&&!detail/, "retry/detail lines never group — each keeps its own button/details");
  assert.match(page, /dataset\.section/, "receipt-tagged lines never absorb repeats");
});

test("stream surface: routing-reason depth — human headline/why/source, attempts+outcome rows", () => {
  assert.match(page, /Using ".*for this task|Using .* for this task/, "human routing headline names the model");
  assert.match(page, /model not recorded/i, "null model named honestly, never invented");
  assert.match(page, /why: /, "why row carries reason or daemon note verbatim");
  for (const s of ["planned route", "fallback route", "recorded model attempt", "recorded route outcome", "run record"])
    assert.ok(page.includes(s), "source humanized: " + s);
  assert.match(page, /route source: /, "humanized source row, raw source only in technical details");
  assert.doesNotMatch(page, /" \(source "\+rt\.source/, "old raw (source brain:plan) headline line gone");
  assert.match(page, /providerKind/, "provider kind row when daemon reported it");
  assert.match(page, /rt\.attempts|attempts\.length/, "attempts rows with real count");
  assert.match(page, /unverified/, "unverified attempt note kept verbatim");
  assert.match(page, /rt\.outcome|outcome\.attribution/, "outcome row with attribution when reported");
  assert.match(page, /routing[^<]*human|human[^<]*routing/i, "technical details describe routing depth");
});

test("stream surface: Esc-stop gesture — same stop path, palette/details first, idle no-op", () => {
  assert.match(page, /async function requestStop\(viaEsc\)/, "one shared stop path for button and Esc");
  assert.match(page, /\$\("stop"\)\.onclick=\(\)=>requestStop\(false\)/, "Stop button uses the shared path");
  assert.match(page, /document\.addEventListener\("keydown"/, "Esc heard outside the task input too");
  assert.match(page, /e\.key!=="Escape"\|\|e\.repeat/, "only plain Escape, held-key repeat ignored");
  const esc = page.slice(page.indexOf('document.addEventListener("keydown"'));
  assert.ok(esc.indexOf("palOpen") < esc.indexOf("requestStop(true)"), "open slash palette closes first, run keeps going");
  assert.match(esc, /details\[open\]/, "open Technical details closes before any stop");
  assert.match(esc, /select,textarea/, "Esc while selecting/typing keys never stops a run");
  assert.match(page, /palOpen&&e\.key==="Escape"\)\{e\.preventDefault\(\);e\.stopPropagation\(\)/, "palette Esc in input does not fall through to stop");
  assert.match(page, /if\(!activeRunId\|\|streamEnded\|\|stopping\)return/, "idle/done/already-stopping guard shared — double Esc sends once");
  assert.match(page, /Stop <span class="escHint">/, "Stop names the Esc gesture while stop is available");
  assert.match(page, /press Esc to stop/, "Stop title names the gesture while live");
  assert.match(page, /Esc[^"]*stop requested/, "stream line confirms stop requested via Esc");
  assert.match(page, /not stopped until the daemon/, "honest: requested, not stopped, until daemon ends it");
  assert.doesNotMatch(esc.slice(0, 600), /\$\("input"\)\.value=""/, "Esc-stop never clears typed task text");
  assert.match(page, /Esc[^<]*slash palette|slash palette[^<]*Esc/i, "technical details describe Esc-stop honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /\.escHint\{display:none\}/, "mobile unchanged: no Esc hint, Stop button stays");
});

test("stream surface: honest follow-up queue — Queue while live, FIFO new run, never steering", () => {
  assert.match(page, /id="queueStrip"/, "queue strip present above the bar");
  assert.match(page, /aria-label="follow-up queue[^"]*"/, "queue strip labelled");
  assert.match(page, /let followUpQueue=\[\]/, "in-memory FIFO queue, nothing persisted or faked server-side");
  assert.match(page, /function renderQueue\(\)/, "strip rendered from the real queue");
  assert.match(page, /function startNextQueued\(\)/, "dequeue path exists");
  assert.match(page, /does not steer|not steering/i, "honest: queued task does not steer the live run");
  assert.match(page, /daemon cannot steer|no daemon steer/i, "honest reason: daemon has no steer handler");
  assert.match(page, /starts as a new run/i, "queued task starts as a new run when current ends");
  assert.match(page, /"Queue"/, "Send becomes Queue while a run is live");
  assert.match(page, /QUEUE_MAX/, "queue cap named, overflow refused with text kept");
  assert.match(page, /attachments are not queued|not queued.*kept attached/i, "attachments honestly not captured into queue");
  assert.match(page, /follow-up queue/i, "technical details describe the queue");
  const end = page.slice(page.indexOf('es.addEventListener("end"'));
  assert.ok(end.indexOf("startNextQueued()") > -1 && end.indexOf("startNextQueued()") < 900,
    "telemetry end dequeues FIFO into a new run");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#queueStrip \.qhead\{flex:1 1 100%\}/, "queue head takes its own row on mobile so queued items and remove stay visible, never scrolled off");
  assert.match(mobile, /#queueStrip button\{[^}]*min-height:44px/, "queue remove/clear buttons 44px on mobile");
});

test("stream surface: find-in-stream — real match count, wrap navigation, Esc precedence", () => {
  assert.match(page, /id="findBtn"/, "visible find button, not keyboard-only");
  assert.match(page, /id="findBar"/, "find bar strip present");
  assert.match(page, /id="findInput"/, "find input present");
  assert.match(page, /id="findCount"/, "real match count element");
  assert.match(page, /id="findPrev"/, "previous-match button");
  assert.match(page, /id="findNext"/, "next-match button");
  assert.match(page, /id="findClose"/, "close button");
  assert.match(page, /\(e\.ctrlKey\|\|e\.metaKey\)&&.*key.*[fF]/, "Ctrl/Cmd+F opens find");
  assert.match(page, /function refreshFind\(/, "matches recomputed from real lines");
  assert.match(page, /_full/, "search covers full line text, not the suppressed preview");
  assert.match(page, /toLowerCase\(\)/, "case-insensitive match");
  assert.match(page, /matching lines|no matches/, "count names matching lines or honest no matches");
  assert.match(page, /findStep\(1\)|findStep\(-1\)/, "next/prev step with wrap");
  const esc = page.slice(page.indexOf('document.addEventListener("keydown"'));
  assert.ok(esc.indexOf("closeFind") > -1 && esc.indexOf("closeFind") < esc.indexOf("requestStop(true)"),
    "Esc closes find before any stop");
  assert.match(page, /find[^<]*full line|full line[^<]*find/i, "technical details describe find honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#findBar button\{[^}]*min-height:44px/, "find buttons 44px on mobile");
});

test("stream surface: verb filter chips — real counts, display-only, find/rail unhide", () => {
  assert.match(page, /id="verbFilter"/, "visible verb filter strip");
  assert.match(page, /id="verbFilterStatus"/, "showing X of Y status");
  assert.match(page, /function renderVerbFilter\(/, "chips recomputed from real lines");
  assert.match(page, /aria-pressed/, "active chip is pressed, not color-only");
  assert.match(page, /data-filter/, "chip per verb present in stream");
  assert.match(page, /showing .* of .* lines/, "status names real shown/total counts");
  assert.match(page, /display only[^<]*copy|copy[^<]*display only/i, "filter is display-only, copy keeps every line");
  assert.match(page, /verbFilter="all"/, "all chip / clear resets filter");
  const find = page.slice(page.indexOf("function showFindCurrent"));
  assert.ok(find.indexOf('verbFilter="all"') > -1 && find.indexOf('verbFilter="all"') < 900,
    "find jump unhides a filtered-out match instead of flashing invisible line");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#verbFilterChips\{[^}]*overflow-x:auto/, "filter chips one scroll row on mobile, status own row");
  assert.match(mobile, /#verbFilter button\{[^}]*min-height:44px/, "filter chips 44px on mobile");
});

test("stream surface: collapsible verb blocks — hidden count honest, jumps expand, copy/find keep lines", () => {
  assert.match(page, /collapseBtn/, "per-block collapse toggle in the verb head");
  assert.match(page, /aria-expanded/, "toggle state exposed, not color/glyph only");
  assert.match(page, /function setCollapsed\(/, "one collapse path for toggle, all/expand-all and jumps");
  assert.match(page, /lines hidden[^<]*copy|copy[^<]*lines hidden/i, "collapsed head names real hidden count, copy keeps every line");
  assert.match(page, /id="collapseAll"/, "collapse all control");
  assert.match(page, /id="expandAll"/, "expand all control");
  assert.match(page, /\.container\.collapsed>\*:not\(\.head\)\{display:none\}/, "collapsed hides block body, head stays");
  const find = page.slice(page.indexOf("function showFindCurrent"));
  assert.ok(find.indexOf("setCollapsed") > -1 && find.indexOf("setCollapsed") < 900,
    "find jump expands a collapsed match instead of flashing an invisible line");
  assert.match(page, /collapse[^<]*display only|display only[^<]*collapse/i, "technical details: collapse is display-only");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /\.collapseBtn\{[^}]*min-height:44px/, "collapse toggle 44px on mobile");
});

test("stream surface: per-block copy — verbatim block incl grouped + suppressed, works collapsed", () => {
  assert.match(page, /copyBlockBtn/, "per-block copy button in the verb head");
  assert.match(page, /function blockTranscript\(/, "block copy built from the real block lines");
  assert.match(page, /copy this .* block|copy .* block —/i, "button title names verb + real line count");
  assert.match(page, /grouped repeats|every occurrence/i, "honest: grouped repeats copied as every occurrence");
  assert.match(page, /full line|suppressed/i, "honest: suppressed long lines copied in full, not the preview");
  assert.match(page, /Copied \\u00b7|Copied ·/, "copied feedback names the real count");
  assert.match(page, /copy failed[^<]*clipboard blocked/i, "clipboard failure named, never faked as copied");
  assert.match(page, /per-block copy|copy[^<]*one verb block/i, "technical details describe per-block copy honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /\.copyBlockBtn\{[^}]*min-height:44px/, "block copy 44px on mobile");
});

test("stream surface: download transcript — verbatim .md export, honest empty/failure", () => {
  assert.match(page, /id="downloadBtn"/, "download button beside copy transcript");
  assert.match(page, /download transcript/i, "button named download transcript");
  assert.match(page, /transcriptLines\(\)/, "export built from the same verbatim transcript lines as copy");
  assert.match(page, /new Blob\(/, "export is a real file blob, not a fake link");
  assert.match(page, /winkit-stream-/, "filename names winkit-stream");
  assert.match(page, /\.md/, "markdown file extension");
  assert.match(page, /Downloaded \\u00b7|Downloaded ·/, "feedback names the real line count");
  assert.match(page, /nothing to download yet/i, "empty stream disabled with reason");
  assert.match(page, /download failed/i, "failure named, never faked as downloaded");
  assert.match(page, /download transcript[^<]*verbatim|verbatim[^<]*download/i, "technical details describe download honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#downloadBtn\{[^}]*min-height:44px/, "download 44px on mobile");
});

test("stream surface: keyboard shortcuts overlay — ? toggle, real handlers only, Esc precedence", () => {
  assert.match(page, /id="keysBtn"/, "visible keys button for touch/mouse");
  assert.match(page, /id="keysPanel"/, "shortcuts panel");
  assert.match(page, /role="dialog"/, "panel is a dialog, not color/glyph only");
  assert.match(page, /aria-haspopup="dialog"/, "button announces the dialog");
  assert.match(page, /function toggleKeys\(/, "one toggle path for button, ? and close");
  assert.match(page, /e\.key==="\?"/, "? toggles the overlay");
  assert.match(page, /closest\("input,textarea,select"\)/, "? never hijacks typing in a field");
  assert.match(page, /Ctrl\/Cmd\+F/, "lists the real find shortcut");
  assert.match(page, /Shift\+Enter/, "lists real find-prev / palette keys");
  assert.match(page, /Esc[^<]*stop|stop[^<]*Esc/i, "lists Esc-stop honestly with precedence");
  const esc = page.slice(page.indexOf('document.addEventListener("keydown"'));
  assert.ok(esc.indexOf("keysPanel") > -1 && esc.indexOf("keysPanel") < esc.indexOf("palOpen"),
    "Esc closes shortcuts before palette/details/stop — never stops a run to close help");
  assert.match(page, /shortcuts[^<]*only|only[^<]*shortcuts/i, "technical details: lists only shortcuts this page really handles");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#keysClose\{[^}]*min-height:44px/, "close 44px on mobile");
  assert.match(mobile, /#keysPanel\{[^}]*left:12px/, "panel fits narrow screens, no overflow");
});

test("stream surface: error jump — real count, cycles errors, unhides/expands, honest empty", () => {
  assert.match(page, /id="errorsBtn"/, "visible errors button beside find/keys");
  assert.match(page, /function errorLines\(/, "error lines collected from real stream lines");
  assert.match(page, /function updateErrors\(/, "count refreshes as lines arrive");
  assert.match(page, /function jumpError\(/, "one jump path for next/previous");
  assert.match(page, /no errors in stream yet/i, "empty state disabled with reason, never a fake count");
  assert.match(page, /error .* of .*|errors? \\\u00b7|errors? ·/i, "label names real position/count incl grouped repeats");
  assert.match(page, /shiftKey[^}]*jumpError\(-1\)|jumpError\(e\.shiftKey\?-1:1\)/, "shift-click goes to previous error");
  const jump = page.slice(page.indexOf("function jumpError("));
  assert.match(jump.slice(0, 900), /verbFilter="all"/, "jump to a filtered-out error clears filter instead of flashing invisible line");
  assert.match(jump.slice(0, 900), /setCollapsed\(box,false\)/, "jump expands a collapsed error block");
  assert.match(jump.slice(0, 900), /scrollIntoView/, "jump scrolls the error into view");
  assert.match(page, /error jump|jump to (the )?next error/i, "technical details describe error jump honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#errorsBtn\{[^}]*min-height:44px/, "errors button 44px on mobile");
});

test("stream surface: checkpoint button — shadow checkpoint via real /checkpoint, honest restore", () => {
  assert.match(page, /id="checkpointBtn"/, "visible checkpoint button in the lens row, not slash-only");
  assert.match(page, /checkpointBtn[^>]*title="[^"]*shadow checkpoint/i, "title says shadow checkpoint of the workspace");
  assert.match(page, /restore[^<"]*workspace|workspace[^<"]*restore/i, "honest: restore stays in workspace, no fake revert here");
  assert.match(page, /checkpoint:"checkpointBtn"/, "checkpoint joins the lens busy guard — second click sends nothing");
  const handler = page.slice(page.indexOf('$("checkpointBtn").onclick'));
  assert.ok(handler.length > 0 && handler.slice(0, 500).includes('command("/checkpoint")'),
    "button runs the exact existing /checkpoint daemon command, no new route");
  assert.match(handler.slice(0, 500), /guardedLens\("checkpoint"/, "in-flight guard disables the button while asking");
  assert.match(page, /checkpoint button[^<]*shadow|shadow checkpoint[^<]*checkpoint button/i,
    "technical details describe the checkpoint button honestly");
  const mobile = page.slice(page.indexOf("@media(max-width:640px)"));
  assert.match(mobile, /#checkpointBtn\{[^}]*min-height:44px/, "checkpoint button 44px on mobile");
});
