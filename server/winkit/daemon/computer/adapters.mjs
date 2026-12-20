// Custom computer control adapters. Winkit owns loop/policy/verify;
// external drivers are optional, license-checked, never copied proprietary.
// OpenAI CUA/Operator: proprietary model, not copied. trycua Cua Driver: MIT
// (Spaces FSL-1.1-MIT excluded, cua-som AGPL excluded). Browser Use: MIT
// library, cloud separate paid. Pin versions, preserve notices if vendored.
export const COMPUTER_ADAPTERS = Object.freeze([
 {id:"winkit-native",license:"MIT (Winkit)",kind:"computer+browser",detect:null,capabilities:["screenshot","ax","dom","ground","act","verify","takeover"]},
 {id:"cua-driver",license:"MIT",source:"https://github.com/trycua/cua",binary:"cua-driver",mcpArgs:["mcp"],capabilities:["screenshot","ax","act","browser"],excluded:["Cua Spaces FSL-1.1-MIT","cua-som AGPL-3.0"]},
 {id:"browser-use",license:"MIT",source:"https://github.com/browser-use/browser-use",binary:"browser-use",capabilities:["dom","cdp","browser"],note:"pin exact version; cloud/stealth/captcha paid separate"},
 {id:"openai-cua",license:"proprietary",source:"https://openai.com/index/computer-using-agent/",capabilities:["paid-api-only"],note:"do not copy; optional BYO paid model only if API available"},
]);
export function detectAdapters({which=()=>null}={}){return COMPUTER_ADAPTERS.map(a=>({...a,available:a.binary?!!which(a.binary):a.id==="winkit-native",path:a.binary?which(a.binary):null}));}
export function claudeMcpConfig(adapters=detectAdapters()){const m={};for(const a of adapters)if(a.available&&a.mcpArgs)m[a.id]={command:a.path||a.binary,args:a.mcpArgs};return{mcpServers:m};}
// Grounding priority: AX/DOM exact > CDP element > screenshot vision.
export function groundingPriority(obs={}){if(obs.ax?.length)return{source:"ax",elements:obs.ax,confidence:.95};if(obs.dom?.length)return{source:"dom",elements:obs.dom,confidence:.9};if(obs.cdp?.length)return{source:"cdp",elements:obs.cdp,confidence:.85};if(obs.screenshot)return{source:"screenshot-vision",elements:obs.vision||[],confidence:.6};return{source:"none",elements:[],confidence:0};}
export function normalizeAction(a={}){const t=String(a.type||"").toLowerCase();if(!["click","type","key","scroll","drag","wait","screenshot"].includes(t))return{ok:false,reason:`unsupported action ${t}`};if(t==="click"&&!(a.point||a.elementId))return{ok:false,reason:"click needs grounded point/elementId"};return{ok:true,action:{type:t,point:a.point||null,elementId:a.elementId||null,text:a.text||null,key:a.key||null,verify:a.verify||{screenshotChanged:true}}};}
// Easiest onboarding: detect first, ask only missing. Keys never to VPS:
// browser localStorage or daemon vault file 0600; Ollama needs no key.
export function powerOnboarding({ollama=null,vmRuntime=null,hasKey=false,paired=false}={}){
 const steps=[];
 steps.push(ollama?.models?.length?{id:"ollama",state:"ready",detail:`Local Ollama ${ollama.models[0]} ready, no key`}:{id:"ollama",state:"one-click",detail:"Install/start Ollama, auto-pull hardware model, 64K context"});
 steps.push(vmRuntime?{id:"vm",state:"ready",detail:`${vmRuntime} detected, start local VM`}:{id:"vm",state:"one-click",detail:"Install Podman/Colima/WSL2 runtime, start isolated workspace"});
 steps.push(hasKey?{id:"key",state:"ready",detail:"Key saved locally only"}:{id:"key",state:"optional",detail:"Paste free/paid key, stored browser/daemon vault 0600, never VPS"});
 steps.push(paired?{id:"pair",state:"ready",detail:"Daemon paired"}:{id:"pair",state:"one-click",detail:"Pair local daemon with winkit.live"});
 return{ready:steps.every(s=>s.state==="ready"||s.state==="optional"),steps,next:steps.find(s=>s.state!=="ready"&&s.state!=="optional")||null};
}
export function takeoverState(s="agent"){return{owner:s,agentInput:s==="agent",userInput:s==="user",resumeRequiresReobserve:s==="user"};}
