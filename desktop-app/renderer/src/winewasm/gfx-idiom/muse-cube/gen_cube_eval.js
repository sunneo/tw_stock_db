
const fs=require('fs'),path=require('path');
const dir='D:/Downloads/muse-wine-worker/desktop-app/renderer/src/examples/llc/gpgpu';
const LL={}; for(const f of ['cube_opencl','cube_kir','cube_d2d','cube_ogl','nbody3d_cl']) LL[f]=fs.readFileSync(path.join(dir,f+'.ll'),'utf8');
const body=`
const SRC=${'__SRC__'};
const fa=window.fa; const R={errors:[]};
const tool=async(n,a)=>JSON.parse(await fa.tools[n].callback.call(fa,JSON.stringify(a)));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
R.jspi=typeof WebAssembly.Suspending==='function'&&typeof WebAssembly.promising==='function';
R.gpu=!!navigator.gpu;
try{const ad=navigator.gpu?await navigator.gpu.requestAdapter():null; R.adapter=!!ad; if(ad&&ad.info)R.adapterInfo=ad.info;}catch(e){R.adapter=false;R.adapterErr=String(e).slice(0,200);}
try{const cv=document.createElement('canvas');const gl=cv.getContext('webgl2');R.webgl2=!!gl;if(gl){const ext=gl.getExtension('WEBGL_debug_renderer_info');R.glRenderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);R.floatRT=!!gl.getExtension('EXT_color_buffer_float');}}catch(e){R.webgl2=false;R.glErr=String(e).slice(0,200);}
async function runJob(file,args,maxMs){
  const id=(await tool('job_run',{lang:'llvm',code:SRC.LL[file],args,detach:true,timeout_s:300})).job_id;
  const t0=Date.now(); let ok=false;
  while(Date.now()-t0<maxMs){const j=(await tool('job_list',{})).jobs.find(q=>q.job_id===id); if(!j||!j.running){ok=true;break;} await wait(500);}
  const g=await tool('job_gui',{job_id:id,action:'snapshot'});
  if(!ok){try{await tool('job_stop',{job_id:id});}catch(_){}}
  return {ok,wallms:Date.now()-t0,out:String(g.output||'').slice(-1500)};
}
try{
  for(const cfg of [{force:''},{force:'webgl2'},{force:'js'}]){
    window.FA_KIR_FORCE_BACKEND=cfg.force; const key=cfg.force||'default'; R[key]={};
    for(const f of ['cube_opencl','cube_kir','cube_d2d','cube_ogl']) R[key][f]=await runJob(f,['120'],120000);
    R[key].nbody3d_cl=await runJob('nbody3d_cl',['3072','10','20'],180000);
  }
  window.FA_KIR_FORCE_BACKEND='';
}catch(e){R.errors.push(String(e&&e.stack||e).slice(0,500));}
console.log('CUBE_BACKEND_EVAL '+JSON.stringify(R));
return R;
`.replace('__SRC__',JSON.stringify({LL}));
fs.writeFileSync('D:/Downloads/muse-wine-worker/ai-temp/cube_backend.eval.js',body);
console.log('wrote',body.length);
