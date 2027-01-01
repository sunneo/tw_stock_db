// §2.291 blocklto 功能本體差分測試：call-ret inline（jitEnable=blocklto，預設關
// byte-identical）vs 直譯 vs JIT 預設，全狀態＋PF＋記憶體逐 byte 一致。
// 涵蓋：callee alu/mov/mem/incdec/shift 變體、迴圈多次 call、callee 以 alias
// 指標改寫 [esp] 返回位址（mismatch 走原分派）、decline 形狀（push/pop 碰 esp、
// ret imm16、callee 過大）落回原 call 且結果不變、隨機輸入。
// node renderer/src/winewasm/x86_jit_blocklto_diff_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');
const PROG = 0x1000, ESP0 = 0xf000, MEM = 1 << 20, DATA = 0x3000;

// 程式骨架：mov ebx,DATA; mov ecx,N; L: call CALLEE; dec ecx; jne L; ret
// CALLEE 由 caller 以 raw bytes 注入（須以 ret 結尾，decline 變體除外）。
function program(N, calleeBytes, extra) {
  const a = new W.Asm(PROG);
  a.movi('ebx', DATA); a.movi('ecx', N);
  a.label('L'); a.call('CALLEE'); a.dec('ecx'); a.jcc8(5, 'L'); a.ret();
  a.label('CALLEE'); a.put(...calleeBytes);
  if (extra) extra(a);
  return a.finish().bytes;
}
const RET = 0xc3;
const variants = [
  // add eax,ecx; ret
  { name: 'alu', bytes: [0x01, 0xc8, RET], inline: true },
  // mov edx,[ebx]; add eax,edx; mov [ebx],eax; inc esi; ret
  { name: 'mem', bytes: [0x8b, 0x13, 0x01, 0xd0, 0x89, 0x03, 0x46, RET], inline: true },
  // shl eax,3 (C1 E0 03); xor eax,0x5a5a (35 ..); ret
  { name: 'shift', bytes: [0xc1, 0xe0, 3, 0x35, 0x5a, 0x5a, 0, 0, RET], inline: true },
  // mov edi,eax; add edi,7; mov eax,edi; ret
  { name: 'mov', bytes: [0x89, 0xc7, 0x83, 0xc7, 7, 0x89, 0xf8, RET], inline: true },
  // §2.303 inline：push edx; add eax,ecx; pop edx; ret（esp delta 追蹤）
  { name: 'pushpop', bytes: [0x52, 0x01, 0xc8, 0x5a, RET], inline: true },
  // §2.303 frame：push ebp; mov ebp,esp; sub esp,16; mov eax,ecx; mov [ebp-4],eax; add eax,[ebp-4]; leave; ret
  { name: 'frame', bytes: [0x55,0x89,0xe5,0x83,0xec,16,0x89,0xc8,0x89,0x45,0xfc,0x03,0x45,0xfc,0xc9,RET], inline: true },
  // §2.303 esp local：sub esp,8; mov [esp],ecx; mov eax,[esp]; add esp,8; ret
  { name: 'esplocal', bytes: [0x83,0xec,8,0x89,0x0c,0x24,0x8b,0x04,0x24,0x83,0xc4,8,RET], inline: true },
  // §2.303 cond frame 雙出口各自 pop ebp
  { name: 'condframe', bytes: [0x55,0x89,0xe5,0xf6,0xc1,0x01,0x74,0x03,0x40,0x5d,RET,0x40,0x40,0x5d,RET], inline: true, cond: true },
  // decline：mov esp,eax 未知 esp 寫入（僅 translate）
  { name: 'movesp', bytes: [0x89, 0xc4, RET], inline: false, translateOnly: true },
  // decline：and esp,-16 對齊 delta 未知（僅 translate）
  { name: 'andesp', bytes: [0x83, 0xe4, 0xf0, RET], inline: false, translateOnly: true },
  // §2.302 inline：add eax,ecx; ret 4（stdcall pop；caller 棧佈局不同，僅驗 translate inline，runtime 見下方 stdcall 專段）
  { name: 'retimm', bytes: [0x01, 0xc8, 0xc2, 4, 0], inline: true, translateOnly: true },
  // decline：callee 71 指令 >64（§2.304 展開上限）
  { name: 'big', bytes: [...Array(70).fill(0x40), RET], inline: false },   // inc eax x70; ret
  // §2.299 chain：add eax,ecx; jmp RET; inc eax; inc eax; RET（無條件鏈到 ret）
  { name: 'jmpchain', bytes: [0x01, 0xc8, 0xeb, 0x02, 0x40, 0x40, RET], inline: true, chain: true },
  // §2.303 inline：add eax,ecx; je RET; inc eax; inc eax; RET（條件邊雙臂追到 ret）
  { name: 'condchain', bytes: [0x01, 0xc8, 0x74, 0x02, 0x40, 0x40, RET], inline: true, cond: true },
  // §2.303 early-ret：test cl,1; je RET; inc eax; inc eax; ret（ecx 奇偶雙路徑）
  { name: 'condparity', bytes: [0xf6, 0xc1, 0x01, 0x74, 0x02, 0x40, 0x40, RET], inline: true, cond: true },
  // §2.303 diamond：test cl,1; je ELSE; inc eax; jmp MERGE; ELSE inc eax; inc eax; MERGE add eax,ecx; ret
  { name: 'diamond', bytes: [0xf6, 0xc1, 0x01, 0x74, 0x03, 0x40, 0xeb, 0x02, 0x40, 0x40, 0x01, 0xc8, RET], inline: true, cond: true },
  // §2.303 nested cond early-ret 三出口
  { name: 'condnested', bytes: [0xf6,0xc1,0x01,0x74,0x07,0xf6,0xc1,0x02,0x74,0x05,0x40,RET,0x40,0x40,RET,0x40,0x40,0x40,RET], inline: true, cond: true },
  // §2.303 stdcall 雙出口 ret 4（僅 translate，runtime 棧佈局見 stdcall 專段）
  { name: 'condretimm', bytes: [0xf6, 0xc1, 0x01, 0x74, 0x04, 0x40, 0xc2, 4, 0, 0xc2, 4, 0], inline: true, cond: true, translateOnly: true },
  // §2.303 inline：條件臂 push/pop（delta 每臂各自追蹤）
  { name: 'condesp', bytes: [0xf6, 0xc1, 0x01, 0x74, 0x03, 0x52, 0x5a, RET, RET], inline: true, cond: true },
  // decline：條件臂巢狀 call inner 碰未知 esp 整體 decline（§2.304 後仍 decline）
  { name: 'condcall', bytes: [0xf6, 0xc1, 0x01, 0x74, 0x06, 0xe8, 2, 0, 0, 0, RET, RET, 0x89, 0xc4, RET], inline: false, translateOnly: true },
  // §2.310 inline：條件邊回 callee 頭（cycle loop inline；僅 translate 避免直譯無限迴圈）
  { name: 'condcycle', bytes: [0xf6, 0xc1, 0x01, 0x74, 0xfb, RET], inline: true, loop: true, translateOnly: true },
  // §2.310 loop-sum：mov edx,10; xor eax,eax; L add eax,edx; dec edx; jne L; ret（eax=55）
  { name: 'loopsum', bytes: [0xba,10,0,0,0,0x31,0xc0,0x01,0xd0,0x4a,0x75,0xfb,RET], inline: true, loop: true },
  // §2.310 loop-frame：push ebp;mov ebp,esp;sub esp,8;mov [ebp-4],5;L inc eax;dec [ebp-4];jne L;leave;ret
  { name: 'loopframe', bytes: [0x55,0x89,0xe5,0x83,0xec,8,0xc7,0x45,0xfc,5,0,0,0,0x40,0xff,0x4d,0xfc,0x75,0xfa,0xc9,RET], inline: true, loop: true },
  // §2.310 loop 內巢狀 call：mov edx,3;L call INNER;dec edx;jne L;ret/INNER inc eax;ret
  { name: 'loopnested', bytes: [0xba,3,0,0,0,0xe8,4,0,0,0,0x4a,0x75,0xf8,RET,0x40,RET], inline: true, loop: true, nested: true },
  // §2.310 loop 內 diamond：mov edx,6;L test dl,1;je EVEN;inc eax;jmp NEXT;EVEN inc eax;inc eax;NEXT dec edx;jne L;ret
  { name: 'loopdiamond', bytes: [0xba,6,0,0,0,0xeb,0,0xf6,0xc2,1,0x74,3,0x40,0xeb,2,0x40,0x40,0x4a,0x75,0xf3,RET], inline: true, loop: true, cond: true },
  // §2.310 loop zero-trip：mov edx,0;test edx,edx;je RET;inc eax;dec edx;jne -4;ret
  { name: 'loopzero', bytes: [0xba,0,0,0,0,0x85,0xd2,0x74,4,0x40,0x4a,0x75,0xfc,RET], inline: true, loop: true, cond: true },
  // §2.310 loop 後 mem 寫：mov edx,3;L dec edx;jne L;mov [ebx],eax;ret
  { name: 'loopmem', bytes: [0xba,3,0,0,0,0x4a,0x75,0xfd,0x89,0x03,RET], inline: true, loop: true },
  // §2.310 無條件 jmp 自迴圈（僅 translate）：jmp $
  { name: 'loopinf', bytes: [0xeb,0xfe], inline: true, loop: true, translateOnly: true },
  // decline：loop 每圈 push 不 pop（delta 漂移，僅 translate）
  { name: 'loopdelta', bytes: [0x52,0xf6,0xc1,1,0x75,0xfa,0x5a,RET], inline: false, translateOnly: true, expectDecline: 'declineCycle_delta' },
  // decline：loop 每圈 inc ebp（ebpDelta 漂移，僅 translate）
  { name: 'loopebp', bytes: [0x55,0x89,0xe5,0x45,0xf6,0xc1,1,0x75,0xfa,0x5d,RET], inline: false, translateOnly: true, expectDecline: 'declineCycle_ebp' },
  // decline：條件臂展開 >64 指令
  { name: 'condbig', bytes: [0xf6, 0xc1, 0x01, 0x74, 70, ...Array(70).fill(0x40), RET], inline: false },
  // §2.303 inline：add; jmp +2; inc; inc; push edx; pop edx; ret（chain 第二 block esp delta）
  { name: 'chainesp', bytes: [0x01, 0xc8, 0xeb, 0x02, 0x40, 0x40, 0x52, 0x5a, RET], inline: true },
  // decline：add; jmp +2; inc; inc; inc x29; ret（chain 總指令 >24）
  { name: 'chainbig', bytes: [0x01, 0xc8, 0xeb, 0x02, 0x40, 0x40, ...Array(70).fill(0x40), RET], inline: false },
  // §2.304 巢狀 call：call INNER; add eax,ecx; ret / INNER inc; inc; ret
  { name: 'nested', bytes: [0xe8, 3, 0, 0, 0, 0x01, 0xc8, RET, 0x40, 0x40, RET], inline: true, nested: true },
  // §2.304 巢狀 inner 條件雙出口（pop 一致）: call INNER; inc; ret / INNER test cl,1; je R; inc; R ret
  { name: 'nestedcond', bytes: [0xe8, 2, 0, 0, 0, 0x40, RET, 0xf6, 0xc1, 0x01, 0x74, 0x01, 0x40, RET], inline: true, nested: true },
  // §2.304 巢狀 frame+stdcall：push ebp;mov ebp,esp;push ecx;call INNER;leave;ret / INNER add eax,[esp+4];ret 4
  { name: 'nestedframe', bytes: [0x55,0x89,0xe5,0x51,0xe8,2,0,0,0,0xc9,RET,0x03,0x44,0x24,0x04,0xc2,4,0], inline: true, nested: true },
  // §2.304 兩層巢狀：call MID; ret / MID call LEAF; inc; ret / LEAF inc; ret
  { name: 'nested2', bytes: [0xe8,1,0,0,0,RET,0xe8,2,0,0,0,0x40,RET,0x40,RET], inline: true, nested: true },
  // §2.304 條件臂巢狀 call：test cl,1; je R; call INNER; R ret / INNER inc; ret
  { name: 'condnestedcall', bytes: [0xf6,0xc1,0x01,0x74,0x06,0xe8,1,0,0,0,RET,0x40,RET], inline: true, nested: true, cond: true },
  // inner 多出口 pop 不一致（ret4/ret0）：外層巢狀 decline，但 inner call site 本身
  // 條件 inline 成立（bytes 不同、cond counters；僅 translate 因棧佈局）
  { name: 'nestedmultipop', bytes: [0xe8,1,0,0,0,RET,0xf6,0xc1,0x01,0x74,0x03,0xc2,4,0,RET], inline: true, cond: true, translateOnly: true },
  // §2.304 leaf-exit：call INNER; inc x50; ret（cont 太大追不到 ret，inner inline 後回分派）
  { name: 'nestedleaf', bytes: [0xe8, 53, 0, 0, 0, ...Array(50).fill(0x40), RET, 0x40, 0x40, RET], inline: true, nested: true },
  // §2.304 leaf-exit 條件臂：test cl,1; je R; call INNER; inc x50; R ret / INNER inc; ret
  { name: 'condnestedleaf', bytes: [0xf6,0xc1,0x01,0x74,55,0xe8,51,0,0,0,...Array(50).fill(0x40),RET,0x40,RET], inline: true, nested: true, cond: true },
  // decline：callee 遞迴 call 自己（cycle，僅 translate）
  { name: 'nestedcycle', bytes: [0xe8,0xfb,0xff,0xff,0xff,RET], inline: false, translateOnly: true },
  // §2.306 esp-neutral 白名單：fld [ebx]; fadd [ebx]; fstp [ebx+4]; inc eax; ret
  { name: 'x87callee', bytes: [0xd9,0x03,0xd8,0x03,0xd9,0x5b,0x04,0x40,RET], inline: true, neutral: true },
  // §2.306 str：mov esi,ebx; lea edi,[ebx+8]; movsb; inc eax; ret
  { name: 'strcallee', bytes: [0x89,0xde,0x8d,0x7b,0x08,0xa4,0x40,RET], inline: true, neutral: true },
  // §2.306 muldiv：mov eax,ecx; mul ecx; add eax,edx; ret
  { name: 'mulcallee', bytes: [0x89,0xc8,0xf7,0xe1,0x01,0xd0,RET], inline: true, neutral: true },
  // §2.306 cdq/bswap：mov eax,ecx; cdq; add eax,edx; bswap edx; ret
  { name: 'cdqbswap', bytes: [0x89,0xc8,0x99,0x01,0xd0,0x0f,0xca,RET], inline: true, neutral: true },
  // §2.306 pushf/popf delta 追蹤：pushfd; popfd; inc eax; ret
  { name: 'pushfpopf', bytes: [0x9c,0x9d,0x40,RET], inline: true, neutral: true },
  // §2.306 cmpxchg：mov eax,[ebx]; cmpxchg [ebx],ecx; ret
  { name: 'cmpxchgcallee', bytes: [0x8b,0x03,0x0f,0xb1,0x0b,RET], inline: true, neutral: true },
  // §2.306 sse movd 往返：movd xmm0,ecx; movd eax,xmm0; ret
  { name: 'ssecallee', bytes: [0x66,0x0f,0x6e,0xc1,0x66,0x0f,0x7e,0xc0,RET], inline: true, neutral: true },
  // §2.306 xlat/lahf/sahf：xlat; lahf; sahf; inc eax; ret
  { name: 'xlatlahf', bytes: [0xd7,0x9f,0x9e,0x40,RET], inline: true, neutral: true },
  // §2.306 decline 子因：mov esp,eax -> declineEsp_movEsp（僅 translate）
  { name: 'movespwhy', bytes: [0x89,0xc4,RET], inline: false, translateOnly: true, expectDecline: 'declineEsp_movEsp' },
  // §2.306 decline 子因：and esp,-16 -> declineEsp_aluEspAlign（僅 translate）
  { name: 'andeswhy', bytes: [0x83,0xe4,0xf0,RET], inline: false, translateOnly: true, expectDecline: 'declineEsp_aluEspAlign' },
  // §2.306 condTree 真因：test cl,1; je R; mov esp,eax; R ret -> declineCondTree_declineEsp_movEsp
  { name: 'condespwhy', bytes: [0xf6,0xc1,0x01,0x74,0x02,0x89,0xc4,RET], inline: false, translateOnly: true, expectDecline: 'declineCondTree_declineEsp_movEsp' },
  // §2.307 seg 放行：mov eax,fs:[0x2c]; add eax,ecx; mov fs:[0x30],ecx; inc eax; ret
  { name: 'segfscallee', bytes: [0x64,0xa1,0x2c,0,0,0,0x01,0xc8,0x64,0x89,0x0d,0x30,0,0,0,0x40,RET], inline: true, seg: true },
  // §2.307 seg 放行：mov edx,gs:[0x2c]; add eax,edx; mov gs:[ebx],eax; ret（ebx=DATA, gs base=DATA）
  { name: 'seggscallee', bytes: [0x65,0x8b,0x15,0x2c,0,0,0,0x01,0xd0,0x65,0x89,0x03,RET], inline: true, seg: true },
  // §2.307 seg+frame：push ebp; mov ebp,esp; mov eax,fs:[ebp+8] 形狀不成立（fs 覆寫 ebp 槽）
  // 改：push ebp; mov ebp,esp; mov eax,fs:[0x2c]; mov [ebp-4],eax; add eax,[ebp-4]; leave; ret
  { name: 'segframe', bytes: [0x55,0x89,0xe5,0x64,0xa1,0x2c,0,0,0,0x89,0x45,0xfc,0x03,0x45,0xfc,0xc9,RET], inline: true, seg: true },
];
function mkCpu(bytes, jit, enable) {
  const cpu = new X.X86Cpu(jit ? { memBytes: MEM, jit: true, threshold: 1, jitFactory: J.makeFactory() } : { memBytes: MEM });
  new Uint8Array(cpu.buf).set(bytes, PROG);
  cpu.S.fill(0); cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  if (enable) cpu.jitEnable = enable;
  cpu.maxCblocks = 96;   // 本檔的指令佈局照上限 96 設計（預設已改 48）
  return cpu;
}
function seed(cpu, seedV) {
  cpu.S[0] = seedV | 0; cpu.S[6] = (seedV * 7) | 0;
  cpu.dv.setUint32(DATA, (seedV * 13) | 0, true);
  cpu.dv.setUint32(DATA + 4, (seedV * 29) | 0, true);
}
let cases = 0, inlined = 0;
for (const v of variants) {
  const bytes = program(50, v.bytes);
  // translate 層：blocklto bytes/counters
  {
    const cpu = mkCpu(bytes, true);
    const blocks = J.collect(cpu, PROG);
    const base = { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase, protAddr: cpu.protBase, pageProt: cpu.pageProt, shared: cpu.shared, stackFloor: cpu.stackFloor, chain: !!cpu.table, tableLength: () => (cpu.table ? cpu.table.length : 0), escRecs: [] };
    const off = J.translate(blocks, PROG, { ...base, escRecs: [] });
    const bfs = {};
    const on = J.translate(blocks, PROG, { ...base, escRecs: [], jitEnable: 'blocklto', bfsStats: bfs });
    if (v.inline) {
      assert.ok(!Buffer.from(on).equals(Buffer.from(off)), v.name + ' inline bytes 應不同');
      assert.ok(bfs.blocklto.inlinedCalls >= 1 && bfs.blocklto.saved >= 1, v.name + ' inlinedCalls/saved >0');
      if (v.chain) assert.ok(bfs.blocklto.chainInlined >= 1 && bfs.blocklto.inlinedBlocks >= 2, v.name + ' chain counters');
      if (v.cond) assert.ok(bfs.blocklto.condInlined >= 1 && bfs.blocklto.retExits >= 1, v.name + ' cond counters');
      if (v.nested) assert.ok(bfs.blocklto.nestedInlined >= 1 && bfs.blocklto.nestedCalls >= 1, v.name + ' nested counters');
      if (v.neutral) assert.ok(bfs.blocklto.neutralInlined >= 1 && bfs.blocklto.neutralInstrs >= 1, v.name + ' neutral counters');
      if (v.seg) assert.ok(bfs.blocklto.segInlined >= 1 && bfs.blocklto.segInstrs >= 1, v.name + ' seg counters');
      if (v.loop) assert.ok(bfs.blocklto.loopInlined >= 1 && bfs.blocklto.loopBacks >= 1, v.name + ' loop counters');
      inlined += bfs.blocklto.inlinedCalls;
    } else {
      assert.ok(Buffer.from(on).equals(Buffer.from(off)), v.name + ' decline byte-identical');
      assert.strictEqual(bfs.blocklto.saved, 0, v.name + ' decline saved=0');
      if (v.expectDecline) assert.ok(bfs.blocklto[v.expectDecline] >= 1, v.name + ' expectDecline ' + v.expectDecline + ' got ' + JSON.stringify(bfs.blocklto));
    }
    assert.deepStrictEqual(Object.keys(bfs), ['blocklto'], v.name + ' 只計 blocklto');
  }
  if (v.translateOnly) continue;
  for (const seedV of [1, 12345, -987654, 0x7fffffff]) {
    const segSeed = (cpu) => { if (v.seg) { cpu.S[20] = DATA; cpu.S[15] = DATA; cpu.dv.setUint32(DATA + 0x2c, seedV | 0, true); } };
    const ai = mkCpu(bytes, false); seed(ai, seedV); segSeed(ai); ai.run(PROG);
    for (const enable of [null, 'blocklto']) {
      const bj = mkCpu(bytes, true, enable); seed(bj, seedV); segSeed(bj); bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), v.name + ' seed ' + seedV + ' enable ' + enable + ' 狀態');
      assert.strictEqual(bj.S[18], ai.S[18], v.name + ' PF');
      assert.strictEqual(bj.dv.getUint32(DATA, true), ai.dv.getUint32(DATA, true), v.name + ' mem');
      assert.strictEqual(bj.dv.getUint32(DATA + 0x30, true), ai.dv.getUint32(DATA + 0x30, true), v.name + ' mem30');
      cases++;
    }
  }
}
// alias 改寫返回位址：callee 以 [ebx]（ebx=esp-4 由 caller 設定）寫入 ALT 位址，
// inline 後 mismatch 必須跳 ALT（mov eax,0x1234; ret）而非 fall。
{
  const a = new W.Asm(PROG);
  a.movi('eax', 0);
  a.label('CALLER'); a.call('CALLEE');
  a.movi('eax', 0x9999); a.ret();               // fall（不應執行）
  a.label('CALLEE');
  // mov edx, ALT；mov [ebx],edx；ret —— ALT 位址以 fixup 手算：先組裝再 patch
  const calleeAt = a.here();
  a.put(0xba, 0, 0, 0, 0);                       // mov edx, imm32（patch）
  a.put(0x89, 0x13);                             // mov [ebx], edx
  a.ret();
  a.label('ALT'); a.movi('eax', 0x1234); a.ret();
  const { bytes } = a.finish();
  const alt = PROG + bytes.length - 6;           // ALT = movi(5)+ret(1) 起點
  const patched = Uint8Array.from(bytes);
  new DataView(patched.buffer).setUint32(calleeAt - PROG + 1, alt, true);
  for (const enable of [null, 'blocklto']) {
    const cpu = mkCpu(patched, true, enable);
    cpu.S[3] = ESP0 - 4;                          // ebx = [esp] 位置（call 後 esp=ESP0-4）
    cpu.run(PROG);
    assert.strictEqual(cpu.S[0], 0x1234, 'alias 改寫返回位址 enable=' + enable);
    assert.strictEqual(cpu.S[4], ESP0 + 4, 'alias esp 還原 enable=' + enable);
    cases++;
  }
  const ai = mkCpu(patched, false); ai.S[3] = ESP0 - 4; ai.run(PROG);
  assert.strictEqual(ai.S[0], 0x1234, 'alias 直譯基準');
}
// §2.303 條件臂 alias 改寫返回位址：cmp eax,0; je WRITE; inc eax; ret; WRITE mov [ebx],edx; ret
{
  const a = new W.Asm(PROG);
  a.movi('eax', 0);
  a.call('CALLEE');
  a.movi('eax', 0x9999); a.ret();
  a.label('CALLEE');
  a.put(0x83, 0xf8, 0x00, 0x74, 0x02, 0x40, RET, 0x89, 0x13, RET);
  a.label('ALT'); a.movi('eax', 0x1234); a.ret();
  const { bytes } = a.finish();
  const alt = PROG + bytes.length - 6;
  for (const enable of [null, 'blocklto']) {
    const cpu = mkCpu(bytes, true, enable);
    cpu.S[3] = ESP0 - 4; cpu.S[2] = alt;
    cpu.run(PROG);
    assert.strictEqual(cpu.S[0], 0x1234, 'cond alias 改寫 enable=' + enable);
    assert.strictEqual(cpu.S[4], ESP0 + 4, 'cond alias esp enable=' + enable);
    cases++;
  }
  const ai = mkCpu(bytes, false); ai.S[3] = ESP0 - 4; ai.S[2] = alt; ai.run(PROG);
  assert.strictEqual(ai.S[0], 0x1234, 'cond alias 直譯基準');
}
// §2.310 loop alias 改寫返回位址：mov esi,3;L dec esi;jne L;mov [ebx],edx;ret
// （ret 葉在 loop 外但經 loop 子樹；另變體 loop 內寫、exit 後 ret 葉在 loop 臂內）
{
  for (const callee of [
    [0xbe,3,0,0,0,0x4e,0x75,0xfd,0x89,0x13,RET],
    [0xbe,3,0,0,0,0x89,0x13,0x4e,0x75,0xfb,RET],
  ]) {
    const a = new W.Asm(PROG);
    a.movi('eax', 0);
    a.call('CALLEE');
    a.movi('eax', 0x9999); a.ret();
    a.label('CALLEE'); a.put(...callee);
    a.label('ALT'); a.movi('eax', 0x1234); a.ret();
    const { bytes } = a.finish();
    const alt = PROG + bytes.length - 6;
    for (const enable of [null, 'blocklto']) {
      const cpu = mkCpu(bytes, true, enable);
      cpu.S[3] = ESP0 - 4; cpu.S[2] = alt;
      cpu.run(PROG);
      assert.strictEqual(cpu.S[0], 0x1234, 'loop alias 改寫 enable=' + enable);
      assert.strictEqual(cpu.S[4], ESP0 + 4, 'loop alias esp enable=' + enable);
      cases++;
    }
    const ai = mkCpu(bytes, false); ai.S[3] = ESP0 - 4; ai.S[2] = alt; ai.run(PROG);
    assert.strictEqual(ai.S[0], 0x1234, 'loop alias 直譯基準');
  }
}
// §2.304 巢狀 inner alias 改寫 inner 返回位址：outer call INNER; mov eax,0x9999; ret
// INNER mov [ebx],edx; ret（ebx=inner [esp]）-> ALT mov eax,0x1234; ret（pop outer 返回）
{
  const a = new W.Asm(PROG);
  a.movi('eax', 0);
  a.call('CALLEE');
  a.ret();
  a.label('CALLEE');
  a.call('INNER');
  a.movi('eax', 0x9999); a.ret();
  a.label('INNER');
  a.put(0x89, 0x13); a.ret();
  a.label('ALT'); a.movi('eax', 0x1234); a.ret();
  const { bytes } = a.finish();
  const alt = PROG + bytes.length - 6;
  for (const enable of [null, 'blocklto']) {
    const cpu = mkCpu(bytes, true, enable);
    cpu.S[3] = ESP0 - 8; cpu.S[2] = alt;
    cpu.run(PROG);
    assert.strictEqual(cpu.S[0], 0x1234, 'nested alias 改寫 enable=' + enable);
    assert.strictEqual(cpu.S[4], ESP0 + 4, 'nested alias esp enable=' + enable);
    cases++;
  }
  const ai = mkCpu(bytes, false); ai.S[3] = ESP0 - 8; ai.S[2] = alt; ai.run(PROG);
  assert.strictEqual(ai.S[0], 0x1234, 'nested alias 直譯基準');
}
// §2.302 stdcall runtime：push ecx; call CALLEE(add eax,ecx; ret 4) 迴圈，esp 每圈還原
{
  const a = new W.Asm(PROG);
  a.movi('ecx', 50);
  a.label('L'); a.put(0x51); a.call('CALLEE'); a.dec('ecx'); a.jcc8(5, 'L'); a.ret();
  a.label('CALLEE'); a.put(0x01, 0xc8, 0xc2, 4, 0);
  const bytes = a.finish().bytes;
  for (const seedV of [1, 12345, -987654]) {
    const ai = mkCpu(bytes, false); seed(ai, seedV); ai.run(PROG);
    for (const enable of [null, 'blocklto']) {
      const bj = mkCpu(bytes, true, enable); seed(bj, seedV); bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'stdcall seed ' + seedV + ' enable ' + enable);
      cases++;
    }
  }
}
// §2.305 external on-demand collect：60 段 test/je/jmp 填充把 BFS 擠到
// MAX_CBLOCKS=96 上限，callAt 段的 callee（或其條件臂）被擠出複合；
// blocklto 開時 collect 第二階段整包併入小 callee CFG 並 inline，
// 預設關 collect 不含 callee（byte-identical 閘門）。大 callee／accel
// 目標照規則 decline 不併入，runtime 結果不變。
{
  const build = (callAt, calleeBytes) => {
    const a = new W.Asm(PROG);
    a.movi('eax', 0); a.movi('ecx', 1);
    for (let i = 0; i < 60; i++) {
      a.label('L' + i);
      if (i === callAt) a.call('CALLEE');
      a.put(0x85, 0xc9); a.jcc8(4, 'L' + (i + 1)); a.jcc8(-1, 'L' + (i + 1));
    }
    a.label('L60'); a.ret();
    a.label('CALLEE'); a.put(...calleeBytes);
    return { bytes: a.finish().bytes, callee: a.labels.CALLEE };
  };
  const extCases = [
    // callAt=48：callee 整包被擠出 -> extCallCollected（inc eax x2; ret，eax=2）
    { name: 'extcall', callAt: 48, callee: [0x40, 0x40, RET], counter: 'extCallCollected', eax: 2 },
    // callAt=46：callee 頭在複合、條件臂被擠出 -> extSuccCollected
    // （test cl,1; je ARM; inc; ret; ARM inc; inc; ret，ecx=1 走 fall，eax=1）
    { name: 'extsucc', callAt: 46, callee: [0xf6, 0xc1, 1, 0x74, 2, 0x40, RET, 0x40, 0x40, RET], counter: 'extSuccCollected', eax: 1 },
  ];
  for (const v of extCases) {
    const { bytes, callee } = build(v.callAt, v.callee);
    const offCpu = mkCpu(bytes, true);
    assert.ok(!J.collect(offCpu, PROG).has(callee) || v.name === 'extsucc', v.name + ' 預設關 callee 應被擠出');
    const onCpu = mkCpu(bytes, true, 'blocklto');
    const onBlocks = J.collect(onCpu, PROG);
    assert.ok(onBlocks.has(callee), v.name + ' blocklto collect 應含 callee');
    assert.ok(onCpu.stats.jitBfs.blocklto[v.counter] >= 1, v.name + ' ' + v.counter + ' counter');
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], v.eax, v.name + ' 直譯 eax');
    for (const enable of [null, 'blocklto']) {
      const bj = mkCpu(bytes, true, enable); bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), v.name + ' enable ' + enable);
      cases++;
    }
    const bj = mkCpu(bytes, true, 'blocklto'); bj.run(PROG);
    assert.ok(bj.stats.jitBfs.blocklto.inlinedCalls >= 1, v.name + ' ext collect 後應 inline');
    cases++;
  }
  // 大 callee（100 inc+ret，probe >96 指令）decline 不併入
  {
    const { bytes, callee } = build(48, [...Array(100).fill(0x40), RET]);
    const cpu = mkCpu(bytes, true, 'blocklto');
    assert.ok(!J.collect(cpu, PROG).has(callee), 'extbig 不應併入');
    assert.ok(cpu.stats.jitBfs.blocklto.extDeclineBig >= 1, 'extbig decline counter');
    const ai = mkCpu(bytes, false); ai.run(PROG);
    const bj = mkCpu(bytes, true, 'blocklto'); bj.run(PROG);
    assert.strictEqual(bj.S[0], ai.S[0], 'extbig runtime eax');
    cases++;
  }
  // §2.308 ext budget knob：budget=0 時 callee 不併入、extDeclineBudget
  // 計數、runtime 結果不變；budget 放大（16/128）照常併入並 inline。
  {
    const { bytes, callee } = build(48, [0x40, 0x40, RET]);
    const zero = mkCpu(bytes, true, 'blocklto');
    zero.ltoExtBlocks = 0; zero.ltoExtInstrs = 0;
    assert.ok(!J.collect(zero, PROG).has(callee), 'extbudget=0 不應併入');
    assert.ok(zero.stats.jitBfs.blocklto.extDeclineBudget >= 1, 'extbudget decline counter');
    const ai = mkCpu(bytes, false); ai.run(PROG);
    const zj = mkCpu(bytes, true, 'blocklto'); zj.ltoExtBlocks = 0; zj.ltoExtInstrs = 0; zj.run(PROG);
    assert.strictEqual(zj.S[0], ai.S[0], 'extbudget=0 runtime eax');
    cases++;
    const wide = mkCpu(bytes, true, 'blocklto');
    wide.ltoExtBlocks = 16; wide.ltoExtInstrs = 128;
    assert.ok(J.collect(wide, PROG).has(callee), 'extbudget=16/128 應併入');
    const wj = mkCpu(bytes, true, 'blocklto'); wj.ltoExtBlocks = 16; wj.ltoExtInstrs = 128; wj.run(PROG);
    assert.strictEqual(wj.S[0], ai.S[0], 'extbudget=16/128 runtime eax');
    assert.ok(wj.stats.jitBfs.blocklto.inlinedCalls >= 1, 'extbudget wide 應 inline');
    cases++;
  }
  // §2.309 probe cap knob：probe 收緊（instrs=1）小 callee 也
  // extDeclineBig 不併入；probe+budget 同步加倍（24/128＋16/128）
  // 大 callee（100 inc+ret）整包併入；scan=0 extDeclineProbeBudget
  // 不併入；三者 runtime 結果皆與直譯一致。
  {
    const small = build(48, [0x40, 0x40, RET]);
    const tight = mkCpu(small.bytes, true, 'blocklto');
    tight.ltoProbeInstrs = 1;
    assert.ok(!J.collect(tight, PROG).has(small.callee), 'probe instrs=1 不應併入');
    assert.ok(tight.stats.jitBfs.blocklto.extDeclineBig >= 1, 'probe tight decline counter');
    const aiS = mkCpu(small.bytes, false); aiS.run(PROG);
    const tj = mkCpu(small.bytes, true, 'blocklto'); tj.ltoProbeInstrs = 1; tj.run(PROG);
    assert.strictEqual(tj.S[0], aiS.S[0], 'probe tight runtime eax');
    cases++;
    const big = build(48, [...Array(100).fill(0x40), RET]);
    const wide = mkCpu(big.bytes, true, 'blocklto');
    wide.ltoProbeBlocks = 24; wide.ltoProbeInstrs = 128; wide.ltoProbeScan = 320;
    wide.ltoExtBlocks = 16; wide.ltoExtInstrs = 128;
    assert.ok(J.collect(wide, PROG).has(big.callee), 'probe+budget 加倍應併入大 callee');
    const aiB = mkCpu(big.bytes, false); aiB.run(PROG);
    const wj = mkCpu(big.bytes, true, 'blocklto');
    wj.ltoProbeBlocks = 24; wj.ltoProbeInstrs = 128; wj.ltoProbeScan = 320;
    wj.ltoExtBlocks = 16; wj.ltoExtInstrs = 128; wj.run(PROG);
    assert.strictEqual(wj.S[0], aiB.S[0], 'probe wide runtime eax');
    cases++;
    const noScan = mkCpu(small.bytes, true, 'blocklto');
    noScan.ltoProbeScan = 0;
    assert.ok(!J.collect(noScan, PROG).has(small.callee), 'probe scan=0 不應併入');
    assert.ok(noScan.stats.jitBfs.blocklto.extDeclineProbeBudget >= 1, 'probe scan decline counter');
    const sj = mkCpu(small.bytes, true, 'blocklto'); sj.ltoProbeScan = 0; sj.run(PROG);
    assert.strictEqual(sj.S[0], aiS.S[0], 'probe scan=0 runtime eax');
    cases++;
  }
  // §2.310 展開/MultiSite knob：maxTotal 收緊 declineSize、放寬大 callee
  // inline；maxConds=0 條件 callee declineCondDepth；multiSites 放寬多站
  // 大 callee inline、multiMinTotal 收緊 declineMultiSite。runtime 全一致。
  {
    const big = build(48, [...Array(70).fill(0x40), RET]);
    const aiB = mkCpu(big.bytes, false); aiB.run(PROG);
    const small12 = build(48, [...Array(12).fill(0x40), RET]);
    const aiS12 = mkCpu(small12.bytes, false); aiS12.run(PROG);
    const tight = mkCpu(small12.bytes, true, 'blocklto'); tight.ltoMaxTotal = 8;
    tight.run(PROG);
    assert.strictEqual(tight.S[0], aiS12.S[0], 'maxTotal tight runtime eax');
    assert.ok((tight.stats.jitBfs.blocklto.declineSize || 0) >= 1, 'maxTotal tight declineSize');
    cases++;
    const wide = mkCpu(big.bytes, true, 'blocklto');
    wide.ltoMaxTotal = 128; wide.ltoMaxBlocks = 32;
    wide.ltoProbeInstrs = 128; wide.ltoExtInstrs = 128;
    wide.run(PROG);
    assert.strictEqual(wide.S[0], aiB.S[0], 'maxTotal wide runtime eax');
    assert.ok(wide.stats.jitBfs.blocklto.inlinedCalls >= 1, 'maxTotal wide 應 inline');
    cases++;
    const cond = build(48, [0xf6,0xc1,1,0x74,2,0x40,0x40,RET]);
    const aiC = mkCpu(cond.bytes, false); aiC.run(PROG);
    const noCond = mkCpu(cond.bytes, true, 'blocklto'); noCond.ltoMaxConds = 0;
    noCond.run(PROG);
    assert.strictEqual(noCond.S[0], aiC.S[0], 'maxConds=0 runtime eax');
    assert.ok((noCond.stats.jitBfs.blocklto.declineCondDepth || 0) >= 1, 'maxConds=0 declineCondDepth');
    cases++;
    // 多站：4 個 call site 同一 12 指令 callee（預設 multiSites=2 decline）
    const a = new W.Asm(PROG);
    a.call('CALLEE'); a.call('CALLEE'); a.call('CALLEE'); a.call('CALLEE'); a.ret();
    a.label('CALLEE'); a.put(...Array(11).fill(0x40), RET);
    const msBytes = a.finish().bytes;
    const aiM = mkCpu(msBytes, false); aiM.run(PROG);
    const msDef = mkCpu(msBytes, true, 'blocklto'); msDef.ltoMultiCostCap = 0; msDef.run(PROG);   // §2.314 成本模型預設放行，knob=0 回 sites 一刀切
    assert.strictEqual(msDef.S[0], aiM.S[0], 'multiSite default runtime eax');
    assert.ok((msDef.stats.jitBfs.blocklto.declineMultiSite || 0) >= 1, 'multiSite default decline');
    cases++;
    const msWide = mkCpu(msBytes, true, 'blocklto'); msWide.ltoMultiSites = 8; msWide.run(PROG);
    assert.strictEqual(msWide.S[0], aiM.S[0], 'multiSites=8 runtime eax');
    assert.ok(msWide.stats.jitBfs.blocklto.inlinedCalls >= 1, 'multiSites=8 應 inline');
    cases++;
    const msMin = mkCpu(msBytes, true, 'blocklto'); msMin.ltoMultiMinTotal = 4; msMin.ltoMultiCostCap = 0; msMin.run(PROG);
    assert.strictEqual(msMin.S[0], aiM.S[0], 'multiMinTotal=4 runtime eax');
    assert.ok((msMin.stats.jitBfs.blocklto.declineMultiSite || 0) >= 1, 'multiMinTotal=4 decline');
    cases++;
  }
  // §2.311 chain-external side-exit：ext budget=0 使條件臂不併入複合，
  // inline 樹以 exit leaf br 回分派（舊行為整棵 declineChainExternal）。
  // 涵蓋 cond 雙路徑、jmp chain、frame esp delta、loop+exit、knob=0 回舊。
  {
    const seCases = [
      // test cl,1; jne ARM; inc; ret; ARM inc; inc; ret（ecx=1 走 ARM，eax=2）
      { name: 'se-cond-taken', callee: [0xf6,0xc1,1,0x75,2,0x40,RET,0x40,0x40,RET], eax: 2 },
      // test cl,1; je ARM; inc; ret; ARM inc; inc; ret（ecx=1 走 fall，eax=1）
      { name: 'se-cond-fall', callee: [0xf6,0xc1,1,0x74,2,0x40,RET,0x40,0x40,RET], eax: 1 },
      // push ebp;mov ebp,esp;test cl,1;jne ARM;inc;pop ebp;ret;ARM inc;inc;pop ebp;ret（eax=2, esp/ebp 還原）
      { name: 'se-frame', callee: [0x55,0x89,0xe5,0xf6,0xc1,1,0x75,3,0x40,0x5d,RET,0x40,0x40,0x5d,RET], eax: 2 },
      // mov edx,3;L dec edx;jne L;test cl,1;jne ARM;inc;ret;ARM inc;inc;ret（eax=2）
      { name: 'se-loop', callee: [0xba,3,0,0,0,0x4a,0x75,0xfd,0xf6,0xc1,1,0x75,2,0x40,RET,0x40,0x40,RET], eax: 2 },
      // 深 cond nest=2 臂 external：test cl,1;je A;test cl,2;jne ARM;inc;ret;A inc;inc;ret;ARM incx3;ret（ecx=1 走 ARM，eax=3）
      { name: 'se-deepcond', callee: [0xf6,0xc1,1,0x74,7,0xf6,0xc1,1,0x75,5,0x40,RET,0x40,0x40,RET,0x40,0x40,0x40,RET], eax: 3 },
      // 巢狀 inner 條件臂 external：call INNER;inc;ret/INNER test cl,1;jne ARM;inc;ret;ARM inc;inc;ret（eax=3）
      { name: 'se-nested', callee: [0xe8,2,0,0,0,0x40,RET,0xf6,0xc1,1,0x75,2,0x40,RET,0x40,0x40,RET], eax: 3 },
    ];
    for (const v of seCases) {
      const { bytes } = build(46, v.callee);
      const ai = mkCpu(bytes, false); ai.run(PROG);
      assert.strictEqual(ai.S[0], v.eax, v.name + ' 直譯 eax');
      for (const knob of [null, 0]) {
        const bj = mkCpu(bytes, true, 'blocklto');
        bj.ltoExtBlocks = 0; bj.ltoExtInstrs = 0;
        if (knob === 0) bj.ltoSideExit = 0;
        bj.run(PROG);
        assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), v.name + ' knob=' + knob + ' 狀態');
        const b = bj.stats.jitBfs.blocklto;
        if (knob === null) assert.ok((b.sideExits || 0) >= 1 && b.inlinedCalls >= 1, v.name + ' side-exit inline counters ' + JSON.stringify(b));
        else assert.ok((b.declineChainExternal || 0) >= 1, v.name + ' knob=0 declineChainExternal ' + JSON.stringify(b));
        cases++;
      }
    }
  }
  // §2.311 se-jmp：callee inc; jmp rel32 ARM(0x2000, SMC 頁排除於複合);
  // ARM inc; inc; ret。side-exit 後分派到 ARM 照常執行（eax=3）。
  {
    const a = new W.Asm(PROG);
    a.call('CALLEE'); a.ret();
    a.label('CALLEE'); a.put(0x40); a.jcc8(-1, 'ARM'); a.ret();
    a.label('ARM'); a.put(0x40, 0x40, RET);
    // 手工 rel32 版：call(5) ret(1) inc(1) jmp rel32(5) ret(1)，ARM 放 0x2000
    const bytes = new Uint8Array(0x1003);
    bytes.set([0xe8,1,0,0,0, RET, 0x40, 0xe9,0,0,0,0, RET], 0);
    new DataView(bytes.buffer).setInt32(8, 0x2000 - (PROG + 12), true);
    bytes.set([0x40,0x40,RET], 0x1000);
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], 3, 'se-jmp 直譯 eax');
    for (const knob of [null, 0]) {
      const bj = mkCpu(bytes, true, 'blocklto');
      bj.smcPages = new Set([2]);
      if (knob === 0) bj.ltoSideExit = 0;
      bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'se-jmp knob=' + knob + ' 狀態');
      const b = bj.stats.jitBfs.blocklto;
      if (knob === null) assert.ok((b.sideExits || 0) >= 1, 'se-jmp sideExits ' + JSON.stringify(b));
      else assert.ok((b.declineChainExternal || 0) >= 1, 'se-jmp knob=0 decline ' + JSON.stringify(b));
      cases++;
    }
  }
  // §2.311 cond 臂內巢狀 call inner side-exit（baseNest 回歸）：
  // callee test cl,1; je R; call INNER; inc; R ret /
  // INNER test cl,1; jne ARM; inc; ret; ARM inc; inc; ret（ecx=1，eax=3）
  {
    const callee = [0xf6,0xc1,1,0x74,7,0xe8,2,0,0,0,0x40,RET,0xf6,0xc1,1,0x75,2,0x40,RET,0x40,0x40,RET];
    const { bytes } = build(46, callee);
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], 3, 'se-condnested 直譯 eax');
    for (const knob of [null, 0]) {
      const bj = mkCpu(bytes, true, 'blocklto');
      bj.ltoExtBlocks = 0; bj.ltoExtInstrs = 0;
      if (knob === 0) bj.ltoSideExit = 0;
      bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'se-condnested knob=' + knob + ' 狀態');
      const b = bj.stats.jitBfs.blocklto;
      if (knob === null) assert.ok((b.sideExits || 0) >= 1, 'se-condnested sideExits ' + JSON.stringify(b));
      cases++;
    }
  }
  // §2.311 cond 臂內巢狀 alias 改寫 inner 返回位址（baseNest 回歸，舊公式
  // alias br 漏算外層 cond nest）：callee test cl,1; je R; call INNER; R ret /
  // INNER mov edx,ALT; mov [ebx],edx; ret（ebx=inner [esp]）/ ALT mov eax,0x1234; ret
  {
    const a = new W.Asm(PROG);
    a.movi('ecx', 1); a.call('CALLEE'); a.ret();
    a.label('CALLEE'); a.put(0xf6,0xc1,1); a.jcc8(4, 'R'); a.call('INNER');
    a.label('R'); a.ret();
    a.label('INNER');
    const innerAt = a.here();
    a.put(0xba,0,0,0,0, 0x89,0x13); a.ret();
    a.label('ALT'); a.movi('eax', 0x1234); a.ret();
    const { bytes } = a.finish();
    const alt = PROG + bytes.length - 6;
    const patched = Uint8Array.from(bytes);
    new DataView(patched.buffer).setUint32(innerAt - PROG + 1, alt, true);
    for (const enable of [null, 'blocklto']) {
      const cpu = mkCpu(patched, true, enable);
      cpu.S[3] = ESP0 - 8;   // ebx = inner 返回位址槽（outer call -4、inner call -4）
      cpu.run(PROG);
      assert.strictEqual(cpu.S[0], 0x1234, 'alias-condnested eax enable=' + enable);
      cases++;
    }
  }
  // §2.312 partial collect root：整包 probe Big／budget decline 時只併
  // root 單區塊、臂走 side-exit；knob=0 回 all-or-nothing；root 本身
  // accel/SMC 不併；單區塊大 callee（extbig）與 budget=0 既有案不變。
  {
    // callee test cl,1; je ARM; inc; ret; ARM 100 inc; ret（ecx=1 走 fall）
    const bigCfg = [0xf6,0xc1,1,0x74,2,0x40,RET,...Array(100).fill(0x40),RET];
    const { bytes, callee } = build(48, bigCfg);
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], 1, 'partial-bigcfg 直譯 eax');
    const on = mkCpu(bytes, true, 'blocklto');
    assert.ok(J.collect(on, PROG).has(callee), 'partial-bigcfg collect 應含 root');
    assert.ok((on.stats.jitBfs.blocklto.extPartialCollected || 0) >= 1, 'partial-bigcfg counter');
    assert.ok((on.stats.jitBfs.blocklto.extPartialFromBig || 0) >= 1, 'partial-bigcfg fromBig');
    const bj = mkCpu(bytes, true, 'blocklto'); bj.run(PROG);
    assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'partial-bigcfg runtime');
    assert.ok(bj.stats.jitBfs.blocklto.inlinedCalls >= 1, 'partial-bigcfg 應 inline root');
    cases++;
    const off = mkCpu(bytes, true, 'blocklto'); off.ltoPartialCollect = 0;
    assert.ok(!J.collect(off, PROG).has(callee), 'partial knob=0 不應併 root');
    const oj = mkCpu(bytes, true, 'blocklto'); oj.ltoPartialCollect = 0; oj.run(PROG);
    assert.strictEqual(oj.S[0], ai.S[0], 'partial knob=0 runtime eax');
    cases++;
    // 臂被取走：test al,1（eax=0）je ARM; inc; ret; ARM inc;inc;ret+填充
    const armCfg = [0xa8,1,0x74,2,0x40,RET,0x40,0x40,...Array(100).fill(0x90),RET];
    const arm = build(48, armCfg);
    const aiA = mkCpu(arm.bytes, false); aiA.run(PROG);
    assert.strictEqual(aiA.S[0], 2, 'partial-arm 直譯 eax');
    const aj = mkCpu(arm.bytes, true, 'blocklto'); aj.run(PROG);
    assert.strictEqual(Array.from(aj.S.slice(0, 12)).join(), Array.from(aiA.S.slice(0, 12)).join(), 'partial-arm side-exit runtime');
    assert.ok((aj.stats.jitBfs.blocklto.sideExits || 0) >= 1, 'partial-arm sideExits');
    cases++;
    // budget partial：extBlocks=1 整包 3 區塊 decline、root 1 區塊 fits
    const cond = build(48, [0xf6,0xc1,1,0x74,2,0x40,RET,0x40,0x40,RET]);
    const bud = mkCpu(cond.bytes, true, 'blocklto');
    bud.ltoExtBlocks = 1; bud.ltoExtInstrs = 64;
    assert.ok(J.collect(bud, PROG).has(cond.callee), 'partial-budget collect 應含 root');
    assert.ok((bud.stats.jitBfs.blocklto.extPartialFromBudget || 0) >= 1, 'partial-budget fromBudget');
    const aiC = mkCpu(cond.bytes, false); aiC.run(PROG);
    const cj = mkCpu(cond.bytes, true, 'blocklto');
    cj.ltoExtBlocks = 1; cj.ltoExtInstrs = 64; cj.run(PROG);
    assert.strictEqual(cj.S[0], aiC.S[0], 'partial-budget runtime eax');
    cases++;
    // root SMC 頁不 partial
    const smc = mkCpu(bytes, true, 'blocklto');
    smc.smcPages = new Set([(callee >>> 0) >>> 12]);
    assert.ok(!J.collect(smc, PROG).has(callee), 'partial root SMC 不應併');
    cases++;
  }
  // §2.313 partial defer claim 順序：BIGCFG（整包 3 區塊、budget
  // decline 後 partial 候選）種子先到、SMALL（整包 1 區塊）後到，
  // extBlocks=1 時立即 claim 讓 BIG root
  // 擠掉 SMALL 整包；defer 後 SMALL 整包先 claim、BIG partial 被
  // budget 擋。extBlocks=2 defer 兩者皆入（DeferredClaimed）。
  // runtime 兩序皆 eax=3（BIG inc 一次＋SMALL inc 兩次，ecx=1）。
  {
    // 直線 nop 填滿 MAX_CINSTR=4096，兩 callee 皆被 BFS 擠出、
    // 兩 call 區塊皆在複合（n=4093 掃描定版）
    const a = new W.Asm(PROG);
    a.movi('ecx', 1); a.put(...Array(4093).fill(0x90));
    a.call('BIGCFG'); a.call('SMALL'); a.ret();
    a.label('BIGCFG'); a.put(0xf6,0xc1,1,0x74,2,0x40,RET,0x40,0x40,RET);
    a.label('SMALL'); a.put(0x40,0x40,RET);
    const bytes = a.finish().bytes, big = a.labels.BIGCFG, small = a.labels.SMALL;
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], 3, 'defer 直譯 eax');
    const imm = mkCpu(bytes, true, 'blocklto');
    imm.ltoExtBlocks = 1; imm.ltoExtInstrs = 64; imm.ltoPartialDefer = 0;
    const immBlocks = J.collect(imm, PROG);
    assert.ok(immBlocks.has(big) && !immBlocks.has(small), 'defer=0 BIG root 擠掉 SMALL 整包');
    cases++;
    const def = mkCpu(bytes, true, 'blocklto');
    def.ltoExtBlocks = 1; def.ltoExtInstrs = 64;
    const defBlocks = J.collect(def, PROG);
    assert.ok(defBlocks.has(small) && !defBlocks.has(big), 'defer SMALL 整包優先於 BIG partial');
    assert.ok((def.stats.jitBfs.blocklto.extPartialDeferredDeclined || 0) >= 1, 'defer Declined counter');
    cases++;
    const def2 = mkCpu(bytes, true, 'blocklto');
    def2.ltoExtBlocks = 2; def2.ltoExtInstrs = 64;
    const def2Blocks = J.collect(def2, PROG);
    assert.ok(def2Blocks.has(small) && def2Blocks.has(big), 'defer budget=2 兩者皆入');
    assert.ok((def2.stats.jitBfs.blocklto.extPartialDeferredClaimed || 0) >= 1, 'defer Claimed counter');
    cases++;
    for (const defer of [0, 1]) {
      const bj = mkCpu(bytes, true, 'blocklto');
      bj.ltoExtBlocks = 1; bj.ltoExtInstrs = 64; bj.ltoPartialDefer = defer;
      bj.run(PROG);
      assert.strictEqual(Array.from(bj.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'defer runtime defer=' + defer);
      cases++;
    }
  }
  // §2.313 MultiSite 成本分桶 counters：同 callee 4 個 call site、
  // total=10（>8）declineMultiSite＋totalLe16＋sitesLe4 分桶；
  // 放寬 ltoMultiSites=4 後 inline（成本模型 knob 對照）。
  {
    const a = new W.Asm(PROG);
    a.movi('eax', 0);
    for (let i = 0; i < 4; i++) a.call('CALLEE');
    a.ret();
    a.label('CALLEE'); a.put(...Array(9).fill(0x40), RET);
    const bytes = a.finish().bytes;
    const ai = mkCpu(bytes, false); ai.run(PROG);
    assert.strictEqual(ai.S[0], 36, 'multisite 直譯 eax');
    const cpu = mkCpu(bytes, true, 'blocklto'); cpu.ltoMultiCostCap = 0; cpu.run(PROG);   // §2.314 knob=0 量 decline 分桶
    const b = cpu.stats.jitBfs.blocklto;
    assert.ok((b.declineMultiSite || 0) >= 1, 'multisite decline counter');
    assert.ok((b.declineMultiSite_totalLe16 || 0) >= 1, 'multisite totalLe16 桶');
    assert.ok((b.declineMultiSite_sitesLe4 || 0) >= 1, 'multisite sitesLe4 桶');
    assert.strictEqual(cpu.S[0], 36, 'multisite runtime eax');
    cases++;
    const wide = mkCpu(bytes, true, 'blocklto'); wide.ltoMultiSites = 4; wide.run(PROG);
    assert.ok((wide.stats.jitBfs.blocklto.inlinedCalls || 0) >= 1, 'multisite 放寬後 inline');
    assert.strictEqual(wide.S[0], 36, 'multisite 放寬 runtime eax');
    cases++;
  }
  // §2.314 MultiSite 成本模型 sites×total<=128（預設）：4 站
  // total=10 成本 40 放行 inline＋multiCostInlined；邊界 4×32=128
  // 放行、4×33=132 decline；3 站 total=48 成本 144 decline、
  // cap=144 放行。runtime 全與直譯一致（eax=sites×(total-1)）。
  {
    const mk = (sites, total) => {
      const a = new W.Asm(PROG); a.movi('eax', 0);
      for (let i = 0; i < sites; i++) a.call('CALLEE');
      a.ret(); a.label('CALLEE'); a.put(...Array(total - 1).fill(0x40), RET);
      return a.finish().bytes;
    };
    for (const [sites, total, cap, inline] of [[4, 10, null, true], [4, 32, null, true], [4, 33, null, false], [3, 48, null, false], [3, 48, 144, true], [4, 10, 39, false]]) {
      const bytes = mk(sites, total);
      const ai = mkCpu(bytes, false); ai.run(PROG);
      const cpu = mkCpu(bytes, true, 'blocklto');
      if (cap != null) cpu.ltoMultiCostCap = cap;
      cpu.run(PROG);
      const b = cpu.stats.jitBfs.blocklto;
      assert.strictEqual(cpu.S[0], ai.S[0], `multicost ${sites}x${total} cap=${cap} runtime eax`);
      assert.strictEqual(ai.S[0], sites * (total - 1), `multicost ${sites}x${total} 直譯 eax`);
      if (inline) assert.ok((b.multiCostInlined || 0) >= 1, `multicost ${sites}x${total} cap=${cap} 應成本放行`);
      else assert.ok((b.declineMultiSite || 0) >= 1, `multicost ${sites}x${total} cap=${cap} 應 decline`);
      cases++;
    }
  }
  // §2.319 seed hits 分桶＋門檻 knob：預設 0 行為不變（callee 併入、
  // hits=0 桶＋extProbedBlocks 計數）；門檻 1 且 hits=0 跳過 probe 不併入；
  // hits=5 達門檻照併入；runtime 門檻 999 全跳過結果與直譯一致。
  {
    const { bytes, callee } = build(48, [0x40, 0x40, RET]);
    const def = mkCpu(bytes, true, 'blocklto');
    assert.ok(J.collect(def, PROG).has(callee), 'seedhits 預設應併入');
    const db = def.stats.jitBfs.blocklto;
    assert.ok((db.extSeedHits_call_0 || 0) >= 1, 'seedhits call_0 桶');
    assert.ok((db.extProbedBlocks || 0) >= 1, 'seedhits extProbedBlocks');
    const skip = mkCpu(bytes, true, 'blocklto'); skip.ltoSeedHitsMin = 1;
    assert.ok(!J.collect(skip, PROG).has(callee), 'seedhits 門檻未達不應併入');
    assert.ok((skip.stats.jitBfs.blocklto.extSeedHitsSkip_call || 0) >= 1, 'seedhits skip counter');
    const hot = mkCpu(bytes, true, 'blocklto'); hot.ltoSeedHitsMin = 1;
    hot.hits = hot.hits || new Map(); hot.hits.set(callee, 5);
    assert.ok(J.collect(hot, PROG).has(callee), 'seedhits 達門檻應併入');
    assert.ok((hot.stats.jitBfs.blocklto.extSeedHits_call_1to9 || 0) >= 1, 'seedhits call_1to9 桶');
    const rtBytes = program(50, [0x01, 0xc8, RET]);
    const ai = mkCpu(rtBytes, false); seed(ai, 7); ai.run(PROG);
    const rt = mkCpu(rtBytes, true, 'blocklto'); rt.ltoSeedHitsMin = 999; seed(rt, 7); rt.run(PROG);
    assert.strictEqual(Array.from(rt.S.slice(0, 12)).join(), Array.from(ai.S.slice(0, 12)).join(), 'seedhits runtime 狀態');
    cases += 4;
  }
  // accel 目標排除（與 BFS 規則相同）
  {
    const { bytes, callee } = build(48, [0x40, 0x40, RET]);
    const cpu = mkCpu(bytes, true, 'blocklto');
    cpu.accel = { map: new Map([[callee, {}]]) };
    assert.ok(!J.collect(cpu, PROG).has(callee), 'extaccel 不應併入');
    assert.ok(cpu.stats.jitBfs.blocklto.extDeclineAccel >= 1, 'extaccel decline counter');
    cases++;
  }
}
console.log('x86_jit_blocklto_diff_test: ok cases=' + cases + ' inlinedCalls=' + inlined);
