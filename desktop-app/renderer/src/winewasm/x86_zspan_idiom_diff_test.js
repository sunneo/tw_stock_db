// §2.272 z-span fill idiom 差分測試：直譯原迴圈 vs JIT recompile。
// 形狀（WinQuake 0x440194 D_DrawZSpans 內圈）：
//   mov eax,edx; add edx,ebx; shr eax,16; mov esi,edx; add edx,ebx;
//   and esi,0xffff0000; or eax,esi; mov ebp,edx; mov [edi],eax; add edx,ebx;
//   shr ebp,16; mov esi,edx; add edx,ebx; and esi,0xffff0000; or ebp,esi;
//   mov [edi+4],ebp; add edi,8; dec ecx; jne head; ret
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, MEM = 1 << 22, DATA = 0x100000, DLEN = 0x40000;
let seed = 20261221;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const LOOP = [0x8b,0xc2,0x03,0xd3,0xc1,0xe8,0x10,0x8b,0xf2,0x03,0xd3,0x81,0xe6,0x00,0x00,0xff,0xff,0x0b,0xc6,0x8b,0xea,0x89,0x07,0x03,0xd3,0xc1,0xed,0x10,0x8b,0xf2,0x03,0xd3,0x81,0xe6,0x00,0x00,0xff,0xff,0x0b,0xee,0x89,0x6f,0x04,0x83,0xc7,0x08,0x49,0x75,0xcf,0xc3];
function runOne(jit, c) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  const u8 = new Uint8Array(cpu.buf);
  u8.set(LOOP, PROG); u8.set(c.data, DATA);
  cpu.S.fill(0);
  cpu.S[0]=0x11111111; cpu.S[1]=c.cnt; cpu.S[2]=c.cur; cpu.S[3]=c.step;
  cpu.S[4]=ESP0; cpu.S[5]=0x55555555; cpu.S[6]=0x66666666; cpu.S[7]=c.dst;
  cpu.S[8]=0; cpu.S[9]=1; cpu.S[10]=1; cpu.S[11]=1; cpu.S[18]=0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  let err=null;
  try { cpu.run(PROG); } catch(e){ err=e.constructor.name+':'+e.message; }
  return { err, S:Array.from(cpu.S.slice(0,12)), pf:cpu.S[18], mem:u8.slice(DATA,DATA+DLEN), hits:cpu.S[27], bytes:cpu.S[28] };
}
let cases=0,fails=0,bulkHits=0;
function check(c,label){
  cases++;
  const a=runOne(false,c), b=runOne(true,c);
  if(b.hits) bulkHits++;
  const bad=[];
  if(a.err!==b.err) bad.push('err '+a.err+' vs '+b.err);
  for(let i=0;i<12;i++) if(a.S[i]!==b.S[i]) bad.push('S'+i+' '+(a.S[i]>>>0).toString(16)+' vs '+(b.S[i]>>>0).toString(16));
  if(a.pf!==b.pf) bad.push('PF '+a.pf+' vs '+b.pf);
  for(let i=0;i<DLEN;i++) if(a.mem[i]!==b.mem[i]){ bad.push('mem@'+i.toString(16)); break; }
  if(bad.length){ fails++; console.log('FAIL',label,bad.join('; ')); }
}
function mkData(){ const d=new Uint8Array(DLEN); for(let i=0;i<DLEN;i++) d[i]=(rnd()*256)|0; return d; }
for(const cnt of [1,2,3,4,5,8,15,16,17,64,255,1000,8192]){
  for(const [cur,step] of [[0,0],[0x12345678,0x10000],[0xffff0000,0x7fff],[0x80000000,-0x12345],[0x0000ffff,0xffffffff],[0xdeadbeef,0x11111111]]){
    check({data:mkData(),cnt,cur,step,dst:DATA+0x8000},'cnt='+cnt+' cur='+cur+' step='+step);
  }
}
for(const [cnt,dst] of [[100,DATA+0x8001],[100,DATA+0x8ffc],[100000,DATA+0x8000]]){
  check({data:mkData(),cnt,cur:0x12340000,step:0x2345,dst},'edge cnt='+cnt+' dst='+dst.toString(16));
}
console.log('zspan idiom diff:',cases,'cases,',fails,'fails, bulkHits',bulkHits);
assert.strictEqual(fails,0);
assert.ok(bulkHits>30,'bulk path must actually hit');
console.log('zspan idiom diff ok');
