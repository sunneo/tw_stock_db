// 最小重現：fsin／fcos 在精度控制 24、53 位元時，翻譯碼把結果捨入到該精度，直譯器保留 64 位元尾數（真正的處理器：精度控制只管加減乘除與開方）。
// 由 WinQuake 呼叫錄製的重播走偏找到（winquake.exe+0x7120，AngleVectors）。用法：node tools/x87_trig_repro.js ；有不同時結束碼 1
'use strict';
const X = require('../../x86_subset.js'), J = require('../../x86_jit.js');
function go(code,x,cw,jit){const memory=new WebAssembly.Memory({initial:64});const c=new X.X86Cpu(Object.assign({memory,memBytes:64*65536,onInt(){return X.HALT;}},jit?{jit:true,threshold:1,deferInstr:0,deferThreshold:1,jitFactory:J.makeFactory(),jitEnable:''}:{}));const u=new Uint8Array(memory.buffer),dv=new DataView(memory.buffer);
dv.setFloat64(0x20000,x,true);dv.setUint16(0x20010,cw,true);u.set([0xd9,0x2d,0x10,0,2,0, 0xdd,0x05,0,0,2,0, ...code, 0xdb,0x3d,0x20,0,2,0, 0xcd,0x2e],0x10000);c.S[4]=0x30000;
for(let k=0;k<4;k++){dv.setUint32(0x20020,0,true);const r=c.runSlice(0x10000,100);if(jit&&!c.stats.compiled&&k===3)throw new Error('沒翻譯');c.S[66]=0xffff;if(c.fpu)c.fpu.tw=0xffff;c.S[65]=0;if(c.fpu)c.fpu.sw=0;c._mirrorSnap=null;}
return Buffer.from(u.slice(0x20020,0x2002a)).reverse().toString('hex');}
for(const [n,code] of [['fsin',[0xd9,0xfe]],['fcos',[0xd9,0xff]]])for(const cw of [0x33f,0x23f,0x3f,0xc3f]){let d=0,ex='';for(let i=0;i<200;i++){const x=(i-100)*0.0174532925+0.001*i;const a=go(code,x,cw,false),b=go(code,x,cw,true);if(a!==b){d++;if(!ex)ex=`x=${x} 直譯=${a} 翻譯=${b}`;}}if (d) process.exitCode = 1; console.log(n,'cw='+cw.toString(16),'不同',d+'/200',ex);}
