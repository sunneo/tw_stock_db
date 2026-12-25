// node renderer/src/winewasm/x86_subset_test.js
// x86 子集（W1 L0 原型）的測試：直譯器 vs. 翻成 wasm 的區塊 vs. 等價 JS。
// 只證明子集的正確性，不代表完整 x86。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const MEM = 1 << 20;          // 1 MiB 客體記憶體
const PROG = 0x1000;          // 程式放在這裡
const ESP0 = 0x8000;          // 堆疊頂；[ESP0] 放 HALT 當返回位址
const DATA = 0x4000;          // 資料區（ebx 指向這裡）
let ok = 0;
const check = (cond, msg) => { assert.ok(cond, msg); ok++; };

function mkCpu(jit, threshold) {
  return new X.X86Cpu({ memBytes: MEM, jit, threshold, jitFactory: jit ? J.makeFactory() : null });
}
// §2.270 op 覆蓋靜態檢查：x86_jit 用到的 op.* 必須都在 wasm_emit op 表內
// （i64_ge_u 漏加曾讓含 fsqrt 的 340+ 區塊全編譯失敗、靜默 fallback 直譯）。
{
  const fs = require('fs'), path = require('path');
  const jitSrc = fs.readFileSync(path.join(__dirname, 'x86_jit.js'), 'utf8');
  const emitOp = require('./wasm_emit.js').op;
  const used = [...new Set([...jitSrc.replace(/\/\/.*$/gm, '').matchAll(/(?<!['\w.])op\.(\w+)/g)].map((m) => m[1]))];
  const missing = used.filter((n) => !(n in emitOp));
  check(missing.length === 0, 'op coverage: x86_jit op.* 全在 wasm_emit 表內，缺 ' + missing.join(','));
}
function load(cpu, addr, bytes) { new Uint8Array(cpu.buf).set(bytes, addr); }
function prep(cpu, regs) {
  for (let i = 0; i < 8; i++) cpu.S[i] = (regs && regs[i] !== undefined ? regs[i] : 0) | 0;
  cpu.S[4] = ESP0;
  for (let i = 8; i < 12; i++) cpu.S[i] = 0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
}
// 狀態比對：不含燃料槽（slot 14）——它是計數器，直譯與翻譯扣的時機不同（見 x86_subset.js 的 FUEL_SLOT）
function stateOf(cpu) { const a = Array.from(cpu.S); a[14] = 0; for (let i = 101; i <= 116; i++) a[i] = 0; return a; }   // slot 101..116 = m64 mirror（§2.208，僅 mirrorOut 維護，inline 不更新）
// 比對用的記憶體視窗（程式、資料、堆疊）
function windowOf(cpu) { return Array.from(new Uint8Array(cpu.buf, 0x0f00, 0x9000 - 0x0f00)); }

// 小隨機數（xorshift32），結果可重現
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
const SPECIAL = [0, 1, -1, 0x7fffffff, -0x80000000, 0x7ffffffe, -0x7fffffff, 2, 0x10000, 255];

// ---------- 1. 已知值的旗標真值表（直譯器） ----------
function flagsFor(bytes, eax, ebx) {
  const c = mkCpu(false);
  load(c, PROG, bytes.concat([0xc3]));
  prep(c, [eax, 0, 0, ebx]);
  c.run(PROG);
  return { eax: c.S[0], ZF: c.S[8], SF: c.S[9], CF: c.S[10], OF: c.S[11] };
}
let f;
f = flagsFor([0x01, 0xd8], 0x7fffffff, 1);             // add eax,ebx
check(f.eax === (0x80000000 | 0) && f.ZF === 0 && f.SF === 1 && f.CF === 0 && f.OF === 1, 'add 0x7fffffff+1 flags');
f = flagsFor([0x01, 0xd8], -1, 1);                    // -1 + 1
check(f.eax === 0 && f.ZF === 1 && f.SF === 0 && f.CF === 1 && f.OF === 0, 'add -1+1 flags');
f = flagsFor([0x39, 0xd8], 0, 1);                     // cmp eax,ebx: 0-1
check(f.ZF === 0 && f.SF === 1 && f.CF === 1 && f.OF === 0, 'cmp 0,1 flags');
f = flagsFor([0x39, 0xd8], -0x80000000, 1);           // 0x80000000 - 1
check(f.ZF === 0 && f.SF === 0 && f.CF === 0 && f.OF === 1, 'cmp INT_MIN,1 flags (OF)');
f = flagsFor([0x4b], 0, 0);                            // dec ebx（ebx=0 → -1）
check(f.ZF === 0 && f.SF === 1 && f.OF === 0, 'dec 0 flags');
f = flagsFor([0x40], 0x7fffffff, 0);                   // inc eax overflow
check(f.eax === (0x80000000 | 0) && f.OF === 1 && f.SF === 1, 'inc INT_MAX flags (OF)');

// ---------- 2. 求和迴圈：直譯 vs JIT vs 等價 JS ----------
// mov eax,0 ; mov ecx,n ; loop: add eax,ecx ; dec ecx ; cmp ecx,0 ; jne loop ; ret
function sumBytes(n) {
  const bytes = [0xb8, 0, 0, 0, 0, 0xb9, n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const loopStart = PROG + bytes.length;                  // add 的位址
  bytes.push(0x01, 0xc8, 0x49, 0x83, 0xf9, 0x00);         // add eax,ecx ; dec ecx ; cmp ecx,0
  const jneAt = PROG + bytes.length;
  bytes.push(0x75, (loopStart - (jneAt + 2)) & 255);     // jne loop（rel8）
  bytes.push(0xc3);
  return bytes;
}

function refSum(n) {
  let eax = 0, ecx = n | 0;
  do { eax = (eax + ecx) | 0; ecx = (ecx - 1) | 0; } while (ecx !== 0);
  return eax;
}

{
  const N = 1000;
  const bytes = sumBytes(N);
  const a = mkCpu(false);
  const b = mkCpu(true, 2);
  load(a, PROG, bytes); load(b, PROG, bytes);
  prep(a); prep(b);
  const ea = a.run(PROG), eb = b.run(PROG);
  check(ea === eb && eb === 0xdeadbee0 >>> 0, 'sum: 結束位址（直譯＝JIT＝HALT）');
  check(JSON.stringify(stateOf(a)) === JSON.stringify(stateOf(b)), 'sum: CPU 狀態直譯＝JIT');
  check(JSON.stringify(windowOf(a)) === JSON.stringify(windowOf(b)), 'sum: 記憶體直譯＝JIT');
  check(a.S[0] === refSum(N) && a.S[1] === 0, 'sum: EAX＝JS 參考（' + refSum(N) + '）');
  check(a.S[8] === 1 && a.S[9] === 0 && a.S[10] === 0 && a.S[11] === 0, 'sum: 結尾旗標 ZF=1 其餘 0');
  check(b.stats.compiled >= 1 && b.stats.jitCalls >= 1, 'sum: JIT 確實有編譯並被呼叫');
}

// ---------- 3. 寫記憶體的迴圈（mov [ebx],eax） ----------
function storeBytes(n) {
  const bytes = [0xb8, 0, 0, 0, 0,                                      // mov eax,0
    0xbb, 0x00, 0x20, 0, 0,                                              // mov ebx,0x2000
    0xb9, n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; // mov ecx,n
  const loopStart = PROG + bytes.length;
  bytes.push(0x01, 0xc8);                // add eax,ecx
  bytes.push(0x89, 0x03);                // mov [ebx],eax
  bytes.push(0x49);                      // dec ecx
  bytes.push(0x83, 0xf9, 0x00);          // cmp ecx,0
  const jneAt = PROG + bytes.length;
  bytes.push(0x75, (loopStart - (jneAt + 2)) & 255);
  bytes.push(0xc3);
  return bytes;
}
{
  const N = 777;
  const bytes = storeBytes(N);
  const a = mkCpu(false), b = mkCpu(true, 2);
  load(a, PROG, bytes); load(b, PROG, bytes);
  prep(a); prep(b);
  a.run(PROG); b.run(PROG);
  check(a.dv.getInt32(0x2000, true) === refSum(N), 'store loop: [0x2000] 直譯＝JS 參考');
  check(b.dv.getInt32(0x2000, true) === a.dv.getInt32(0x2000, true), 'store loop: [0x2000] JIT＝直譯');
  check(JSON.stringify(windowOf(a)) === JSON.stringify(windowOf(b)), 'store loop: 記憶體視窗直譯＝JIT');
  check(JSON.stringify(stateOf(a)) === JSON.stringify(stateOf(b)), 'store loop: CPU 狀態直譯＝JIT');
}

// ---------- 4. 逐指令隨機對拍：直譯 vs JIT（threshold=1，第一次就翻） ----------
function fuzzOp(name, bytes, iters, opts) {
  opts = opts || {};
  const a = mkCpu(false), b = mkCpu(true, 1);
  load(a, PROG, bytes); load(b, PROG, bytes);
  const r = rng(0x9e3779b9 ^ name.length * 7919);
  const pick = () => (r() & 1) ? SPECIAL[r() % SPECIAL.length] : (r() | 0);
  for (let i = 0; i < iters; i++) {
    const regs = [pick(), pick(), pick(), pick(), 0, pick(), pick(), pick()];
    if (opts.mem) regs[3] = DATA + 4 * (r() % 16);      // ebx 指向資料區
    // 資料區亂數（兩邊相同）
    for (let k = 0; k < 64; k++) { const v = r() | 0; a.dv.setInt32(DATA + 4 * k, v, true); b.dv.setInt32(DATA + 4 * k, v, true); }
    prep(a, regs); prep(b, regs);
    const ea = a.run(PROG), eb = b.run(PROG);
    if (ea !== eb || JSON.stringify(stateOf(a)) !== JSON.stringify(stateOf(b)) ||
        JSON.stringify(windowOf(a)) !== JSON.stringify(windowOf(b))) {
      assert.fail(name + ' 第 ' + i + ' 次不一致 regs=' + JSON.stringify(regs) +
        ' interp=' + JSON.stringify(stateOf(a)) + ' jit=' + JSON.stringify(stateOf(b)));
    }
  }
  check(b.stats.compiled > 0, name + ': 有實際編譯成 wasm');
  return b.stats.compiled;
}

const ALU_OPS = {
  'add eax,ebx': [0x01, 0xd8],
  'cmp eax,ebx': [0x39, 0xd8],
  'and eax,ebx': [0x21, 0xd8],   // G1：PF 的來源（jp／jnp）
  'or eax,ebx': [0x09, 0xd8],
  'xor eax,ebx': [0x31, 0xd8],
  'test eax,ebx': [0x85, 0xd8],
  'shl al,3': [0xc0, 0xe0, 0x03],          // G2：8 位元移位（直譯）
  'sar al,1': [0xd0, 0xf8],
  'shr bl,cl': [0xd2, 0xeb],
  'rol al,3': [0xc0, 0xc0, 0x03],
  'ror ah,5': [0xc0, 0xcc, 0x05],
  'test ax,imm16': [0x66, 0xf7, 0xc0, 0x34, 0x12],   // G2：16 位元 test 立即數
  'and ax,bx': [0x66, 0x21, 0xd8],
  'not ax': [0x66, 0xf7, 0xd0],            // 16 位元 unary（JIT unary16Gx）
  'neg ax': [0x66, 0xf7, 0xd8],
  'add eax,-1': [0x83, 0xc0, 0xff],
  'sub eax,5': [0x83, 0xe8, 0x05],
  'cmp eax,-128': [0x83, 0xf8, 0x80],
  'inc eax': [0x40],
  'dec ebx': [0x4b],
  'mov eax,ebx': [0x89, 0xd8],
};
for (const k of Object.keys(ALU_OPS)) fuzzOp(k, ALU_OPS[k].concat([0xc3]), 300);

// mov 讀寫記憶體
fuzzOp('mov eax,[ebx]', [0x8b, 0x03, 0xc3], 300, { mem: true });
fuzzOp('mov [ebx],ecx', [0x89, 0x0b, 0xc3], 300, { mem: true });

// 以旗標結尾的分支：prefix ; jcc +5 ; mov ecx,1 ; ret
const PREFIXES = [[0x39, 0xd8], [0x01, 0xd8], [0x83, 0xe8, 0x05], [0x83, 0xc0, 0xff], [0x40], [0x4b], [0x21, 0xd8]];
for (const pre of PREFIXES) {
  for (const jcc of [0x74, 0x75, 0x7a, 0x7b]) {   // je jne jp jnp
    const bytes = pre.concat([jcc, 0x05, 0xb9, 1, 0, 0, 0, 0xc3]);
    fuzzOp('branch ' + pre.map((x) => x.toString(16)).join(' ') + ' j' + jcc.toString(16), bytes, 200);
  }
}

// ---------- 5. 不支援的指令要丟出，不默默錯 ----------
{
  const c = mkCpu(false);
  load(c, PROG, [0xd9, 0x08, 0xc3]);           // d9 /1 記憶體形式：保留編碼，未支援
  prep(c);
  assert.throws(() => c.run(PROG), /unsupported opcode 0xd9/);
  ok++;
}

// G2：jecxz（ECX＝0 才跳）與 ret imm16（返回後多加 imm16）逐指令對拍
fuzzOp('jecxz', [0xe3, 0x05, 0xb9, 1, 0, 0, 0, 0xc3], 300);
fuzzOp('ret 4', [0xc2, 0x04, 0x00], 200);

// ---------- 6. G1：16 位元運算元（66 前綴）與奇偶旗標 PF（slot 18） ----------
{
  // add ax,bx：只改低 16 位元；0x0003 的 1 個數為 2（偶數）→ PF＝1；SF＝bit15＝0；ZF＝0
  const c = mkCpu(false);
  load(c, PROG, [0x66, 0x01, 0xd8, 0xc3]);
  prep(c, [0xabcd0001 | 0, 0, 0, 2, 0, 0, 0, 0]);   // eax, ecx, edx, ebx
  c.run(PROG);
  check(c.S[0] === (0xabcd0003 | 0) && c.S[18] === 1 && c.S[9] === 0 && c.S[8] === 0, 'add ax,bx：高 16 位元保留、PF 由低 8 位元算');
  ok++;
}
{
  // and eax,ebx：結果 1 → 1 個數為奇數 → PF＝0；結果 3 → 偶數 → PF＝1
  const c1 = mkCpu(false); load(c1, PROG, [0x21, 0xd8, 0xc3]); prep(c1, [1, 0, 0, 1, 0, 0, 0, 0]); c1.run(PROG);
  check(c1.S[18] === 0 && c1.S[0] === 1, 'and eax,ebx（結果 1）：PF＝0');
  const c2 = mkCpu(false); load(c2, PROG, [0x21, 0xd8, 0xc3]); prep(c2, [3, 0, 0, 3, 0, 0, 0, 0]); c2.run(PROG);
  check(c2.S[18] === 1 && c2.S[0] === 3, 'and eax,ebx（結果 3）：PF＝1');
  ok += 2;
}
{
  // mov ax,0x1234：只寫低 16 位元；mov ax,[ebx] 的 16 位元讀取
  const c = mkCpu(false);
  load(c, PROG, [0x66, 0xb8, 0x34, 0x12, 0xc3]);
  prep(c, [0xffff0000 | 0, 0, 0, 0, 0, 0, 0, 0]);
  c.run(PROG);
  check(c.S[0] === (0xffff1234 | 0), 'mov ax,imm16：只改低 16 位元');
  ok++;
}

// ---------- 7. SSE movd（66 0F6E／66 0F7E）：rm 是 GPR，不是 xmm ----------
// Notepad++ unordered_map grow 用 movd xmm0,eax; cvtdq2pd; cvtpd2ps 把 (size+1) 轉 float；
// 先前 66 0F6E 把 rm 當 xmm 讀，xmm0 保留舊垃圾值，reserve 因此拋 std::length_error。
{
  const c = mkCpu(false);
  load(c, PROG, [
    0xb8, 2, 0, 0, 0,          // mov eax,2
    0x66, 0x0f, 0x6e, 0xc0,    // movd xmm0,eax
    0xf3, 0x0f, 0xe6, 0xc0,    // cvtdq2pd xmm0,xmm0
    0x66, 0x0f, 0x5a, 0xc0,    // cvtpd2ps xmm0,xmm0
    0x66, 0x0f, 0x7e, 0xc1,    // movd ecx,xmm0
    0xc3,
  ]);
  prep(c);
  c.S[32] = 0x4d9e0000 | 0; c.S[33] = 0x4e83b933 | 0; c.S[34] = -1; c.S[35] = -1;   // xmm0 舊垃圾值
  c.run(PROG);
  check(c.S[1] === (0x40000000 | 0), 'movd xmm0,eax 後轉 float(2.0)，movd ecx,xmm0 讀回位元');
  check(c.S[33] === 0 && c.S[34] === 0 && c.S[35] === 0, 'cvtpd2ps 高 lane 清零');
}


// ---------- 8. SSE 整數 lane／搬移類 JIT inline：直譯 vs JIT 隨機對拍 ----------
// XMM lane 與資料區都亂數（兩邊相同）；ebx 指向資料區。JIT 必須真的編譯且 escape 為 0，
// 否則只是逃脫回直譯器、對拍必然一致，證明不了 inline 語意。
function sseFuzz(name, bytes, iters) {
  const a = mkCpu(false), b = mkCpu(true, 1);
  load(a, PROG, bytes.concat([0xc3])); load(b, PROG, bytes.concat([0xc3]));
  const r = rng(0x51ab3 ^ name.length * 104729);
  for (let i = 0; i < (iters || 100); i++) {
    const regs = [r() | 0, r() | 0, r() | 0, DATA + 16 * (r() % 8), 0, r() | 0, r() | 0, r() | 0];
    const xmm = Array.from({ length: 32 }, () => r() | 0);
    const data = Array.from({ length: 64 }, () => r() | 0);
    for (const c of [a, b]) {
      prep(c, regs);
      for (let k = 0; k < 32; k++) c.S[32 + k] = xmm[k];
      for (let k = 0; k < 64; k++) c.dv.setInt32(DATA + 4 * k, data[k], true);
    }
    a.run(PROG); b.run(PROG);
    const sa = stateOf(a), sb = stateOf(b);
    let bad = sa.some((v, k) => v !== sb[k]);
    for (let k = 0; k < 64 && !bad; k++) bad = a.dv.getInt32(DATA + 4 * k, true) !== b.dv.getInt32(DATA + 4 * k, true);
    if (bad) assert.fail(name + ' 第 ' + i + ' 次不一致 interp=' + JSON.stringify(sa) + ' jit=' + JSON.stringify(sb));
  }
  check(b.stats.compiled > 0 && !(b.stats.escape > 0) && b.stats.failed.length === 0,
        name + ': JIT inline（compiled>0、escape=0、failed=0）');
}
const SSE_OPS = {
  'xorps xmm0,xmm0': [0x0f, 0x57, 0xc0],
  'xorps xmm1,xmm2': [0x0f, 0x57, 0xca],
  'xorpd xmm3,[ebx]': [0x66, 0x0f, 0x57, 0x1b],
  'andps xmm0,xmm1': [0x0f, 0x54, 0xc1],
  'andnps xmm0,[ebx]': [0x0f, 0x55, 0x03],
  'orps xmm2,xmm2': [0x0f, 0x56, 0xd2],
  'movups xmm0,[ebx]': [0x0f, 0x10, 0x03],
  'movups [ebx],xmm1': [0x0f, 0x11, 0x0b],
  'movaps xmm4,xmm5': [0x0f, 0x28, 0xe5],
  'movdqa xmm0,[ebx]': [0x66, 0x0f, 0x6f, 0x03],
  'movdqu [ebx],xmm0': [0xf3, 0x0f, 0x7f, 0x03],
  'movss xmm0,[ebx]': [0xf3, 0x0f, 0x10, 0x03],
  'movss xmm0,xmm1': [0xf3, 0x0f, 0x10, 0xc1],
  'movss [ebx],xmm2': [0xf3, 0x0f, 0x11, 0x13],
  'movsd xmm0,[ebx]': [0xf2, 0x0f, 0x10, 0x03],
  'movsd xmm1,xmm0': [0xf2, 0x0f, 0x10, 0xc8],
  'movsd [ebx],xmm0': [0xf2, 0x0f, 0x11, 0x03],
  'movq xmm0,[ebx]': [0x0f, 0x6f, 0x03],
  'movq [ebx],xmm0': [0x66, 0x0f, 0xd6, 0x03],
  'movq xmm1,xmm2': [0xf3, 0x0f, 0x7e, 0xca],
  'movd xmm0,eax': [0x66, 0x0f, 0x6e, 0xc0],
  'movd xmm0,[ebx]': [0x66, 0x0f, 0x6e, 0x03],
  'movd ecx,xmm0': [0x66, 0x0f, 0x7e, 0xc1],
  'movd [ebx],xmm1': [0x66, 0x0f, 0x7e, 0x0b],
  'paddd xmm0,xmm1': [0x66, 0x0f, 0xfe, 0xc1],
  'psubd xmm2,[ebx]': [0x66, 0x0f, 0xfa, 0x13],
  'pcmpgtd xmm0,xmm0': [0x66, 0x0f, 0x66, 0xc0],
  'pcmpeqd xmm1,[ebx]': [0x66, 0x0f, 0x76, 0x0b],
  'pxor xmm0,xmm0': [0x66, 0x0f, 0xef, 0xc0],
  'pandn xmm3,xmm4': [0x66, 0x0f, 0xdf, 0xdc],
  'unpcklps xmm0,xmm0': [0x0f, 0x14, 0xc0],
  'unpckhpd xmm1,[ebx]': [0x66, 0x0f, 0x15, 0x0b],
  'punpckldq xmm0,xmm1': [0x66, 0x0f, 0x62, 0xc1],
  'punpckhqdq xmm2,xmm2': [0x66, 0x0f, 0x6d, 0xd2],
  'shufps xmm0,xmm1,0x1b': [0x0f, 0xc6, 0xc1, 0x1b],
  'shufpd xmm0,[ebx],1': [0x66, 0x0f, 0xc6, 0x03, 0x01],
  'pshufd xmm0,xmm0,0xe4': [0x66, 0x0f, 0x70, 0xc0, 0xe4],
  'movsldup xmm1,[ebx]': [0xf3, 0x0f, 0x12, 0x0b],
  'movshdup xmm1,xmm2': [0xf3, 0x0f, 0x16, 0xca],
  'movddup xmm0,[ebx]': [0x66, 0x0f, 0x12, 0x03],
  'movlps xmm0,[ebx]': [0x0f, 0x12, 0x03],
  'movhlps xmm1,xmm2': [0x0f, 0x12, 0xca],
  'movhps xmm0,[ebx]': [0x0f, 0x16, 0x03],
  'movlhps xmm1,xmm1': [0x0f, 0x16, 0xc9],
  'movlps [ebx],xmm1': [0x0f, 0x13, 0x0b],
  'movhps [ebx],xmm1': [0x0f, 0x17, 0x0b],
  'movmskps eax,xmm1': [0x0f, 0x50, 0xc1],
  'movmskpd ecx,xmm2': [0x66, 0x0f, 0x50, 0xca],
  'pmovmskb eax,xmm0': [0x66, 0x0f, 0xd7, 0xc0],
  // 典型 std::string／vector 清零序列（Notepad++ top escape 形狀）
  'xorps+movups seq': [0x0f, 0x57, 0xc0, 0x0f, 0x11, 0x03, 0x0f, 0x10, 0x43, 0x10, 0x0f, 0x11, 0x43, 0x20],
};
for (const k of Object.keys(SSE_OPS)) sseFuzz(k, SSE_OPS[k]);

// ---------- 9. bt 記憶體位元字串＋comis／ucomis JIT inline ----------
// bt 記憶體形式：暫存器偏移可為負、可跨字（位址跟著移動）；comis 隨機位元多半是 NaN，
// 另加定向值（相等、±0、NaN、±inf、次正規）驗 ZF／PF／CF。兩者都要求 escape＝0。
function btFuzz(name, bytes, iters) {
  const a = mkCpu(false), b = mkCpu(true, 1);
  load(a, PROG, bytes.concat([0xc3])); load(b, PROG, bytes.concat([0xc3]));
  const r = rng(0xb17 ^ name.length * 31337);
  for (let i = 0; i < (iters || 200); i++) {
    const off = (r() % 257) - 64;                    // -64..192：跨字、負偏移都涵蓋
    const regs = [off, off, r() | 0, DATA + 0x40, 0, r() | 0, r() | 0, r() | 0];
    const data = Array.from({ length: 64 }, () => r() | 0);
    const fl = [r() & 1, r() & 1, r() & 1, r() & 1, r() & 1];   // ZF SF CF OF PF 預置，驗「只寫 CF」
    for (const c of [a, b]) {
      prep(c, regs);
      c.S[8] = fl[0]; c.S[9] = fl[1]; c.S[10] = fl[2]; c.S[11] = fl[3]; c.S[18] = fl[4];
      for (let k = 0; k < 64; k++) c.dv.setInt32(DATA + 4 * k, data[k], true);
    }
    a.run(PROG); b.run(PROG);
    const sa = stateOf(a), sb = stateOf(b);
    let bad = sa.some((v, k) => v !== sb[k]);
    for (let k = 0; k < 64 && !bad; k++) bad = a.dv.getInt32(DATA + 4 * k, true) !== b.dv.getInt32(DATA + 4 * k, true);
    if (bad) assert.fail(name + ' 第 ' + i + ' 次不一致 off=' + off +
      ' interp=' + JSON.stringify(sa) + ' jit=' + JSON.stringify(sb));
  }
  check(b.stats.compiled > 0 && !(b.stats.escape > 0) && b.stats.failed.length === 0,
        name + ': JIT inline（compiled>0、escape=0、failed=0）');
}
btFuzz('bt [ebx],eax', [0x0f, 0xa3, 0x03]);
btFuzz('bts [ebx],eax', [0x0f, 0xab, 0x03]);
btFuzz('btr [ebx],ecx', [0x0f, 0xb3, 0x0b]);       // ecx＝off（regs[1]）
btFuzz('btc [ebx],eax', [0x0f, 0xbb, 0x03]);
btFuzz('bt [ebx],7', [0x0f, 0xba, 0x23, 7]);
btFuzz('bts [ebx],31', [0x0f, 0xba, 0x2b, 31]);
btFuzz('btr [ebx+16],0', [0x0f, 0xba, 0x73, 16, 0]);   // mod=01 disp8、/6
btFuzz('btc [ebx],13', [0x0f, 0xba, 0x3b, 13]);
{
  // 定向：bt [ebx],eax，eax＝-1 → 位址 DATA+0x40-4、bit31
  for (const jit of [false, true]) {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0x0f, 0xa3, 0x03, 0xc3]);
    prep(c, [-1, 0, 0, DATA + 0x40, 0, 0, 0, 0]);
    c.dv.setInt32(DATA + 0x3c, -0x80000000, true);
    c.run(PROG);
    check(c.S[10] === 1, 'bt [ebx],-1：跨字負偏移讀到 bit31（jit=' + jit + '）');
  }
}
for (const k of ['comisd xmm0,xmm1', 'comisd xmm0,[ebx]', 'ucomisd xmm2,[ebx]',
                 'comiss xmm1,xmm2', 'comiss xmm0,[ebx]', 'ucomiss xmm0,xmm0']) {
  sseFuzz(k, {
    'comisd xmm0,xmm1': [0x66, 0x0f, 0x2f, 0xc1],
    'comisd xmm0,[ebx]': [0x66, 0x0f, 0x2f, 0x03],
    'ucomisd xmm2,[ebx]': [0x66, 0x0f, 0x2e, 0x13],
    'comiss xmm1,xmm2': [0x0f, 0x2f, 0xca],
    'comiss xmm0,[ebx]': [0x0f, 0x2f, 0x03],
    'ucomiss xmm0,xmm0': [0x0f, 0x2e, 0xc0],
  }[k]);
}
{
  // 定向 comisd／comiss：[a, b, ZF, PF, CF]（SF、OF 恆 0）；直譯與 JIT 都要中
  const dv = new DataView(new ArrayBuffer(8));
  const bits64 = (v) => { dv.setFloat64(0, v, true); return [dv.getInt32(0, true), dv.getInt32(4, true)]; };
  const bits32 = (v) => { dv.setFloat32(0, v, true); return dv.getInt32(0, true); };
  const cases = [
    [1.5, 2.5, 0, 0, 1], [2.5, 1.5, 0, 0, 0], [1.5, 1.5, 1, 0, 0],
    [0, -0, 1, 0, 0], [-0, 0, 1, 0, 0], [NaN, 1, 1, 1, 1], [1, NaN, 1, 1, 1],
    [Infinity, Infinity, 1, 0, 0], [-Infinity, Infinity, 0, 0, 1],
    [5e-324, 0, 0, 0, 0], [0, 5e-324, 0, 0, 1], [-1.5, -2.5, 0, 0, 0],
  ];
  for (const [va, vb, zf, pf, cf] of cases) {
    for (const jit of [false, true]) {
      const c = mkCpu(jit, 1);
      load(c, PROG, [0x66, 0x0f, 0x2f, 0xc1, 0xc3]);   // comisd xmm0,xmm1
      prep(c); c.S[9] = 1; c.S[11] = 1;                  // SF、OF 預置 1，驗被清零
      const [a0, a1] = bits64(va), [b0, b1] = bits64(vb);
      c.S[32] = a0; c.S[33] = a1; c.S[36] = b0; c.S[37] = b1;
      c.run(PROG);
      check(c.S[8] === zf && c.S[18] === pf && c.S[10] === cf && c.S[9] === 0 && c.S[11] === 0,
        'comisd ' + va + ' vs ' + vb + ' 旗標（jit=' + jit + '）');
      const c2 = mkCpu(jit, 1);
      load(c2, PROG, [0x0f, 0x2f, 0xc1, 0xc3]);          // comiss xmm0,xmm1
      prep(c2); c2.S[9] = 1; c2.S[11] = 1;
      // 5e-324 是 f64 最小次正規，轉 f32 會 underflow 成 0；comiss 改用 f32 最小次正規
      const fa = va === 5e-324 ? 1.4e-45 : va, fb = vb === 5e-324 ? 1.4e-45 : vb;
      c2.S[32] = bits32(fa); c2.S[36] = bits32(fb);
      c2.run(PROG);
      check(c2.S[8] === zf && c2.S[18] === pf && c2.S[10] === cf && c2.S[9] === 0 && c2.S[11] === 0,
        'comiss ' + va + ' vs ' + vb + ' 旗標（jit=' + jit + '）');
    }
  }
}

{
  // push esp 存遞減前的值（§2.110：JIT 先遞減再存來源會得到 esp-4，WinQuake 遞迴中點指標偏移 4 而爆堆疊）
  for (const jit of [false, true]) {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0x54, 0x58, 0xc3]);   // push esp; pop eax; ret
    prep(c);
    c.run(PROG);
    check(c.S[0] === ESP0 && c.S[4] === ESP0 + 4, 'push esp 存遞減前的值（jit=' + jit + '）');
  }
}

{
  // x87 PC=24 fast path（§2.111）：CW=0x0c3f（WinQuake：PC24、RC 向零、全遮罩）下
  // fld/fmul/fxch/fistp 與 fsubr 符號；結果須與 BigInt 精確路徑逐位元相同（差分測試另行驗證）
  for (const jit of [false, true]) {
    const c = mkCpu(jit, 1);
    const code = [
      0xc7, 0x05, 0x00, 0x40, 0, 0, 0x3f, 0x0c, 0, 0,   // mov [0x4000], 0x0c3f
      0xd9, 0x2d, 0x00, 0x40, 0, 0,                     // fldcw [0x4000]
      0xd9, 0x05, 0x10, 0x40, 0, 0,                     // fld dword [0x4010]  (1.5)
      0xd9, 0x05, 0x14, 0x40, 0, 0,                     // fld dword [0x4014]  (2.25)
      0xd8, 0xc9,                                       // fmul st1            -> 3.375
      0xd9, 0xc0,                                       // fld st0
      0xd8, 0x35, 0x10, 0x40, 0, 0,                     // fdiv dword [0x4010] -> 2.25
      0xdb, 0x1d, 0x20, 0x40, 0, 0,                     // fistp [0x4020]      -> 2（向零）
      0xdb, 0x1d, 0x24, 0x40, 0, 0,                     // fistp [0x4024]      -> 3
      0xd9, 0x05, 0x10, 0x40, 0, 0,                     // fld 1.5
      0xd9, 0x05, 0x14, 0x40, 0, 0,                     // fld 2.25
      0xd8, 0xe9,                                       // fsubr st1 = 1.5-2.25 = -0.75
      0xd9, 0x1d, 0x28, 0x40, 0, 0,                     // fstp dword [0x4028]
      0xdd, 0xd8,                                       // fstp st0（丟棄 1.5）
      0xdd, 0xd8,                                       // fstp st0（丟棄最初的 1.5）
      0xc3,
    ];
    load(c, PROG, code);
    prep(c);
    c.dv.setFloat32(0x4010, 1.5, true);
    c.dv.setFloat32(0x4014, 2.25, true);
    c.run(PROG);
    check(c.dv.getInt32(0x4020, true) === 2, 'x87 PC24 fdiv/fistp 向零（jit=' + jit + '）');
    check(c.dv.getInt32(0x4024, true) === 3, 'x87 PC24 fmul/fistp（jit=' + jit + '）');
    check(c.dv.getFloat32(0x4028, true) === -0.75, 'x87 PC24 fsubr 符號（jit=' + jit + '）');
    check(c.fpu.cw === 0x0c3f && ((c.fpu.sw >> 11) & 7) === 0, 'x87 PC24 堆疊平衡（jit=' + jit + '）');
  }
}


// ---------- x87 PC24 JIT inline 差分（§2.147）：隨機資料 × RC 0..3，直譯 vs JIT 全狀態 ----------
{
  const N = 300, OUT = 0x6000;
  const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x60, 0, 0, 0xb9, N & 255, (N >> 8) & 255, 0, 0];
  const loopAt = PROG + code.length;
  code.push(0xd9, 0x03, 0xd9, 0x43, 0x04, 0xd8, 0xc9, 0xd9, 0x43, 0x08, 0xd8, 0xc1, 0xd9, 0xc9,
    0xd8, 0x23, 0xd8, 0x73, 0x04, 0xd8, 0x53, 0x08, 0xdf, 0xe0, 0x89, 0x42, 0x04, 0xd9, 0x1a,
    0xdd, 0xd8, 0xdd, 0xd8, 0xd9, 0x03, 0xd9, 0x43, 0x04, 0xde, 0xc9, 0xd9, 0x43, 0x08, 0xde, 0xc1,
    0xd9, 0x5a, 0x08, 0xd9, 0x03, 0xd8, 0x3b, 0xd9, 0x5a, 0x0c, 0x83, 0xc3, 0x10, 0x83, 0xc2, 0x10, 0x49);
  const jneAt = PROG + code.length;
  code.push(0x75, (loopAt - (jneAt + 2)) & 255, 0xc3);
  const special = [0, -0, 1, -1, 1.5, -2.25, 1e-30, 1e30, 3.4028235e38, 1.17549435e-38, 1e-45, -1e-45, 123456.789, 0.1, -0.1, 65536, 1 / 3];
  const runX = (jit, rc, seed) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, code);
    const r = rng(seed);
    for (let i = 0; i < N * 4; i++) {
      const v = (r() % 3 === 0) ? special[r() % special.length]
        : (r() / 4294967296 - 0.5) * Math.pow(2, (r() % 61) - 30);
      c.dv.setFloat32(DATA + 4 * i, v, true);
    }
    prep(c);
    c.fpu = { cw: 0x003f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return JSON.stringify([stateOf(c), Array.from(new Uint8Array(c.buf, OUT, N * 16)),
      c.fpu.cw, c.fpu.sw, c.fpu.tw, c.fpu.regs.map(x => [x.se, String(x.m)])]);
  };
  for (let rc = 0; rc < 4; rc++) for (const seed of [1, 42, 777, 20261218])
    check(runX(false, rc, seed) === runX(true, rc, seed), 'x87 PC24 inline 差分 rc=' + rc + ' seed=' + seed);
}


// ---------- x87 PC53 f64 JIT inline 差分（§2.149）：arith/fcom/fild/fist64/frndint/fsqrt/轉換 ----------
// ebx->in(128B: a f32@0,b f32@4,x f64@8,y f64@16,i32@24,cw53@28,cw24@30,big f64@32,tiny f64@40)
{
  const N = 200, DATA53 = 0x10000, OUT53 = 0x20000;
  const seq = [
    0xd9,0x6b,28, 0xd9,0x03, 0xd8,0x4b,4, 0xdd,0x43,8, 0xde,0xc1, 0xdd,0x43,16,
    0xd9,0xc9, 0xd8,0xf1, 0xdc,0xd1, 0xdf,0xe0, 0x89,0x02, 0xdd,0x5a,8,
    0xd9,0xfa, 0xd9,0xfc, 0xdf,0x7a,16, 0xdb,0x43,24, 0xd9,0x43,4, 0xd8,0xe9,
    0xd9,0x52,24, 0xdb,0x5a,28, 0xdd,0x43,32, 0xd8,0x0b, 0xdd,0x5a,32,
    0xd9,0xe0, 0xd9,0xe1, 0xdd,0xd8, 0xdd,0x43,40, 0xd9,0x03, 0xd8,0x7b,4,
    0xd8,0xd9, 0xdf,0xe0, 0x89,0x42,40, 0xdd,0x5a,48, 0xd9,0xc0, 0xde,0xc1,
    0xd9,0x5a,56, 0xd9,0x6b,30, 0xd9,0x03, 0xd8,0x43,4, 0xd9,0x5a,60,
    0xdd,0x43,8, 0xdc,0x63,16, 0xdd,0x5a,64, 0xdb,0xe3,
  ];
  const code = [0xbb,0,0,1,0, 0xba,0,0,2,0, 0xb9,N&255,(N>>8)&255,0,0];
  const loopAt = PROG + code.length;
  code.push(...seq, 0x81,0xc3,0x80,0,0,0, 0x81,0xc2,0x80,0,0,0, 0x49, 0x74,0x05);
  const jmpAt = PROG + code.length;
  const rel = loopAt - (jmpAt + 5);
  code.push(0xe9, rel&255,(rel>>8)&255,(rel>>16)&255,(rel>>24)&255, 0xc3);
  const special53 = [0,-0,1,-1,1.5,-2.25,123456.789,0.1,-0.1,65536,1/3,2.5,-2.5,0.5,-0.5,1e9,-1e9,3.4028235e38,1e-30];
  const run53 = (jit, rc, seed) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, code);
    const r = rng(seed), dv = c.dv;
    for (let i = 0; i < N; i++) {
      const base = DATA53 + 128 * i;
      const a = (r() % 3 === 0) ? special53[r() % special53.length] : (r() / 4294967296 - 0.5) * Math.pow(2, (r() % 41) - 20);
      const b = (r() % 4 === 0) ? special53[r() % special53.length] : (r() / 4294967296 - 0.5) * Math.pow(2, (r() % 21) - 10);
      dv.setFloat32(base, a, true); dv.setFloat32(base + 4, b, true);
      dv.setFloat64(base + 8, (r() / 4294967296 - 0.5) * Math.pow(2, (r() % 81) - 40), true);
      dv.setFloat64(base + 16, Math.abs((r() / 4294967296 - 0.5) * Math.pow(2, (r() % 81) - 40)) + 0.001, true);
      dv.setInt32(base + 24, r() | 0, true);
      dv.setUint16(base + 28, 0x023f | (rc << 10), true);
      dv.setUint16(base + 30, 0x003f | (rc << 10), true);
      dv.setFloat64(base + 32, (r() % 2 ? 1 : -1) * 1e300, true);
      dv.setFloat64(base + 40, (r() % 2 ? 1 : -1) * 1e-300, true);
    }
    prep(c);
    c.fpu = { cw: 0x003f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    const S = stateOf(c); for (let i = 84; i <= 100; i++) S[i] = 0;
    return JSON.stringify([S, Array.from(new Uint8Array(c.buf, OUT53, N * 128)),
      c.fpu.cw, c.fpu.sw, c.fpu.tw, c.fpu.regs.map(x => [x.se, String(x.m), x.mant24])]);
  };
  for (const rc of [0, 1]) for (const seed of [1, 20261218])
    check(run53(false, rc, seed) === run53(true, rc, seed), 'x87 PC53 inline 差分 rc=' + rc + ' seed=' + seed);
}

// ---------- x87 fsin/fcos f64 多項式 inline（§2.205，僅 x87Pc64As53 近似層） ----------
// fldcw PC64; loop: fld m64[ebx]; fsin; fstp m64[edx]; fld m64[ebx]; fcos; fstp m64[edx+8]; ebx+=8; edx+=16
{
  const vals217 = [0, -0, 0.5, -2.7, 3.141592653589793, 6.283185307179586, 31.9, -31.9, 276.0, 5000, 1e300];
  const runSin = (jit, approx) => {
    const c = mkCpu(jit, 1);
    if (approx) c.x87Pc64As53 = true;
    const code = [0xbb,0,0x40,0,0, 0xba,0,0x41,0,0, 0xb9,vals217.length,0,0,0, 0xd9,0x6b,0x60];
    const loopAt = PROG + 0x800 + code.length;   // 避開前面測試在 PROG 的區塊位址（tcache 跨實例）
    code.push(0xdd,0x03, 0xd9,0xfe, 0xdd,0x1a, 0xdd,0x03, 0xd9,0xff, 0xdd,0x5a,8,
              0x83,0xc3,8, 0x83,0xc2,16, 0x49);
    const rel = loopAt - (PROG + 0x800 + code.length + 2);
    code.push(0x75, rel & 255, 0xdf,0xe0, 0xc3);
    load(c, PROG + 0x800, code);
    vals217.forEach((v, i) => c.dv.setFloat64(DATA + 8 * i, v, true));
    c.dv.setUint16(DATA + 96, 0x033f, true);   // PC64 RC0 例外全遮罩
    prep(c);
    c.fpu = { cw: 0x033f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x800);
    const out = vals217.map((v, i) => [c.dv.getFloat64(DATA + 0x100 + 16 * i, true),
                                        c.dv.getFloat64(DATA + 0x100 + 16 * i + 8, true)]);
    return { out, sw: c.S[0] & 0xffff };
  };
  const approx217 = runSin(true, true), exact217 = runSin(false, false), jitExact217 = runSin(true, false);
  vals217.forEach((v, i) => {
    if (Math.abs(v) <= 4096) {
      check(Math.abs(approx217.out[i][0] - Math.sin(v)) <= 2e-15, 'fsin approx ' + v);
      check(Math.abs(approx217.out[i][1] - Math.cos(v)) <= 2e-15, 'fcos approx ' + v);
    } else {
      // |x|>4096 gate 擋下走 escape：與直譯器逐位元相同（1e300 為 C2 超範圍原值）
      check(approx217.out[i][0] === exact217.out[i][0] && approx217.out[i][1] === exact217.out[i][1], 'fsin/fcos escape ' + v);
    }
    check(jitExact217.out[i][0] === exact217.out[i][0] && jitExact217.out[i][1] === exact217.out[i][1], 'fsin/fcos 旗標關 exact ' + v);
  });
  check((approx217.sw & 0x400) !== 0, 'fsin 1e300 C2 超範圍旗標');
}

// ---------- x87 fsin/fcos PC24 捨入 inline（§2.207，WinQuake gameplay cw=0x0c3f PC24+RC trunc） ----------
// 同 §2.205 形狀，cw=PC24 x RC0..3；結果須等於 round24(sin/cos, RC) 且 esc=0（證明 inline 非直譯）
{
  const vals219 = [0.5, -2.7, 3.0, 31.9];
  const r24 = (x, rc) => {
    if (rc === 0) return Math.fround(x);
    const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, x);
    let b = dv.getBigUint64(0);
    if ((b & 0x1fffffffn) !== 0n && ((rc === 1 && x < 0) || (rc === 2 && x > 0))) b += 1n << 29n;
    dv.setBigUint64(0, b & ~0x1fffffffn); return dv.getFloat64(0);
  };
  for (let rc = 0; rc < 4; rc++) {
    const cw = 0x003f | (rc << 10);   // PC24 + RC + 例外全遮罩
    const c = mkCpu(true, 1); c.x87Pc64As53 = true;
    const code = [0xbb,0,0x40,0,0, 0xba,0,0x41,0,0, 0xb9,vals219.length,0,0,0, 0xd9,0x6b,0x60];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdd,0x03, 0xd9,0xfe, 0xdd,0x1a, 0xdd,0x03, 0xd9,0xff, 0xdd,0x5a,8,
              0x83,0xc3,8, 0x83,0xc2,16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xdf,0xe0, 0xc3);
    load(c, PROG + 0x900, code);
    vals219.forEach((v, i) => c.dv.setFloat64(DATA + 8 * i, v, true));
    c.dv.setUint16(DATA + 96, cw, true);
    prep(c);
    c.fpu = { cw, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    vals219.forEach((v, i) => {
      check(c.dv.getFloat64(DATA + 0x100 + 16 * i, true) === r24(Math.sin(v), rc), 'fsin PC24 rc=' + rc + ' v=' + v);
      check(c.dv.getFloat64(DATA + 0x100 + 16 * i + 8, true) === r24(Math.cos(v), rc), 'fcos PC24 rc=' + rc + ' v=' + v);
    });
    check(!(c.stats.escape > 0), 'fsin/fcos PC24 inline esc=0 rc=' + rc);
  }
}


// ---------- x87 fist64 exact 80 位元 inline（§2.208，m64 mirror；WinQuake _ftol cw=0x0f3f） ----------
// fld tbyte（exact-80，本身 escape）; fistpll：結果須等於 BigInt roundToInt 且 esc 只剩 fld 的次數（證明 fist64 inline）
{
  const vals220 = [   // [neg, e, m64]
    [0, 0, 0x8000000000000001n], [1, 0, 0xc000000000000001n], [0, 10, 0xffffffffffffffffn],
    [1, 62, 0xffffffffffffffffn], [0, 61, 0x8000000000000000n], [0, -1, 0xc000000000000000n],
    [1, -2, 0xa000000000000001n], [0, -63, 0xffffffffffffffffn], [1, -63, 0x8000000000000000n],
  ];
  const expect220 = (neg, e, m, rc) => {
    const sh = BigInt(63 - e), keep = sh >= 64n ? 0n : m >> sh;
    const rem = sh >= 64n ? m : m & ((1n << sh) - 1n), half = 1n << (sh - 1n);
    let up = false;
    if (rem !== 0n) { if (rc === 0) up = rem > half || (rem === half && (keep & 1n) === 1n); else if (rc === 1) up = !!neg; else if (rc === 2) up = !neg; }
    const mag = keep + (up ? 1n : 0n); return neg ? -mag : mag;
  };
  for (let rc = 0; rc < 4; rc++) {
    const cw = 0x033f | (rc << 10);   // PC64 + RC + 例外全遮罩
    const c = mkCpu(true, 1);
    const code = [0xbb,0,0x40,0,0, 0xba,0,0x41,0,0, 0xb9,vals220.length,0,0,0, 0xd9,0x6b,0xf0];   // fldcw [ebx-16]（vals 佔 DATA..+144，勿與 cw 重疊）
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb,0x2b, 0xdf,0x3a, 0x83,0xc3,16, 0x83,0xc2,8, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xdf,0xe0, 0xc3);
    load(c, PROG + 0x900, code);
    vals220.forEach((v, i) => {
      c.dv.setBigUint64(DATA + 16 * i, v[2], true);
      c.dv.setUint16(DATA + 16 * i + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
    });
    c.dv.setUint16(DATA - 16, cw, true);
    prep(c);
    c.fpu = { cw, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    vals220.forEach((v, i) => {
      check(c.dv.getBigInt64(DATA + 0x100 + 8 * i, true) === expect220(v[0], v[1], v[2], rc),
        'fist64 exact rc=' + rc + ' e=' + v[1] + ' m=' + v[2].toString(16));
    });
    const fistEsc220 = J.report(c).escapes.filter(e => e.desc.includes('b=df reg=7')).reduce((s, e) => s + e.hits, 0);
    check(fistEsc220 === 0, 'fist64 exact inline hits=0 rc=' + rc + ' hits=' + fistEsc220);   // 全 inline（fld tbyte 部分 f64 精確 inline、部分 escape）
  }
}

// ---------- x87 m64 運算元 hi word 不被 loadRegOp 覆寫（§2.149 回歸） ----------
// fld m64 0; fcom m64 2.5 -> C0（lt）；fld m64 1.5; fmul m64 2.5; fstp m64 -> 3.75
{
  const runM64 = (jit) => {
    const c = mkCpu(jit, 1);
    const code = [
      0xbb, 0x00, 0x40, 0x00, 0x00,          // mov ebx, DATA(0x4000)
      0xd9, 0x6b, 40,                        // fldcw [ebx+40] (PC53)
      0xdd, 0x43, 8,                         // fld m64 [ebx+8] = 0
      0xdc, 0x53, 16,                        // fcom m64 [ebx+16] = 2.5
      0xdf, 0xe0,                            // fnstsw ax
      0xdd, 0xd8,                            // fstp st0
      0xdd, 0x43, 24,                        // fld m64 [ebx+24] = 1.5
      0xdc, 0x4b, 16,                        // fmul m64 [ebx+16] = 2.5
      0xdd, 0x5b, 32,                        // fstp m64 [ebx+32]
      0xc3,
    ];
    load(c, PROG, code);
    c.dv.setFloat64(DATA + 8, 0, true);
    c.dv.setFloat64(DATA + 16, 2.5, true);
    c.dv.setFloat64(DATA + 24, 1.5, true);
    c.dv.setUint16(DATA + 40, 0x023f, true);
    prep(c);
    c.fpu = { cw: 0x003f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return [c.S[0] & 0xffff, c.dv.getFloat64(DATA + 32, true)];
  };
  const ri = runM64(false), rj = runM64(true);
  check((ri[0] & 0x4500) === 0x0100 && ri[1] === 3.75, 'x87 m64 fcom/arith 直譯基準 C0/3.75');
  check(JSON.stringify(ri) === JSON.stringify(rj), 'x87 m64 hi word JIT=直譯（fcom lt、fmul 3.75）');
}


// ---------- fld64 gate exp11 偶數不 escape（§2.152 回歸）＋PC24 mem64 arith ----------
// fld64 gate 的 exp11 條件未正規化時，TK & exp11 在 exp11 偶數（2.5 的 1024）歸零全 escape。
{
  const runCase = (jit, cw, x, opBytes, y) => {
    const c = mkCpu(jit, 1);
    const code = [
      0xbb, 0x00, 0x40, 0x00, 0x00,          // mov ebx, DATA
      0xd9, 0x6b, 28,                        // fldcw [ebx+28]
      0xdd, 0x43, 8,                         // fld m64 [ebx+8] = x
      ...opBytes,
      0xdf, 0xe0,                            // fnstsw ax
      0x66, 0x89, 0x43, 36,                  // mov [ebx+36], ax
      0xdd, 0x5b, 40,                        // fstp m64 [ebx+40]
      0xc3,
    ];
    load(c, PROG, code);
    c.dv.setFloat64(DATA + 8, x, true);
    c.dv.setFloat64(DATA + 16, y, true);
    c.dv.setUint16(DATA + 28, cw, true);
    prep(c);
    c.fpu = { cw: 0x003f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return { sw: c.dv.getUint16(DATA + 36, true), out: c.dv.getFloat64(DATA + 40, true), esc: c.stats.escape || 0 };
  };
  // floor helper 形狀：cw=0x173f（PC64 RC1）、fld 2.5（exp11=1024 偶數）；frndint；fstp
  const fl = runCase(true, 0x173f, 2.5, [0xd9, 0xfc], 0);
  check(fl.out === 2 && fl.esc === 0, 'fld64 exp11 偶數 inline 不 escape（floor 2.5=2）');
  // PC24 mem64 arith：fsub/fadd/fmul/fdiv/fsubr/fdivr × RC0/2/3，JIT=直譯且不 escape
  const ops = [[0xdc, 0x63, 16], [0xdc, 0x43, 16], [0xdc, 0x4b, 16], [0xdc, 0x73, 16], [0xdc, 0x6b, 16], [0xdc, 0x7b, 16]];
  for (const rc of [0, 2, 3]) for (const op of ops)
    for (const [x, y] of [[1.1, 0.3], [-1.1, 0.3], [1, Math.pow(2, -24) + Math.pow(2, -53)], [123456.789, 0.001], [0.3, 1.1]]) {
      const cw = 0x003f | (rc << 10);
      const ri = runCase(false, cw, x, op, y), rj = runCase(true, cw, x, op, y);
      check(ri.out === rj.out && (ri.sw & 0x2120) === (rj.sw & 0x2120) && rj.esc === 0,
        'PC24 mem64 arith rc' + rc + ' op' + op[1].toString(16) + ' ' + x + '/' + y + ' JIT=直譯不 escape');
    }
}


// ---------- fld1/fldz＋DA/DE 整數 arith/com＋PC24 m32/reg FPATH2（§2.153）----------
{
  const runC = (jit, cw, code, setup) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0xbb, 0x00, 0x40, 0x00, 0x00, 0xd9, 0x6b, 32, ...code,
      0xdf, 0xe0, 0x66, 0x89, 0x43, 36, 0xdd, 0x5b, 40, 0xc3]);
    c.dv.setUint16(DATA + 32, cw, true);
    if (setup) setup(c);
    prep(c);
    c.fpu = { cw: 0x003f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return { sw: c.dv.getUint16(DATA + 36, true), out: c.dv.getFloat64(DATA + 40, true), esc: c.stats.escape || 0 };
  };
  const eq = (a, b) => (a.out === b.out || (Number.isNaN(a.out) && Number.isNaN(b.out))) && (a.sw & 0x2120) === (b.sw & 0x2120);
  // fld1/fldz inline 不 escape；fldpi 走 escape 但結果同直譯
  for (const [name, code, want] of [['fld1', [0xd9, 0xe8], 1], ['fldz', [0xd9, 0xee], 0]]) {
    const rj = runC(true, 0x023f, code, null), ri = runC(false, 0x023f, code, null);
    check(rj.out === want && rj.esc === 0 && eq(ri, rj), name + ' inline=' + want + ' 不 escape');
  }
  { const rj = runC(true, 0x023f, [0xd9, 0xeb], null), ri = runC(false, 0x023f, [0xd9, 0xeb], null);
    check(eq(ri, rj), 'fldpi escape 結果同直譯'); }
  // fld1 後 fiadd m32 大整數（>2^24）PC53/PC24
  const fiOps = [[0xda, 0x43, 24], [0xda, 0x4b, 24], [0xda, 0x63, 24], [0xda, 0x6b, 24], [0xda, 0x73, 24], [0xda, 0x7b, 24]];
  for (const cw of [0x023f, 0x003f, 0x083f, 0x0c3f, 0x033f])   // PC53rc0 / PC24 rc0,2,3 / PC64（escape）
    for (const op of fiOps)
      for (const [x, y] of [[1.1, 16777217], [-2.5, -3], [0.3, 1000000007], [123.456, 7]]) {
        const setup = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setInt32(DATA + 24, y, true); };
        const code = [0xdd, 0x43, 8, ...op];
        const ri = runC(false, cw, code, setup), rj = runC(true, cw, code, setup);
        check(eq(ri, rj) && (cw === 0x033f || rj.esc === 0),
          'fiArith cw' + cw.toString(16) + ' op' + op[1].toString(16) + ' ' + x + '/' + y + ' JIT=直譯');
      }
  // DE m16 fiadd/fisubr/ficom/ficomp
  for (const op of [[0xde, 0x43, 28], [0xde, 0x6b, 28], [0xde, 0x53, 28], [0xde, 0x5b, 28]])
    for (const [x, y] of [[1.5, -2], [0.3, 30000]]) {
      const setup = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setInt16(DATA + 28, y, true); };
      const code = [0xdd, 0x43, 8, ...op];
      const ri = runC(false, 0x023f, code, setup), rj = runC(true, 0x023f, code, setup);
      check(eq(ri, rj) && rj.esc <= 1, 'DE m16 op' + op[1].toString(16) + ' ' + x + '/' + y + ' JIT=直譯（ficomp 後 fstp 空堆疊可 escape 1）');
    }
  // DA ficom/ficomp
  for (const op of [[0xda, 0x53, 24], [0xda, 0x5b, 24]])
    for (const [x, y] of [[1.5, 2], [2.5, 2], [2, 2]]) {
      const setup = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setInt32(DATA + 24, y, true); };
      const code = [0xdd, 0x43, 8, ...op];
      const ri = runC(false, 0x023f, code, setup), rj = runC(true, 0x023f, code, setup);
      check((ri.sw & 0x4500) === (rj.sw & 0x4500) && rj.esc <= 1, 'ficom op' + op[1].toString(16) + ' ' + x + '/' + y + '（ficomp 後 fstp 空堆疊可 escape 1）');
    }
  // PC24 arithMem m32 mantNeg（fld m64 1.1 後 fadd/fmul/fsub/fdiv m32）rc0/2/3 不 escape
  for (const cw of [0x003f, 0x083f, 0x0c3f])
    for (const op of [[0xd8, 0x43, 16], [0xd8, 0x4b, 16], [0xd8, 0x63, 16], [0xd8, 0x73, 16], [0xd8, 0x6b, 16], [0xd8, 0x7b, 16]]) {
      const setup = (c) => { c.dv.setFloat64(DATA + 8, 1.1, true); c.dv.setFloat32(DATA + 16, 0.3, true); };
      const code = [0xdd, 0x43, 8, ...op];
      const ri = runC(false, cw, code, setup), rj = runC(true, cw, code, setup);
      check(eq(ri, rj) && rj.esc === 0, 'PC24 m32 mantNeg cw' + cw.toString(16) + ' op' + op[1].toString(16));
    }
  // PC24 arithReg mantNeg（fld 0.3; fld 1.1; fop st1）rc0/2/3 不 escape
  for (const cw of [0x003f, 0x083f, 0x0c3f])
    for (const op of [0xc1, 0xc9, 0xe1, 0xe9, 0xf1, 0xf9]) {
      const setup = (c) => { c.dv.setFloat64(DATA + 8, 1.1, true); c.dv.setFloat64(DATA + 16, 0.3, true); };
      const code = [0xdd, 0x43, 16, 0xdd, 0x43, 8, 0xd8, op];
      const ri = runC(false, cw, code, setup), rj = runC(true, cw, code, setup);
      check(eq(ri, rj) && rj.esc === 0, 'PC24 reg mantNeg cw' + cw.toString(16) + ' op' + op.toString(16));
    }
}

// ---------- §2.154 翻譯快取：同碼命中、改碼 miss、結果一致 ----------
{
  const store = new Map();
  const cache = { get: (k) => store.get(k) || null, put: (k, v) => store.set(k, v) };
  const base = sumBytes(100);
  const runCached = (mut) => {
    const c = mkCpu(true, 1);
    c.translationCache = cache; c.patternDiag = true;
    const b = base.slice(); if (mut) b[1] = 50;   // mov eax,50（改碼）
    load(c, PROG, b); prep(c); c.run(PROG); return c;
  };
  const c1 = runCached(false);
  check(c1.S[0] === refSum(100) && store.size >= 1 && (c1.stats.tcacheMisses || 0) >= 1, 'tcache 冷啟 miss+put 且結果正確');
  const c2 = runCached(false);
  check(c2.S[0] === refSum(100) && (c2.stats.tcacheHits || 0) >= 1, 'tcache 同碼命中且結果正確');
  check(c2.blockPatterns && c2.blockPatterns.get(PROG) && c2.blockPatterns.get(PROG).seq.length > 0, 'patternDiag 記錄指令序列');
  const missesBefore = c2.stats.tcacheMisses || 0;
  const c3 = runCached(true);
  check(c3.S[0] === 50 + refSum(100) && (c3.stats.tcacheMisses || 0) >= 1, 'tcache 改碼 miss（binary hash 區分）且結果正確');
  check(missesBefore === 0, 'tcache 暖啟全命中無 miss');
}
// ---------- §2.159 SMC 生成碼 JIT：patch imm 後全位元組驗證失效重編、不發佈串接 ----------
{
  const c = mkCpu(true, 1);
  // mov eax,10; add eax,1; ret
  load(c, PROG, [0xb8, 10, 0, 0, 0, 0x83, 0xc0, 1, 0xc3]);
  prep(c); c.run(PROG);
  check(c.S[0] === 11 && c.blocks.get(PROG), 'SMC 測試冷啟 JIT 結果正確');
  new Uint8Array(c.buf)[PROG + 1] = 20;   // patch mov imm（生成碼變體）
  prep(c); c.run(PROG);
  check(c.S[0] === 21, 'SMC patch mov imm 後不執行舊區塊');
  check(c.smcPages && c.smcPages.has(PROG >>> 12), 'SMC 頁已標記');
  prep(c); c.run(PROG);   // threshold 已累積：SMC 頁應能 JIT（全驗證），不再永遠直譯
  const blk = c.blocks.get(PROG);
  check(c.S[0] === 21 && blk && blk.smcFull === true && (c.stats.smcJitCompiles || 0) >= 1, 'SMC 頁區塊以 smcFull 全驗證 JIT');
  const slot = c.slotIdx.get(PROG);
  check(slot === undefined || c.table.get(slot) === null, 'SMC 區塊未發佈串接/返回快取（dynChain 不繞過驗證）');
  new Uint8Array(c.buf)[PROG + 7] = 5;    // patch 非首、非分支指令 imm（add eax,5）
  prep(c); c.run(PROG);
  check(c.S[0] === 25, 'SMC patch 非分支 imm 被全位元組驗證抓到');
  prep(c); c.run(PROG);
  check(c.S[0] === 25 && c.blocks.get(PROG) && c.blocks.get(PROG).smcFull === true, 'SMC 變體重編後結果正確');
}
// ---------- §2.165 XLAT（Diablo 載入後 palette 查表） ----------
{
  for (const jit of [false, true]) {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0xd7, 0xc3]);                    // xlat; ret
    new Uint8Array(c.buf)[DATA + 0x42] = 0x9a;      // 表[0x42] = 0x9a
    prep(c, [0x12345642, 0, 0, DATA]);              // eax 低位元組 0x42、ebx=表基底
    c.run(PROG);
    check(c.S[0] === 0x1234569a, 'XLAT AL=[EBX+AL] 且保留 EAX 高位元組 jit=' + jit);
  }
}
// ---------- 2.165 LOOP family (Diablo load: unsupported opcode 0xe2) ----------
{
  for (const jit of [false, true]) {
    let c = mkCpu(jit, 1);
    load(c, PROG, [0x40, 0xe2, 0xfd, 0xc3]);       // inc eax; loop -3; ret
    prep(c, [0, 3, 0, DATA]);
    c.run(PROG);
    check(c.S[0] === 3 && c.S[1] === 0, 'LOOP counts ECX down to 0 jit=' + jit);
    c = mkCpu(jit, 1);
    load(c, PROG, [0x40, 0xe0, 0xfd, 0xc3]);       // inc eax; loopne -3; ret (ZF=0 after inc)
    prep(c, [0, 4, 0, DATA]);
    c.run(PROG);
    check(c.S[0] === 4 && c.S[1] === 0, 'LOOPNE continues while ZF=0 jit=' + jit);
    c = mkCpu(jit, 1);
    load(c, PROG, [0x40, 0xe1, 0xfd, 0xc3]);       // inc eax; loope -3; ret (ZF=0 exits)
    prep(c, [0, 4, 0, DATA]);
    c.run(PROG);
    check(c.S[0] === 1 && c.S[1] === 3, 'LOOPE exits when ZF=0 jit=' + jit);
  }
}

// ---------- §2.176 fild m64／fnstsw m16／fxam／fcompp JIT inline（Diablo x87 逃脫大頭）----------
{
  const runD = (jit, code, setup) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0xbb, 0x00, 0x40, 0x00, 0x00, ...code, 0xc3]);
    if (setup) setup(c);
    prep(c);
    c.fpu = { cw: 0x023f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return { swMem: c.dv.getUint16(DATA + 36, true), out: c.dv.getFloat64(DATA + 40, true),
             sw: c.fpu.sw, tw: c.fpu.tw, esc: c.stats.escape || 0 };
  };
  // fild m64 [ebx]；fxam；fnstsw [ebx+36]；fstp m64 [ebx+40]
  const fildCode = [0xdf, 0x6b, 0, 0xd9, 0xe5, 0xdd, 0x7b, 36, 0xdd, 0x5b, 40];
  for (const v of [0n, 1n, -1n, 1234567890123n, -987654321098n, 9007199254740992n, -9007199254740992n]) {
    const s = (c) => c.dv.setBigInt64(DATA, v, true);
    const ri = runD(false, fildCode, s), rj = runD(true, fildCode, s);
    check(rj.out === Number(v) && rj.swMem === ri.swMem && rj.sw === ri.sw && rj.tw === ri.tw && rj.esc === 0,
      'fild64+fxam+fnstswMem ' + v + ' JIT=直譯不 escape sw=' + rj.swMem.toString(16));
  }
  for (const v of [9007199254740993n, (1n << 60n) + 123n, -(1n << 63n)]) {   // >2^53：gate escape、結果同直譯
    const s = (c) => c.dv.setBigInt64(DATA, v, true);
    const ri = runD(false, fildCode, s), rj = runD(true, fildCode, s);
    check(rj.out === ri.out && rj.swMem === ri.swMem && rj.esc >= 1, 'fild64 大值 ' + v + ' escape 同直譯');
  }
  // fcompp：fld x；fld y；fcompp；fnstsw [ebx+36]（雙彈後 top 回 0、tw 全空）
  const fcomppCode = [0xdd, 0x43, 8, 0xdd, 0x43, 16, 0xde, 0xd9, 0xdd, 0x7b, 36];
  for (const [x, y] of [[1.5, 2.5], [2.5, 1.5], [2.5, 2.5], [-1, 1], [0, -0]]) {
    const s = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setFloat64(DATA + 16, y, true); };
    const ri = runD(false, fcomppCode, s), rj = runD(true, fcomppCode, s);
    check(rj.swMem === ri.swMem && rj.sw === ri.sw && rj.tw === 0xffff && rj.esc === 0,
      'fcompp ' + x + ' vs ' + y + ' JIT=直譯雙彈不 escape');
  }
}


// ---------- §2.177 ftst／fscale／fld tbyte／fstp tbyte JIT inline（數學庫逃脫）----------
{
  const runE = (jit, code, setup) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, [0xbb, 0x00, 0x40, 0x00, 0x00, ...code, 0xc3]);
    if (setup) setup(c);
    prep(c);
    c.fpu = { cw: 0x023f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG);
    return { swMem: c.dv.getUint16(DATA + 36, true), out: c.dv.getFloat64(DATA + 40, true),
             sw: c.fpu.sw, tw: c.fpu.tw, esc: c.stats.escape || 0,
             t80: Array.from(new Uint8Array(c.buf, DATA + 48, 10)) };
  };
  // ftst：fld m64 [ebx+8]；ftst；fnstsw [ebx+36]
  for (const x of [1.5, -1.5, 0, -0, 1e-300, -1e300]) {
    const s = (c) => c.dv.setFloat64(DATA + 8, x, true);
    const code = [0xdd, 0x43, 8, 0xd9, 0xe4, 0xdd, 0x7b, 36];
    const ri = runE(false, code, s), rj = runE(true, code, s);
    check(rj.swMem === ri.swMem && rj.sw === ri.sw && rj.esc === 0, 'ftst ' + x + ' JIT=直譯不 escape');
  }
  // fscale：fld m64 [ebx+16]（ST1=n）；fld m64 [ebx+8]（ST0=x）；fscale；fstp m64 [ebx+40]
  for (const [x, n] of [[1.5, 3], [1.5, -3], [-2.25, 10.9], [3, -10.9], [1e300, 10], [1e-300, -10], [5, 0]]) {
    const s = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setFloat64(DATA + 16, n, true); };
    const code = [0xdd, 0x43, 16, 0xdd, 0x43, 8, 0xd9, 0xfd, 0xdd, 0x5b, 40];
    const ri = runE(false, code, s), rj = runE(true, code, s);
    check(rj.out === ri.out && rj.sw === ri.sw && rj.esc === 0, 'fscale ' + x + ' 2^' + n + ' JIT=直譯不 escape out=' + rj.out);
  }
  for (const [x, n] of [[1e308, 100], [1e-308, -100], [0, 5], [2, 1e10]]) {   // 溢位/下溢/零/大 n：escape 同直譯
    const s = (c) => { c.dv.setFloat64(DATA + 8, x, true); c.dv.setFloat64(DATA + 16, n, true); };
    const code = [0xdd, 0x43, 16, 0xdd, 0x43, 8, 0xd9, 0xfd, 0xdd, 0x5b, 40];
    const ri = runE(false, code, s), rj = runE(true, code, s);
    check(rj.out === ri.out && rj.esc >= 1, 'fscale 邊界 ' + x + ' 2^' + n + ' escape 同直譯');
  }
  // fld tbyte [ebx]；fstp m64 [ebx+40]：f64 精確值（1.5、-2.25、0、-0、2^100）
  const t80 = (se, m) => (c) => { c.dv.setBigUint64(DATA, m, true); c.dv.setUint16(DATA + 8, se, true); };
  for (const [se, m, want] of [[0x3fff, 0xc000000000000000n, 1.5], [0xc000, 0x9000000000000000n, -2.25],
                               [0x0000, 0n, 0], [0x8000, 0n, -0], [0x4063, 0x8000000000000000n, 2 ** 100]]) {
    const code = [0xdb, 0x2b, 0xdd, 0x5b, 40];
    const ri = runE(false, code, t80(se, m)), rj = runE(true, code, t80(se, m));
    check(rj.out === want && rj.out === ri.out && rj.esc === 0, 'fld80 se=' + se.toString(16) + ' JIT=直譯不 escape');
  }
  // 非 f64 精確 exact-80：§2.209 fld80＋§2.211 fst64 exact 皆 inline，esc=0
  {
    const code = [0xdb, 0x2b, 0xdd, 0x5b, 40];
    const ri = runE(false, code, t80(0x3fff, 0xc000000000000001n)), rj = runE(true, code, t80(0x3fff, 0xc000000000000001n));
    check(rj.out === ri.out && rj.esc === 0, 'fld80 exact se=3fff JIT=直譯不 escape');
  }
  for (const [se, m] of [[0x7fff, 0x8000000000000000n], [0x0001, 0x8000000000000000n]]) {
    const code = [0xdb, 0x2b, 0xdd, 0x5b, 40];   // inf/denormal：escape 同直譯
    const ri = runE(false, code, t80(se, m)), rj = runE(true, code, t80(se, m));
    check(rj.out === ri.out && rj.esc >= 1, 'fld80 邊界 se=' + se.toString(16) + ' escape 同直譯');
  }
  // fxam 零/一（§2.177 修 mask 截斷：零曾誤判 denormal）：fldz/fld1；fxam；fnstsw [ebx+36]
  for (const code of [[0xd9, 0xee, 0xd9, 0xe5, 0xdd, 0x7b, 36], [0xd9, 0xe8, 0xd9, 0xe5, 0xdd, 0x7b, 36]]) {
    const ri = runE(false, code), rj = runE(true, code);
    check(rj.swMem === ri.swMem && rj.esc === 0, 'fxam fldz/fld1 JIT=直譯不 escape sw=' + rj.swMem.toString(16));
  }
  // fstp tbyte [ebx+48]：fld m64 [ebx+8]；fstp tbyte（round-trip 位元組比對）
  for (const x of [1.5, -2.25, 0, -0, 1e100, Math.PI]) {
    const s = (c) => c.dv.setFloat64(DATA + 8, x, true);
    const code = [0xdd, 0x43, 8, 0xdb, 0x7b, 48];
    const ri = runE(false, code, s), rj = runE(true, code, s);
    check(JSON.stringify(rj.t80) === JSON.stringify(ri.t80) && rj.tw === 0xffff && rj.esc === 0,
      'fstp80 ' + x + ' JIT=直譯位元組相同不 escape');
  }
}


// ---------- 16 位元 shift/rotate by CL、計數>=16、ror（§2.206） ----------
{
  const runS = (jit, code, eax, ecx, mem16) => {
    const c = mkCpu(jit, 1);
    load(c, PROG, [...code, 0xc3]);
    prep(c, [eax, ecx, 0, DATA]);
    c.S[8] = 1; c.S[9] = 1; c.S[10] = 1; c.S[11] = 1; c.S[18] = 1;   // 預置旗標：計數 0/rotate 不動者須保留
    if (mem16 !== undefined) c.dv.setUint16(DATA, mem16, true);
    c.run(PROG);
    return { st: JSON.stringify(stateOf(c)), mem: c.dv.getUint16(DATA, true), esc: c.stats.escape || 0 };
  };
  for (const [kind, name] of [[0, 'rol'], [1, 'ror'], [4, 'shl'], [5, 'shr'], [7, 'sar']]) {
    for (const cl of [0, 1, 15, 16, 17, 31, 32, 255]) {
      for (const v of [0, 1, 0x8000, 0xffff, 0x1234, 0x8001]) {
        const code = [0x66, 0xd3, 0xc0 | (kind << 3)];   // op ax,cl
        const ri = runS(false, code, (0x12340000 | v) | 0, (0xffffff00 | cl) | 0);
        const rj = runS(true, code, (0x12340000 | v) | 0, (0xffffff00 | cl) | 0);
        check(rj.st === ri.st && rj.esc === 0, 'shift16 CL ' + name + ' ax=' + v.toString(16) + ' cl=' + cl);
      }
    }
    for (const imm of [0, 1, 16, 31]) {   // imm 形式含 >=16 與 ror
      const code = [0x66, 0xc1, 0xc2 | (kind << 3), imm];   // op dx,imm8
      const ri = runS(false, code, 0, 0x77), rj = runS(true, code, 0, 0x77);
      // dx 初值 0 兩邊同；再以 mem 形式驗非零值
      check(rj.st === ri.st && rj.esc === 0, 'shift16 imm ' + name + ' imm=' + imm);
      const mcode = [0x66, 0xd3, (kind << 3) | 3];   // op word [ebx],cl
      const mi = runS(false, mcode, 0, 17, 0x8001), mj = runS(true, mcode, 0, 17, 0x8001);
      check(mj.st === mi.st && mj.mem === mi.mem && mj.esc === 0, 'shift16 mem CL ' + name + ' cl=17');
    }
    // dst=cx 自身（計數先擷取、結果寫回 cx）
    const scode = [0x66, 0xd3, 0xc1 | (kind << 3)];
    const si = runS(false, scode, 0, 0x8004), sj = runS(true, scode, 0, 0x8004);
    check(sj.st === si.st && sj.esc === 0, 'shift16 CL ' + name + ' cx,cl 自身');
  }
}


// ---------- x87 exact-80 fld/fld st0/fxch/fstp tbyte inline（§2.209，m64 mirror 搬移） ----------
// fld tbyte; fld st0; fxch st1; fstp tbyte [edx]; fstp tbyte [edx+16]：兩份皆須與輸入逐位元相同且 esc=0
// （含 f64 範圍外指數 e=2000/-2000、低位元非零的 exact-80；舊 gate fld/fxch/fstp 全 escape）
{
  const vals221 = [   // [neg, e, m64]
    [0, 0, 0x8000000000000001n], [1, 2000, 0xc123456789abcdefn], [0, -2000, 0xffffffffffffffffn],
    [1, 10, 0xa000000000000001n], [0, 2000, 0xc000000000000000n],   // 最後一筆 mant24 精確、指數超 f64
  ];
  const c = mkCpu(true, 1);
  const code = [0xbb,0,0x40,0,0, 0xba,0,0x41,0,0, 0xb9,vals221.length,0,0,0, 0xd9,0x6b,0xf0];   // fldcw [ebx-16]
  const loopAt = PROG + 0x900 + code.length;
  code.push(0xdb,0x2b,        // fld tbyte [ebx]
            0xd9,0xc0,        // fld st0
            0xd9,0xc9,        // fxch st1
            0xdb,0x3a,        // fstp tbyte [edx]
            0xdb,0x7a,16,     // fstp tbyte [edx+16]
            0xdb,0x2b,        // fld tbyte [ebx]
            0xd9,0xe0,        // fchs
            0xdb,0x7a,32,     // fstp tbyte [edx+32]
            0x83,0xc3,16, 0x83,0xc2,48, 0x49);
  const rel = loopAt - (PROG + 0x900 + code.length + 2);
  code.push(0x75, rel & 255, 0xc3);
  load(c, PROG + 0x900, code);
  vals221.forEach((v, i) => {
    c.dv.setBigUint64(DATA + 16 * i, v[2], true);
    c.dv.setUint16(DATA + 16 * i + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
  });
  c.dv.setUint16(DATA - 16, 0x033f, true);   // PC64 + 例外全遮罩
  prep(c);
  c.fpu = { cw: 0x033f, sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
  c.fpuMirrorOut();
  c.run(PROG + 0x900);
  vals221.forEach((v, i) => {
    const se = (v[0] ? 0x8000 : 0) | (v[1] + 16383);
    for (const off of [0, 16]) {
      check(c.dv.getBigUint64(DATA + 0x100 + 48 * i + off, true) === v[2] &&
            c.dv.getUint16(DATA + 0x100 + 48 * i + off + 8, true) === se,
        'exact80 move e=' + v[1] + ' off=' + off);
    }
    check(c.dv.getBigUint64(DATA + 0x100 + 48 * i + 32, true) === v[2] &&
          c.dv.getUint16(DATA + 0x100 + 48 * i + 40, true) === (se ^ 0x8000),
      'exact80 fchs e=' + v[1]);
  });
  check((c.stats.escape || 0) === 0, 'exact80 move esc=0 got ' + (c.stats.escape || 0));
}


// ---------- x87 exact PC64 fadd/fsub/fsubr inline（§2.210，FPATH=3，128 位元對齊） ----------
// fld tbyte A; fld tbyte B; fadd/fsub/fsubr st1; fnstsw; fstp tbyte：JIT 與直譯器
// 逐位元比對 m64/se/sw（C1/PE 含），RC0..3 全跑；含消去、d=63/64/65/127/128/200
// sticky、tie、進位、零號、指數邊界、mant24/mask/m64 三來源運算元。esc 須為 0。
{
  const Z = (neg) => [neg, -16383, 0n];
  const pairs222 = [
    [[0, 0, 0x8000000000000000n], [0, 0, 0x8000000000000000n]],
    [[0, 0, 0xffffffffffffffffn], [0, 0, 0xffffffffffffffffn]],
    [[0, 0, 0x8000000000000001n], [1, 0, 0x8000000000000000n]],
    [[0, 10, 0xc123456789abcdefn], [1, 10, 0xc123456789abcdeen]],
    [[0, 63, 0x8000000000000000n], [0, 0, 0xffffffffffffffffn]],
    [[0, 64, 0x8000000000000000n], [1, 0, 0x8000000000000000n]],
    [[0, 0, 0x8000000000000001n], [0, -64, 0x8000000000000000n]],
    [[0, 65, 0x8000000000000000n], [1, 0, 0xffffffffffffffffn]],
    [[0, 0, 0x8000000000000000n], [1, -65, 0xe000000000000001n]],
    [[0, 127, 0x8000000000000000n], [0, 0, 0xffffffffffffffffn]],
    [[0, 128, 0x8000000000000000n], [1, 0, 0x8000000000000000n]],
    [[0, 200, 0x8000000000000000n], [0, 0, 0xffffffffffffffffn]],
    [Z(0), Z(1)], [Z(1), Z(1)], [Z(0), [1, 2000, 0xc123456789abcdefn]],
    [[0, -2000, 0xffffffffffffffffn], Z(1)],
    [[0, 16381, 0xffffffffffffffffn], [0, 16381, 0x8000000000000000n]],
    [[0, -16319, 0x8000000000000000n], [1, -16319, 0x8000000000000001n]],
    [[0, 0, 0xa000000000000000n], [0, 0, 0xc000000000000000n]],
    [[1, 5, 0xdeadbeefcafef00dn], [0, 5, 0xdeadbeefcafef00dn]],
    [[1, 5, 0xdeadbeefcafef00dn], [1, 4, 0x8000000000000001n]],
    [[0, -1, 0xffffffffffffffffn], [1, 0, 0x8000000000000000n]],
  ];
  const run222 = (jit, rc, opByte) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, pairs222.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];   // mov ebx,DATA; mov edx,DATA+0x100; mov ecx,N; fldcw [ebx-16]
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b,        // fld tbyte [ebx]      (A)
              0xdb, 0x6b, 16,    // fld tbyte [ebx+16]   (B, ST0)
              0xd8, opByte,      // fadd/fsub/fsubr st1
              0xdd, 0x7a, 12,    // fnstsw [edx+12]
              0xdb, 0x3a,        // fstp tbyte [edx]
              0xdd, 0xd8,        // fstp st0 (pop A)
              0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    pairs222.forEach((pr, i) => {
      pr.forEach((v, k) => {
        c.dv.setBigUint64(DATA + 32 * i + 16 * k, v[2], true);
        c.dv.setUint16(DATA + 32 * i + 16 * k + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
      });
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);   // PC64 + RC + 例外全遮罩
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const opByte of [0xc1, 0xe1, 0xe9]) {   // fadd st1 / fsub st1 / fsubr st1
      const ci = run222(false, rc, opByte);
      const cj = run222(true, rc, opByte);
      pairs222.forEach((pr, i) => {
        const o = DATA + 0x400 + 16 * i;
        check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
              cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
              cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
          'exactPC64 rc' + rc + ' op' + opByte.toString(16) + ' pair' + i + ' JIT=直譯');
      });
      check((cj.stats.escape || 0) === 0, 'exactPC64 rc' + rc + ' op' + opByte.toString(16) + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
  // arithRegRev（DC 形式 ST1 op= ST0，pop ST0 後存 ST1 結果）
  const rev222 = (jit, rc, opByte) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, pairs222.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b, 0xdb, 0x6b, 16, 0xdc, opByte, 0xdd, 0xd8,
              0xdd, 0x7a, 12, 0xdb, 0x3a, 0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    pairs222.forEach((pr, i) => {
      pr.forEach((v, k) => {
        c.dv.setBigUint64(DATA + 32 * i + 16 * k, v[2], true);
        c.dv.setUint16(DATA + 32 * i + 16 * k + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
      });
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const opByte of [0xc1, 0xe1, 0xe9]) {
      const ci = rev222(false, rc, opByte);
      const cj = rev222(true, rc, opByte);
      pairs222.forEach((pr, i) => {
        const o = DATA + 0x400 + 16 * i;
        check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
              cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
              cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
          'exactPC64 rev rc' + rc + ' op' + opByte.toString(16) + ' pair' + i + ' JIT=直譯');
      });
      check((cj.stats.escape || 0) === 0, 'exactPC64 rev rc' + rc + ' op' + opByte.toString(16) + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
  // mem64/mem32 運算元
  const mem222 = (jit, rc, bytes, bVal, is64) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xd9, 0x6b, 0xf0,
                  0xdb, 0x2b].concat(bytes, [0xdd, 0x7a, 12, 0xdb, 0x3a, 0xc3]);
    load(c, PROG + 0x900, code);
    c.dv.setBigUint64(DATA, 0xc123456789abcdefn, true);
    c.dv.setUint16(DATA + 8, 16383 + 3, true);
    if (is64) c.dv.setFloat64(DATA + 16, bVal, true); else c.dv.setFloat32(DATA + 16, bVal, true);
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const [bytes, bVal, is64, label] of [
      [[0xdc, 0x43, 16], 1.1, true, 'fadd m64'], [[0xdc, 0x63, 16], -2.5, true, 'fsub m64'],
      [[0xdc, 0x6b, 16], 0, true, 'fsubr m64 zero'], [[0xd8, 0x43, 16], 1.1, false, 'fadd m32'],
      [[0xd8, 0x63, 16], -0.0, false, 'fsub m32 -0'], [[0xd8, 0x6b, 16], 1234.5, false, 'fsubr m32'],
    ]) {
      const ci = mem222(false, rc, bytes, bVal, is64);
      const cj = mem222(true, rc, bytes, bVal, is64);
      const o = DATA + 0x400;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
            cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
            cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
        'exactPC64 mem rc' + rc + ' ' + label + ' JIT=直譯');
      check((cj.stats.escape || 0) === 0, 'exactPC64 mem rc' + rc + ' ' + label + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
}


// ---------- x87 exact 下游 fst m32/m64＋fcom exact（§2.211） ----------
// exact-80 值（低位元非零，mant<0 無 mask）fld tbyte 後 fst m32/fstp m64、
// fcom m64/m32/st1：JIT 與直譯器逐位元比對（存值＋fnstsw），RC0..3；含 tie
// 奇偶、進位、指數邊界、負數 RC1/2、f64 會判等而 exact 不等的近值對。esc=0。
{
  const mk223 = (jit, rc, code, fill) => {
    const c = mkCpu(jit, 1);
    load(c, PROG + 0x900, code);
    fill(c);
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);   // PC64 + RC + 全遮罩
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  const put80 = (c, o, v) => { c.dv.setBigUint64(o, v[2], true); c.dv.setUint16(o + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true); };
  // fst m32 + fstp m64（E 在 m32 常態範圍）
  const vals223 = [
    [0, 0, 0xc123456789abcdefn], [1, 0, 0xc123456789abcdefn],
    [0, 126, 0xffffffffffffffffn], [1, 126, 0xffffffffffffffffn],
    [0, -126, 0x8000000000000001n], [0, -126, 0xffffffffffffffffn],
    [0, 3, 0x8000018000000000n],   // m32 tie keep 偶
    [0, 3, 0x8000038000000000n],   // m32 tie keep 奇
    [0, 3, 0x8000018000000001n],   // rem>half
    [0, 3, 0x8000017fffffffffn],   // rem<half
    [1, -5, 0xdeadbeefcafef00dn], [0, 100, 0x80000000000007ffn],  // m64 tie-ish 低 11 位元
    [0, 100, 0x8000000000000400n], [0, 100, 0x8000000000000c00n],
    [1, 126, 0xffffff8000000000n],
  ];
  const fst223 = (jit, rc) => {
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x41, 0, 0, 0xb9, vals223.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b,        // fld tbyte [ebx]
              0xd9, 0x12,        // fst m32 [edx]
              0xdd, 0x5a, 8,     // fstp m64 [edx+8]
              0x83, 0xc3, 16, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    return mk223(jit, rc, code, (c) => vals223.forEach((v, i) => put80(c, DATA + 16 * i, v)));
  };
  for (let rc = 0; rc < 4; rc++) {
    const ci = fst223(false, rc), cj = fst223(true, rc);
    vals223.forEach((v, i) => {
      const o = DATA + 0x100 + 16 * i;
      check(cj.dv.getUint32(o, true) === ci.dv.getUint32(o, true) &&
            cj.dv.getBigUint64(o + 8, true) === ci.dv.getBigUint64(o + 8, true),
        'exactFst rc' + rc + ' val' + i + ' JIT=直譯');
    });
    // tie 等低 11 位元零的值 fld80 走 f64 精確 mask 路徑，fst m32 mask gate 限 RC0（既有限制）；exact 路徑本身 esc=0
    check((cj.stats.escape || 0) <= (rc === 0 ? 0 : 3), 'exactFst rc' + rc + ' esc got ' + (cj.stats.escape || 0));
  }
  // fstp m64 指數邊界（E=±1022、進位到 1023）
  const vals64_223 = [
    [0, 1022, 0xffffffffffffffffn], [1, 1022, 0xffffffffffffffffn],
    [0, -1022, 0x8000000000000001n], [0, 500, 0xc123456789abcdefn],
    [1, -500, 0x8000000000000400n],
  ];
  const fst64_223 = (jit, rc) => {
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x41, 0, 0, 0xb9, vals64_223.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b, 0xdd, 0x1a, 0x83, 0xc3, 16, 0x83, 0xc2, 16, 0x49);   // fld tbyte; fstp m64 [edx]
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    return mk223(jit, rc, code, (c) => vals64_223.forEach((v, i) => put80(c, DATA + 16 * i, v)));
  };
  for (let rc = 0; rc < 4; rc++) {
    const ci = fst64_223(false, rc), cj = fst64_223(true, rc);
    vals64_223.forEach((v, i) => {
      const o = DATA + 0x100 + 16 * i;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true),
        'exactFst64 rc' + rc + ' val' + i + ' JIT=直譯');
    });
    check((cj.stats.escape || 0) === 0, 'exactFst64 rc' + rc + ' esc=0 got ' + (cj.stats.escape || 0));
  }
  // fcom m64 / m32 / st1
  const pairs223 = [
    [[0, 0, 0x8000000000000001n], 1.0],        // exact gt（f64 判等）
    [[0, 0, 0x8000000000000000n], 1.0],        // eq
    [[1, 0, 0x8000000000000001n], -1.0],       // exact lt
    [[0, 10, 0xc123456789abcdefn], 1536.0],
    [[0, -16383, 0n], -0.0],                   // 雙零 eq
    [[1, -16383, 0n], 0.5],
    [[0, 500, 0x8000000000000001n], 0.0],
    [[1, 500, 0xffffffffffffffffn], -1e30],
    [[0, 0, 0xffffffffffffffffn], 2.0],
    [[0, -1, 0xffffffffffffffffn], 1.0],        // exact lt（f64 判等）
  ];
  const fcomMem223 = (jit, is64) => {
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x41, 0, 0, 0xb9, pairs223.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b, is64 ? 0xdc : 0xd8, 0x53, 16,   // fld tbyte [ebx]; fcom m64/m32 [ebx+16]
              0xdd, 0x3a,        // fnstsw [edx]（DD /7）
              0xdd, 0xd8, 0x83, 0xc3, 32, 0x83, 0xc2, 4, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    return mk223(jit, 0, code, (c) => pairs223.forEach((pr, i) => {
      put80(c, DATA + 32 * i, pr[0]);
      if (is64) c.dv.setFloat64(DATA + 32 * i + 16, pr[1], true);
      else c.dv.setFloat32(DATA + 32 * i + 16, pr[1], true);
    }));
  };
  for (const is64 of [true, false]) {
    const ci = fcomMem223(false, is64), cj = fcomMem223(true, is64);
    pairs223.forEach((pr, i) => {
      const o = DATA + 0x100 + 4 * i;
      check(cj.dv.getUint16(o, true) === ci.dv.getUint16(o, true),
        'exactFcomMem' + (is64 ? 64 : 32) + ' pair' + i + ' sw JIT=直譯 ' +
        cj.dv.getUint16(o, true).toString(16) + '/' + ci.dv.getUint16(o, true).toString(16));
    });
    check((cj.stats.escape || 0) === 0, 'exactFcomMem' + (is64 ? 64 : 32) + ' esc=0 got ' + (cj.stats.escape || 0));
  }
  const regPairs223 = [
    [[0, 0, 0x8000000000000001n], [0, 0, 0x8000000000000000n]],
    [[1, 5, 0xdeadbeefcafef00dn], [1, 5, 0xdeadbeefcafef00dn]],
    [[1, 5, 0xdeadbeefcafef00dn], [1, 4, 0xffffffffffffffffn]],
    [[0, -16383, 0n], [1, -16383, 0n]],
    [[0, 2000, 0xc123456789abcdefn], [0, 1999, 0xffffffffffffffffn]],
    [[1, 0, 0x8000000000000000n], [0, -10, 0x8000000000000000n]],
  ];
  const fcomReg223 = (jit) => {
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x41, 0, 0, 0xb9, regPairs223.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x6b, 16,    // fld tbyte [ebx+16] (B)
              0xdb, 0x2b,        // fld tbyte [ebx] (A, ST0)
              0xd8, 0xd1,        // fcom st1
              0xdd, 0x3a,        // fnstsw [edx]
              0xdd, 0xd8, 0xdd, 0xd8, 0x83, 0xc3, 32, 0x83, 0xc2, 4, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    return mk223(jit, 0, code, (c) => regPairs223.forEach((pr, i) => {
      put80(c, DATA + 32 * i, pr[0]); put80(c, DATA + 32 * i + 16, pr[1]);
    }));
  };
  {
    const ci = fcomReg223(false), cj = fcomReg223(true);
    regPairs223.forEach((pr, i) => {
      const o = DATA + 0x100 + 4 * i;
      check(cj.dv.getUint16(o, true) === ci.dv.getUint16(o, true),
        'exactFcomReg pair' + i + ' sw JIT=直譯');
    });
    check((cj.stats.escape || 0) === 0, 'exactFcomReg esc=0 got ' + (cj.stats.escape || 0));
  }
}
// ---------- x87 exact PC64 fmul inline（§2.212，FPATH=3，128 位元乘積） ----------
// fld tbyte A; fld tbyte B; fmul st1; fnstsw; fstp tbyte：JIT 與直譯器逐位元比對
// m64/se/sw（C1/PE 含），RC0..3 全跑；含 tie/進位/零號/指數和邊界 ±、
// mant24/mask/m64 三來源。esc 須為 0（fmulp rev、fmul m64/m32 同）。
{
  const Z224 = (neg) => [neg, -16383, 0n];
  const pairs224 = [
    [[0, 0, 0x8000000000000000n], [0, 0, 0x8000000000000000n]],
    [[0, 0, 0xffffffffffffffffn], [0, 0, 0xffffffffffffffffn]],
    [[0, 0, 0x8000000000000001n], [0, 0, 0xc000000000000000n]],
    [[0, 3, 0xc123456789abcdefn], [1, -2, 0xdeadbeefcafef00dn]],
    [[1, 5, 0xdeadbeefcafef00dn], [1, 4, 0x8000000000000001n]],
    [[0, 0, 0xa000000000000000n], [0, 0, 0xc000000000000000n]],
    [[0, 10, 0xc123456789abc800n], [0, -10, 0x8000000000000000n]],
    [Z224(0), [1, 2000, 0xc123456789abcdefn]],
    [[1, -2000, 0xffffffffffffffffn], Z224(1)],
    [Z224(1), Z224(1)],
    [[0, 16381, 0xffffffffffffffffn], [0, 0, 0x8000000000000000n]],
    [[0, 16380, 0xffffffffffffffffn], [0, 1, 0x8000000000000000n]],
    [[0, -16319, 0x8000000000000000n], [0, -61, 0xc000000000000000n]],
    [[0, -16319, 0xffffffffffffffffn], [1, -61, 0xffffffffffffffffn]],
    [[0, 100, 0x8000000000000001n], [0, -100, 0x8000000000000001n]],
    [[1, 0, 0x8000000000000001n], [0, 0, 0x8000000000000001n]],
    [[0, 1, 0xbfffffffffffffffn], [0, -1, 0xc000000000000001n]],
    [[0, -1, 0xffffffffffffffffn], [1, 0, 0x8000000000000000n]],
  ];
  const run224 = (jit, rc, rev) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, pairs224.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];   // mov ebx,DATA; mov edx,DATA+0x100; mov ecx,N; fldcw [ebx-16]
    const loopAt = PROG + 0x900 + code.length;
    if (rev) code.push(0xdb, 0x2b, 0xdb, 0x6b, 16, 0xdc, 0xc9, 0xdd, 0xd8,
                      0xdd, 0x7a, 12, 0xdb, 0x3a, 0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    else code.push(0xdb, 0x2b,        // fld tbyte [ebx]      (A)
              0xdb, 0x6b, 16,    // fld tbyte [ebx+16]   (B, ST0)
              0xd8, 0xc9,        // fmul st1
              0xdd, 0x7a, 12,    // fnstsw [edx+12]
              0xdb, 0x3a,        // fstp tbyte [edx]
              0xdd, 0xd8,        // fstp st0 (pop A)
              0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    pairs224.forEach((pr, i) => {
      pr.forEach((v, k) => {
        c.dv.setBigUint64(DATA + 32 * i + 16 * k, v[2], true);
        c.dv.setUint16(DATA + 32 * i + 16 * k + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
      });
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);   // PC64 + RC + 例外全遮罩
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const rev of [false, true]) {
      const ci = run224(false, rc, rev);
      const cj = run224(true, rc, rev);
      pairs224.forEach((pr, i) => {
        const o = DATA + 0x400 + 16 * i;
        check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
              cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
              cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
          'exactPC64 fmul' + (rev ? 'p' : '') + ' rc' + rc + ' pair' + i + ' JIT=直譯');
      });
      check((cj.stats.escape || 0) === 0, 'exactPC64 fmul' + (rev ? 'p' : '') + ' rc' + rc + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
  // mem64/mem32 運算元
  const mem224 = (jit, rc, bytes, bVal, is64) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xd9, 0x6b, 0xf0,
                  0xdb, 0x2b].concat(bytes, [0xdd, 0x7a, 12, 0xdb, 0x3a, 0xc3]);
    load(c, PROG + 0x900, code);
    c.dv.setBigUint64(DATA, 0xc123456789abcdefn, true);
    c.dv.setUint16(DATA + 8, 16383 + 3, true);
    if (is64) c.dv.setFloat64(DATA + 16, bVal, true); else c.dv.setFloat32(DATA + 16, bVal, true);
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const [bytes, bVal, is64, label] of [
      [[0xdc, 0x4b, 16], 1.1, true, 'fmul m64'], [[0xdc, 0x4b, 16], -2.5, true, 'fmul m64 neg'],
      [[0xdc, 0x4b, 16], 0, true, 'fmul m64 zero'], [[0xd8, 0x4b, 16], 1.1, false, 'fmul m32'],
      [[0xd8, 0x4b, 16], -0.0, false, 'fmul m32 -0'], [[0xd8, 0x4b, 16], 1234.5, false, 'fmul m32 big'],
    ]) {
      const ci = mem224(false, rc, bytes, bVal, is64);
      const cj = mem224(true, rc, bytes, bVal, is64);
      const o = DATA + 0x400;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
            cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
            cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
        'exactPC64 mem rc' + rc + ' ' + label + ' JIT=直譯');
      check((cj.stats.escape || 0) === 0, 'exactPC64 mem rc' + rc + ' ' + label + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
}
// ---------- x87 exact PC64 fdiv/fdivr inline（§2.213，FPATH=3，64 步長除法） ----------
// fld tbyte A; fld tbyte B; fdiv/fdivr/fdivp/fdivrp st1; fnstsw; fstp tbyte：
// JIT 與直譯器逐位元比對 m64/se/sw（C1/PE 含），RC0..3 全跑；含 exact 商、
// 近 tie、指數差邊界 ±16381/16382、mant24/mask/m64 三來源。esc 須為 0。
{
  const pairs225 = [
    [[0, 0, 0x8000000000000000n], [0, 0, 0x8000000000000000n]],
    [[0, 0, 0xffffffffffffffffn], [0, 0, 0x8000000000000001n]],
    [[0, 0, 0x8000000000000001n], [0, 0, 0xc000000000000000n]],
    [[0, 3, 0xc123456789abcdefn], [1, -2, 0xdeadbeefcafef00dn]],
    [[1, 5, 0xdeadbeefcafef00dn], [1, 4, 0x8000000000000001n]],
    [[0, 0, 0x9000000000000000n], [0, 0, 0xc000000000000000n]],
    [[0, 10, 0xc123456789abc800n], [0, -10, 0x8000000000000000n]],
    [[0, 16381, 0x8000000000000000n], [0, 0, 0xffffffffffffffffn]],
    [[0, -1, 0xffffffffffffffffn], [0, 16380, 0x8000000000000000n]],
    [[0, 100, 0x8000000000000001n], [0, -100, 0x8000000000000001n]],
    [[1, 0, 0x8000000000000001n], [0, 0, 0x8000000000000001n]],
    [[0, 1, 0xbfffffffffffffffn], [0, -1, 0xc000000000000001n]],
    [[0, -1, 0xffffffffffffffffn], [1, 0, 0x8000000000000000n]],
    [[0, 0, 0xaaaaaaaaaaaaaaaan], [0, 0, 0x8000000000000000n]],
    [[0, 7, 0x8000000000000000n], [0, 7, 0xffffffffffffffffn]],
    [[1, -7, 0xfedcba9876543210n], [0, 9, 0x8123456789abcdefn]],
  ];
  // variant: 0 fdiv st1 (B/A)、1 fdivr st1 (A/B)、2 fdivp st1 (A/B pop)、3 fdivrp st1 (B/A pop)
  const ops225 = [[0xd8, 0xf1], [0xd8, 0xf9], [0xde, 0xf9], [0xde, 0xf1]];
  const run225 = (jit, rc, variant) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, pairs225.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];   // mov ebx,DATA; mov edx,DATA+0x100; mov ecx,N; fldcw [ebx-16]
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b,        // fld tbyte [ebx]      (A)
              0xdb, 0x6b, 16);   // fld tbyte [ebx+16]   (B, ST0)
    code.push(ops225[variant][0], ops225[variant][1]);
    code.push(0xdd, 0x7a, 12,    // fnstsw [edx+12]
              0xdb, 0x3a);       // fstp tbyte [edx]
    if (variant < 2) code.push(0xdd, 0xd8);   // fstp st0 (pop A)
    code.push(0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    pairs225.forEach((pr, i) => {
      pr.forEach((v, k) => {
        c.dv.setBigUint64(DATA + 32 * i + 16 * k, v[2], true);
        c.dv.setUint16(DATA + 32 * i + 16 * k + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
      });
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);   // PC64 + RC + 例外全遮罩
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (let variant = 0; variant < 4; variant++) {
      const ci = run225(false, rc, variant);
      const cj = run225(true, rc, variant);
      pairs225.forEach((pr, i) => {
        const o = DATA + 0x400 + 16 * i;
        check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
              cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
              cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
          'exactPC64 fdiv v' + variant + ' rc' + rc + ' pair' + i + ' JIT=直譯');
      });
      check((cj.stats.escape || 0) === 0, 'exactPC64 fdiv v' + variant + ' rc' + rc + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
  // mem64/mem32 運算元（fdiv 除數=mem、fdivr 被除數=mem 含零）
  const mem225 = (jit, rc, bytes, bVal, is64) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xd9, 0x6b, 0xf0,
                  0xdb, 0x2b].concat(bytes, [0xdd, 0x7a, 12, 0xdb, 0x3a, 0xc3]);
    load(c, PROG + 0x900, code);
    c.dv.setBigUint64(DATA, 0xc123456789abcdefn, true);
    c.dv.setUint16(DATA + 8, 16383 + 3, true);
    if (is64) c.dv.setFloat64(DATA + 16, bVal, true); else c.dv.setFloat32(DATA + 16, bVal, true);
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const [bytes, bVal, is64, label] of [
      [[0xdc, 0x73, 16], 1.1, true, 'fdiv m64'], [[0xdc, 0x73, 16], -2.5, true, 'fdiv m64 neg'],
      [[0xdc, 0x7b, 16], 1.1, true, 'fdivr m64'], [[0xdc, 0x7b, 16], 0, true, 'fdivr m64 zero'],
      [[0xdc, 0x7b, 16], -0.0, true, 'fdivr m64 -0'],
      [[0xd8, 0x73, 16], 1.1, false, 'fdiv m32'], [[0xd8, 0x7b, 16], 1234.5, false, 'fdivr m32'],
      [[0xd8, 0x73, 16], -0.5, false, 'fdiv m32 neg'],
    ]) {
      const ci = mem225(false, rc, bytes, bVal, is64);
      const cj = mem225(true, rc, bytes, bVal, is64);
      const o = DATA + 0x400;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
            cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
            cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
        'exactPC64 mem rc' + rc + ' ' + label + ' JIT=直譯');
      check((cj.stats.escape || 0) === 0, 'exactPC64 mem rc' + rc + ' ' + label + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
}
// ---------- x87 exact PC64 fsqrt inline（§2.214，FPATH=3，128 位元 restoring） ----------
// fld tbyte A; fsqrt; fnstsw; fstp tbyte：JIT 與直譯器逐位元比對 m64/se/sw，
// RC0..3 全跑；含完全平方、近平方、E 奇偶、指數極端、+-0。esc 須為 0。
{
  const vals226 = [
    [0, 0, 0x8000000000000000n], [0, 1, 0x8000000000000000n],
    [0, 0, 0xffffffffffffffffn], [0, 1, 0xffffffffffffffffn],
    [0, 2, 0x9000000000000000n], [0, 3, 0xc123456789abcdefn],
    [0, -3, 0xdeadbeefcafef00dn], [0, 100, 0x8000000000000001n],
    [0, -100, 0x8000000000000001n], [0, 16380, 0x8000000000000000n],
    [0, 16381, 0xffffffffffffffffn], [0, -16318, 0x8000000000000000n],
    [0, 0, 0xaaaaaaaaaaaaaaaan], [0, 7, 0x8123456789abcdefn],
    [0, 0, 0n], [1, 0, 0n],
  ];
  const run226 = (jit, rc) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, vals226.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b,        // fld tbyte [ebx]
              0xd9, 0xfa,        // fsqrt
              0xdd, 0x7a, 12,    // fnstsw [edx+12]
              0xdb, 0x3a);       // fstp tbyte [edx]
    code.push(0x83, 0xc3, 16, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    vals226.forEach((v, i) => {
      c.dv.setBigUint64(DATA + 16 * i, v[2], true);
      c.dv.setUint16(DATA + 16 * i + 8, (v[0] ? 0x8000 : 0) | (v[2] === 0n ? 0 : v[1] + 16383), true);
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    const ci = run226(false, rc);
    const cj = run226(true, rc);
    vals226.forEach((v, i) => {
      const o = DATA + 0x400 + 16 * i;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
            cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
            cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
        'exactPC64 fsqrt rc' + rc + ' val' + i + ' JIT=直譯');
    });
    check((cj.stats.escape || 0) === 0, 'exactPC64 fsqrt rc' + rc + ' esc=0 got ' + (cj.stats.escape || 0));
    check(cj.stats.failed.length === 0, 'exactPC64 fsqrt rc' + rc + ' failed=0 got ' + JSON.stringify(cj.stats.failed));   // §2.270 i64_ge_u 漏加時 esc 仍 0（fallback 直譯值正確），須斷言 failed
  }
  // mask/mant24 來源：fld m64/m32 後 fsqrt；負數走 escape 但值正確
  const src226 = (jit, rc, bytes, val, is64) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xd9, 0x6b, 0xf0]
      .concat(bytes, [0xd9, 0xfa, 0xdd, 0x7a, 12, 0xdb, 0x3a, 0xc3]);
    load(c, PROG + 0x900, code);
    if (is64) c.dv.setFloat64(DATA, val, true); else c.dv.setFloat32(DATA, val, true);
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const [bytes, val, is64, label, esc0] of [
      [[0xdd, 0x03], 2.0, true, 'fld m64 2', true],
      [[0xdd, 0x03], 1e300, true, 'fld m64 1e300', true],
      [[0xd9, 0x03], 2.0, false, 'fld m32 2', true],
      [[0xd9, 0x03], 0.5, false, 'fld m32 0.5', true],
      [[0xdd, 0x03], -4.0, true, 'fld m64 -4 escape', false],
    ]) {
      const ci = src226(false, rc, bytes, val, is64);
      const cj = src226(true, rc, bytes, val, is64);
      const o = DATA + 0x400;
      check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
            cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
            cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
        'exactPC64 fsqrt src rc' + rc + ' ' + label + ' JIT=直譯');
      if (esc0) check((cj.stats.escape || 0) === 0, 'exactPC64 fsqrt src rc' + rc + ' ' + label + ' esc=0 got ' + (cj.stats.escape || 0));
      if (esc0) check(cj.stats.failed.length === 0, 'exactPC64 fsqrt src rc' + rc + ' ' + label + ' failed=0 got ' + JSON.stringify(cj.stats.failed));   // §2.270
    }
  }
}
// ---------- x87 exact PC64 fiArith/ficom inline（§2.215，FPATH=3） ----------
// fld tbyte A; fiop m32/m16; fnstsw; fstp tbyte：JIT 與直譯器逐位元比對
// m64/se/sw，RC0..3 全跑；含 INT_MIN/-1/大整數/指數極端。esc 須為 0。
{
  const pairs227 = [   // [sign, exp, mant64, int32]
    [0, 0, 0xc123456789abcdefn, 16777217],
    [1, 3, 0xdeadbeefcafef00dn, -1000000007],
    [0, -3, 0x8000000000000001n, 3],
    [0, 100, 0xffffffffffffffffn, -2147483648],
    [1, -100, 0xaaaaaaaaaaaaaaaan, 2147483647],
    [0, 16300, 0x8000000000000000n, 7],
    [0, -16300, 0x8123456789abcdefn, -1],
    [1, 31, 0x8000000000000000n, 1],
  ];
  const run227 = (jit, rc, opByte, reg, is16) => {
    const c = mkCpu(jit, 1);
    const code = [0xbb, 0, 0x40, 0, 0, 0xba, 0, 0x44, 0, 0, 0xb9, pairs227.length, 0, 0, 0,
                  0xd9, 0x6b, 0xf0];
    const loopAt = PROG + 0x900 + code.length;
    code.push(0xdb, 0x2b,              // fld tbyte [ebx]
              opByte, 0x43 | (reg << 3), 16,   // fiop [ebx+16]
              0xdd, 0x7a, 12,          // fnstsw [edx+12]
              0xdb, 0x3a);             // fstp tbyte [edx]
    code.push(0x83, 0xc3, 32, 0x83, 0xc2, 16, 0x49);
    const rel = loopAt - (PROG + 0x900 + code.length + 2);
    code.push(0x75, rel & 255, 0xc3);
    load(c, PROG + 0x900, code);
    pairs227.forEach((v, i) => {
      c.dv.setBigUint64(DATA + 32 * i, v[2], true);
      c.dv.setUint16(DATA + 32 * i + 8, (v[0] ? 0x8000 : 0) | (v[1] + 16383), true);
      if (is16) c.dv.setInt16(DATA + 32 * i + 16, Math.max(-32768, Math.min(32767, v[3])), true);
      else c.dv.setInt32(DATA + 32 * i + 16, v[3], true);
    });
    c.dv.setUint16(DATA - 16, 0x033f | (rc << 10), true);
    prep(c);
    c.fpu = { cw: 0x033f | (rc << 10), sw: 0, tw: 0xffff, regs: [0,1,2,3,4,5,6,7].map(() => ({ se: 0, m: 0n })), fip: 0, fdp: 0 };
    c.fpuMirrorOut();
    c.run(PROG + 0x900);
    return c;
  };
  for (let rc = 0; rc < 4; rc++) {
    for (const [opByte, reg, is16, label] of [
      [0xda, 0, false, 'fiadd m32'], [0xda, 1, false, 'fimul m32'],
      [0xda, 4, false, 'fisub m32'], [0xda, 5, false, 'fisubr m32'],
      [0xda, 6, false, 'fidiv m32'], [0xda, 7, false, 'fidivr m32'],
      [0xde, 0, true, 'fiadd m16'], [0xde, 6, true, 'fidiv m16'],
      [0xda, 2, false, 'ficom m32'], [0xde, 2, true, 'ficom m16'],
    ]) {
      const ci = run227(false, rc, opByte, reg, is16);
      const cj = run227(true, rc, opByte, reg, is16);
      pairs227.forEach((v, i) => {
        const o = DATA + 0x400 + 16 * i;
        check(cj.dv.getBigUint64(o, true) === ci.dv.getBigUint64(o, true) &&
              cj.dv.getUint16(o + 8, true) === ci.dv.getUint16(o + 8, true) &&
              cj.dv.getUint16(o + 12, true) === ci.dv.getUint16(o + 12, true),
          'exactPC64 ' + label + ' rc' + rc + ' pair' + i + ' JIT=直譯');
      });
      check((cj.stats.escape || 0) === 0, 'exactPC64 ' + label + ' rc' + rc + ' esc=0 got ' + (cj.stats.escape || 0));
    }
  }
}
console.log('x86_subset: ' + ok + ' assertions passed');
