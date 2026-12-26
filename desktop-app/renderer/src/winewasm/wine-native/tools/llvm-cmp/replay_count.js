'use strict';
// node replay_count.js <錄製檔> <輪數> [起-迄…]：整段重播、產品門檻，最後一輪量動態指令數與用途。EXPJ=<另一份 x86_jit.js> 可比較實驗版
// 整段重播、產品門檻，穩定後量指定位址範圍的動態指令數
const P=__dirname+'/../../..',[,,file,rounds,...ranges]=process.argv,W=require(P+'/wine-native/tools/llvm-cmp/wasm_ops.js');const L=require('./replay.js')(file,process.env.EXPJ?{J:require(process.env.EXPJ)}:{}),cpu=L.cpu;cpu.jitNames=false;cpu.translationCache=null;
const segs=[],BASE=0x58000000,inst={base:BASE,segs,stateBase:cpu.stateBase,protBase:cpu.protBase,cacheBase:cpu.cacheBase,top:cpu.memBytes,tag:0,purpose:true};cpu.jitRec={key:'full',stats:{},esc:false,instrument(b){inst.tag++;return W.instrument(b,inst);}};
const u32=new Uint32Array(cpu.buf);for(let i=0;i<+rounds;i++){const n=cpu.stats.interp;if(i===+rounds-1){u32.fill(0,BASE>>>2,(BASE>>>2)+segs.length);}const r=L.round();if(r.mismatch.length)console.log('不一致',JSON.stringify(r.mismatch.slice(0,3)));console.log('round',i,r.ms.toFixed(0),'interp',cpu.stats.interp-n,'mods',inst.tag,'segs',segs.length);}
const show=(nm,f)=>{const r=W.tally(segs,u32,BASE,f),ent=segs.filter(s=>f(s)&&s._e!==null);console.log(nm,'總',r.total,'工作',r.work,JSON.stringify(r.k),JSON.stringify(r.mem));console.log('  用途',JSON.stringify(r.use),'記憶體',JSON.stringify(r.useM));return r;};
show('全部',()=>true);const rg=(a,b)=>(s)=>s._e!==null&&s._e>=a&&s._e<b;for(const r of ranges){const[a,b]=r.split('-').map(Number);show(r,rg(a,b));}
let ent=0;for(const s of segs)if(s._e===null&&s.fn===0&&(s.slots||{}).s0r)ent+=u32[(BASE>>>2)+s.id];console.log('模組進入次數',ent);
