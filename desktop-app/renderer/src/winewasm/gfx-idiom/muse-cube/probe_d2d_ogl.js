
const fs=require('fs');const B='D:/Downloads/muse-wine-worker/desktop-app/renderer/src/';
const L=require(B+'uml/llvm_core.js'),H=require(B+'uml/llvm_host.js');
(async()=>{for(const f of ['cube_d2d','cube_ogl','nbody3d_cl']){
 const host=H.create({gui:async()=>null,fs:{read:()=>null,write:()=>{},exists:()=>false,remove:()=>{}}});host.install(L);
 const ir=fs.readFileSync(B+'examples/llc/gpgpu/'+f+'.ll','utf8');const r=L.compileIr(ir,{});
 console.log(f,'compile',r.wasm?r.wasm.length:JSON.stringify(r.errors).slice(0,200));
 if(!r.wasm)continue;const dec={};for(const d of L.parse(ir).mod.declares)dec[d.name]=d;
 const args=f==='nbody3d_cl'?['prog','3072','10','20']:['prog','120'];
 try{const t0=Date.now();const o=await L.runHost(r.wasm,{args},host.impls,undefined,dec);console.log(f,'wallms',Date.now()-t0,'exit',o.exitCode);console.log(String(o.stdout).slice(-800));}
 catch(e){console.log(f,'run error',String(e&&e.message||e).slice(0,300));}
}})();
