import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { spawn } from "node:child_process";
import vm from "node:vm";
const src = readFileSync(new URL("../assets/memory-vault.js", import.meta.url), "utf8");
const ctx = { console }; ctx.globalThis = ctx; vm.runInNewContext(src, ctx);
const V = ctx.WinkitMemoryVault; assert.ok(V);

// ChatGPT DAG: current_node chain only; abandoned branch + bio memory
const cg = [{ title:"Winkit", current_node:"c", mapping:{
 a:{parent:null,message:{author:{role:"user"},create_time:1700000000,content:{parts:["I prefer TypeScript and short answers. My card is 4111 1111 1111 1111"]}}},
 b:{parent:"a",message:{author:{role:"assistant"},content:{parts:["ok"]}}},
 c:{parent:"b",message:{author:{role:"tool"},recipient:"bio",content:{parts:["User is building Winkit, an agent runtime."]}}},
 x:{parent:"a",message:{author:{role:"user"},content:{parts:["ABANDONED branch secret sk-1234567890abcdef"]}}},
}}];
let r = V.extract({name:"conversations.json", text:JSON.stringify(cg)});
assert.equal(r.source,"chatgpt"); assert.ok(r.stats.conversations===1 && r.stats.messages===3);
assert.ok(r.entries.some(e=>/TypeScript/.test(e.text)&&e.provenance==="stated"));
assert.ok(r.entries.some(e=>/building Winkit/.test(e.text)));
assert.ok(!JSON.stringify(r).includes("ABANDONED") && !JSON.stringify(r).includes("4111") && !JSON.stringify(r).includes("sk-1234"));

// Claude memories.json prose + health opt-in excluded by default
r = V.extract({name:"memories.json", text:JSON.stringify([{content:"James builds Winkit in Chicago.\nPrefers engineering register.\nHas asthma and takes inhaler."}])});
assert.equal(r.source,"claude");
assert.ok(r.entries.length>=2 && !JSON.stringify(r.entries).toLowerCase().includes("asthma"));
assert.ok(r.warnings.some(w=>/health/i.test(w)));

// Cursor rules
r = V.extract({name:".cursor/rules/style.mdc", text:"Always run tests. Never commit secrets."});
assert.equal(r.source,"cursor"); assert.ok(r.entries[0].category==="areas");

// vault markdown + paste export + merge/edit/delete
const vault = V.mergeVault(null, r.entries);
const files = V.vaultFiles(vault);
assert.ok(files["profile.md"] && files["preferences.md"] && "people/README.md" in files && "topics/README.md" in files);
assert.match(V.pasteExport(vault), /run tests/i);
const edited = V.updateEntry(vault, vault.entries[0].id, "Edited rule");
assert.match(edited.entries[0].text,/Edited/);
assert.equal(V.deleteEntry(edited, edited.entries[0].id).entries.length, edited.entries.length - 1);
assert.match(V.knowsMePrompt(vault), /know about me/i);
assert.ok(V.secondTaskHook(vault).length>0);
assert.ok(V.previewSummary(r).total===r.entries.length);

// MCP server: list/read/write/search + path jail
const dir = mkdtempSync(join(tmpdir(),"winkit-vault-"));
writeFileSync(join(dir,"profile.md"),"# Profile\n- Builds Winkit\n");
const child = spawn(process.execPath,["server/winkit/memory-vault-mcp.mjs"],{cwd:new URL("..",import.meta.url).pathname,env:{...process.env,WINKIT_MEMORY_VAULT:dir},stdio:["pipe","pipe","pipe"]});
let buf=""; const replies=[];
child.stdout.on("data",d=>{buf+=d; let i; while((i=buf.indexOf("\n"))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1); if(line.trim())replies.push(JSON.parse(line));}});
const send=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
send(1,"initialize",{}); send(2,"tools/list",{});
send(3,"tools/call",{name:"memory_search",arguments:{query:"Winkit"}});
send(4,"tools/call",{name:"memory_write",arguments:{path:"preferences.md",content:"# Preferences\n- Short answers\n"}});
send(5,"tools/call",{name:"memory_read",arguments:{path:"../etc/passwd"}});
await new Promise(r=>setTimeout(r,800)); child.kill();
assert.equal(replies.length,5);
assert.ok(JSON.stringify(replies[2]).includes("Builds Winkit"));
assert.ok(replies[4].error || JSON.stringify(replies[4]).includes("refused"));

// UI wiring
const index=readFileSync(new URL("../landing/index.html",import.meta.url),"utf8");
const studio=readFileSync(new URL("../assets/studio.js",import.meta.url),"utf8");
assert.ok(index.indexOf("memory-vault.js")>0 && index.indexOf("memory-vault.js")<index.indexOf("assets/studio.js"));
assert.ok(studio.includes("memory-preview")&&studio.includes("What do you know about me")&&studio.includes("Download portable vault"));
console.log("memory vault tests pass");
