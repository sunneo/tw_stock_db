
const fs=require('fs');
const L=require('D:/Downloads/muse-wine-worker/desktop-app/renderer/src/uml/llvm_core.js'),H=require('D:/Downloads/muse-wine-worker/desktop-app/renderer/src/uml/llvm_host.js');
const host=H.create({gui:async()=>null,fs:{read:()=>null,write:()=>{},exists:()=>false,remove:()=>{}}});host.install(L);
(async()=>{for(const f of process.argv.slice(2)){const ir=fs.readFileSync(f,'utf8');const r=L.compileIr(ir,{});console.log(f,'compile',r.stage,r.wasm?r.wasm.length:JSON.stringify(r.errors).slice(0,500));if(!r.wasm)continue;const dec={};for(const d of L.parse(ir).mod.declares)dec[d.name]=d;const t0=Date.now();const o=await L.runHost(r.wasm,{args:['prog','120']},host.impls,undefined,dec);console.log('wallms',Date.now()-t0,'exit',o.exitCode);console.log(o.stdout);}})();
