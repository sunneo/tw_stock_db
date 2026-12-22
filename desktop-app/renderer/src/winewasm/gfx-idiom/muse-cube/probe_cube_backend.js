
const fs=require('fs');
const B='D:/Downloads/muse-wine-worker/desktop-app/renderer/src/';
const L=require(B+'uml/llvm_core.js'),H=require(B+'uml/llvm_host.js');
const KIR=require(B+'gpgpu/core/kir.js'),FR=require(B+'gpgpu/opencl/cl_front.js'),HH=require(B+'gpgpu/core/kir_host_hooks.js');
console.log('keys KIR',Object.keys(KIR),'FR',Object.keys(FR),'HH',Object.keys(HH));
async function run(label,hooks,file,args){
  const host=H.create(Object.assign({gui:async()=>null,fs:{read:()=>null,write:()=>{},exists:()=>false,remove:()=>{}}},hooks));
  host.install(L);
  const ir=fs.readFileSync(file,'utf8'); const r=L.compileIr(ir,{});
  if(!r.wasm){console.log(label,'compile fail',JSON.stringify(r.errors).slice(0,300));return;}
  const dec={}; for(const d of L.parse(ir).mod.declares)dec[d.name]=d;
  const t0=Date.now(); const o=await L.runHost(r.wasm,{args:['prog'].concat(args)},host.impls,undefined,dec);
  console.log('\n==',label,'wallms',Date.now()-t0,'exit',o.exitCode); console.log(o.stdout);
}
(async()=>{
  const setup=await HH.setup({mods:{FaKir:KIR,FaClFront:FR},nav:undefined,makeCanvas:()=>null,jspi:false});
  console.log('kir_host_hooks node setup backend=',setup.backend,'describe=',setup.describe(),'reasons=',JSON.stringify(setup.reasons));
  const G=B+'examples/llc/gpgpu/';
  await run('cube_opencl no-hooks',{},G+'cube_opencl.ll',['120']);
  await run('cube_kir no-hooks',{},G+'cube_kir.ll',['120']);
  // reproduce previous harness: inject kirRun=runJs
  let calls=0;
  const kirTranslate=(src)=>{const r=FR.parseKernels(src); if(!r.ok)return null; const m={}; for(const k of r.kernels) if(KIR.validate(k).ok)m[k.name]=k; return m;};
  const kirRun=(k,bufs,scal,N)=>{calls++; KIR.runJs(k,bufs,scal,N); return {out:bufs};};
  await run('cube_kir kirRun=runJs injected',{kirTranslate,kirRun},G+'cube_kir.ll',['120']);
  console.log('injected kirRun calls',calls);
})();
