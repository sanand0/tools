import { chromium, devices } from "playwright";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
// Read only catalog/playlist/queue/history text; audio is synthetic in an isolated OPFS.
// Usage: node music/benchmark.mjs ~/Music [baseline-git-ref]
const root = process.argv[2] || path.join(os.homedir(), "Music");
const tools = fileURLToPath(new URL("../", import.meta.url));
const baseline = process.argv[3];
const originals = Object.fromEntries(baseline ? ["script.js", "library.js"].map(name => [name, execFileSync("git", ["show", baseline + ":music/" + name], {cwd: tools})]) : []);
const fixture=[];
async function walk(dir, prefix="") {
  for(const ent of await fs.readdir(dir,{withFileTypes:true})) {
    const rel=prefix+ent.name;
    if(ent.isDirectory()) await walk(path.join(dir,ent.name),rel+"/");
    else if(/\.(mp3|m4a|mp4|opus|ogg|oga|flac|wav|aac|aiff|aif|webm|weba|wma|amr)$/i.test(ent.name)) fixture.push([rel,""]);
    else if(/\.m3u8?$/i.test(ent.name)||["musicdump.csv","music-history.tsv","queue.tsv"].includes(rel)) fixture.push([rel,await fs.readFile(path.join(dir,ent.name),"utf8")]);
  }
}
await walk(root);
const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,"http://localhost");
    let file=path.join(tools,decodeURIComponent(url.pathname));
    if(url.pathname.endsWith("/")) file+="index.html";
    const original = /^\/music\/(script|library)\.js$/.test(url.pathname) && originals[path.basename(file)];
    const ext=path.extname(file);
    res.setHeader("Content-Type",({".js":"text/javascript",".html":"text/html",".css":"text/css",".svg":"image/svg+xml",".webmanifest":"application/manifest+json"})[ext]||"text/plain");
    res.end(original || await fs.readFile(file));
  } catch {res.statusCode=404;res.end();}
}).listen(0,"127.0.0.1");
await new Promise(r=>server.once("listening",r));
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH || "/usr/bin/microsoft-edge",headless:true,args:["--no-sandbox"]});
try {
 const context=await browser.newContext({...devices["Pixel 7"],userAgent:devices["Pixel 7"].userAgent.replace("Mobile Safari/537.36","Mobile Safari/537.36 EdgA/154.0.0.0"),serviceWorkers:"block"});
 // Resolve network dependencies consistently; Chromium runs production modules.
 await context.addInitScript(() => {
  const original = FileSystemHandle.prototype.queryPermission;
  FileSystemHandle.prototype.queryPermission = function(options) {
    if (sessionStorage.getItem("reconnect-test")) return Promise.resolve("prompt");
    return original.call(this, options);
  };
  const request = FileSystemHandle.prototype.requestPermission;
  FileSystemHandle.prototype.requestPermission = function(options) {
    sessionStorage.removeItem("reconnect-test");
    return request.call(this, options);
  };
 });
 const page=await context.newPage();
 page.on("pageerror",e=>console.error("pageerror",e.message));
 await page.goto("http://127.0.0.1:"+server.address().port+"/music/");
 await page.waitForFunction(()=>!!window.music,{timeout:30000});
 const setup=await page.evaluate(async fixture=>{
  const root=await navigator.storage.getDirectory();
  const folder=await root.getDirectoryHandle("Music",{create:true});
  const dirs=new Map([["",folder]]);
  // Real 120-second silent PCM WAV, only for the queue's current file.
  const current=fixture.find(([path])=>path==="queue.tsv")?.[1].split("\n").find(line=>line.endsWith("\tcurrent"))?.split("\t")[0];
  let audio=new Uint8Array(44+8000*120*2);
  const view=new DataView(audio.buffer);
  for(const [off,word] of [[0,"RIFF"],[8,"WAVE"],[12,"fmt "],[36,"data"]]) audio.set(new TextEncoder().encode(word),off);
  for(const [off,n] of [[4,audio.length-8],[16,16],[24,8000],[28,16000],[40,audio.length-44]]) view.setUint32(off,n,true);
  for(const [off,n] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(off,n,true);
  for(const [rel,content] of fixture){
   const parts=rel.split("/"),name=parts.pop();let prefix="",dir=folder;
   for(const part of parts){prefix+=part+"/";if(!dirs.has(prefix))dirs.set(prefix,await dir.getDirectoryHandle(part,{create:true}));dir=dirs.get(prefix);}
   const file=await dir.getFileHandle(name,{create:true});
   if(content||rel===current){const w=await file.createWritable();await w.write(content||audio);await w.close();}
  }
  window.showDirectoryPicker=async()=>folder;
  return {entries:fixture.length,permission:typeof folder.queryPermission==="function"?await folder.queryPermission({mode:"read"}):"missing"};
 },fixture);
 console.log(JSON.stringify(setup));
 const cdp=await context.newCDPSession(page);
 await cdp.send("Emulation.setCPUThrottlingRate",{rate:4});
 const results=[];
 for(let i=0;i<4;i++){
  const result=await page.evaluate(async()=>{
   const start=performance.now();
   await window.music.control({action:"reconnect"});const state=window.music.getState();
   return {ms:Math.round(performance.now()-start),count:window.music.find("").length,current:state.current,error:state.error};
  });
  results.push(result);
 }
 console.log(JSON.stringify({baseline,results}));
 // Seek while playing, pause, then simulate the permission prompt after restart.
 if (!baseline) {
  await page.locator("#toggle").click();
  await page.waitForFunction(()=>!document.querySelector("#audio").paused,{timeout:15000});
  await page.evaluate(async()=>{await music.control({action:"seek",seconds:42});await music.control({action:"pause"});});
  console.log(JSON.stringify(await page.evaluate(()=>({beforeRestart:music.getState().position,checkpoint:JSON.parse(localStorage.getItem("music-resume"))}))));
 }
 await page.waitForTimeout(1800);
 const cold=[];
 for(let i=0;i<3;i++){
  await page.evaluate(()=>sessionStorage.setItem("reconnect-test","1"));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector("#alerts").textContent.includes("needs permission"),{timeout:30000});
  const result=await page.evaluate(async()=>{
   const start=performance.now();
   await music.control({action:"reconnect"});
   return {ms:Math.round(performance.now()-start),count:music.find("").length,current:music.getState().current,playing:music.getState().playing,rows:document.querySelector("#library-body").children.length};
  });
  cold.push(result);
  await page.waitForTimeout(1600);
 }
 console.log(JSON.stringify({cold}));
 if(!baseline){
  await page.locator("#toggle").click();
  await page.waitForFunction(()=>!document.querySelector("#audio").paused && document.querySelector("#audio").currentTime>40,{timeout:15000});
  console.log(JSON.stringify(await page.evaluate(()=>({resumed:music.getState().position,playing:music.getState().playing,current:music.getState().current}))));
  // Add a track after the saved snapshot; reconnect must make it searchable.
  await page.evaluate(async()=>{const root=await navigator.storage.getDirectory();const folder=await root.getDirectoryHandle("Music");await folder.getFileHandle("Benchmark new.mp3",{create:true});await music.control({action:"reconnect"});});
  await page.waitForFunction(()=>!!music.getTrack("Benchmark new.mp3"),{timeout:15000});
  console.log("Background addition verified");
 }
}finally{await browser.close();server.close();}
