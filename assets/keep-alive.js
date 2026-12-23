/* Keep-alive: browser runs live in this tab; closing it or sleep stops
   the run (checkpoint resume recovers, it is not continuity). >1h runs
   request a Wake Lock + visible badge; missing/denied is said plainly.
   Daemon runs keep going tab-closed and take no lock. */
const keepAlive={lock:null,wanted:false,state:"off"};
function keepAliveNeeded(preset){return !!preset&&(preset.ms==null||preset.ms>60*60e3);}
function keepAliveWarningText(preset){
  if(!keepAliveNeeded(preset))return "";
  return "Keeping a run alive: a "+preset.label+" browser run needs this tab open and machine awake — closing/sleep stops it. Wake Lock will be requested; plug in too. Interrupted? Resume from checkpoint (in-flight step UNCERTAIN/redone, completed steps kept). Paired daemon runs keep going tab-closed.";
}
function renderKeepAliveWarning(){
  const text=keepAliveWarningText(currentPreset());
  for(const id of["keepalive-warning","studio-keepalive-warning"]){const el=document.getElementById(id);if(el){el.textContent=text;el.hidden=!text;}}
}
function renderKeepAliveBadge(){
  const labels={on:"Keeping this machine awake — Wake Lock on. Keep this tab open.",
    unsupported:"Wake Lock unavailable here — keep tab open, plug in, disable sleep.",
    denied:"Wake Lock denied — keep tab open, plug in, disable sleep.",
    released:"Wake Lock released — machine may sleep. Keep tab open, plugged in."};
  for(const id of["keepalive-badge","studio-keepalive-badge"]){const el=document.getElementById(id);if(!el)continue;
    el.textContent=labels[keepAlive.state]||"";el.hidden=!labels[keepAlive.state];el.classList.toggle("on",keepAlive.state==="on");}
}
async function acquireWakeLock(){
  keepAlive.wanted=true;
  if(!navigator.wakeLock||typeof navigator.wakeLock.request!=="function"){keepAlive.state="unsupported";renderKeepAliveBadge();return false;}
  try{keepAlive.lock=await navigator.wakeLock.request("screen");keepAlive.state="on";
    keepAlive.lock.addEventListener("release",()=>{keepAlive.lock=null;if(keepAlive.wanted){keepAlive.state="released";renderKeepAliveBadge();}});
  }catch{keepAlive.lock=null;keepAlive.state="denied";}
  renderKeepAliveBadge();return keepAlive.state==="on";
}
async function releaseWakeLock(){
  keepAlive.wanted=false;const lock=keepAlive.lock;keepAlive.lock=null;keepAlive.state="off";renderKeepAliveBadge();
  if(lock){try{await lock.release();}catch{}}
}
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="visible"&&keepAlive.wanted&&!keepAlive.lock)void acquireWakeLock();
});
