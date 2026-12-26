'use strict';
// 同一顆處理器重播多輪：每輪之前把記憶體與處理器狀態還原成錄製開始的樣子
const fs=require('fs');module.exports=(file,o={})=>{const P=__dirname+'/../../..';const X=require(P+'/x86_subset.js'),J=o.J||require(P+'/x86_jit.js'),R=require(P+'/wine-native/call_rec.js'),GD=require(P+'/wine-native/guest_debug.js');
const rec=R.unpack(fs.readFileSync(file)),base=R.parseEvents(rec.events),events=base.slice();rec.meta.countInstr=false;
const p=R.createReplay(X,rec,{events,verify:false,keepGoing:true,cpu:{jit:true,threshold:50,deferInstr:250,deferThreshold:500,jitFactory:J.makeFactory(),jitEnable:'tiered,regpromo,lazyflags'}}),cpu=p.cpu;cpu.jitNames=true;const m=new Map();cpu.translationCache={get:k=>m.get(k)||null,put:(k,e)=>m.set(k,e)};
cpu.opt=require(P+'/opt_registry.js').createRegistry(process.env.WINE_OPT||'');for(const id of['op.search','op.guard_merge','op.x87_span'])cpu.opt.register({id,kind:'compute',site:'loop',example:'-'});
const u8=new Uint8Array(cpu.buf),used=rec.meta.ranges,snap=used.map(([a,b])=>u8.slice(a,b)),hostPages=new Map();for(const e of base)if(e.runs)for(const[a,b]of e.runs)for(let q=a>>>12;q<=(a+b.length-1)>>>12;q++)if(!used.some(([x,y])=>q*4096>=x&&q*4096<y))hostPages.set(q,1);
let n=0;return{X,J,R,GD,rec,cpu,p,u8,base,tc:m,mods:()=>GD.ldrModules(cpu),round(){if(n++){used.forEach(([a],i)=>u8.set(snap[i],a));for(const q of hostPages.keys())u8.fill(0,q*4096,q*4096+4096);if(cpu.smcProt)cpu.smcProt.epoch++;for(const e of base)events.push(e);}const t=performance.now(),r=p.run();return{ms:performance.now()-t,mismatch:r.mismatch,events:r.events,total:events.length};}};};
